import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {createApp} from '../server.mjs';

test('existing vault launch is reserved to the owner browser session',async t=>{
 const owner='y5496694@gmail.com',other='qa-archive-other',origin='https://example.invalid';
 const data=await mkdtemp(join(tmpdir(),'note-archive-'));t.after(()=>rm(data,{recursive:true,force:true}));
 let calls=0, proof;
 const gateway=createServer((req,res)=>{calls++;proof=req.headers['x-note-owner-session'];res.writeHead(204,{'Set-Cookie':`ok_bird_archive=${'Q'.repeat(43)}; HttpOnly; Secure; SameSite=Lax; Path=/open-knowledge; Max-Age=28800`});res.end();});
 await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>gateway.close(resolve)));
 const app=await createApp({data,origin,archiveGateway:`http://127.0.0.1:${gateway.address().port}/_internal/inho-obsidian/activate`});
 const {port}=await app.listen(0);
 for(const id of [owner,other]) await app.store.addAdmin(id,'fixture-password');
 const first=app.store.session(owner), second=app.store.session(other);
 const url=`http://127.0.0.1:${port}`;
 const cookie=a=>`__Secure-aiedue_admin=${a.token}`;
 const page='/domain/note/archive/inho/',open='/domain/api/note/inho-obsidian/open';
 const headers=a=>({cookie:cookie(a),origin,'x-csrf-token':a.csrf});
 const req=(path,headers={},method='GET')=>fetch(url+path,{method,headers,redirect:'manual'});
 try {
  assert.equal((await req(page)).status,200);
  assert.equal((await req(page.slice(0,-1))).headers.get('location'),page);
  assert.equal((await req(open,{},'POST')).status,401);
  assert.equal((await req(open,{cookie:cookie(first)},'POST')).status,403);
  assert.equal((await req(open,{...headers(first),origin:'https://other.invalid'},'POST')).status,403);
  assert.equal((await req(open,headers(second),'POST')).status,403);
  assert.equal((await req(open,{authorization:`Bearer ${first.token}`},'POST')).status,403);
  assert.equal(calls,0);
  assert.equal((await (await req('/domain/api/note',headers(second))).json()).archive,undefined);
  assert.equal((await (await req('/domain/api/note',headers(first))).json()).archive,page);
  const r=await req(open,headers(first),'POST'); assert.equal(r.status,200);
  assert.match(r.headers.get('set-cookie'),/^ok_bird_archive=/);
  assert.equal(proof,app.store.authenticate(first.token).hash);assert.notEqual(proof,first.token);
  assert.deepEqual(await r.json(),{ok:true});
  const loggedOut=await req('/domain/api/logout',headers(first),'POST');
  assert.equal(loggedOut.status,200);assert.equal(loggedOut.headers.getSetCookie().length,2);
  assert.equal((await req(open,headers(first),'POST')).status,401);
 } finally { await app.close(); }
});
