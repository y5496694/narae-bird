import {WebSocketServer,WebSocket} from 'ws';
import {randomUUID} from 'node:crypto';
import {cleanFrame} from './harness-control.mjs';

export class HarnessLinks {
 constructor(store){
  this.store=store;this.links=new Map();this.wss=new WebSocketServer({noServer:true,maxPayload:1_205_000});
  this.timer=setInterval(()=>{for(const link of this.links.values()){
   if(!link.live||!this.store.harnessActor(link.token)){link.ws.terminate();continue;}
   for(const [session,view] of link.views)if(view.expires<=Date.now())link.views.delete(session);
   link.live=false;link.ws.ping();
  }},20000).unref();
 }
 upgrade(req,socket,head){
  const token=String(req.headers.authorization||'').match(/^Bearer ([\w-]{43})$/)?.[1];
  const actor=this.store.harnessActor(token);if(!actor)throw Error('device credential required');
  const protocol=req.headers['x-harness-protocol'];
  this.wss.handleUpgrade(req,socket,head,ws=>this.attach(ws,actor.device,token,protocol==='2'||protocol==='3',protocol==='3'));
 }
 attach(ws,device,token,streamProtocol=false,studioProtocol=false){
  const {id}=device;
  const link={ws,token,live:true,pending:null,studioReady:false,studioPending:new Map(),ready:false,streamReady:false,stream:null,views:new Map(),lastInput:0};
  ws.on('error',()=>ws.terminate());
  ws.on('pong',()=>{link.live=true;});
  ws.on('message',(raw,binary)=>{
   let m;try{if(binary)throw Error();m=JSON.parse(raw.toString());}catch{return ws.close(1008);}
   if(m?.t==='desktop-ready'&&!link.ready&&raw.length<100){link.ready=true;return;}
   if(m?.t==='desktop-stream-ready'&&streamProtocol&&!link.streamReady&&raw.length<100){link.streamReady=true;return;}
   if(m?.t==='studio-ready'&&studioProtocol&&raw.length<100){link.studioReady=true;return;}
   if(m?.t==='studio-result'&&studioProtocol){
    const pending=link.studioPending.get(m.nonce);
    if(pending)pending(Number.isInteger(m.status)&&[200,400,404,409,429,503].includes(m.status)&&m.result&&typeof m.result==='object'&&!Array.isArray(m.result)?{status:m.status,result:m.result}:null);
    return;
   }
   if(m?.t==='live-frame'||m?.t==='live-ended'){
    const s=link.stream;if(!s||m.lease!==s.lease)return;
    if(m.t==='live-ended'){s.close();return;}
    if(!this.store.controlAllowed(id)||!this.store.harnessActor(token)||!s.actorLive()){s.close();return;}
    const frame=cleanFrame(m);if(!frame){s.close();return;}
    if(s.res.writableNeedDrain||s.res.writableLength>1_250_000)return;
    s.frameAt=Date.now();s.res.write(JSON.stringify({...frame,view:s.lease})+'\n');return;
   }
   const p=link.pending;
   if(!p||m?.t!==p.type+'-result'||m.nonce!==p.nonce)return ws.close(1008);
   if(p.type==='check'){
    if(typeof m.studio!=='boolean'||typeof m.desktop!=='boolean')return ws.close(1008);
    p.finish({id,studio:m.studio,desktop:m.desktop});
   }else if(m.ok!==true){p.finish(null);}
   else if(p.type==='screen'){p.finish(cleanFrame(m));}
   else p.finish({ok:true});
  });
  ws.on('close',()=>{if(this.links.get(id)===link)this.links.delete(id);link.pending?.finish(null);link.stream?.close();for(const finish of link.studioPending.values())finish(null);});
  this.links.get(id)?.ws.terminate();this.links.set(id,link);
  ws.send(JSON.stringify({t:'registered',id,...(streamProtocol?{liveScreen:true}:{}),...(studioProtocol?{studio:true}:{})}));
 }
 list(owner){
  return this.store.db.prepare('SELECT d.id,d.label,d.port,c.id AS controls FROM harness_devices d LEFT JOIN harness_controls c ON c.id=d.id WHERE d.owner=? ORDER BY d.id').all(owner).map(({id,label,port,controls})=>{
   const link=this.links.get(id),online=link?.ws.readyState===WebSocket.OPEN;
   return {id,label,port,online,...(controls?{control:!!(online&&link.ready),...(online&&link.streamReady?{live_screen:true}:{})}:{}),...(online&&link.studioReady?{studio:true}:{})};
  });
 }
 link(id){const l=this.links.get(id);return l&&l.ws.readyState===WebSocket.OPEN&&this.store.harnessActor(l.token)?l:null;}
 exchange(link,type,fields={}){
  if(!link)return null;
  if(link.pending)return type==='check'&&link.pending.type==='check'?link.pending.result:null;
  const nonce=randomUUID();let settle;
  const result=new Promise(resolve=>{settle=resolve;});
  const timer=setTimeout(()=>{finish(null);link.ws.terminate();},5000).unref();
  const finish=value=>{clearTimeout(timer);if(link.pending?.nonce===nonce)link.pending=null;settle(value);};
  link.pending={type,nonce,finish,result};
  link.ws.send(JSON.stringify({t:type,nonce,...fields}),err=>{if(err)finish(null);});
  return result;
 }
 check(id){return this.exchange(this.link(id),'check');}
 studio(id,action,args){
  const l=this.link(id);if(!l?.studioReady)return null;
  if(l.studioPending.size>=4)return {status:429,result:{detail:'이 기기에 처리 중인 요청이 많습니다.'}};
  return new Promise(resolve=>{
   const nonce=randomUUID();const finish=result=>{clearTimeout(timer);l.studioPending.delete(nonce);resolve(result);};
   const timer=setTimeout(()=>finish(null),11000).unref();l.studioPending.set(nonce,finish);
   l.ws.send(JSON.stringify({t:'studio',nonce,action,args}),err=>{if(err)finish(null);});
  });
 }
 async screen(id,session){
  const l=this.link(id);if(!l?.ready||l.stream||!this.store.controlAllowed(id))return null;
  const frame=await this.exchange(l,'screen');
  if(!frame||l!==this.link(id)||!this.store.controlAllowed(id))return null;
  if(l.views.size>=32&&!l.views.has(session))l.views.delete(l.views.keys().next().value);
  const view=randomUUID();l.views.set(session,{view,expires:Date.now()+8000});return {...frame,view};
 }
 async input(id,session,view,action){
  const l=this.link(id);if(!l?.ready||!this.store.controlAllowed(id))return null;
  const lease=l.views.get(session),now=Date.now();
  const stream=l.stream;
  const liveView=stream?.session===session&&stream.lease===view&&now-stream.frameAt<2500&&stream.actorLive();
  if(!liveView&&(stream||!lease||lease.view!==view||lease.expires<=now))return {stale:true};
  if(l.pending||(!liveView&&now-l.lastInput<140))return {busy:true};
  l.lastInput=now;
  return await this.exchange(l,'input',{action});
 }
 openScreen(id,session,actorLive,res){
  const l=this.link(id);if(!l?.ready||!l.streamReady||!this.store.controlAllowed(id)||!actorLive())return 'unavailable';
  if(l.stream||l.pending)return 'busy';
  l.views.clear();
  const lease=randomUUID();let timer;
  const close=()=>{
   if(l.stream?.lease!==lease)return;
   l.stream=null;clearInterval(timer);
   if(l.ws.readyState===WebSocket.OPEN)l.ws.send(JSON.stringify({t:'live-stop',lease}),()=>{});
   res.end();
  };
  l.stream={lease,session,actorLive,res,close,frameAt:0};
  res.on('close',close);res.on('error',close);
  res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store, no-transform','X-Content-Type-Options':'nosniff','X-Accel-Buffering':'no'});
  res.flushHeaders();
  const started=Date.now();
  timer=setInterval(()=>{if(!actorLive()||!this.store.controlAllowed(id)||this.link(id)!==l||Date.now()-(l.stream?.frameAt||started)>7000)close();},500).unref();
  l.ws.send(JSON.stringify({t:'live-start',lease}),err=>{if(err)close();});
  return 'ok';
 }
 close(){clearInterval(this.timer);for(const link of this.links.values()){link.stream?.close();link.ws.terminate();}this.wss.close();}
}
