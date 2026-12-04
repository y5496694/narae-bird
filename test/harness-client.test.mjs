import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';

test('managed Studio session is scoped, cannot join the connector and is revoked with the source',async()=>{
 const root=await mkdtemp(join(tmpdir(),'harness-client-'));
 const app=await createApp({data:root});const {port}=await app.listen(0);
 try {
  await app.store.addAdmin('owner','fixture-password');await app.store.addAdmin('other','fixture-password');
  const link=app.store.enrollHarness('owner','hn-source','Source',8091);
  app.store.enrollHarness('owner','hn-target','Target',8091);
  app.store.enrollHarness('other','hn-hidden','Hidden',8091);
  assert.throws(()=>app.store.issueHarnessClient('other','hn-source'));
  const token=app.store.issueHarnessClient('owner','hn-source');
  assert.throws(()=>app.store.issueHarnessClient('owner','hn-source'));
  assert(!app.store.harnessActor(token));assert(!app.store.authenticate(token));
  const url=`http://127.0.0.1:${port}/domain/api/`;
  const call=(path,method='GET',auth=token,headers={})=>fetch(url+path,{method,headers:{authorization:`Bearer ${auth}`,...headers}});
  assert.deepEqual(await (await call('session')).json(),{id:'owner',managed:true,device:'hn-source'});
  assert.deepEqual((await (await call('catalog')).json()).harness.map(x=>x.id),['hn-source','hn-target']);
  assert.equal((await call('session','GET',link)).status,401);
  assert.equal((await call('catalog','GET',token,{origin:'https://other.invalid'})).status,403);
  for(const [p,m] of [['note','GET'],['note/inho-obsidian/open','POST'],['sites','POST'],['bird','GET'],['harness/hn-legacy-'+'a'.repeat(32)+'/launch','POST']])assert.equal((await call(p,m)).status,403);
  assert.equal((await call('harness/hn-hidden/screen','POST')).status,404);
  assert.equal((await call('harness/hn-target/screen','POST')).status,403);
  app.store.db.prepare('INSERT INTO harness_controls VALUES (?)').run('hn-target');
  assert.equal((await call('harness/hn-target/screen','POST')).status,503);
  assert.equal((await call('logout','POST')).status,200);assert.equal((await call('session')).status,401);
  const fresh=app.store.issueHarnessClient('owner','hn-source');
  app.store.db.prepare('DELETE FROM harness_devices WHERE id=?').run('hn-source');
  assert.equal((await call('session','GET',fresh)).status,401);
 } finally {await app.close();await rm(root,{recursive:true,force:true});}
});
