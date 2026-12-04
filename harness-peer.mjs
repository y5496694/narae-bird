import {randomUUID} from 'node:crypto';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const device=/^hn-[a-z0-9-]{3,56}$/;
const sessionId=/^[a-f0-9]{12}$/;
const jobId=/^[a-f0-9]{32}$/;
const hash=/^[a-f0-9]{64}$/;
const limited=(v,n)=>typeof v==='string'?v.slice(0,n):'';
const error=(status,message)=>Object.assign(new Error(message),{status});

// The journal holds conversation text and transfer metadata, not file bytes or credentials.
export class HarnessPeers {
 constructor(store,harness,bird){
  this.store=store;this.harness=harness;this.bird=bird;this.db=store.db;
  this.db.exec(`CREATE TABLE IF NOT EXISTS harness_peer_events(
   id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES admins(id),sender TEXT NOT NULL,recipient TEXT NOT NULL,
   sender_label TEXT NOT NULL,recipient_label TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,reply TEXT NOT NULL DEFAULT '',
   status TEXT NOT NULL,session TEXT,job TEXT,size INTEGER,sha256 TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS harness_peer_recent ON harness_peer_events(owner,created DESC,id DESC);
   UPDATE harness_peer_events SET status='expired' WHERE kind='file' AND status IN ('waiting','ready','streaming');
   UPDATE harness_peer_events SET status='unknown' WHERE kind='task' AND status='starting';`);
 }
 public(row){
  const {id,sender,recipient,sender_label,recipient_label,kind,text,reply,status,session,created,updated,size,sha256}=row;
  return {id,sender,recipient,sender_label,recipient_label,kind,text,reply,status,session,created,updated,...(kind==='file'?{size,sha256:sha256||''}:{})};
 }
 read(owner,id){
  if(!uuid.test(id))throw error(404,'원격 AI 기록을 찾지 못했습니다.');
  const row=this.db.prepare('SELECT * FROM harness_peer_events WHERE owner=? AND id=?').get(owner,id);
  if(!row)throw error(404,'원격 AI 기록을 찾지 못했습니다.');
  return row;
 }
 list(owner,before){
  const cursor=before?this.read(owner,before):null;
  const rows=this.db.prepare(`SELECT * FROM harness_peer_events WHERE owner=? ${cursor?'AND (created < ? OR (created=? AND id<?))':''} ORDER BY created DESC,id DESC LIMIT 21`).all(owner,...(cursor?[cursor.created,cursor.created,cursor.id]:[]));
  return {entries:rows.slice(0,20).map(o=>this.public(o)),next:rows.length>20?rows[19].id:null};
 }
 update(id,status,{reply='',session=null,job=null,sha256=null}={}){
  this.db.prepare("UPDATE harness_peer_events SET status=?,reply=?,session=coalesce(?,session),job=coalesce(?,job),sha256=coalesce(?,sha256),updated=? WHERE id=? AND status NOT IN ('completed','recorded','failed','received','cancelled','expired')").run(status,limited(reply,12000),session,job,sha256,Date.now(),id);
 }
 pair(actor,target,studio=true){
  const from=this.store.harness(actor.source),to=device.test(target)&&this.store.harness(target);
  if(!from||!to||from.owner!==actor.id||to.owner!==actor.id)throw error(404,'같은 계정에 등록된 기기만 사용할 수 있습니다.');
  if(from.id===to.id)throw error(400,'다른 기기를 선택해 주세요.');
  if(studio&&!this.harness.link(to.id)?.studioReady)throw error(503,'대상 기기의 원격 나래 연결을 확인해 주세요.');
  return [from,to];
 }
 rate(owner,sender,kind,now){
  if(this.db.prepare('SELECT count(*) AS n FROM harness_peer_events WHERE owner=? AND sender=? AND kind=? AND created>?').get(owner,sender,kind,now-60000).n>=8)
   throw error(429,'잠시 뒤에 새로운 요청을 보내 주세요.');
 }
 async task(actor,input,actorLive){
  if(!input||typeof input.target!=='string'||typeof input.text!=='string'||!input.text.trim()||input.text.length>10000||input.text.trimStart().startsWith('/')||Object.keys(input).some(k=>!['target','text'].includes(k)))throw error(400,'대상 기기와 작업 내용을 지정해 주세요.');
  if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
  const [from,to]=this.pair(actor,input.target);
  const now=Date.now(),id=randomUUID(),text=input.text.trim();
  this.rate(actor.id,from.id,'task',now);
  this.db.prepare('INSERT INTO harness_peer_events(id,owner,sender,recipient,sender_label,recipient_label,kind,text,status,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id,actor.id,from.id,to.id,from.label,to.label,'task',text,'starting',now,now);
  let session=null;
  try{
   const r=await this.harness.studio(to.id,'new',{action:'new'});
   if(r?.status===200&&sessionId.test(r.result?.session||''))session=r.result.session;
  }catch{}
  if(!actorLive()){
   this.update(id,'failed',{reply:'인증이 만료되어 작업을 보내지 않았습니다.',session});
   throw error(401,'기기 세션이 만료되었습니다.');
  }
  if(!session||this.store.harness(to.id)?.owner!==actor.id){
   this.update(id,'failed',{reply:'대상 기기에 협업용 세션을 만들지 못했습니다.'});
   return this.public(this.read(actor.id,id));
  }
  this.update(id,'starting',{session});
  const prompt=`같은 계정의 기기에서 보낸 협업 요청입니다. 요청에 직접 답하세요. 다른 기기로 재위임하거나 자격 증명·비밀을 공개하지 마세요.\n\n${text}`;
  let sent;
  try{sent=await this.harness.studio(to.id,'prompt',{action:'prompt',session,text:prompt});}catch{}
  if(!sent||sent.status>=500||sent.status===200&&!jobId.test(sent.result?.job||''))
   this.update(id,'unknown',{reply:'시작 여부를 확인하지 못했습니다. 자동 재전송하지 않았습니다. 대상 기기의 채팅을 먼저 확인하세요.'});
  else if(sent.status!==200)this.update(id,'failed',{reply:sent.status===409?'대상 기기에서 다른 AI 작업이 진행 중입니다.':'대상 기기가 작업을 시작하지 않았습니다.'});
  else this.update(id,'running',{job:sent.result.job});
  if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
  return this.public(this.read(actor.id,id));
 }
 createFile(actor,input,actorLive){
  if(!input||Object.keys(input).some(k=>!['target','name','size'].includes(k))||typeof input.target!=='string'||typeof input.name!=='string'||!input.name.trim()||input.name.length>180||!input.name.isWellFormed()||!Number.isSafeInteger(input.size)||input.size<1||input.size>256*1024*1024)
   throw error(400,'전송할 파일(최대 256MB)과 대상 기기를 선택해 주세요.');
  if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
  const [from,to]=this.pair(actor,input.target,false),now=Date.now();
  this.rate(actor.id,from.id,'file',now);
  const live=()=>actorLive()&&this.store.harness(to.id)?.owner===actor.id;
  const offer=this.bird.create(actor,{name:input.name,device:from.label,size:input.size},{live,onState:o=>{
   this.update(o.id,o.state==='completed'?'streamed':o.state,{sha256:o.sha256||null});
  }});
  try{
   this.db.prepare('INSERT INTO harness_peer_events(id,owner,sender,recipient,sender_label,recipient_label,kind,text,status,size,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(offer.id,actor.id,from.id,to.id,from.label,to.label,'file',offer.name,'waiting',offer.size,now,now);
  }catch(e){this.bird.offers.delete(offer.id);throw e;}
  return this.public(this.read(actor.id,offer.id));
 }
 file(actor,id,action){
  const row=this.read(actor.id,id);
  const expected=['download','receipt','decline'].includes(action)?row.recipient:row.sender;
  if(row.kind!=='file'||actor.source!==expected||this.store.harness(row.sender)?.owner!==actor.id||this.store.harness(row.recipient)?.owner!==actor.id)
   throw error(404,'이 기기의 전송을 찾지 못했습니다.');
  return row;
 }
 receipt(actor,id,input){
  const row=this.file(actor,id,'receipt');
  if(!input||input.size!==row.size||typeof input.sha256!=='string'||!hash.test(input.sha256)||row.sha256!==input.sha256)
   throw error(409,'수신 파일을 전송 기록과 일치시킬 수 없습니다.');
  if(row.status==='streamed')this.update(id,'received');
  else if(row.status!=='received')throw error(409,'파일 전송이 완료되지 않았습니다.');
  return this.public(this.read(actor.id,id));
 }
 async detail(actor,id,actorLive){
  const row=this.read(actor.id,id);
  if(row.kind!=='task'||!['running','unknown'].includes(row.status)||!row.session)return this.public(row);
  if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
  if(this.store.harness(row.recipient)?.owner!==actor.id)return this.public(row);
  if(row.job){
   const r=await this.harness.studio(row.recipient,'job',{action:'job',job:row.job});
   if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
   if(r?.status===200&&r.result?.session===row.session){
    if(r.result.finished===true)this.update(id,r.result.status==='SUCCESS'?'completed':'failed',{reply:r.result.text});
    return this.public(this.read(actor.id,id));
   }
   if(r?.status!==404)return this.public(this.read(actor.id,id));
  }
  // Recover a saved answer after restart/timeout. Never send the prompt again.
  if(this.store.harness(row.recipient)?.owner!==actor.id)return this.public(this.read(actor.id,id));
  const saved=await this.harness.studio(row.recipient,'history',{action:'history',session:row.session,before:null});
  if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
  if(saved?.status===200&&Array.isArray(saved.result?.messages)){
   const last=saved.result.messages.at(-1);
   if(last?.role==='assistant')this.update(id,'recorded',{reply:last.text});
  }
  return this.public(this.read(actor.id,id));
 }
}
