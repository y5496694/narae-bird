// Standalone fixture for the sibling Harness Studio Chrome integration test.
import {createApp} from '../server.mjs';
import {WebSocket} from 'ws';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
const app=await createApp({data:process.argv[2]});
const {port}=await app.listen(0);
await app.store.addAdmin('fixture','fixture-password');
const tokens={};let key;
for(const [id,name] of [['hn-sender','보내는 기기'],['hn-target','라즈베리파이'],['hn-same1','중복 이름'],['hn-same2','중복 이름']]){
 const secret=app.store.enrollHarness('fixture',id,name,8091);
 if(id==='hn-target')key=secret;
 tokens[id]=app.store.issueHarnessClient('fixture',id);
}
const ws=new WebSocket(`ws://127.0.0.1:${port}/domain/api/harness/connect`,{headers:{Authorization:`Bearer ${key}`,'X-Harness-Protocol':'3'}});
await once(ws,'message');
const session='b'.repeat(12),job='d'.repeat(32);let calls=0;
ws.on('message',raw=>{
 const {action,nonce,args}=JSON.parse(raw);
 let status=200,result;
 if(action==='new')result={session};
 else if(action==='prompt'&&args.text.includes('브라우저 협업 테스트')&&++calls===1)result={job};
 else if(action==='job'&&calls===1)result={session,finished:true,status:'SUCCESS',text:'격리된 테스트 엔진의 답변'};
 else{status=400;result={detail:'fixture mismatch'};}
 ws.send(JSON.stringify({t:'studio-result',nonce,status,result}));
});
ws.send(JSON.stringify({t:'studio-ready'}));
for(let i=0;i<30;i++){
 const res=await fetch(`http://127.0.0.1:${port}/domain/api/catalog`,{headers:{Authorization:`Bearer ${tokens['hn-sender']}`}});
 if((await res.json()).harness.find(x=>x.id==='hn-target')?.studio)break;
 await sleep(20);
}
// Private pipe to the test controller. These are ephemeral fixture credentials only.
process.stdout.write(JSON.stringify({port,tokens})+'\n');
process.stdin.resume();
process.stdin.on('end',async()=>{ws.terminate();await app.close();});
