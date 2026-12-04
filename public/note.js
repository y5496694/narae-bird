'use strict';
const el=id=>document.getElementById(id), slug=location.pathname.split('/').filter(Boolean)[2], approval=new URLSearchParams(location.search).get('approve');
const archiveEntry='/domain/note/archive/inho/', archivePage=location.pathname===archiveEntry;
let csrf='', selection=0, generation=0;
function message(text){el('status').textContent=text;}
async function req(path,body,method=body?'POST':'GET'){
 const response=await fetch('/domain/api/'+path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',headers:method==='GET'?{}:{'Content-Type':'application/json','X-CSRF-Token':csrf},...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||'연결에 실패했습니다.'),{status:response.status});return data;
}
function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function button(text,click){const n=node('button',text);n.type='button';n.onclick=async()=>{n.disabled=true;try{await click();}catch(err){failure(err);}finally{n.disabled=false;}};return n;}
function reset(){selection++;generation++;for(const id of ['note','title','list','devices','mcp','approval'])el(id).replaceChildren();el('reload').hidden=true;}
function failure(error){if(error.status===401){reset();el('login').hidden=false;el('logout').hidden=true;}message(error.message);}
async function manage(device,epoch){
 const section=el('mcp'),url=location.origin+device.url+'mcp';
 section.append(node('h2','이 기기의 MCP'),node('p',device.mcpWrite?'PC에서 MCP 쓰기가 허용돼 있어요.':'PC가 오프라인이거나 읽기 전용입니다. 쓰려면 PC 앱에서 허용하세요.'),node('code',url),button('MCP 주소 복사',()=>navigator.clipboard.writeText(url)));
 const details=node('details','');details.append(node('summary','수동 연결 키 및 연결 폐기'));section.append(details);
 const label=document.createElement('input');label.placeholder='연결 이름 (예: Claude)';label.maxLength=80;label.setAttribute('aria-label','연결 이름');
 const list=node('ul',''),secret=node('p','');
 async function keys(){const result=await req(`note/${slug}/keys`);if(epoch!==generation)return;list.replaceChildren(...result.keys.map(k=>{const row=node('li',`${k.label} · ${k.scope==='notes:write'?'읽기·쓰기':'읽기'} · ${new Date(k.expires).toLocaleDateString()}`);row.append(button('폐기',async()=>{if(!window.confirm('이 MCP 연결을 폐기할까요?'))return;await req(`note/${slug}/keys?`+new URLSearchParams({id:k.id}),null,'DELETE');secret.replaceChildren();await keys();}));return row;}));}
 async function issue(scope){if(scope==='notes:write'&&!window.confirm('이 AI가 이 PC의 노트를 만들거나 바꿀 수 있도록 허용할까요?'))return;const result=await req(`note/${slug}/keys`,{label:label.value,scope});if(epoch!==generation)return;secret.replaceChildren(node('span','이 키는 한 번만 표시돼요. '),button('MCP 연결 키 복사',async()=>{await navigator.clipboard.writeText(result.access_token);message('키를 복사했어요. MCP 클라이언트에만 붙여넣으세요.');}),node('code',result.access_token));await keys();}
 details.append(label,button('읽기 키 발급',()=>issue('notes:read')),button('읽기·쓰기 키 발급',()=>issue('notes:write')),secret,list);
 await keys();
}
async function showApproval(epoch){
 const section=el('approval'),p=await req(`note/${slug}/approval?`+new URLSearchParams({id:approval}));if(epoch!==generation)return;
 section.append(node('h2','MCP 연결 승인'),node('p',`${p.label} (${p.clientHost})에서 ${p.device} 기기의 노트에 ${p.scope==='notes:write'?'읽기·쓰기':'읽기'} 권한을 요청했어요.`));
 async function decide(decision){const {redirect}=await req(`note/${slug}/approval`,{id:approval,decision});if(epoch===generation)location.replace(redirect);}
 section.append(button('승인',()=>decide('approve')),button('거부',()=>decide('deny')));message('요청한 클라이언트와 기기를 확인한 후 승인하세요.');
}
async function start(){
 reset();const epoch=generation;
 try{
  const a=await req('session');if(epoch!==generation)return;csrf=a.csrf;el('login').hidden=true;el('logout').hidden=false;el('reload').hidden=false;
  const {connections,archive}=await req('note');if(epoch!==generation)return;
  if(archivePage){
   if(archive!==archiveEntry){message('기존 에이두 옵시디언은 소유 계정에서만 열 수 있습니다.');return;}
   message('기존 에이두 옵시디언을 여는 중…');await req('note/inho-obsidian/open',{});
   if(epoch===generation)location.replace('/open-knowledge/?legacy=1');return;
  }
  if(archive===archiveEntry&&!approval){const link=node('a','기존 에이두 옵시디언 열기');link.href=archiveEntry;const row=node('p','');row.append(link);el('devices').append(row);}
  const device=connections.find(d=>d.slug===slug);
  if(slug&&!device){message('내 계정에 연결된 나래 노트 주소가 아닙니다.');return;}
  if(!connections.length){message('아직 연결된 PC가 없습니다. PC의 나래 노트에서 ‘클라우드 연결’을 선택하세요.');return;}
  if(!slug&&connections.length===1){location.replace(connections[0].url);return;}
  if(!slug){message('나래 노트를 열 기기를 선택하세요.');for(const d of connections){const a=node('a',`${d.label} (${d.online?'온라인':'오프라인'})`);a.href=d.url;const p=node('p','');p.append(a);el('devices').append(p);}return;}
  if(approval){await showApproval(epoch);return;}
  const all=node('a','내 기기 목록');all.href='/domain/note/';if(connections.length>1)el('devices').append(all);
  await manage(device,epoch);if(epoch!==generation)return;
  if(!device.online){message('연결된 PC가 오프라인입니다. PC에서 나래 노트를 실행한 뒤 새로고침하세요.');return;}
  const {items}=await req(`note/${slug}/list`);if(epoch!==generation)return;
  message(items.length?'내 PC에서 연결된 노트 (웹 읽기 전용)':'등록된 노트가 없습니다.');
  for(const item of items){const b=button(item.path,async()=>{const seq=++selection;try{const {text}=await req(`note/${slug}/read?`+new URLSearchParams({path:item.path}));if(epoch===generation&&seq===selection){el('title').textContent=item.path;el('note').textContent=text;}}catch(e){if(epoch===generation&&seq===selection)failure(e);}});el('list').append(b);}
 }catch(e){if(epoch===generation)failure(e);}
}
el('login').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget,data=Object.fromEntries(new FormData(form));form.reset();const btn=form.querySelector('button');btn.disabled=true;try{await req('login',data);await start();}catch(err){message(err.message);}finally{btn.disabled=false;}};
el('logout').onclick=async()=>{try{await req('logout',{});await start();}catch(e){failure(e);}};
el('reload').onclick=start;window.addEventListener('pagehide',reset);window.addEventListener('pageshow',e=>{if(e.persisted)start();});start();
