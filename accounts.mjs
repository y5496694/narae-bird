import {randomUUID} from 'node:crypto';
import {passwordHash,passwordMatches} from './store.mjs';

const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const conflict=()=>fail(409,'이미 신청했거나 사용 중인 계정명 또는 이메일입니다.');
const stale=()=>fail(409,'이미 처리되었거나 변경된 항목입니다. 목록을 새로고침해 주세요.');
const denied=()=>fail(403,'나래 관리자만 이용할 수 있습니다.');
const ttl=30*86400_000;
const part=/^[a-z][a-z0-9-]{2,39}$/;
const text=v=>typeof v==='string'?v.trim():'';
function fields(input,allowed){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))fail(400,'입력 항목을 확인해 주세요.');
}
function profile(input){
 const name=text(input.name),email=text(input.email).toLowerCase();
 if(!name||name.length>60||/[\p{Cc}\p{Cf}<>]/u.test(name))fail(400,'이름은 1~60자로 입력해 주세요.');
 if(email.length>254||!/^[-a-z0-9._+]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)||email.includes('..'))fail(400,'올바른 이메일을 입력해 주세요.');
 return {name,email};
}
function checkPassword(password){
 if(typeof password!=='string'||password.length<10||password.length>128||!password.trim())fail(400,'비밀번호는 10~128자로 입력해 주세요.');
}

export function siteAddress(store,reserved,actor,value){
 let slug=text(value).replace(/^\/+|\/+$/g,'').toLowerCase();
 if(actor.role==='member'){
  if(slug.startsWith(actor.id+'/'))slug=slug.slice(actor.id.length+1);
  if(!part.test(actor.id)||reserved.has(actor.id)||!part.test(slug))fail(400,'내 계정 아래 사용할 주제 한 개만 입력해 주세요. 영문 소문자로 시작하는 영문·숫자·하이픈 3~40자입니다.');
  return actor.id+'/'+slug;
 }
 if(actor.role!=='admin')denied();
 if(!part.test(slug)||reserved.has(slug))fail(400,'주소는 영문 소문자로 시작하는 3~40자 영문·숫자·하이픈이며, 기존 주소는 사용할 수 없습니다.');
 if(store.db.prepare("SELECT 1 FROM admins WHERE id=? AND role='member'").get(slug))fail(409,'일반 계정에 배정된 주소입니다.');
 return slug;
}

