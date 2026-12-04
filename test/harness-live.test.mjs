import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';

test('one account-scoped persistent screen stream and independent authenticated input', {timeout:12000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'bird-live-'));
 const app=await createApp({data:root});const {port}=await app.listen(0);
 const b=`http://127.0.0.1:${port}/domain/api/`;
 let ws, timer, abort=new AbortController();
 try{
  for(const id of ['owner','other'])await app.store.addAdmin(id,'fixture-password');
  const device=app.store.enrollHarness('owner','hn-desk','Display fixture',8091);
  app.store.enrollHarness('owner','hn-client','Client',8091);
  const owner=app.store.issueHarnessClient('owner','hn-client');
  const other=app.store.session('other').token;
  const get=(p,token=owner,signal)=>fetch(b+p,{headers:{Authorization:'Bearer '+token},signal});
  const post=(p,data,token=owner)=>fetch(b+p,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(data)});
  const path='harness/hn-desk/';
  app.store.db.prepare('INSERT INTO harness_controls VALUES(?)').run('hn-desk');
  assert.equal((await get(path+'screen-stream',other)).status,404);
  assert.equal((await fetch(b+path+'screen-stream')).status,401);
  assert.equal((await get(path+'screen-stream',device)).status,401);
  ws=new WebSocket(b.replace(/^http/,'ws')+'harness/connect',{headers:{Authorization:'Bearer '+device,'X-Harness-Protocol':'2'}});
  const [hello]=await once(ws,'message');assert(JSON.parse(hello).liveScreen);
  ws.send(JSON.stringify({t:'desktop-ready'}));ws.send(JSON.stringify({t:'desktop-stream-ready'}));
  const seen=[];
  const jpeg=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(23),Buffer.from([255,217])]).toString('base64');
  ws.on('message',raw=>{
   const m=JSON.parse(raw);seen.push(m);
   if(m.t==='live-start'){
    let seq=0;
    timer=setInterval(()=>ws.send(JSON.stringify({t:'live-frame',lease:m.lease,jpeg,width:320+(seq++%2),height:240})),30);
   }else if(m.t==='input')ws.send(JSON.stringify({t:'input-result',nonce:m.nonce,ok:true}));
   else if(m.t==='live-stop')clearInterval(timer);
  });
  for(let i=0;i<30;i++){
   const catalog=await (await get('catalog')).json();if(catalog.harness.find(d=>d.id==='hn-desk')?.live_screen)break;
   await new Promise(r=>setTimeout(r,20));
  }
  const res=await get(path+'screen-stream',owner,abort.signal);assert.equal(res.status,200);
  assert.equal(res.headers.get('content-type'),'application/x-ndjson');
  assert.equal((await get(path+'screen-stream')).status,409);
  const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();let pending='';
  const next=async()=>{while(!pending.includes('\n')){const {value,done}=await reader.read();assert(!done);pending+=value;}const i=pending.indexOf('\n'),row=pending.slice(0,i);pending=pending.slice(i+1);return JSON.parse(row);};
  const first=await next(),second=await next();assert.equal(first.view,second.view);assert.notEqual(first.width,second.width);
  const action={view:first.view,kind:'pointer',x:20,y:50,button:'left'};
  assert.equal((await post(path+'input',action,app.store.session('owner').token)).status,409);
  assert.equal((await post(path+'input',action)).status,200);
  assert.equal(seen.filter(m=>m.t==='live-start').length,1);assert.equal(seen.filter(m=>m.t==='screen').length,0);
  assert.equal((await post('logout',{})).status,200);
  for(let i=0;i<45&&!seen.some(m=>m.t==='live-stop');i++)await new Promise(r=>setTimeout(r,20));
  assert(seen.some(m=>m.t==='live-stop'));assert.equal((await post(path+'input',action)).status,401);
 }finally{clearInterval(timer);abort.abort();ws?.terminate();await app.close();await rm(root,{recursive:true,force:true});}
});
