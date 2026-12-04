import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';

async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'narae-peers-'));let app=await createApp({data:root});
 let {port}=await app.listen(0), sockets=[];
 const base=()=>`http://127.0.0.1:${port}/domain/api/`;
 t.after(async()=>{for(const ws of sockets)ws.terminate();await app.close();await rm(root,{recursive:true,force:true});});
 for(const owner of ['owner','other'])await app.store.addAdmin(owner,'fixture-password');
 const keys={},tokens={};
 for(const [id,owner] of [['sender','owner'],['target','owner'],['third','owner'],['foreign','other']]){
  keys[id]=app.store.enrollHarness(owner,'hn-'+id,id,8091);
  tokens[id]=app.store.issueHarnessClient(owner,'hn-'+id);
 }
 tokens.legacy=app.store.session('owner').token;
 const request=(id,path,method='GET',data)=>{
  const raw=Buffer.isBuffer(data);
  return fetch(base()+path,{method,headers:{...(id?{Authorization:'Bearer '+tokens[id]}:{}),...(data===undefined?{}:{'Content-Type':raw?'application/octet-stream':'application/json'})},body:data===undefined||raw?data:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
 };
 const get=async(id,path)=>(await request(id,path)).json();
 async function until(fn){for(let i=0;i<70;i++){if(await fn())return;await sleep(20);}throw Error('state not observed');}
 const connect=async(handler)=>{
  const ws=new WebSocket(base().replace(/^http/,'ws')+'harness/connect',{headers:{Authorization:`Bearer ${keys.target}`,'X-Harness-Protocol':'3'}});sockets.push(ws);
  await once(ws,'message');
  ws.on('message',async raw=>{
   const m=JSON.parse(raw);const [status,result]=await handler(m);
   if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({t:'studio-result',nonce:m.nonce,status,result}));
  });
  ws.send(JSON.stringify({t:'studio-ready'}));
  await until(async()=>(await get('sender','catalog')).harness.find(x=>x.id==='hn-target')?.studio);
 };
 const restart=async()=>{for(const ws of sockets)ws.terminate();sockets=[];await app.close();app=await createApp({data:root});({port}=await app.listen(0));};
 return {request,get,until,connect,restart};
}

test('peer task starts once on the named owned Studio; finished response persists across restart',async t=>{
 const {request,get,connect,restart}=await setup(t);
 const payload={target:'hn-target',text:'테스트 결과만 답하세요.'};
 assert.equal((await request('sender','peers/task','POST',payload)).status,503);
 assert.equal((await request('foreign','peers/task','POST',payload)).status,404);
 assert.equal((await request('legacy','peers/task','POST',payload)).status,404);
 const actions=[],session='d'.repeat(12),job='a'.repeat(32);
 await connect(m=>{actions.push(m);return [200,m.action==='new'?{session}:m.action==='prompt'?{job}:{status:'SUCCESS',finished:true,text:'검증 응답',session}];});
 const submitted=await request('sender','peers/task','POST',payload);assert.equal(submitted.status,201);
 const row=await submitted.json();assert.equal(row.status,'running');assert.equal(row.sender,'hn-sender');assert.equal(row.recipient,'hn-target');
 assert.equal((await request('foreign',`peers/${row.id}`)).status,404);
 assert.equal((await request('foreign',`peers?before=${row.id}`)).status,404);
 const result=await get('target',`peers/${row.id}`);assert.equal(result.status,'completed');assert.equal(result.reply,'검증 응답');
 assert.deepEqual(actions.map(x=>x.action),['new','prompt','job']);assert.equal(actions[1].args.session,session);assert.ok(actions[1].args.text.endsWith(payload.text));
 await restart();assert.equal((await get('sender','peers')).entries[0].reply,'검증 응답');
});

test('revoking a sending session before target creates the chat prevents submitting the prompt', async t=>{
 const {request,get,until,connect}=await setup(t);
 let release;const gate=new Promise(r=>{release=r}), actions=[];
 await connect(async m=>{actions.push(m.action);await gate;return [200,{session:'a'.repeat(12)}];});
 const sending=request('sender','peers/task','POST',{target:'hn-target',text:'fixture'});
 await until(()=>actions.length===1);
 try{assert.equal((await request('sender','logout','POST')).status,200);}finally{release();}
 assert.equal((await sending).status,401);assert.deepEqual(actions,['new']);assert.equal((await get('target','peers')).entries[0].status,'failed');
});

test('Bird offer is restricted to two devices, bytes/hash are real and only recipient confirms',async t=>{
 const {request,get,until,restart}=await setup(t);
 const bytes=Buffer.from('나래버드 파일\n'.repeat(7000)), sha256=createHash('sha256').update(bytes).digest('hex');
 assert.equal((await request('sender','peers/file','POST',{target:'hn-foreign',name:'격리.txt',size:9})).status,404);
 const offer=await (await request('sender','peers/file','POST',{target:'hn-target',name:'확인.txt',size:bytes.length})).json();
 const path=`peers/${offer.id}`;
 assert.equal(offer.status,'waiting');assert.deepEqual((await get('legacy','bird')).offers,[]);
 assert.equal((await request('legacy',`bird/${offer.id}/download`)).status,404);
 for(const id of ['sender','third','foreign'])assert.equal((await request(id,path+'/download')).status,404);
 const download=request('target',path+'/download');
 await until(async()=>(await get('sender',path)).status==='ready');
 assert.equal((await request('third',path+'/upload','POST',bytes)).status,404);
 const uploaded=await request('sender',path+'/upload','POST',bytes);assert.equal(uploaded.status,200);assert.equal((await uploaded.json()).sha256,sha256);
 assert.deepEqual(Buffer.from(await (await download).arrayBuffer()),bytes);
 assert.equal((await get('target',path)).status,'streamed');
 await restart();
 const receipt={size:bytes.length,sha256};
 assert.equal((await request('third',path+'/receipt','POST',receipt)).status,404);
 assert.equal((await request('target',path+'/receipt','POST',{...receipt,sha256:'a'.repeat(64)})).status,409);
 for(let i=0;i<2;i++)assert.equal((await (await request('target',path+'/receipt','POST',receipt)).json()).status,'received');
 assert.equal((await get('sender',path)).sha256,sha256);
 assert.equal((await request('target',path+'/download')).status,409);
 const cancelled=await (await request('sender','peers/file','POST',{target:'hn-target',name:'아직.txt',size:6})).json();
 assert.equal((await request('third',`peers/${cancelled.id}/cancel`,'POST')).status,404);
 assert.equal((await request('target',`peers/${cancelled.id}/decline`,'POST')).status,200);
 assert.equal((await get('sender',`peers/${cancelled.id}`)).status,'cancelled');
 const waiting=await (await request('sender','peers/file','POST',{target:'hn-target',name:'미수신.txt',size:12})).json();
 await restart();assert.equal((await get('sender',`peers/${waiting.id}`)).status,'cancelled');
});