export function accounts({store,origin,requireActor,body,json,serialize,mutate,reserved,disconnect}){
 const {db}=store;
 const attempts=new Map();let hashing=0;
 function limit(req){
  const now=Date.now();
  for(const [key,v] of attempts)if(v.until<=now)attempts.delete(key);
  const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').at(-1).trim();
  const item=attempts.get(ip)||{count:0,until:now+15*60_000};
  if(++item.count>12||attempts.size>=5000||hashing>=3)fail(429,'신청이 많습니다. 잠시 뒤 다시 시도해 주세요.');
  attempts.set(ip,item);
 }
 function checkId(id){
  if(!part.test(id)||reserved().has(id)||['narae-articulation-mic','sentence-grove'].includes(id))fail(400,'계정명은 영문 소문자로 시작하는 영문·숫자·하이픈 3~40자입니다. 운영 주소는 쓸 수 없습니다.');
  if(db.prepare("SELECT 1 FROM admins WHERE lower(id)=? OR (role='admin' AND lower(substr(id,1,instr(id,'@')-1))=?)").get(id,id)||db.prepare('SELECT 1 FROM sites WHERE slug=?').get(id))conflict();
 }
 function checkEmail(email,except=''){
  if(db.prepare('SELECT 1 FROM admins WHERE lower(id)=?').get(email)||db.prepare('SELECT 1 FROM narae_members WHERE email=? AND id<>?').get(email,except))conflict();
 }
 function expired(){db.prepare('DELETE FROM narae_requests WHERE created_at<=?').run(Date.now()-ttl);}
 const purge=()=>serialize(expired);
 const timer=setInterval(()=>purge().catch(()=>console.error('Account expiry deferred')),3600_000).unref();
 expired();
 function issue({id,name,email,password_hash}){
  checkId(id);checkEmail(email);
  db.prepare("INSERT INTO admins(id,password_hash,created_at,role) VALUES(?,?,?,'member')").run(id,password_hash,Date.now());
  db.prepare('INSERT INTO narae_members(id,name,email) VALUES(?,?,?)').run(id,name,email);
 }
 function list(){
  return {requests:db.prepare('SELECT request,id,name,email,created_at FROM narae_requests WHERE created_at>? ORDER BY created_at').all(Date.now()-ttl),
   members:db.prepare(`SELECT m.id,m.name,m.email,m.version,a.enabled,a.created_at FROM narae_members m JOIN admins a ON a.id=m.id WHERE a.role='member' ORDER BY a.created_at DESC`).all()};
 }
 function revoke(id){
  db.prepare('DELETE FROM sessions WHERE admin_id=?').run(id);
  db.prepare('DELETE FROM harness_clients WHERE source IN (SELECT id FROM harness_devices WHERE owner=?)').run(id);
 }
 function write(action,b,actor,hash){
  expired();let id=b.id;
  if(action==='create'||action==='apply'){
   id=text(b.id).toLowerCase();const {name,email}=profile(b);
   if(db.prepare('SELECT 1 FROM narae_requests WHERE id=? OR email=?').get(id,email))conflict();
   if(action==='apply'){
    checkId(id);checkEmail(email);
    if(db.prepare('SELECT count(*) AS n FROM narae_requests').get().n>=1000)fail(429,'신청이 많습니다. 관리자에게 문의해 주세요.');
    db.prepare('INSERT INTO narae_requests(request,id,name,email,password_hash,created_at) VALUES(?,?,?,?,?,?)').run(randomUUID(),id,name,email,hash,Date.now());
    return;
   }
   issue({id,name,email,password_hash:hash});
  }else if(action==='approve'||action==='reject'){
   if(typeof b.request!=='string')fail(400,'신청을 선택해 주세요.');
   const row=db.prepare('SELECT * FROM narae_requests WHERE request=?').get(b.request);if(!row)stale();
   if(action==='approve')issue(row);
   db.prepare('DELETE FROM narae_requests WHERE request=?').run(row.request);
   id=action==='approve'?row.id:row.request;
  }else{
   if(action==='password')id=actor.id;
   const m=typeof id==='string'&&db.prepare(`SELECT m.version,a.enabled FROM narae_members m JOIN admins a ON m.id=a.id WHERE a.id=? AND a.role='member'`).get(id);
   if(!m)fail(404,'일반 계정을 찾을 수 없습니다.');
   if(action!=='password'&&b.version!==m.version)stale();
   if(action==='edit'){
    const {name,email}=profile(b);checkEmail(email,id);
    if(db.prepare('SELECT 1 FROM narae_requests WHERE email=?').get(email))conflict();
    db.prepare('UPDATE narae_members SET name=?,email=? WHERE id=?').run(name,email,id);
   }else if(action==='enable'||action==='disable'){
    const enabled=Number(action==='enable');if(m.enabled===enabled)stale();
    db.prepare('UPDATE admins SET enabled=? WHERE id=?').run(enabled,id);
   }else if(action==='reset'||action==='password'){
    db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(hash,id);
   }else fail(400,'지원하지 않는 작업입니다.');
   db.prepare('UPDATE narae_members SET version=version+1 WHERE id=?').run(id);
   if(['disable','reset','password'].includes(action))revoke(id);
  }
  db.prepare('INSERT INTO narae_actions(actor,action,target,created_at) VALUES(?,?,?,?)').run(actor.id,action,id,Date.now());
 }
 function access(req,self){
  const actor=requireActor(req);
  if(actor.bearer||actor.role!==(self?'member':'admin'))denied();
  return actor;
 }
 const keys={apply:['name','id','email','password'],create:['name','id','email','password'],approve:['request'],reject:['request'],enable:['id','version'],disable:['id','version'],reset:['id','version','password'],edit:['id','version','name','email'],password:['current','password']};
 async function handle(req,res,path){
  const apply=path==='/domain/api/accounts/apply',self=path==='/domain/api/accounts/password';
  if(!apply&&!self&&path!=='/domain/api/accounts')fail(404,'페이지를 찾을 수 없습니다.');
  const actor=apply?null:access(req,self);
  if(req.method==='GET'&&!apply&&!self)return json(res,200,list());
  if(req.method!=='POST')fail(405,'허용되지 않는 요청입니다.');
  if(req.headers.origin!==origin)fail(403,'요청 출처가 올바르지 않습니다.');
  if(apply||self)limit(req);
  const b=await body(req,8192),action=apply?'apply':self?'password':b?.action;
  if(typeof action!=='string'||!Object.hasOwn(keys,action)||(!apply&&!self&&['apply','password'].includes(action)))fail(400,'작업을 확인해 주세요.');
  fields(b,apply?[...keys.apply,'consent']:self?keys[action]:['action',...keys[action]]);
  if(apply&&b.consent!==true)fail(400,'개인정보 수집·이용 동의를 확인해 주세요.');
  let hash;
  if(keys[action].includes('password')){
   checkPassword(b.password);
   if(action==='apply'||action==='create')profile(b);
   hashing++;
   try{
    if(self){
     const old=db.prepare('SELECT password_hash FROM admins WHERE id=?').get(actor.id);
     if(typeof b.current!=='string'||!old||!await passwordMatches(b.current,old.password_hash))fail(400,'현재 비밀번호가 일치하지 않습니다.');
    }
    hash=await passwordHash(b.password);
   }finally{hashing--;}
  }
  const change=()=>{
   if(actor&&access(req,self).hash!==actor.hash)denied();
   write(action,b,actor,hash);
  };
  if(action==='enable'||action==='disable')await mutate(change);
  else await serialize(()=>{
   db.exec('BEGIN IMMEDIATE');try{change();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
  });
  if(['disable','reset','password'].includes(action))disconnect(self?actor.id:b.id);
  return json(res,apply||action==='create'?201:200,{ok:true});
 }
 return {handle,close(){clearInterval(timer);}};
}
