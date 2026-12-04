'use strict';
const el=id=>document.getElementById(id), slug=location.pathname.split('/').filter(Boolean)[2];
let csrf='', selection=0, loggedIn=false;
function message(text){el('status').textContent=text;}
async function req(path,body){
 const response=await fetch('/domain/api/'+path,{credentials:'same-origin',cache:'no-store',redirect:'error',...(body?{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(body)}:{})});
 const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'연결에 실패했습니다.'),{status:response.status});return data;
}
function reset(){selection++;el('note').textContent='';el('title').textContent='';el('list').replaceChildren();el('reload').hidden=true;}
function failure(error){if(error.status===401){reset();loggedIn=false;el('login').hidden=false;el('logout').hidden=true;}message(error.message);}
async function start(){
 reset();try{const a=await req('session');csrf=a.csrf;loggedIn=true;el('login').hidden=true;el('logout').hidden=false;el('reload').hidden=false;
 const {connection}=await req('note');
 if(slug&&slug!==connection?.slug){message('내 계정에 연결된 나래 노트 주소가 아닙니다.');return;}
 if(!connection){message('아직 연결된 PC가 없습니다. PC의 나래 노트에서 ‘클라우드 연결’을 선택하세요.');return;}
 if(!slug){location.replace(connection.url);return;}
 if(!connection.online){message('연결된 PC가 오프라인입니다. PC에서 나래 노트를 실행한 뒤 새로고침하세요.');return;}
 const {items}=await req(`note/${slug}/list`);message(items.length?'내 PC에서 연결된 노트 (읽기 전용)':'등록된 노트가 없습니다.');
 for(const item of items){const b=document.createElement('button');b.type='button';b.textContent=item.path;b.onclick=async()=>{const seq=++selection;try{const {text}=await req(`note/${slug}/read?`+new URLSearchParams({path:item.path}));if(loggedIn&&seq===selection){el('title').textContent=item.path;el('note').textContent=text;}}catch(e){if(seq===selection)failure(e);}};el('list').append(b);}
 }catch(e){if(e.status===401){reset();el('login').hidden=false;el('logout').hidden=true;message('내 나래 노트를 열려면 로그인하세요.');}else failure(e);}
}
el('login').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget,data=Object.fromEntries(new FormData(form));form.reset();const btn=form.querySelector('button');btn.disabled=true;try{await req('login',data);await start();}catch(err){message(err.message);}finally{btn.disabled=false;}};
el('logout').onclick=async()=>{try{await req('logout',{});loggedIn=false;await start();}catch(e){failure(e);}};
el('reload').onclick=start;window.addEventListener('pagehide',reset);start();
