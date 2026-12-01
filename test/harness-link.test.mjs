import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';

test('harness credentials are device-only; owner-only catalog, CSRF, live checks and revocation',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'harness-link-'));
 const origin='http://qa.local',app=await createApp({data:dir,origin});
 t.after(async()=>{await app.close();rmSync(dir,{force:true,recursive:true});});
 const address=await app.listen(0);const host=`127.0.0.1:${address.port}`,base=`http://${host}/domain/api/`;
 for(const id of ['owner','other'])await app.store.addAdmin(id,'qa-private-password');
 assert.throws(()=>app.store.enrollHarness('absent','hn-missing','Missing',8091));
 const token=app.store.enrollHarness('owner','hn-mini','미니PC',8091);
 assert.throws(()=>app.store.enrollHarness('owner','hn-mini','Duplicate',8091));
 const owner=app.store.session('owner'),other=app.store.session('other');
 const get=(path,token,options={})=>fetch(base+path,{...options,headers:{...(token?{Authorization:'Bearer '+token}:{}),...options.headers}});
 const connect=(path,token)=>new WebSocket(`ws://${host}/domain/api/${path}`,{headers:{Authorization:'Bearer '+token}});
 const check='harness/hn-mini/check';
 assert.equal((await get('session',token)).status,401);
 assert.equal((await get('catalog',token)).status,401);
 assert.equal((await get(check,null,{method:'POST'})).status,401);
 assert.equal((await get(check,other.token,{method:'POST'})).status,404);
 assert.equal((await get(check,owner.token,{method:'POST'})).status,503);
 assert.equal((await get(check,null,{method:'POST',headers:{Cookie:'aiedue_admin_qa='+owner.token,Origin:origin}})).status,403);
 for(const [path,credential] of [['connect',token],['harness/connect',owner.token]]){
  const denied=connect(path,credential);denied.on('error',()=>{});await once(denied,'error');
 }
 const ws=connect('harness/connect',token);t.after(()=>ws.terminate());
 const [registered]=await once(ws,'message');assert.deepEqual(JSON.parse(registered),{t:'registered',id:'hn-mini'});
 ws.on('message',raw=>{const m=JSON.parse(raw);assert.equal(m.t,'check');ws.send(JSON.stringify({t:'check-result',nonce:m.nonce,studio:true,desktop:false,extra:'not forwarded'}));});
 const cat=(await (await get('catalog',owner.token)).json());assert.deepEqual(cat.harness,[{id:'hn-mini',label:'미니PC',port:8091,online:true}]);assert.deepEqual(cat.devices,[]);
 assert.deepEqual((await (await get('catalog',other.token)).json()).harness,[]);
 const checked=await get(check,null,{method:'POST',headers:{Cookie:'aiedue_admin_qa='+owner.token,Origin:origin,'X-CSRF-Token':owner.csrf}});
 assert.deepEqual(await checked.json(),{id:'hn-mini',studio:true,desktop:false});
 app.store.db.prepare('DELETE FROM harness_devices WHERE id=?').run('hn-mini');
 assert.equal((await get(check,owner.token,{method:'POST'})).status,404);
});
