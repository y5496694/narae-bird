'use strict';
const root=document.getElementById('permission-tools'),buttons=[...root.querySelectorAll('[data-feature]')];
const stop=document.getElementById('stop-capture'),statusText=document.getElementById('permission-status'),result=document.getElementById('permission-result');
const expires=6500,maxBytes=32*1024*1024;
let checkedAt=0,allowed=[],busy=false,recording,media,objectUrl,checking,epoch=0;
function note(text){statusText.textContent=text;}
function fresh(){return checkedAt>0&&performance.now()-checkedAt<expires&&document.visibilityState==='visible';}
function update(){for(const b of buttons)b.disabled=busy||!fresh()||!allowed.includes(b.dataset.feature);}
function clearResult(){result.replaceChildren();if(objectUrl){URL.revokeObjectURL(objectUrl);objectUrl=undefined;}}
function release(){media?.getTracks().forEach(t=>t.stop());media=undefined;}
function invalidate(){epoch++;checkedAt=0;allowed=[];if(recording?.state==='recording')recording.stop();release();update();}
async function check(){
 if(checking)return checking;
 checking=(async()=>{
  try{
   const r=await fetch(root.dataset.statusUrl,{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(2500)});
   if(!r.ok)throw Error('not available');
   const b=await r.json();if(b.version!==root.dataset.version||!Array.isArray(b.permissions))throw Error('settings changed');
   const initial=!checkedAt;checkedAt=performance.now();allowed=b.permissions;if(initial&&!busy)note('사용하려는 기능을 직접 눌러 주세요.');
  }catch{invalidate();if(document.visibilityState==='visible')note('설정을 확인할 수 없거나 변경되었습니다. 새로고침해 주세요.');}
  finally{update();checking=undefined;}
 })();return checking;
}
function displayFile(blob,tag,filename){
 clearResult();objectUrl=URL.createObjectURL(blob);
 const preview=document.createElement(tag),save=document.createElement('a');
 preview.src=objectUrl;if(tag==='img')preview.alt='촬영한 사진';else preview.controls=true;
 preview.style.maxWidth='100%';save.href=objectUrl;save.download=filename;save.textContent='파일 다운로드';
 result.append(preview,document.createElement('br'),save);
}
async function snapshot(stream){
 const v=document.createElement('video');v.playsInline=true;v.muted=true;v.srcObject=stream;
 try{
  await v.play();const c=document.createElement('canvas');c.width=v.videoWidth;c.height=v.videoHeight;
  if(!c.width||!c.height)throw Error('empty picture');c.getContext('2d').drawImage(v,0,0);
  return await new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('empty picture')),'image/jpeg',0.86));
 }finally{v.srcObject=null;}
}
function capture(stream,video){
 const preferred=(video?['video/webm','video/mp4']:['audio/webm;codecs=opus','audio/mp4']).find(x=>MediaRecorder.isTypeSupported(x));
 const r=new MediaRecorder(stream,preferred?{mimeType:preferred}:undefined),chunks=[];
 recording=r;let bytes=0,timer,overflow=false;
 return new Promise((resolve,reject)=>{
  const finish=()=>{clearTimeout(timer);stop.hidden=true;recording=undefined;release();};
  const end=()=>{if(r.state==='recording')r.stop();};
  r.ondataavailable=e=>{bytes+=e.data.size;if(bytes>maxBytes){overflow=true;end();}else if(e.data.size)chunks.push(e.data);};
  r.onerror=()=>{finish();reject(Error('capture failure'));};
  r.onstop=()=>{finish();if(overflow||!bytes)return reject(Error('empty or large recording'));resolve(new Blob(chunks,{type:r.mimeType}));};
  for(const t of stream.getTracks())t.addEventListener('ended',end,{once:true});
  r.start(250);stop.hidden=false;timer=setTimeout(end,15000);note(video?'화면을 녹화하고 있습니다. 최대 15초입니다.':'녹음 중입니다. 최대 15초입니다.');
 });
}
async function run(e){
 const feature=e.currentTarget.dataset.feature;
 if(!e.isTrusted||navigator.userActivation?.isActive===false||busy||!fresh()||!allowed.includes(feature)||top!==self)return;
 clearResult();const current=epoch;busy=true;update();note('브라우저에서 권한을 확인해 주세요.');
 try{
  if(feature==='geolocation'){
   const pos=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{timeout:10000,maximumAge:0}));
   if(current!==epoch||!fresh())return;
   const p=document.createElement('p');p.textContent=`위도 ${pos.coords.latitude.toFixed(5)}, 경도 ${pos.coords.longitude.toFixed(5)} (정확도 약 ${Math.round(pos.coords.accuracy)}m)`;result.append(p);
  }else{
   // getDisplayMedia must run synchronously within the trusted click's activation.
   const stream=await (feature==='display-capture'?navigator.mediaDevices.getDisplayMedia({video:true,audio:false}):navigator.mediaDevices.getUserMedia(feature==='camera'?{video:true,audio:false}:{audio:{channelCount:1},video:false}));
   if(current!==epoch||!fresh()){stream.getTracks().forEach(t=>t.stop());return;}
   media=stream;
   const video=feature==='display-capture',photo=feature==='camera';
   const blob=await (photo?snapshot(stream):capture(stream,video));
   if(current!==epoch||!fresh())return;
   const ext=photo?'jpg':blob.type.includes('mp4')?(video?'mp4':'m4a'):'webm';
   displayFile(blob,photo?'img':video?'video':'audio',`narae-${feature}.${ext}`);
  }
  note('완료했습니다. 결과는 자동 전송되지 않습니다.');
 }catch(e){if(current===epoch)note(e.name==='NotAllowedError'||e.code===1?'브라우저에서 요청이 거부되었거나 취소되었습니다.':'기능을 사용하지 못했습니다. 브라우저와 기기 설정을 확인해 주세요.');}
 finally{release();busy=false;update();}
}
for(const b of buttons)b.addEventListener('click',run);
stop.addEventListener('click',()=>{if(recording?.state==='recording')recording.stop();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)invalidate();else check();});
window.addEventListener('pagehide',()=>{invalidate();clearResult();});
window.addEventListener('pageshow',check);
setInterval(()=>{if(!document.hidden)check();},3000);
check();
