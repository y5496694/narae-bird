'use strict';
const $=id=>document.getElementById(id);
const add=(where,template)=>$(where).append($(template).content.cloneNode(true));
const labels={approve:'승인',reject:'반려',create:'일반 계정 생성',edit:'정보 수정',reset:'비밀번호 재설정',disable:'이용 정지',enable:'정지 해제'};
let session=null,rows=null,operation=null,working=false;
function notify(text='',bad=false){
 $('feedback').textContent=text;$('feedback').classList.toggle('error',bad);
 if(text)window.scrollTo(0,0);
}
async function api(path,payload){
 const response=await fetch('/domain/api/'+path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
  headers:payload?{'Content-Type':'application/json','X-CSRF-Token':session?.csrf||''}:{},body:payload?JSON.stringify(payload):undefined});
 const data=await response.json();
 if(!response.ok){
  if((response.status===401||response.status===403)&&session&&path!=='login')clear();
  throw Object.assign(Error(data.error||'요청을 처리하지 못했어요.'),{status:response.status});
 }
 return data;
}
function tab(){
 const login=location.hash==='#login';
 $('apply').hidden=login;$('login').hidden=!login;
 $('applyTab').setAttribute('aria-current',login?'false':'page');$('loginTab').setAttribute('aria-current',login?'page':'false');
}
function show(){
 const admin=session?.role==='admin';
 $('guest').hidden=!!session;$('signed').hidden=$('signout').hidden=!session;
 $('admin').hidden=!admin;$('member').hidden=!session||admin;
 $('heading').textContent=admin?'나래 계정 관리':'내 나래 계정';$('who').textContent=session?.id||'';
 $('badge').textContent=admin?'관리자':'일반 회원';$('prefix').textContent=session?location.host+'/'+session.id+'/주제/':'';tab();
}
function clear(){
 session=null;rows=null;operation=null;$('modal').close();$('editFields').replaceChildren();$('context').textContent='';
 for(const form of document.forms)form.reset();
 $('search').value='';$('pending').replaceChildren();$('members').replaceChildren();show();
}
function el(type,text,cls){const n=document.createElement(type);if(text)n.textContent=text;if(cls)n.className=cls;return n;}
function draw(){
 if(!rows)return;
 const term=$('search').value.trim().toLowerCase();
 for(const [key,target,counter,empty] of [['requests','pending','pendingCount','승인을 기다리는 신청이 없어요.'],['members','members','memberCount','아직 발급된 일반 계정이 없어요.']]){
  $(target).replaceChildren();$(counter).textContent=rows[key].length;
  for(const row of rows[key]){
   if(![row.name,row.email,row.id].some(x=>x.toLowerCase().includes(term)))continue;
   const card=el('div','','row'),info=el('div'),controls=el('div','','tools');
   const status=row.request?'신청':row.enabled?'사용 중':'이용 정지';
   info.append(el('b',row.name+' · '+row.id),el('small',row.email),el('small',status+' · '+new Date(row.created_at).toLocaleString('ko-KR')));
   for(const action of row.request?['approve','reject']:['edit','reset',row.enabled?'disable':'enable']){
    const button=el('button',labels[action],['reject','disable'].includes(action)?'warn':action==='approve'?'':'plain');
    button.onclick=()=>openEditor(action,row);controls.append(button);
   }
   card.append(info,controls);$(target).append(card);
  }
  if(!$(target).childElementCount)$(target).append(el('div',term?'검색 결과가 없어요.':empty,'empty'));
 }
}
async function refresh(){
 const before=session,data=await api('accounts');if(before!==session)return;
 rows=data;draw();
}
function openEditor(action,row){
 if(working)return;
 operation={action,...(row?.request?{request:row.request}:row?{id:row.id,version:row.version}:{})};
 $('editFields').replaceChildren();$('issue').textContent='';$('dialogTitle').textContent=labels[action];
 const help={create:'신청 절차 없이 즉시 발급됩니다.',approve:'신청한 비밀번호로 바로 로그인할 수 있습니다.',reject:'신청 정보가 삭제됩니다. 다시 신청할 수 있습니다.',disable:'로그인과 공개 사이트 연결이 중지됩니다. 데이터는 남습니다.',enable:'로그인과 기존 공개 주소를 다시 사용할 수 있습니다.',reset:'기존 로그인 세션이 만료됩니다. 새 비밀번호를 본인에게 안전하게 전달하세요.',edit:'계정명과 주소는 그대로 유지됩니다.'};
 $('context').textContent=(row?row.name+' ('+row.id+') · ':'')+help[action];
 if(action==='create'||action==='edit'){
  add('editFields','person');
  for(const field of $('editFields').querySelectorAll('input')){field.autocomplete='off';if(row)field.value=row[field.name];}
  if(row)$('edit').elements.namedItem('id').disabled=true;
 }
 if(['create','reset'].includes(action))add('editFields','passwords');
 $('save').textContent=labels[action];$('modal').showModal();
}
function values(form){
 const data=Object.fromEntries(new FormData(form));
 if('confirm' in data&&data.password!==data.confirm)throw Error('비밀번호가 서로 달라요.');
 delete data.confirm;return data;
}
async function run(button,task){
 if(working)return;working=true;button.disabled=true;notify();$('issue').textContent='';
 try{await task();}catch(e){
  const message=e instanceof TypeError?'연결이 끊겼어요. 다시 제출하기 전에 처리 결과를 확인하세요.':e.message;
  if($('modal').open)$('issue').textContent=message;else notify(message,true);
 }finally{button.disabled=false;working=false;}
}
function bind(id,task){$(id).onsubmit=e=>{e.preventDefault();run(e.submitter||$(id).querySelector('button'),()=>task(values($(id))));};}
function goLogin(){history.replaceState(null,'','#login');clear();}
add('applyFields','person');add('applyFields','passwords');add('changeFields','passwords');
$('apply').elements.namedItem('id').oninput=e=>{$('sample').textContent=location.host+'/'+(e.target.value.toLowerCase()||'계정명')+'/주제/';};
window.onhashchange=()=>{notify();tab();};
$('search').oninput=draw;$('create').onclick=()=>openEditor('create');$('cancel').onclick=()=>$('modal').close();
$('modal').onclose=()=>{$('editFields').replaceChildren();$('context').textContent='';operation=null;};
$('refresh').onclick=()=>run($('refresh'),refresh);
$('signout').onclick=()=>run($('signout'),async()=>{await api('logout',{});goLogin();notify('로그아웃했어요.');});
bind('apply',async data=>{
 await api('accounts/apply',{...data,consent:$('apply').querySelector('input[type=checkbox]').checked});goLogin();$('login').elements.namedItem('id').value=data.id;
 notify('회원가입 신청이 접수됐어요. 관리자가 승인한 뒤 계정명으로 로그인하세요.');
});
bind('login',async data=>{session=await api('login',data);$('login').reset();$('apply').reset();show();if(session.role==='admin')await refresh();});
bind('change',async data=>{await api('accounts/password',data);goLogin();notify('비밀번호를 변경했어요. 다시 로그인하세요.');});
bind('edit',async data=>{
 const action=operation.action;await api('accounts',{...operation,...data});$('modal').close();$('search').value='';
 notify(labels[action]+' 처리를 완료했어요.');await refresh();
});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
document.addEventListener('visibilitychange',async()=>{
 if(document.hidden||!session||working)return;
 try{const user=await api('session');if(user.csrf!==session?.csrf)location.reload();}catch{clear();notify('로그인 상태를 다시 확인해 주세요.',true);}
});
(async()=>{
 try{session=await api('session');notify();show();if(session.role==='admin')await refresh();}
 catch(e){show();notify(e.status===401?'':'계정 상태를 확인하지 못했어요. 새로고침해 주세요.',true);}
})();
