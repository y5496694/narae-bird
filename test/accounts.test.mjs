import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WebSocket} from 'ws';
import {once} from 'node:events';
import {createApp} from '../server.mjs';

const origin='http://narae.test';
async function fixture(t){
 const data=mkdtempSync(join(tmpdir(),'narae-'));
 const app=await createApp({data,origin,sync:async()=>{}});
 const url='http://127.0.0.1:'+(await app.listen(0)).port;
 t.after(async()=>{await app.close();rmSync(data,{recursive:true,force:true});});
 const pw=randomUUID();await app.store.addAdmin('chief@example.org',pw);
 async function api(path,b,user,code=200,method=b?'POST':'GET',extra={}){
  if(path==='accounts/apply')b={consent:true,...b};
  const r=await fetch(url+'/domain/api/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...(user?{Cookie:user.cookie,'X-CSRF-Token':user.csrf}:{}),...extra},body:b?JSON.stringify(b):undefined});
  const doc=await r.json();assert.equal(r.status,code,path+': '+(doc.error||r.status));
  if(path==='login'&&r.ok)doc.cookie=r.headers.get('set-cookie').split(';')[0];return doc;
 }
 const admin=await api('login',{id:'chief@example.org',password:pw});
 const input={id:'boram',name:'김보람',email:'boram@example.org',password:randomUUID()};
 return {app,url,api,admin,input};
}
test('application, admin review, live role checks, optimistic edits and revocation',async t=>{
 const {app,api,admin,input}=await fixture(t);
 assert.equal(admin.role,'admin');const apply='accounts/apply',path='accounts';
 await api(apply,{...input,role:'admin'},null,400);
 await api(apply,{...input,consent:false},null,400);
 await api(apply,input,null,403,'POST',{Origin:'https://wrong.test'});
 await api(apply,input,null,201);await api(apply,input,null,409);
 await api('login',input,null,401);await api(path,null,null,401);
 const list=await api(path,null,admin);assert.equal(list.requests.length,1);assert.equal(list.members.length,0);
 assert(!JSON.stringify(list).includes('password'));assert(!JSON.stringify(list).includes(input.password));
 const request=list.requests[0].request;const decision={action:'approve',request};
 await api(path,decision,admin,403,'POST',{'X-CSRF-Token':'bad'});
 await api(path,decision,admin);await api(path,decision,admin,409);
 const member=await api('login',input);assert.equal(member.role,'member');assert.equal((await api('session',null,member)).role,'member');
 await api(path,null,member,403);await api(path,{action:'create',...input},member,403);
 await api(path,{action:'disable',id:admin.id,version:1},admin,404);
 let row=(await api(path,null,admin)).members[0];assert.equal(row.id,input.id);
 await api(path,{action:'edit',id:input.id,version:row.version,name:'새 이름',email:'new@example.org'},admin);
 const change={action:'disable',id:input.id,version:row.version};await api(path,change,admin,409);
 await api(path,{...change,version:2},admin);await api('session',null,member,401);await api('login',input,null,401);
 await api(path,{action:'enable',id:input.id,version:3},admin);await api('session',null,member,401);
 const current=await api('login',input);const password=randomUUID();
 await api(path,{action:'reset',id:input.id,version:4,password},admin);await api('login',input,null,401);await api('session',null,current,401);
 await api('login',{id:input.id,password});assert.equal(app.store.db.prepare('SELECT role FROM admins WHERE id=?').get(admin.id).role,'admin');
});
test('rejection purges pending data; direct creation; collision and stale request protections',async t=>{
 const {api,admin,input}=await fixture(t);
 await api('accounts/apply',input,null,201);const request=(await api('accounts',null,admin)).requests[0].request;
 await api('accounts',{action:'reject',request},admin);await api('login',input,null,401);
 await api('accounts/apply',input,null,201);await api('accounts',{action:'approve',request},admin,409);
 const direct={...input,id:'second',email:'second@example.org',action:'create'};
 await api('accounts',{...direct,id:'domain'},admin,400);await api('accounts',{...direct,id:'chief'},admin,409);
 await api('accounts',{...direct,role:'admin'},admin,400);await api('accounts',direct,admin,201);
 await api('accounts',{...direct,id:'third'},admin,409);assert.equal((await api('login',direct)).role,'member');
});
test('admin single path, two disjoint member namespaces, rename, private routes, tunnel prefix and suspension',async t=>{
 const {url,api,admin,input}=await fixture(t);
 const site={kind:'landing',title:'hello',content:'example',slug:'study'};
 await api('sites',site,admin,201);
 await api('accounts',{...input,id:'study',action:'create'},admin,409);
 await api('accounts',{...input,action:'create'},admin,201);
 const member=await api('login',input);
 await api('sites',{...site,slug:member.id},admin,409);
 const second={...input,id:'second',email:'second@example.org'};
 await api('accounts',{...second,action:'create'},admin,201);const other=await api('login',second);
 const own=await api('sites',{...site,title:'member'},member,201);assert.equal(own.slug,'boram/study');
 const alt=await api('sites',site,other,201);assert.equal(alt.slug,'second/study');
 for(const slug of ['second/study','../study','boram/other/abc','boram%2fstudy','/other\\abc'])await api('sites',{...site,slug},member,400);
 await api('sites/'+own.id,own,other,404,'PUT');await api('sites/'+own.id,own,member,200,'PUT');
 const get=p=>fetch(url+p,{redirect:'manual'});
 assert.match(await (await get('/study')).text(),/hello/);assert.match(await (await get('/boram/study')).text(),/member/);assert.equal((await get('/boram')).status,404);
 const saved=await api('sites/'+own.id,{...own,revision:2,slug:'renamed',published:false},member,200,'PUT');assert.equal(saved.slug,'boram/renamed');
 for(const p of ['/boram/study','/boram/renamed','/renamed'])assert.equal((await get(p)).status,404);
 const ws=new WebSocket(url.replace('http','ws')+'/domain/api/connect',{headers:{Cookie:member.cookie}});t.after(()=>ws.terminate());await once(ws,'open');
 ws.send(JSON.stringify({t:'hello',id:'device',port:2026}));await once(ws,'message');
 const proxy=await api('sites',{...site,slug:'relay',kind:'proxy',device:'device'},member,201);
 assert.equal((await get('/boram/relay?x=1')).headers.get('location'),'/boram/relay/?x=1');
 const r=get('/boram/relay/part?a=1');const msg=JSON.parse((await once(ws,'message'))[0]);assert.equal(msg.path,'/part?a=1');
 ws.send(JSON.stringify({t:'headers',id:msg.id,status:302,headers:{location:'/next'}}));ws.send(JSON.stringify({t:'end',id:msg.id}));assert.equal((await r).headers.get('location'),'/boram/relay/next');
 await api('accounts',{action:'disable',id:input.id,version:1},admin);assert.equal((await get('/'+proxy.slug+'/')).status,404);
 assert.equal((await get('/second/study')).status,200);
});
