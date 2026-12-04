import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';

const slugRe=/^[a-z][a-z0-9-]{2,39}$/;
const tokenRe=/^[A-Za-z0-9_-]{43}$/;
const digest=x=>createHash('sha256').update(x).digest('hex');
const fail=(status,message)=>Object.assign(Error(message),{status});
export class NoteCloud {
 constructor(store){
  this.store=store;this.links=new Map();this.ws=new WebSocketServer({noServer:true,maxPayload:3*1024*1024});
  store.db.exec('CREATE TABLE IF NOT EXISTS note_cloud (owner TEXT PRIMARY KEY REFERENCES admins(id), slug TEXT UNIQUE NOT NULL, hash TEXT UNIQUE NOT NULL)');
  this.active=store.db.prepare('SELECT n.slug FROM note_cloud n JOIN admins a ON n.owner=a.id WHERE n.hash=? AND a.enabled=1');
  this.timer=setInterval(()=>{for(const [slug,link] of this.links){if(!link.alive||this.active.get(link.hash)?.slug!==slug){link.ws.terminate();continue;}link.alive=false;link.ws.ping();}},20000).unref();
 }
 binding(owner){return this.store.db.prepare('SELECT slug FROM note_cloud WHERE owner=?').get(owner);}
 list(owner){const r=this.binding(owner);return r?{slug:r.slug,url:`/domain/note/${r.slug}/`,online:this.links.get(r.slug)?.ws.readyState===WebSocket.OPEN}:null;}
 register(owner,input){
  const slug=input?.slug;if(typeof slug!=='string'||!slugRe.test(slug))throw fail(400,'주소에는 영문 소문자·숫자·하이픈 3~40자만 사용할 수 있습니다.');
  if(this.binding(owner)||this.store.db.prepare('SELECT 1 FROM note_cloud WHERE slug=?').get(slug))throw fail(409,'이미 연결된 계정 또는 사용 중인 주소입니다.');
  const token=randomBytes(32).toString('base64url');
  this.store.db.prepare('INSERT INTO note_cloud(owner,slug,hash) VALUES(?,?,?)').run(owner,slug,digest(token));
  return {...this.list(owner),token};
 }
 delete(owner){const row=this.binding(owner);if(row)this.links.get(row.slug)?.ws.terminate();this.store.db.prepare('DELETE FROM note_cloud WHERE owner=?').run(owner);}
 upgrade(req,socket,head){
  const token=String(req.headers.authorization||'').slice(7);
  const hash=tokenRe.test(token)?digest(token):'';
  const row=req.headers.authorization?.startsWith('Bearer ')&&hash&&this.active.get(hash);
  if(!row)throw Error('Note device credential required');
  this.ws.handleUpgrade(req,socket,head,ws=>this.attach(row.slug,ws,hash));
 }
 attach(slug,ws,hash){
  this.links.get(slug)?.ws.terminate();
  const link={ws,hash,alive:true,pending:new Map()};this.links.set(slug,link);
  ws.on('pong',()=>{link.alive=true;});ws.on('error',()=>ws.terminate());
  ws.on('close',()=>{if(this.links.get(slug)===link)this.links.delete(slug);for(const p of link.pending.values())p(null);});
  ws.on('message',(raw,binary)=>{
   try{
    if(binary)throw Error();const m=JSON.parse(raw.toString()),p=link.pending.get(m.id);
    if(p)p(m);
   }catch{ws.close(1008);}
  });
  ws.send(JSON.stringify({kind:'ready',slug}));
 }
 async read(owner,slug,op,path){
  if(!slugRe.test(slug)||this.binding(owner)?.slug!==slug)throw fail(404,'내 계정에 연결된 주소가 아닙니다.');
  if(!['list','read'].includes(op)||typeof path!=='string'||path.length>1024)throw fail(400,'잘못된 노트 요청입니다.');
  const link=this.links.get(slug);if(!link||link.ws.readyState!==WebSocket.OPEN)throw fail(503,'PC가 오프라인입니다. PC에서 나래 노트를 실행해 주세요.');
  if(link.pending.size>=8)throw fail(429,'잠시 후 다시 시도해 주세요.');
  const result=await new Promise(resolve=>{
   const id=randomUUID(), finish=out=>{clearTimeout(timer);link.pending.delete(id);resolve(out);};
   const timer=setTimeout(()=>finish(null),7000).unref();link.pending.set(id,finish);
   link.ws.send(JSON.stringify({id,op,path}),err=>{if(err)finish(null);});
  });
  if(this.binding(owner)?.slug!==slug||this.links.get(slug)!==link)throw fail(503,'연결이 변경되었습니다.');
  if(!result)throw fail(503,'PC에서 응답하지 않았습니다.');
  if(result.ok!==true)throw fail(404,'노트를 찾을 수 없습니다.');
  if(op==='read'&&typeof result.text==='string'&&Buffer.byteLength(result.text)<=2*1024*1024)return {text:result.text};
  if(op==='list'&&Array.isArray(result.items)&&result.items.length<=1000&&result.items.every(x=>x&&typeof x.path==='string'&&x.path.length<=1024))return {items:result.items.map(x=>({path:x.path}))};
  throw fail(502,'기기의 응답 형식이 올바르지 않습니다.');
 }
 close(){clearInterval(this.timer);for(const link of this.links.values())link.ws.terminate();this.ws.close();}
}
