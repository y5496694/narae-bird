import http from 'node:http';
import {readFileSync,writeFileSync,renameSync,mkdirSync,existsSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID,randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {openStore,passwordHash,digest} from './store.mjs';
import {accounts,siteAddress} from './accounts.mjs';
import {Bird} from './bird.mjs';
import {HarnessPeers} from './harness-peer.mjs';
import {Tunnels} from './tunnels.mjs';
import {HarnessLinks} from './harness-links.mjs';
import {deviceDirectory} from './harness-directory.mjs';
import {NoteCloud} from './note-cloud.mjs';
import {NoteMcp,noteSlug} from './note-mcp.mjs';
import {HarnessLaunch} from './harness-launch.mjs';
import {cleanInput} from './harness-control.mjs';
import {normalizePermissions,storedPermissions,policy,renderTools,toolPath} from './site-permissions.mjs';

const here=dirname(fileURLToPath(import.meta.url)),exec=promisify(execFile);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const error=(status,message)=>Object.assign(Error(message),{status});
const archiveOwner='y5496694@gmail.com',archiveEntry='/domain/note/archive/inho/';
const archiveClear='ok_bird_archive=; HttpOnly; Secure; SameSite=Lax; Path=/open-knowledge; Max-Age=0';
export async function createApp(options={}){
 const data=options.data||process.env.DATA_DIR||join(here,'data');mkdirSync(data,{recursive:true,mode:0o700});
 const store=openStore(join(data,'admin.sqlite')),bird=new Bird(),notes=new NoteCloud(store);
 const origin=options.origin||process.env.APP_ORIGIN||'https://aiedue.ddns.net';
 const noteMcp=new NoteMcp(store,notes,origin);
 const secure=origin.startsWith('https:'),cookieName=secure?'__Secure-aiedue_admin':'aiedue_admin_qa';
 const routesFile=options.routesFile||process.env.ROUTES_FILE;
 const catalogFile=options.catalogFile||process.env.CATALOG_FILE||join(data,'catalog.json');
 const sync=process.env.DYNAMIC_FALLBACK==='1'?async()=>{}:options.sync|| (process.env.ROUTE_SYNC?async()=>{await exec('/usr/bin/python3',[process.env.ROUTE_SYNC],{timeout:30000,maxBuffer:256000});}:async()=>{});
 const attempts=new Map();let queue=Promise.resolve();let tunnels,harness,launch,peers;
 function catalog(){try{return JSON.parse(readFileSync(catalogFile,'utf8'));}catch{return [{path:'/korean/',title:'에이두 국어'},{path:'/server',title:'에이두 크래프트'}];}}
 function ownedCatalog(id){
  let assigned;try{assigned=JSON.parse(readFileSync(options.ownershipFile||join(data,'domain-owners.json'),'utf8'));}catch{assigned={};}
  return catalog().filter(x=>typeof x.path==='string' && /^\/(?![\/\\])/.test(x.path) && !x.path.includes('\\')).flatMap(({path,title,landing,owner})=>{
   const binding=Object.hasOwn(assigned||{},path)?assigned[path]:null;
   return String(binding?.owner||owner||'').toLowerCase()===id?[{path,title:binding?.title||title,landing:binding?.landing??!!landing}]:[];
  });
 }
 function reserved(){return new Set(['account','accounts','www','support','appstore','root','system','register','domain','bird','db-api','db-admin','db-cloud','admin','api','login','logout','assets','favicon.ico','robots.txt','landing','health','narae','sites',...catalog().map(x=>x.path.split('/').filter(Boolean)[0])]);}
 function authenticate(req){const bearer=String(req.headers.authorization||'').match(/^Bearer (.+)$/);const rawToken=bearer?.[1]||String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);const a=store.authenticate(rawToken);return a?{...a,rawToken,bearer:!!bearer}:null;}
 function json(res,status,obj){res.writeHead(status,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(obj));}
 function requireActor(req){const a=authenticate(req);if(!a)throw error(401,'나래 계정 로그인이 필요합니다.');if(!['GET','HEAD','OPTIONS'].includes(req.method)){if(req.headers.origin&&req.headers.origin!==origin)throw error(403,'요청 출처가 올바르지 않습니다.');if(!a.bearer&&(!req.headers.origin||req.headers['x-csrf-token']!==a.csrf))throw error(403,'인증 확인이 필요합니다. 새로고침해 주세요.');}return a;}
 async function body(req,limit=128*1024){if(!String(req.headers['content-type']||'').startsWith('application/json'))throw error(415,'JSON 요청이 필요합니다.');let total=0,parts=[];for await(const b of req){total+=b.length;if(total>limit)throw error(413,'요청이 너무 큽니다.');parts.push(b);}try{return JSON.parse(Buffer.concat(parts).toString());}catch{throw error(400,'입력 형식이 올바르지 않습니다.');}}
 function writeRoutes(){if(process.env.DYNAMIC_FALLBACK==='1'||!routesFile)return;const paths=['/domain','/domain/*','/bird','/bird/*','/.well-known/oauth-authorization-server/domain/note-oauth','/.well-known/oauth-protected-resource/domain/note/*',...store.published().flatMap(s=>['/'+s.slug,'/'+s.slug+'/*'])];const text='@domainBird path '+paths.join(' ')+'\nhandle @domainBird {\n reverse_proxy 127.0.0.1:3099 {\n  flush_interval -1\n  transport http {\n   read_timeout 0\n   write_timeout 0\n  }\n }\n}\n';mkdirSync(dirname(routesFile),{recursive:true});writeFileSync(routesFile+'.next',text);renameSync(routesFile+'.next',routesFile);}
 function serialize(fn){const work=queue.then(fn);queue=work.catch(()=>{});return work;}
 async function mutate(fn){return serialize(async()=>{store.db.exec('BEGIN IMMEDIATE');try{const result=fn();writeRoutes();await sync();store.db.exec('COMMIT');return result;}catch(e){store.db.exec('ROLLBACK');writeRoutes();try{await sync();}catch{}throw e;}});}
 function permissionsInput(b,s,old){
  const changed=old&&(old.kind!==s.kind||old.device!==s.device);
  const p=Object.hasOwn(b,'browserPermissions')?normalizePermissions(b.browserPermissions):changed?[]:storedPermissions(old);
  if(!p)throw error(400,'지원하는 브라우저 권한만 한 번씩 선택해 주세요.');
  if(p.length&&(!secure||s.kind!=='proxy'||changed))throw error(400,'HTTPS에 연결된 사이트만 지원합니다. 연결 기기를 바꾼 뒤에는 저장하고 다시 선택해 주세요.');
  return JSON.stringify(p);
 }
 function toolsPath(site){return secure&&site.kind==='proxy'&&site.published&&storedPermissions(site).length?toolPath(site.slug):null;}
 function viewSite(site){const {browser_permissions,...rest}=site;return {...rest,browserPermissions:storedPermissions(site),permissionTools:toolsPath(site)};}
 function handleTools(req,res,match){
  if(!secure||!['GET','HEAD'].includes(req.method))throw error(404,'권한 도구를 찾지 못했습니다.');
  const site=store.bySlug(match[1]),permissions=storedPermissions(site);
  if(site?.kind!=='proxy'||!permissions.length)throw error(404,'이 사이트에서 허용한 브라우저 권한이 없습니다.');
  const version=digest(site.id+':'+site.revision);
  if(match[2])return json(res,200,{version,permissions});
  const hostOrigin=new URL(origin).origin;
  const csp=`default-src 'none'; script-src ${hostOrigin}/domain/assets/permission-tools.js; style-src ${hostOrigin}/domain/assets/style.css; connect-src ${hostOrigin}${toolPath(site.slug)}/status; media-src blob:; img-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
  res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':csp,'Permissions-Policy':policy(permissions),'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
  return res.end(req.method==='HEAD'?'':renderTools(site,permissions,version,esc));
 }
 function siteInput(b,a,old){
  if(!b||typeof b!=='object')throw error(400,'사이트 정보를 확인해 주세요.');
  const slug=siteAddress(store,reserved(),a,b.slug);
  if(typeof b.title!=='string'||!b.title.trim()||b.title.length>100||typeof b.content!=='string'||b.content.length>20000)throw error(400,'제목(100자)과 내용(20,000자)을 확인해 주세요.');if(!['landing','proxy'].includes(b.kind))throw error(400,'사이트 형식이 올바르지 않습니다.');const device=String(b.device||'');if(b.kind==='proxy'&&!tunnels.list(a.id).some(d=>d.id===device)&&!(old?.device===device&&old?.kind==='proxy'))throw error(400,'이 계정에 연결된 Termux 기기를 선택해 주세요.');if(store.db.prepare('SELECT id FROM sites WHERE slug=? AND id<>?').get(slug,old?.id||''))throw error(409,'이미 사용 중인 주소입니다.');return {slug,title:b.title.trim(),content:b.content,kind:b.kind,device:b.kind==='proxy'?device:'',published:b.published===false?0:1};}
 const registry=accounts({store,origin,requireActor,body,json,serialize,mutate,reserved,disconnect(id){
  for(const d of tunnels.devices.values())if(d.owner===id)d.ws.terminate();
  for(const offer of bird.offers.values())if(offer.owner===id)bird.cancel(offer,'logged-out');
 }});
 async function handle(req,res){try{
  const url=new URL(req.url,'http://localhost'),path=url.pathname;
  if(path==='/domain/api/accounts'||path.startsWith('/domain/api/accounts/'))return await registry.handle(req,res,path);
  if(['GET','HEAD'].includes(req.method)&&['/domain/account','/domain/account/'].includes(path)){
   res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Opener-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
   return res.end(req.method==='HEAD'?'':readFileSync(join(here,'public/account.html')));
  }
  const discovery=path.match(new RegExp(`^(?:/\\.well-known/oauth-protected-resource/domain/note/(${noteSlug})/mcp|/domain/note/(${noteSlug})/mcp/\\.well-known/oauth-protected-resource)$`));
  if(discovery&&req.method==='GET')return json(res,200,noteMcp.discovery(discovery[1]||discovery[2]));
  if(['/domain/note-oauth/.well-known/oauth-authorization-server','/.well-known/oauth-authorization-server/domain/note-oauth'].includes(path)&&req.method==='GET')return json(res,200,noteMcp.metadata());
  if(path==='/domain/note-oauth/register'&&req.method==='POST'){
   const input=await body(req);
   return await serialize(()=>json(res,201,noteMcp.register(input,String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',')[0].trim())));
  }
  if(path==='/domain/note-oauth/authorize'&&req.method==='GET'){
   res.writeHead(303,{Location:noteMcp.begin(url.searchParams),'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end();
  }
  if(path==='/domain/note-oauth/token'&&req.method==='POST'){
   try{
    if(!String(req.headers['content-type']||'').startsWith('application/x-www-form-urlencoded'))throw error(400,'invalid_request');
    let n=0;const pieces=[];for await(const chunk of req){n+=chunk.length;if(n>16384)throw error(413,'invalid_request');pieces.push(chunk);}
    return await serialize(()=>json(res,200,noteMcp.exchange(new URLSearchParams(Buffer.concat(pieces).toString('utf8')))));
   }catch(e){if(!e.status)throw e;return json(res,e.status,{error:e.message==='invalid_grant'?'invalid_grant':'invalid_request'});}
  }
  const mcpPath=path.match(new RegExp(`^/domain/note/(${noteSlug})/mcp$`));
  if(mcpPath){
   if(req.headers.origin&&req.headers.origin!==origin)throw error(403,'Origin not allowed');
   const slug=mcpPath[1],actor=noteMcp.auth(req.headers.authorization,slug);
   if(!actor){res.setHeader('WWW-Authenticate',`Bearer resource_metadata="${origin}/domain/note/${slug}/mcp/.well-known/oauth-protected-resource", scope="notes:read"`);return json(res,401,{error:'invalid_token'});}
   if(req.method!=='POST'){res.setHeader('Allow','POST');return json(res,405,{error:'Method not allowed'});}
   const payload=await body(req, 2*1024*1024);
   const current=noteMcp.auth(req.headers.authorization,slug);if(!current)return json(res,401,{error:'invalid_token'});
   const result=await noteMcp.rpc(current,slug,payload,req.headers['mcp-protocol-version']);
   if(result===null){res.writeHead(202,{'Cache-Control':'no-store'});return res.end();}
   return json(res,200,result);
  }
  if(req.method==='GET'&&path===archiveEntry.slice(0,-1)){res.writeHead(308,{Location:archiveEntry,'Cache-Control':'no-store'});return res.end();}
  if(req.method==='GET'&&(path===archiveEntry||/^\/domain\/note(?:\/[a-z][a-z0-9-]{2,39})?\/?$/.test(path))){
   res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});return res.end(readFileSync(join(here,'public/note.html')));
  }
  if(req.method==='GET'&&path==='/domain/assets/note.js'){
   res.writeHead(200,{'Content-Type':'text/javascript;charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});return res.end(readFileSync(join(here,'public/note.js')));
  }
  // /status is also a valid member topic. Prefer an actual two-part mount, else the admin status endpoint.
  const tools=path.match(/^\/domain\/permissions\/([a-z][a-z0-9-]{2,39}(?:\/[a-z][a-z0-9-]{2,39})?)(\/status)?\/?$/);
  if(tools){
   if(!tools[2]&&tools[1].endsWith('/status')&&!store.bySlug(tools[1])){tools[1]=tools[1].slice(0,-7);tools[2]='/status';}
   return handleTools(req,res,tools);
  }
  if(req.method==='GET'&&path==='/domain/api/health')return json(res,200,{ok:true,service:'aiedue-domain-bird',fileStorage:false});
  if(req.method==='GET'&&['/domain/api/landing','/domain/api/public/sites'].includes(path)){const a=requireActor(req);return json(res,200,{sites:store.sites(a.id).filter(x=>x.published).map(s=>({slug:s.slug,title:s.title,kind:s.kind,...(toolsPath(s)?{permissionTools:toolsPath(s)}:{})})),existing:(a.role==='admin'?ownedCatalog(a.id):[]).filter(x=>x.landing)});}
  if(req.method==='POST'&&path==='/domain/api/login'){
   if(req.headers.origin&&req.headers.origin!==origin)throw error(403,'요청 출처가 올바르지 않습니다.');const b=await body(req,8192);const id=String(b?.id||'').trim().toLowerCase();const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',')[0].trim();const key=ip+':'+id;const now=Date.now();for(const [k,v] of attempts)if(v.expires<now)attempts.delete(k);if(attempts.size>5000)throw error(429,'잠시 뒤 다시 시도해 주세요.');const attempt=attempts.get(key)||{n:0,expires:now+15*60_000};if(attempt.n>=10)throw error(429,'로그인 시도가 많습니다. 15분 뒤 다시 시도해 주세요.');attempt.n++;attempts.set(key,attempt);
   const account=()=>store.db.prepare('SELECT role,enabled,password_hash FROM admins WHERE id=?').get(id);
   const before=account();
   const sensible=typeof b?.password==='string'&&b.password.length<=512&&id.length<=254;
   let valid=sensible&&await store.verify(id,b.password),provision;
   if(!valid&&sensible&&process.env.LEGACY_LOGIN_URL&&id.includes('@')&&(!before||before.enabled&&before.role==='admin')){
    const r=await fetch(process.env.LEGACY_LOGIN_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:id,password:b.password}),signal:AbortSignal.timeout(10000)});
    const legacy=await r.json();
    if(r.ok&&legacy.user?.role==='admin'){
     if(!before)provision=await passwordHash(randomBytes(48).toString('hex'));
     valid=true;
    }
   }
   if(!valid)throw error(401,'계정명 또는 비밀번호를 확인해 주세요.');
   return await serialize(()=>{
    if(provision&&!account())store.addAdminHash(id,provision);
    const current=account();
    if(!current?.enabled||(before?current.password_hash!==before.password_hash:current.role!=='admin'))throw error(401,'다시 로그인해 주세요.');
    attempts.delete(key);const session=store.session(id);
    res.setHeader('Set-Cookie',[`${cookieName}=${session.token}; Path=/domain/api; Max-Age=2592000; HttpOnly; SameSite=Lax${secure?'; Secure':''}`,archiveClear]);return json(res,200,{id,role:current.role,csrf:session.csrf,...(req.headers['x-client']==='termux'?{token:session.token}:{})});
   });
  }
  if(path.startsWith('/domain/api/')){
   const rawClient=String(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
   const client=store.harnessClient(rawClient);
   const a=client?{...client,rawToken:rawClient,managed:true}:requireActor(req);
   const actorLive=()=>a.managed?!!store.harnessClient(a.rawToken):!!store.authenticate(a.rawToken);
   if(a.managed){
    if(req.headers.origin&&req.headers.origin!==origin)throw error(403,'요청 출처가 올바르지 않습니다.');
    if(req.method==='GET'&&path==='/domain/api/session')return json(res,200,{id:a.id,managed:true,device:a.source});
    if(req.method==='GET'&&path==='/domain/api/catalog')return json(res,200,{harness:harness.list(a.id),managed:true,device:a.source});
    if(path==='/domain/api/peers'&&req.method==='GET')return json(res,200,peers.list(a.id,url.searchParams.get('before')));
    if(path==='/domain/api/peers/task'&&req.method==='POST')return json(res,201,await peers.task(a,await body(req,65536),actorLive));
    if(path==='/domain/api/peers/file'&&req.method==='POST')return json(res,201,peers.createFile(a,await body(req,4096),actorLive));
    const peer=path.match(/^\/domain\/api\/peers\/([a-f0-9-]{36})(?:\/(upload|download|receipt|cancel|decline))?$/);
    if(peer){
     const [,id,action]=peer;
     if(!action&&req.method==='GET')return json(res,200,await peers.detail(a,id,actorLive));
     if(action==='receipt'&&req.method==='POST'){
      const payload=await body(req,4096);
      if(!actorLive())throw error(401,'기기 세션이 만료되었습니다.');
      return json(res,200,peers.receipt(a,id,payload));
     }
     if((action==='download'&&req.method==='GET')||(['upload','cancel','decline'].includes(action)&&req.method==='POST')){
      const row=peers.file(a,id,action);
      if(['received','streamed','expired','cancelled','failed'].includes(row.status))throw error(409,'종료된 전송입니다.');
      const offer=bird.get(id,a.id,true);
      if(action==='download')return bird.receive(offer,a,req,res,actorLive);
      if(action==='upload')return await bird.upload(offer,a,req,res);
      bird.cancel(offer,action==='decline'?'declined':'cancelled');return json(res,200,{ok:true});
     }
     throw error(405,'허용되지 않는 요청입니다.');
    }
    if(req.method==='POST'&&path==='/domain/api/logout'){store.db.prepare('DELETE FROM harness_clients WHERE hash=?').run(a.hash);return json(res,200,{ok:true});}
    const match=path.split('/');
    const allowed=(req.method==='POST'&&['check','screen','input','studio'].includes(match[5]))||(req.method==='GET'&&match[5]==='screen-stream');
    if(!allowed||match.length!==6||match[3]!=='harness'||!/^hn-[a-z0-9-]{3,56}$/.test(match[4]))throw error(403,'이 기기 인증은 하네스 원격 탭에서만 사용할 수 있습니다.');
   }
   if(path==='/domain/api/session'&&req.method==='GET')return json(res,200,{id:a.id,role:a.role,csrf:a.csrf});
   if(path==='/domain/api/note/inho-obsidian/open'&&req.method==='POST'){
    if(!secure||a.bearer||a.id!==archiveOwner)throw error(403,'기존 에이두 옵시디언은 소유 계정에서만 열 수 있습니다.');
    const upstream=await fetch(options.archiveGateway||'http://127.0.0.1:3060/_internal/inho-obsidian/activate',{method:'POST',headers:{'X-Note-Owner-Session':a.hash},redirect:'error',signal:AbortSignal.timeout(3000)}).catch(()=>null);
    const cookie=upstream?.headers.get('set-cookie');
    if(upstream?.status!==204||!/^ok_bird_archive=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/open-knowledge; Max-Age=28800$/.test(cookie||''))throw error(503,'기존 에이두 옵시디언 연결을 열지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
    res.setHeader('Set-Cookie',cookie);return json(res,200,{ok:true});
   }
   if(path==='/domain/api/note'){
    if(req.method==='GET'){const connections=notes.devices(a.id);return json(res,200,{connections,connection:connections.length===1?connections[0]:null,...(secure&&!a.bearer&&a.id===archiveOwner?{archive:archiveEntry}:{})});}
    if(req.method==='POST'||req.method==='DELETE'){
     const input=req.method==='POST'?await body(req):null;
     return await serialize(()=>{
      if(!store.authenticate(a.rawToken))throw error(401,'로그인 세션이 만료되었습니다.');
      if(req.method==='POST')return json(res,201,notes.register(a.id,input));
      const slug=url.searchParams.get('slug');if(!slug)throw error(400,'기기를 선택하세요.');
      notes.delete(a.id,slug);return json(res,200,{ok:true});
     });
    }
   }
   const noteControl=path.match(new RegExp(`^/domain/api/note/(${noteSlug})/(keys|approval)$`));
   if(noteControl){
    const [,slug,action]=noteControl;
    if(req.method==='GET')return json(res,200,action==='keys'?{keys:noteMcp.keys(a.id,slug)}:noteMcp.approval(a.id,slug,url.searchParams.get('id')));
    if(req.method==='POST'||req.method==='DELETE'&&action==='keys'){
     if(a.bearer)throw error(403,'브라우저에서 로그인한 후 관리해 주세요.');
     const input=req.method==='POST'?await body(req):null;
     return await serialize(()=>{
      if(!store.authenticate(a.rawToken))throw error(401,'로그인 세션이 만료되었습니다.');
      if(req.method==='DELETE'){noteMcp.revoke(a.id,slug,url.searchParams.get('id'));return json(res,200,{ok:true});}
      if(action==='approval'&&!['approve','deny'].includes(input?.decision))throw error(400,'승인 여부를 선택하세요.');
      return action==='keys'?json(res,201,noteMcp.issue(a.id,slug,input||{})):json(res,200,noteMcp.approval(a.id,slug,input?.id,input?.decision));
     });
    }
   }
   const nm=path.match(/^\/domain\/api\/note\/([a-z][a-z0-9-]{2,39})\/(list|read)$/);
   if(nm&&req.method==='GET'){
    const out=await notes.read(a.id,nm[1],nm[2],url.searchParams.get('path')||'');
    if(!store.authenticate(a.rawToken))throw error(401,'로그인 세션이 만료되었습니다.');
    return json(res,200,out);
   }
   if(path==='/domain/api/logout'&&req.method==='POST'){store.revoke(a.rawToken);for(const o of bird.offers.values())if(o.source===a.hash||o.receiverSession===a.hash)bird.cancel(o,'logged-out');res.setHeader('Set-Cookie',[`${cookieName}=; Path=/domain/api; Max-Age=0; HttpOnly; SameSite=Lax${secure?'; Secure':''}`,archiveClear]);return json(res,200,{ok:true});}
   if(path==='/domain/api/catalog'&&req.method==='GET')return json(res,200,{existing:(a.role==='admin'?ownedCatalog(a.id):[]),sites:store.sites(a.id).map(viewSite),devices:tunnels.list(a.id),harness:deviceDirectory(store,harness,tunnels,a.id),dnsMode:'path'});
   const launcher=path.match(/^\/domain\/api\/harness\/(hn-legacy-[a-f0-9]{32})\/launch$/);
   if(launcher&&req.method==='POST'){
    const result=launch.issue(a,launcher[1]);
    if(!result)throw error(404,'기기를 찾지 못했습니다.');
    if(result.offline)throw error(503,'기기에 연결할 수 없습니다.');
    if(result.busy)throw error(429,'잠시 뒤 다시 시도해 주세요.');
    return json(res,200,result);
   }
   if(path==='/domain/api/harness/redeem-launch'&&req.method==='POST'){
    if(!a.bearer)throw error(403,'기기 인증이 필요합니다.');
    const result=launch.redeem(a,await body(req));
    if(!result)throw error(404,'만료되었거나 연결되지 않은 기기입니다.');
    return json(res,200,result);
   }
   const hm=path.match(/^\/domain\/api\/harness\/(hn-[a-z0-9-]{3,56})\/check$/);
   if(req.method==='POST'&&hm){const d=store.harness(hm[1]);if(!d){const legacy=deviceDirectory(store,harness,tunnels,a.id).find(x=>x.legacy&&x.id===hm[1]);if(!legacy)throw error(404,'기기를 찾지 못했습니다.');if(!legacy.online)throw error(503,'기기에 연결할 수 없습니다.');return json(res,200,{id:legacy.id,online:true,legacy:true});}if(d.owner!==a.id)throw error(404,'기기를 찾지 못했습니다.');const status=await harness.check(d.id);if(!status)throw error(503,'기기에 연결할 수 없습니다.');return json(res,200,status);}
   if(path==='/domain/api/sites'&&req.method==='POST'){const b=await body(req);const result=await mutate(()=>{if(!actorLive())throw error(401,'다시 로그인해 주세요.');if(store.sites(a.id).length>=30)throw error(429,'계정별 사이트는 30개까지 지원합니다.');const s=siteInput(b,a),id=randomUUID(),now=Date.now();store.db.prepare('INSERT INTO sites(id,owner,slug,title,content,kind,device,published,created_at,updated_at,browser_permissions) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,a.id,s.slug,s.title,s.content,s.kind,s.device,s.published,now,now,permissionsInput(b,s));return viewSite(store.site(id,a.id));});return json(res,201,result);}
   const validStudioRequest=b=>{
    if(!b||typeof b!=='object'||Array.isArray(b))return false;
    const is=(...keys)=>Object.keys(b).length===keys.length+1&&keys.every(k=>Object.hasOwn(b,k));
    const session=typeof b.session==='string'&&/^[a-f0-9]{12}$/.test(b.session);
    switch(b.action){
     case 'overview': case 'new': return is();
     case 'history': return is('session','before')&&session&&(b.before===null||(Number.isSafeInteger(b.before)&&b.before>=0));
     case 'prompt': return is('session','text')&&session&&typeof b.text==='string'&&b.text.trim().length>0&&b.text.length<=12000&&!b.text.trimStart().startsWith('/');
     case 'job': return is('job')&&typeof b.job==='string'&&/^[a-f0-9]{32}$/.test(b.job);
     case 'deployment': return is('slug','operation')&&typeof b.slug==='string'&&/^[a-z][a-z0-9-]{2,39}$/.test(b.slug)&&['start','stop','restart'].includes(b.operation);
     default: return false;
    }
   };
   const studio=path.match(/^\/domain\/api\/harness\/(hn-[a-z0-9-]{3,56})\/studio$/);
   if(req.method==='POST'&&studio){
    const id=studio[1],d=store.harness(id);if(!d||d.owner!==a.id)throw error(404,'기기를 찾지 못했습니다.');
    if(!a.bearer&&!a.managed)throw error(403,'하네스 Studio에서 기기를 열어 주세요.');
    const args=await body(req,65536);
    if(!validStudioRequest(args))throw error(400,'지원하지 않는 원격 나래 요청입니다.');
    if(!actorLive())throw error(401,'연결이 만료되었습니다.');
    const response=await harness.studio(id,args.action,args);
    if(!actorLive())throw error(401,'연결이 만료되었습니다.');
    if(!response)throw error(503,'기기의 원격 나래 연결을 확인해 주세요. 작업 전송이 시간 초과되었다면 기록부터 확인해 주세요.');
    return json(res,response.status,args.action==='overview'&&response.status===200?{...response.result,account:a.id}:response.result);
   }
   const liveScreen=path.match(/^\/domain\/api\/harness\/(hn-[a-z0-9-]{3,56})\/screen-stream$/);
   if(req.method==='GET'&&liveScreen){
    const id=liveScreen[1],d=store.harness(id);if(!d||d.owner!==a.id)throw error(404,'기기를 찾지 못했습니다.');
    if(!a.bearer&&!a.managed)throw error(403,'하네스 Studio에서 화면을 열어 주세요.');
    if(!store.controlAllowed(id))throw error(403,'이 기기의 화면 제어는 활성화되지 않았습니다.');
    const result=harness.openScreen(id,a.hash,actorLive,res);
    if(result==='busy')throw error(409,'다른 창에서 이 기기의 화면을 보고 있습니다.');
    if(result!=='ok')throw error(503,'기기의 실시간 화면 연결을 확인해 주세요.');
    return;
   }
   const desktop=path.match(/^\/domain\/api\/harness\/(hn-[a-z0-9-]{3,56})\/(screen|input)$/);
   if(req.method==='POST'&&desktop){
    const [,id,op]=desktop,d=store.harness(id);if(!d||d.owner!==a.id)throw error(404,'기기를 찾지 못했습니다.');
    if(!store.controlAllowed(id))throw error(403,'이 기기의 화면 제어는 활성화되지 않았습니다.');
    let result;
    if(op==='screen')result=await harness.screen(id,a.hash);
    else {const b=await body(req),action=cleanInput(b);if(!action)throw error(400,'지원하지 않는 입력입니다.');if(!actorLive())throw error(401,'나래 세션이 만료되었습니다.');result=await harness.input(id,a.hash,b.view,action);}
    if(!actorLive())throw error(401,'나래 세션이 만료되었습니다.');
    if(result?.stale)throw error(409,'화면을 다시 불러온 후 입력해 주세요.');
    if(result?.busy)throw error(429,'이전 화면 또는 입력을 아직 처리하고 있습니다.');
    if(!result)throw error(503,'Windows 화면 연결을 확인해 주세요.');
    return json(res,200,result);
   }
   const sm=path.match(/^\/domain\/api\/sites\/([-a-f0-9]+)$/);
   if(sm&&['PUT','DELETE'].includes(req.method)){const b=await body(req);const result=await mutate(()=>{if(!actorLive())throw error(401,'다시 로그인해 주세요.');const old=store.site(sm[1],a.id);if(!old)throw error(404,'사이트를 찾지 못했습니다.');if(b.revision!==old.revision)throw error(409,'다른 기기에서 변경되었습니다. 목록을 새로고침해 주세요.');if(req.method==='DELETE'){store.db.prepare('DELETE FROM sites WHERE id=? AND owner=?').run(old.id,a.id);return {ok:true};}const s=siteInput(b,a,old);store.db.prepare('UPDATE sites SET slug=?,title=?,content=?,kind=?,device=?,published=?,browser_permissions=?,revision=revision+1,updated_at=? WHERE id=? AND owner=?').run(s.slug,s.title,s.content,s.kind,s.device,s.published,permissionsInput(b,s,old),Date.now(),old.id,a.id);return viewSite(store.site(old.id,a.id));});return json(res,200,result);}
   if(path==='/domain/api/bird'&&req.method==='GET')return json(res,200,{offers:bird.list(a.id)});
   if(path==='/domain/api/bird'&&req.method==='POST')return json(res,201,bird.create(a,await body(req)));
   const bm=path.match(/^\/domain\/api\/bird\/([-a-f0-9]+)(?:\/(download|upload))?$/);
   if(bm){const o=bird.get(bm[1],a.id);if(!bm[2]&&req.method==='GET')return json(res,200,bird.view(o));if(!bm[2]&&req.method==='DELETE'){bird.cancel(o);return json(res,200,{ok:true});}if(bm[2]==='download'&&req.method==='GET')return bird.receive(o,a,req,res);if(bm[2]==='upload'&&req.method==='POST')return await bird.upload(o,a,req,res);}
   throw error(404,'요청한 기능이 없습니다.');
  }
  if(req.method==='GET'&&['/domain','/domain/','/domain/landing','/bird','/bird/'].includes(path)){res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-cache','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",'X-Content-Type-Options':'nosniff'});return res.end(readFileSync(join(here,'public/index.html')));}
  if(req.method==='GET'&&path==='/domain/bird.py'){res.writeHead(200,{'Content-Type':'text/x-python;charset=utf-8','Content-Disposition':'attachment; filename="bird.py"','Cache-Control':'no-cache'});return res.end(readFileSync(join(here,'bird.py')));}
  const assets={'/domain/assets/account.js':['account.js','text/javascript;charset=utf-8'],'/domain/assets/account.css':['account.css','text/css;charset=utf-8'],'/domain/assets/app.js':['app.js','text/javascript;charset=utf-8'],'/domain/assets/style.css':['style.css','text/css;charset=utf-8'],'/domain/assets/landing.js':['landing.js','text/javascript;charset=utf-8'],'/domain/assets/permission-tools.js':['permission-tools.js','text/javascript;charset=utf-8']};
  if(req.method==='GET'&&assets[path]){const [file,type]=assets[path];res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});return res.end(readFileSync(join(here,'public',file)));}
  const [,root,topic]=path.split('/');
  const site=(topic&&store.bySlug(root+'/'+topic))||store.bySlug(root),slug=site?.slug;
  if(site)res.setHeader('Permissions-Policy',policy());
  if(site){if(site.kind==='proxy'){if(secure&&storedPermissions(site).length)res.setHeader('Link',`<${toolPath(site.slug)}>; rel="related"`);if(path==='/'+site.slug&&['GET','HEAD'].includes(req.method)){res.writeHead(308,{Location:'/'+site.slug+'/'+url.search});return res.end();}if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Authorization,Range,X-Harness-Remote-Token,X-Harness-Account-Session'});return res.end();}return await tunnels.proxy(site,req,res,(path.slice(slug.length+1)||'/')+url.search);}if(!['GET','HEAD'].includes(req.method))throw error(405,'허용되지 않는 요청입니다.');res.writeHead(200,{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'self'",'X-Content-Type-Options':'nosniff'});return res.end(req.method==='HEAD'?'':`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(site.title)}</title><link rel="stylesheet" href="/domain/assets/style.css"><main class="site"><a href="/domain">에이두</a><h1>${esc(site.title)}</h1><p class="site-content">${esc(site.content)}</p></main></html>`);}
  throw error(404,'페이지를 찾지 못했습니다.');
 }catch(e){if(res.headersSent){res.destroy();return;}if(!e.status)console.error('domain-bird request failed:',e.code||e.name);return json(res,e.status||500,{error:e.status?e.message:'처리하지 못했습니다. 오류 코드: EDGE_INTERNAL'});}}
 const server=http.createServer(handle);server.requestTimeout=0;server.headersTimeout=60_000;
 harness=new HarnessLinks(store);peers=new HarnessPeers(store,harness,bird);
 tunnels=new Tunnels(server,authenticate,origin,(req,socket,head)=>req.url==='/domain/api/note/connect'?notes.upgrade(req,socket,head):harness.upgrade(req,socket,head),(site,token)=>launch.authorized(site,token));launch=new HarnessLaunch(store,tunnels);writeRoutes();
 return {server,store,bird,tunnels,writeRoutes,async listen(port=Number(process.env.PORT||3099),host=process.env.HOST||'127.0.0.1'){await new Promise((resolve,reject)=>server.listen(port,host,resolve).once('error',reject));return server.address();},async close(){registry.close();notes.close();harness.close();tunnels.close();bird.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const app=await createApp();await app.listen();console.log('Aiedue Domain/Bird ready');let stopping=false;for(const sig of ['SIGINT','SIGTERM'])process.on(sig,async()=>{if(stopping)return;stopping=true;await app.close();process.exit(0);});}
