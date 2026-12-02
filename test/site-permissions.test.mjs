import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';
const id='11111111-1111-4111-8111-111111111111',shell='https://view.sites.test',content='https://app.sites.test';
const management='https://manage.example.test';
const permissions={ [id]:{owner:'alpha',device:'fixture-device',shell,content} };
const site={slug:'narae-articulation',title:'나래 조음 사이트',content:'fixture',kind:'proxy',device:'fixture-device',published:true};
const path='/'+site.slug+'/';
const request=(port,host,path,headers={})=>new Promise((resolve,reject)=>{
 http.get({host:'127.0.0.1',port,path,headers:{Host:host,...headers}},r=>{let body='';r.setEncoding('utf8');r.on('data',x=>body+=x);r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,body}));}).on('error',reject);
});
test('migration, owner-only persistence, ingress separation and explicit feature policy',async t=>{
 const data=mkdtempSync(join(tmpdir(),'narae-permission-'));

 // Build a pre-feature database with existing rows (no permission column).
 const db=new DatabaseSync(join(data,'admin.sqlite'));
 db.exec(`CREATE TABLE admins(id TEXT PRIMARY KEY,password_hash TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL);
 INSERT INTO admins VALUES('alpha','not-a-login',1,1),('bravo','not-a-login',1,1);
 CREATE TABLE sites(id TEXT PRIMARY KEY,owner TEXT NOT NULL,slug TEXT UNIQUE NOT NULL,title TEXT NOT NULL,content TEXT NOT NULL,kind TEXT NOT NULL,device TEXT NOT NULL,published INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
 INSERT INTO sites VALUES('${id}','alpha','${site.slug}','${site.title}','fixture','proxy','${site.device}',1,1,1,1),('22222222-2222-4222-8222-222222222222','alpha','other-site','Other','fixture','proxy','${site.device}',1,1,1,1);`);
 db.close();
 let pause,entered;
 const app=await createApp({data,origin:management,permissionOrigins:permissions,sync:()=>pause?(entered(),pause):undefined});
 const manager=(await app.listen(0)).port,edge=(await app.listenIsolated(0)).port;
 const alpha=app.store.session('alpha'),bravo=app.store.session('bravo');
 let ready;
 const registered=new Promise(resolve=>{ready=resolve;});
 const peer=new WebSocket(`ws://127.0.0.1:${manager}/domain/api/connect`,{headers:{Authorization:'Bearer '+alpha.token}});
 peer.once('open',()=>peer.send(JSON.stringify({t:'hello',id:site.device,port:8080})));
 peer.on('message',raw=>{const m=JSON.parse(raw);if(m.t==='registered')ready();if(m.t==='request'){
  assert.equal(m.headers.cookie,undefined);assert.equal(m.headers.authorization,undefined);
  peer.send(JSON.stringify({t:'headers',id:m.id,status:200,headers:{'content-type':'text/html','cache-control':'public, max-age=3600','permissions-policy':'camera=(*)','set-cookie':'bad=1'}}));
  peer.send(JSON.stringify({t:'chunk',id:m.id,data:Buffer.from('fixture '+m.path).toString('base64')}));
  peer.send(JSON.stringify({t:'end',id:m.id}));
 }});
 // All resources close before Windows removes the DB files.
 t.after(async()=>{peer.terminate();await app.close();rmSync(data,{recursive:true,force:true});});
 await registered;
 const base=`http://127.0.0.1:${manager}/domain/api/`;
 const update=(actor,body,overrides={},siteId=id)=>fetch(base+'sites/'+siteId,{method:'PUT',headers:{Authorization:'Bearer '+actor.token,'Content-Type':'application/json',...overrides},body:JSON.stringify({...site,revision:1,...body})});
 const get=(server,role,p=path,h)=>request(server,new URL(role).host,p,h);
 const iframe={'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'iframe'};
 assert.equal((await get(manager,shell,'/domain')).status,421);
 assert.equal((await get(manager,content,'/domain/api/session')).status,421);
 assert.match((await get(manager,management)).headers['content-security-policy'],/sandbox/);
 assert.doesNotMatch((await get(manager,management)).headers['content-security-policy'],/allow-same-origin/);
 assert.equal((await get(edge,shell)).status,404);
 const catalog=await (await fetch(base+'catalog',{headers:{Authorization:'Bearer '+alpha.token}})).json();
 assert.deepEqual(catalog.sites.find(s=>s.id===id).browserPermissions,[]);
 assert.equal(catalog.sites.find(s=>s.id===id).permissionOrigin,shell);
 assert.equal((await update(bravo,{browserPermissions:['microphone']})).status,404);
 assert.equal((await update(alpha,{browserPermissions:['microphone']},{Origin:content})).status,403);
 for(const value of [null,'microphone',['*'],['microphone','microphone'],['notifications']])assert.equal((await update(alpha,{browserPermissions:value})).status,400);
 assert.equal((await update(alpha,{slug:'other-site',browserPermissions:['microphone']},{},'22222222-2222-4222-8222-222222222222')).status,400);
 let resume;const started=new Promise(resolve=>{entered=resolve;});pause=new Promise(resolve=>{resume=resolve;});
 const saving=update(alpha,{browserPermissions:['microphone']});await started;
 try{assert.equal((await get(edge,shell)).status,404);}finally{resume();pause=null;}
 const saved=await saving;assert.equal(saved.status,200);assert.deepEqual((await saved.json()).browserPermissions,['microphone']);
 assert.equal((await update(alpha,{browserPermissions:[]})).status,409);
 const redirect=await get(manager,management,path+'?mode=record');assert.equal(redirect.status,307);assert.equal(redirect.headers.location,shell+path+'?mode=record');
 const wrapper=await get(edge,shell);assert.equal(wrapper.status,200);assert.match(wrapper.body,/allow="microphone https:\/\/app\.sites\.test"/);assert.match(wrapper.headers['permissions-policy'],/camera=\(\)/);
 const doc=await get(edge,content,path,iframe);assert.equal(doc.status,200);assert.match(doc.headers['permissions-policy'],/^microphone=\(self\), camera=\(\), geolocation=\(\)/);assert.match(doc.headers['content-security-policy'],/frame-ancestors https:\/\/view\.sites\.test https:\/\/app\.sites\.test/);
 assert.equal(doc.headers['cache-control'],'no-store');assert.equal(doc.headers['set-cookie'],undefined);
 assert.equal((await get(edge,content,path,{'Sec-Fetch-Mode':'navigate','Sec-Fetch-Dest':'document'})).status,404);
 assert.equal((await get(edge,content,path,{'Sec-Fetch-Site':'same-origin','Service-Worker':'script'})).status,404);
 for(const p of ['/domain','/domain/api/session','/domain/api/harness/hn-fixture/screen','/bird','/other-site/'])for(const origin of [shell,content])assert.equal((await get(edge,origin,p,iframe)).status,404);
 assert.equal((await get(edge,'https://unknown.sites.test')).status,404);
 assert.doesNotMatch((await get(manager,management,'/other-site/')).headers['content-security-policy'],/allow-same-origin/);
 const check=new DatabaseSync(join(data,'admin.sqlite'),{readOnly:true});assert.equal(check.prepare('SELECT browser_permissions FROM sites WHERE id=?').get(id).browser_permissions,'["microphone"]');check.close();
 const multiple=await update(alpha,{revision:2,browserPermissions:['camera','geolocation','display-capture']});assert.equal(multiple.status,200);assert.deepEqual((await multiple.json()).browserPermissions,['camera','geolocation','display-capture']);
 assert.match((await get(edge,content,path,iframe)).headers['permissions-policy'],/^microphone=\(\), camera=\(self\), geolocation=\(self\), display-capture=\(self\)/);
 assert.equal((await update(alpha,{revision:3,published:false})).status,200);assert.equal((await get(edge,shell)).status,404);
 assert.equal((await update(alpha,{revision:4,browserPermissions:[]})).status,200);assert.equal((await get(edge,content,path,iframe)).status,404);assert.equal((await get(manager,management)).status,200);
});
test('invalid or shared origin configuration fails closed',async()=>{
 for(const patch of [{shell:'http://view.sites.test'},{shell:'https://manage.example.test'},{shell:'https://x.manage.example.test'},{shell:'https://example.test'},{shell:content},{shell:'https://view.sites.test/path'}])await assert.rejects(createApp({origin:'https://manage.example.test',permissionOrigins:{[id]:{...permissions[id],...patch}}}),/Invalid SITE_PERMISSION_ORIGINS/);
});
