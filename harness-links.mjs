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
  this.wss.handleUpgrade(req,socket,head,ws=>this.attach(ws,actor.device,token));
 }
 attach(ws,device,token){
  const {id}=device;
  const link={ws,token,live:true,pending:null,ready:false,views:new Map(),lastInput:0};
  ws.on('error',()=>ws.terminate());
  ws.on('pong',()=>{link.live=true;});
  ws.on('message',(raw,binary)=>{
   let m;try{if(binary)throw Error();m=JSON.parse(raw.toString());}catch{return ws.close(1008);}
   if(m?.t==='desktop-ready'&&!link.ready&&raw.length<100){link.ready=true;return;}
   const p=link.pending;
   if(!p||m?.t!==p.type+'-result'||m.nonce!==p.nonce)return ws.close(1008);
   if(p.type==='check'){
    if(typeof m.studio!=='boolean'||typeof m.desktop!=='boolean')return ws.close(1008);
    p.finish({id,studio:m.studio,desktop:m.desktop});
   }else if(m.ok!==true){p.finish(null);}
   else if(p.type==='screen'){p.finish(cleanFrame(m));}
   else p.finish({ok:true});
  });
  ws.on('close',()=>{if(this.links.get(id)===link)this.links.delete(id);link.pending?.finish(null);});
  this.links.get(id)?.ws.terminate();this.links.set(id,link);
  ws.send(JSON.stringify({t:'registered',id}));
 }
 list(owner){
  return this.store.db.prepare('SELECT d.id,d.label,d.port,c.id AS controls FROM harness_devices d LEFT JOIN harness_controls c ON c.id=d.id WHERE d.owner=? ORDER BY d.id').all(owner).map(({id,label,port,controls})=>{
   const link=this.links.get(id),online=link?.ws.readyState===WebSocket.OPEN;
   return {id,label,port,online,...(controls?{control:!!(online&&link.ready)}:{})};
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
 async screen(id,session){
  const l=this.link(id);if(!l?.ready||!this.store.controlAllowed(id))return null;
  const frame=await this.exchange(l,'screen');
  if(!frame||l!==this.link(id)||!this.store.controlAllowed(id))return null;
  if(l.views.size>=32&&!l.views.has(session))l.views.delete(l.views.keys().next().value);
  const view=randomUUID();l.views.set(session,{view,expires:Date.now()+8000});return {...frame,view};
 }
 async input(id,session,view,action){
  const l=this.link(id);if(!l?.ready||!this.store.controlAllowed(id))return null;
  const lease=l.views.get(session),now=Date.now();
  if(!lease||lease.view!==view||lease.expires<=now)return {stale:true};
  if(l.pending||now-l.lastInput<140)return {busy:true};
  l.lastInput=now;
  return await this.exchange(l,'input',{action});
 }
 close(){clearInterval(this.timer);for(const link of this.links.values())link.ws.terminate();this.wss.close();}
}
