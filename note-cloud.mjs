import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';

const slugRe=/^[a-z][a-z0-9-]{2,39}$/;
const tokenRe=/^[A-Za-z0-9_-]{43}$/;
const digest=x=>createHash('sha256').update(x).digest('hex');
const fail=(status,message)=>Object.assign(Error(message),{status});
export class NoteCloud {
 constructor(store){
  this.store=store;this.links=new Map();this.ws=new WebSocketServer({noServer:true,maxPayload:3*1024*1024});
  store.db.exec(`CREATE TABLE IF NOT EXISTS note_devices (slug TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES admins(id), hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS note_devices_owner ON note_devices(owner);`);
  if(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='note_cloud'").get()){
   store.db.exec('BEGIN IMMEDIATE; INSERT OR IGNORE INTO note_devices(slug,owner,hash,label) SELECT slug,owner,hash,slug FROM note_cloud; DROP TABLE note_cloud; COMMIT;');
  }
  this.active=store.db.prepare('SELECT n.slug FROM note_devices n JOIN admins a ON n.owner=a.id WHERE n.hash=? AND a.enabled=1');
  this.timer=setInterval(()=>{for(const [slug,link] of this.links){if(!link.alive||this.active.get(link.hash)?.slug!==slug){link.ws.terminate();continue;}link.alive=false;link.ws.ping();}},20000).unref();
 }
 binding(owner,slug){return this.store.db.prepare('SELECT slug,label,hash FROM note_devices WHERE owner=? AND slug=?').get(owner,slug);}
 view(r){const link=this.links.get(r.slug);return {slug:r.slug,label:r.label,url:`/domain/note/${r.slug}/`,online:link?.ws.readyState===WebSocket.OPEN,mcpWrite:link?.write===true};}
 devices(owner){return this.store.db.prepare('SELECT slug,label FROM note_devices WHERE owner=? ORDER BY label,slug').all(owner).map(r=>this.view(r));}
 register(owner,input){
  const slug=input?.slug;if(typeof slug!=='string'||!slugRe.test(slug))throw fail(400,'주소에는 영문 소문자·숫자·하이픈 3~40자만 사용할 수 있습니다.');
  if(this.store.db.prepare('SELECT 1 FROM note_devices WHERE slug=?').get(slug))throw fail(409,'이미 사용 중인 주소입니다.');
  if(this.devices(owner).length>=32)throw fail(409,'계정당 최대 32대까지 연결할 수 있습니다.');
  const label=typeof input.label==='string'?input.label.trim().slice(0,80)||slug:slug;
  const token=randomBytes(32).toString('base64url');
  this.store.db.prepare('INSERT INTO note_devices(owner,slug,hash,label) VALUES(?,?,?,?)').run(owner,slug,digest(token),label);
  return {...this.view({slug,label}),token};
 }
 delete(owner,slug){if(!this.binding(owner,slug))throw fail(404,'내 계정의 기기가 아닙니다.');this.store.db.prepare('DELETE FROM note_devices WHERE owner=? AND slug=?').run(owner,slug);this.links.get(slug)?.ws.terminate();}
 upgrade(req,socket,head){
  const token=String(req.headers.authorization||'').slice(7);
  const hash=tokenRe.test(token)?digest(token):'';
  const row=req.headers.authorization?.startsWith('Bearer ')&&hash&&this.active.get(hash);
  if(!row)throw Error('Note device credential required');
  this.ws.handleUpgrade(req,socket,head,ws=>this.attach(row.slug,ws,hash));
 }
 attach(slug,ws,hash){
  this.links.get(slug)?.ws.terminate();
  const link={ws,hash,alive:true,write:false,pending:new Map()};this.links.set(slug,link);
  ws.on('pong',()=>{link.alive=true;});ws.on('error',()=>ws.terminate());
  ws.on('close',()=>{if(this.links.get(slug)===link)this.links.delete(slug);for(const p of link.pending.values())p(null);});
  ws.on('message',(raw,binary)=>{
   try{
    if(binary)throw Error();const m=JSON.parse(raw.toString());
    if(m.kind==='capabilities'){link.write=m.write===true;return;}
    const p=link.pending.get(m.id);
    if(p)p(m);
   }catch{ws.close(1008);}
  });
  ws.send(JSON.stringify({kind:'ready',slug}));
 }
 async read(owner,slug,op,path,args={}){
  const row=slugRe.test(slug)&&this.binding(owner,slug);
  if(!row)throw fail(404,'내 계정에 연결된 주소가 아닙니다.');
  const write=['create','append','overwrite','trash'].includes(op);
  if((!write&&!['list','read','search'].includes(op))||typeof path!=='string'||path.length>1024)throw fail(400,'잘못된 노트 요청입니다.');
  const link=this.links.get(slug);if(!link||link.ws.readyState!==WebSocket.OPEN)throw fail(503,'PC가 오프라인입니다. PC에서 나래 노트를 실행해 주세요.');
  if(write&&!link.write)throw fail(403,'PC에서 MCP 쓰기 허용을 켜야 합니다.');
  if(link.pending.size>=8)throw fail(429,'잠시 후 다시 시도해 주세요.');
  const result=await new Promise(resolve=>{
   const id=randomUUID(), finish=out=>{clearTimeout(timer);link.pending.delete(id);resolve(out);};
   const timer=setTimeout(()=>finish(null),7000).unref();link.pending.set(id,finish);
   link.ws.send(JSON.stringify({id,op,path,...(Object.keys(args).length?{args}:{})}),err=>{if(err)finish(null);});
  });
  if(this.binding(owner,slug)?.hash!==row.hash||this.links.get(slug)!==link)throw fail(503,'연결이 변경되었습니다.');
  if(!result)throw fail(503,write?'응답이 없었습니다. 결과를 읽어서 확인한 후 다시 시도하세요.':'PC에서 응답하지 않았습니다.');
  if(result.ok!==true)throw ({403:fail(403,'PC가 이 작업을 허용하지 않습니다.'),409:fail(409,'파일이 이미 있거나 읽은 뒤 변경되었습니다. 다시 확인하세요.'),413:fail(413,'노트가 허용 크기를 초과합니다.')})[result.status]||fail(404,'노트 또는 폴더를 찾을 수 없습니다.');
  if(op==='read'&&typeof result.text==='string'&&Buffer.byteLength(result.text)<=2*1024*1024)return {text:result.text};
  if(['list','search'].includes(op)&&Array.isArray(result.items)&&result.items.length<=1000&&result.items.every(x=>x&&typeof x.path==='string'&&x.path.length<=1024))return {items:result.items.map(x=>({path:x.path})),...(result.truncated===true?{truncated:true}:{})};
  if(write&&result.path===path)return {path,...(op==='trash'?{trashed:true}:{sha256:result.sha256})};
  throw fail(502,'기기의 응답 형식이 올바르지 않습니다.');
 }
 close(){clearInterval(this.timer);for(const link of this.links.values())link.ws.terminate();this.ws.close();}
}
