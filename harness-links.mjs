import {WebSocketServer,WebSocket} from 'ws';
import {randomUUID} from 'node:crypto';

// Separate from public site tunnels. Devices can only answer a fixed status probe.
export class HarnessLinks {
 constructor(store){
  this.store=store;this.links=new Map();this.wss=new WebSocketServer({noServer:true,maxPayload:2048});
  this.timer=setInterval(()=>{for(const link of this.links.values()){
   if(!link.live||!this.store.harnessActor(link.token)){link.ws.terminate();continue;}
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
  const link={ws,token,live:true,pending:null};
  ws.on('error',()=>ws.terminate());
  ws.on('pong',()=>{link.live=true;});
  ws.on('message',(raw,binary)=>{
   let m;try{if(binary)throw Error();m=JSON.parse(raw.toString());}catch{return ws.close(1008);}
   const p=link.pending;
   if(!p||m?.t!=='check-result'||m.nonce!==p.nonce||![true,false].includes(m.studio)||![true,false].includes(m.desktop))return ws.close(1008);
   p.finish({id,studio:m.studio,desktop:m.desktop});
  });
  ws.on('close',()=>{if(this.links.get(id)===link)this.links.delete(id);link.pending?.finish(null);});
  this.links.get(id)?.ws.terminate();this.links.set(id,link);
  ws.send(JSON.stringify({t:'registered',id}));
 }
 list(owner){
  return this.store.db.prepare('SELECT id,label,port FROM harness_devices WHERE owner=? ORDER BY id').all(owner).map(d=>({...d,online:this.links.get(d.id)?.ws.readyState===WebSocket.OPEN}));
 }
 check(id){
  const link=this.links.get(id);if(!link||link.ws.readyState!==WebSocket.OPEN||!this.store.harnessActor(link.token))return null;
  if(link.pending)return link.pending.result;
  const nonce=randomUUID();let settle;
  const result=new Promise(resolve=>{settle=resolve;});
  const timer=setTimeout(()=>{finish(null);link.ws.terminate();},4500).unref();
  const finish=value=>{clearTimeout(timer);link.pending=null;settle(value);};
  link.pending={nonce,finish,result};
  link.ws.send(JSON.stringify({t:'check',nonce}),err=>{if(err)finish(null);});
  return result;
 }
 close(){clearInterval(this.timer);for(const link of this.links.values())link.ws.terminate();this.wss.close();}
}
