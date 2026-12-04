import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';

// Fixture configured only when the sibling desktop repository and its virtualenv are available.
test('actual PC SQLite connector over the private account relay', {skip:!process.env.NOTE_TEST_PYTHON,timeout:15000}, async t=>{
 const data=mkdtempSync(join(tmpdir(),'real-note-')), app=await createApp({data,origin:'http://127.0.0.1'});
 const {port}=await app.listen(0), base=`http://127.0.0.1:${port}`;
 await app.store.addAdmin('owner@example.test','owned-fixture-only');
 await app.store.addAdmin('other@example.test','different-fixture-password');
 const python=spawn(process.env.NOTE_TEST_PYTHON,['-c',String.raw`
import json,sys,tempfile,time
from pathlib import Path
from backend import cloud
from backend.app import create_app
base=sys.argv[1]
cloud.ORIGIN=base
ws=cloud.websocket.create_connection
cloud.websocket.create_connection=lambda _,**opts: ws(base.replace('http:','ws:')+'/domain/api/note/connect', **opts)
with tempfile.TemporaryDirectory() as tmp:
    p=Path(tmp)
    app=create_app({'STATE':p/'state','ROOT':p/'notes','TESTING':True})
    c=app.test_client()
    headers={'X-CSRFToken':c.get('/api/session').json['csrf']}
    assert c.post('/api/note',json={'path':'sample.md','text':'실제 PC SQLite 노트','new':True},headers=headers).status_code==204
    r=c.post('/api/cloud',json={'id':'owner@example.test','password':'owned-fixture-only','slug':'real-fixture'},headers=headers)
    assert r.status_code==201, r.json
    assert c.post('/api/cloud',json={'mcpWrite':True},headers=headers).status_code==200
    for _ in range(80):
        if c.get('/api/cloud').json['online']:
            print('READY',flush=True)
            break
        time.sleep(0.1)
    else:
        raise RuntimeError('connector not ready')
    sys.stdin.readline()
`,base],{cwd:process.env.NOTE_TEST_PC_REPO,env:{...process.env,PYTHONUTF8:'1'},stdio:['pipe','pipe','pipe']});
 let stderr='';python.stderr.on('data',c=>stderr+=c);const exited=once(python,'exit');
 t.after(async()=>{python.stdin.end('\n');await exited;await app.close();rmSync(data,{recursive:true,force:true});});
 const ready=await Promise.race([once(python.stdout,'data').then(x=>x[0].toString().trim()),exited.then(()=>stderr)]);assert.equal(ready,'READY');
 const request=(path,token)=>fetch(base+'/domain/api/'+path,{headers:token?{Authorization:'Bearer '+token}:{}});
 const owner=app.store.session('owner@example.test'), other=app.store.session('other@example.test');
 assert.equal((await request('note/real-fixture/list')).status,401);
 assert.equal((await request('note/real-fixture/list',other.token)).status,404);
 assert.deepEqual(await (await request('note/real-fixture/list',owner.token)).json(),{items:[{path:'sample.md'}]});
 assert.deepEqual(await (await request('note/real-fixture/read?path=sample.md',owner.token)).json(),{text:'실제 PC SQLite 노트'});
 const origin='http://127.0.0.1', path='/domain/note/real-fixture/mcp', control='/domain/api/note/real-fixture';
 const acts=(actor)=>({Cookie:`aiedue_admin_qa=${actor.token}`,Origin:origin,'X-CSRF-Token':actor.csrf,'Content-Type':'application/json'});
 const send=(path,body,headers={},method='POST')=>fetch(base+path,{method,headers:{'Content-Type':'application/json',...headers},...(body===null?{}:{body:JSON.stringify(body)})});
 assert.equal((await send(control+'/keys',{label:'other'},acts(other))).status,404);
 assert.equal((await send(control+'/keys',{label:'no csrf'},{Cookie:`aiedue_admin_qa=${owner.token}`,Origin:origin})).status,403);
 const ro=await (await send(control+'/keys',{label:'read fixture'},acts(owner))).json();
 const rw=await (await send(control+'/keys',{label:'write fixture',scope:'notes:write'},acts(owner))).json();
 const rpc=(token,method,params={})=>send(path,{jsonrpc:'2.0',id:1,method,params},token?{Authorization:`Bearer ${token}`}:{ });
 const tool=async(token,name,args)=> (await (await rpc(token,'tools/call',{name,arguments:args})).json());
 assert.equal((await rpc(null,'tools/list')).status,401);
 assert.equal((await rpc(owner.token,'tools/list')).status,401);
 assert.equal((await (await rpc(ro.access_token,'tools/list')).json()).result.tools.length,3);
 assert.equal((await (await rpc(rw.access_token,'tools/list')).json()).result.tools.length,7);
 const search=await tool(ro.access_token,'ok_search_docs',{query:'SQLite'});assert.deepEqual(search.result.structuredContent.items,[{path:'sample.md'}]);
 assert.equal((await tool(ro.access_token,'ok_create_doc',{path:'write.md',content:'first'})).error.code,-32602);
 assert.equal((await tool(rw.access_token,'ok_create_doc',{path:'../outside.md',content:'no'})).result.isError,true);
 const create=await tool(rw.access_token,'ok_create_doc',{path:'write.md',content:'첫 줄\n'});const hash=create.result.structuredContent.sha256;
 assert.match(hash,/^[0-9a-f]{64}$/);
 assert.equal((await tool(rw.access_token,'ok_create_doc',{path:'write.md',content:'duplicate'})).result.structuredContent.status,409);
 const append=await tool(rw.access_token,'ok_append_doc',{path:'write.md',content:'다음 줄',sha256:hash});
 assert.match(append.result.structuredContent.sha256,/^[0-9a-f]{64}$/);
 assert.equal((await tool(rw.access_token,'ok_read_doc',{path:'write.md'})).result.structuredContent.content,'첫 줄\n다음 줄');
 assert.equal((await tool(rw.access_token,'ok_delete_doc',{path:'write.md',sha256:hash,confirm:true})).result.structuredContent.status,409);
 const del=await tool(rw.access_token,'ok_delete_doc',{path:'write.md',sha256:append.result.structuredContent.sha256,confirm:true});assert.equal(del.result.structuredContent.trashed,true);
 assert.equal((await tool(rw.access_token,'ok_read_doc',{path:'write.md'})).result.structuredContent.status,404);
 assert.equal((await send(control+'/keys?id='+rw.id,null,acts(owner),'DELETE')).status,200);
 assert.equal((await rpc(rw.access_token,'tools/list')).status,401);
});
