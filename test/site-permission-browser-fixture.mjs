// HTTPS test harness. No production proxy, certificate or credential is used.
import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {createApp} from '../server.mjs';
const [dir]=process.argv.slice(2),id='11111111-1111-4111-8111-111111111111',device='browser-fixture';
let manager,isolated;
const edge=https.createServer({key:readFileSync(join(dir,'key.pem')),cert:readFileSync(join(dir,'cert.pem'))},(req,res)=>{
 const port=req.headers.host?.startsWith('manage.')?manager:isolated;
 const up=http.request({host:'127.0.0.1',port,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
 up.on('error',()=>res.destroy());req.pipe(up);
});
edge.listen(0,'127.0.0.1');await once(edge,'listening');
const port=edge.address().port,origin=`https://manage.localhost:${port}`,shell=`https://view.localhost:${port}`,content=`https://content.localhost:${port}`;
const app=await createApp({data:join(dir,'data'),origin,permissionOrigins:{[id]:{owner:'alpha',device,shell,content}}});
manager=(await app.listen(0)).port;isolated=(await app.listenIsolated(0)).port;
await app.store.addAdmin('alpha','only-for-local-test');
const site={slug:'narae-articulation',title:'나래 조음 사이트',content:'browser QA',kind:'proxy',device,published:true};
const insert=app.store.db.prepare('INSERT INTO sites(id,owner,slug,title,content,kind,device,published,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,1,1)');
insert.run(id,'alpha',site.slug,site.title,site.content,site.kind,site.device);
insert.run('22222222-2222-4222-8222-222222222222','alpha','legacy-proxy','Legacy',site.content,site.kind,site.device);
const token=app.store.session('alpha').token;
const page=`<!doctype html><meta charset="utf-8"><button id="record">Record</button><button id="notify">Notifications</button><audio controls></audio><script src="./record.js"></script>`;
const script=`document.querySelector('#record').onclick=async()=>{
 try{
 const stream=await navigator.mediaDevices.getUserMedia({audio:true});
 try {
   const recorder=new MediaRecorder(stream),chunks=[];
   recorder.ondataavailable=e=>chunks.push(e.data);recorder.start();
   const finished=new Promise(r=>{recorder.onstop=r});await new Promise(r=>setTimeout(r,700));recorder.stop();await finished;
   const blob=new Blob(chunks,{type:recorder.mimeType}),audio=document.querySelector('audio');audio.src=URL.createObjectURL(blob);
   await audio.play();
   window.result={bytes:blob.size,mime:recorder.mimeType,playing:!audio.paused};
 } finally {stream.getTracks().forEach(track=>track.stop());}
 }catch(e){window.result={error:e.name,message:e.message};}
};document.querySelector('#notify').onclick=async()=>{window.notifyResult=await Notification.requestPermission();};`;
const peer=new WebSocket(`ws://127.0.0.1:${manager}/domain/api/connect`,{headers:{Authorization:'Bearer '+token}});
await once(peer,'open');
const registered=once(peer,'message');peer.send(JSON.stringify({t:'hello',id:device,port:8080}));await registered;
peer.on('message',raw=>{const m=JSON.parse(raw);if(m.t!=='request')return;
 const isScript=m.path==='/record.js',body=isScript?script:page;
 for(const packet of [{t:'headers',status:200,headers:{'content-type':isScript?'text/javascript':'text/html; charset=utf-8'}},{t:'chunk',data:Buffer.from(body).toString('base64')},{t:'end'}])peer.send(JSON.stringify({...packet,id:m.id}));
});
console.log(JSON.stringify({origin,shell,content}));
