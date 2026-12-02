// Local Chrome HTTPS harness; no production endpoint, credentials or devices.
import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';
const [dir]=process.argv.slice(2),id='11111111-1111-4111-8111-111111111111',device='browser-fixture';
let manager;
const edge=https.createServer({key:readFileSync(join(dir,'key.pem')),cert:readFileSync(join(dir,'cert.pem'))},(req,res)=>{
 const up=http.request({host:'127.0.0.1',port:manager,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
 up.on('error',()=>res.destroy());req.pipe(up);
});
edge.listen(0,'127.0.0.1');await once(edge,'listening');
const origin=`https://manage.localhost:${edge.address().port}`;
const app=await createApp({data:join(dir,'data'),origin});manager=(await app.listen(0)).port;
await app.store.addAdmin('alpha','only-for-local-test');
const site={slug:'narae-articulation',title:'나래 조음 사이트',content:'browser QA',kind:'proxy',device,published:true};
const insert=app.store.db.prepare('INSERT INTO sites(id,owner,slug,title,content,kind,device,published,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,1,1)');
insert.run(id,'alpha',site.slug,site.title,site.content,site.kind,site.device);
insert.run('22222222-2222-4222-8222-222222222222','alpha','legacy-proxy','Legacy',site.content,site.kind,site.device);
const token=app.store.session('alpha').token;
const page=`<!doctype html><meta charset="utf-8"><button id="record">Record</button><script>
 document.querySelector('#record').onclick=async()=>{try{const s=await navigator.mediaDevices.getUserMedia({audio:true});s.getTracks().forEach(t=>t.stop());window.result='unexpected access';}catch(e){window.result=e.name;}};
</script>`;
const peer=new WebSocket(`ws://127.0.0.1:${manager}/domain/api/connect`,{headers:{Authorization:'Bearer '+token}});
await once(peer,'open');
const registered=once(peer,'message');peer.send(JSON.stringify({t:'hello',id:device,port:8080}));await registered;
peer.on('message',raw=>{const m=JSON.parse(raw);if(m.t!=='request')return;
 for(const packet of [{t:'headers',status:200,headers:{'content-type':'text/html; charset=utf-8'}},{t:'chunk',data:Buffer.from(page).toString('base64')},{t:'end'}])peer.send(JSON.stringify({...packet,id:m.id}));
});
console.log(JSON.stringify({origin}));
