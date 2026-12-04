import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';

test('private Studio actions are scoped to a registered target, account and connector capability', {timeout:9000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'narae-studio-'));const app=await createApp({data:root});
 const {port}=await app.listen(0);const rootURL=`http://127.0.0.1:${port}/domain/api/`;
 let ws;
 try{
  for(const id of ['owner','stranger'])await app.store.addAdmin(id,'fixture-password');
  const key=app.store.enrollHarness('owner','hn-target','헤드리스',8091);
  app.store.enrollHarness('owner','hn-source','소스',8091);
  app.store.enrollHarness('owner','hn-offline','오프라인',8091);
  const owner=app.store.issueHarnessClient('owner','hn-source'), stranger=app.store.session('stranger').token;
  const call=(token,payload,target='hn-target')=>fetch(`${rootURL}harness/${target}/studio`,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(payload)});
  const overview={action:'overview'};
  assert.equal((await call(owner,overview)).status,503);
  for(const [credential,status] of [[stranger,404],[key,401],[null,401]])assert.equal((await call(credential,overview)).status,status);
  ws=new WebSocket(rootURL.replace(/^http/,'ws')+'harness/connect',{headers:{Authorization:`Bearer ${key}`,'X-Harness-Protocol':'3'}});
  const [message]=await once(ws,'message');assert.equal(JSON.parse(message).studio,true);
  const requests=[];
  ws.on('message',raw=>{
   const m=JSON.parse(raw);requests.push(m);
   ws.send(JSON.stringify({t:'studio-result',nonce:m.nonce,status:200,result:{action:m.action,session:m.args.session,device:'hn-target'}}));
  });
  ws.send(JSON.stringify({t:'studio-ready'}));
  for(let attempt=0;attempt<30;attempt++){
   const catalog=await (await fetch(rootURL+'catalog',{headers:{Authorization:`Bearer ${owner}`}})).json();
   if(catalog.harness.find(x=>x.id==='hn-target')?.studio)break;
   await new Promise(r=>setTimeout(r,20));
  }
  assert.equal((await call(owner,overview,'hn-offline')).status,503);
  const session='b'.repeat(12);
  for(const bad of [{action:'shell',text:'fixture'},{action:'prompt',session,text:'/login'},{action:'prompt',session,text:'안녕',attachments:['fixture']},{action:'history',session:'../a',before:null}])assert.equal((await call(owner,bad)).status,400);
  assert.equal(requests.length,0);
  assert.deepEqual(await (await call(owner,{action:'prompt',session,text:'안녕'})).json(),{action:'prompt',session,device:'hn-target'});
  assert.equal(requests.length,1);
  app.store.db.prepare('DELETE FROM harness_devices WHERE id=?').run('hn-target');
  assert.equal((await call(owner,overview)).status,404);
 }finally{ws?.terminate();await app.close();await rm(root,{force:true,recursive:true});}
});
