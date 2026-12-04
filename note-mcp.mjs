import {createHash,randomBytes} from 'node:crypto';

const digest=x=>createHash('sha256').update(x).digest('hex');
const random=()=>randomBytes(32).toString('base64url');
const key=/^[A-Za-z0-9_-]{43}$/;
export const noteSlug='[a-z][a-z0-9-]{2,39}';
const validSlug=new RegExp(`^${noteSlug}$`);
const sha=/^[a-f0-9]{64}$/;
const read='notes:read', write='notes:write';
const fail=(status,message)=>Object.assign(Error(message),{status});
const ops={ok_list_docs:['list','List Markdown notes under a folder',{}],ok_read_doc:['read','Read a Markdown note and its revision hash',{}],ok_search_docs:['search','Search Markdown names and contents (bounded)',{query:{type:'string',minLength:1,maxLength:200}}],ok_create_doc:['create','Create a Markdown note in an existing folder (never overwrites)',{content:{type:'string'}}],ok_append_doc:['append','Append after reading the current revision',{content:{type:'string'},sha256:{type:'string',pattern:sha.source}}],ok_overwrite_doc:['overwrite','Replace the note only after explicit user confirmation',{content:{type:'string'},sha256:{type:'string',pattern:sha.source},confirm:{const:true}}],ok_delete_doc:['trash','Move to private PC trash only after explicit user confirmation',{sha256:{type:'string',pattern:sha.source},confirm:{const:true}}]};
const mutation=op=>['create','append','overwrite','trash'].includes(op);
const schemas=Object.entries(ops).map(([name,[op,description,extra]])=>{
 const folder=op==='list'||op==='search', field=folder?'folder':'path';
 return {name,description,inputSchema:{type:'object',properties:{[field]:{type:'string',maxLength:1024,...(!folder?{minLength:1}:{})},...extra},required:[...(!folder?[field]:[]),...Object.keys(extra)],additionalProperties:false},annotations:{readOnlyHint:!mutation(op),destructiveHint:['overwrite','trash'].includes(op),openWorldHint:false}};
});
const plain=x=>x&&typeof x==='object'&&!Array.isArray(x);
const protocol=['2025-11-25','2025-06-18','2025-03-26'];
const issuerPath='/domain/note-oauth';
const scopeString=x=>x===write?`${read} ${write}`:read;
function scope(value){if(value===undefined||value===null||value===''||value===read)return read;if(value===write||value===`${read} ${write}`)return write;throw fail(400,'Invalid scope');}
function redirectURI(value){
 if(typeof value!=='string'||value.length>2048)return false;
 try{const u=new URL(value),loop=['127.0.0.1','[::1]','localhost'].includes(u.hostname);return !u.hash&&!u.username&&!u.password&&(u.protocol==='https:'||u.protocol==='http:'&&loop)&&!u.searchParams.has('code')&&!u.searchParams.has('state')&&!u.searchParams.has('error');}catch{return false;}
}
export class NoteMcp {
 constructor(store,notes,origin){
  this.db=store.db;this.notes=notes;this.origin=origin;this.pending=new Map();this.registerRate=new Map();
  this.db.exec(`CREATE TABLE IF NOT EXISTS note_mcp_keys(hash TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, slug TEXT NOT NULL, device_hash TEXT NOT NULL, label TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL, client TEXT);
    CREATE INDEX IF NOT EXISTS note_mcp_owner_slug ON note_mcp_keys(owner,slug);
    CREATE TABLE IF NOT EXISTS note_mcp_clients(id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS note_mcp_codes(hash TEXT PRIMARY KEY, owner TEXT NOT NULL, slug TEXT NOT NULL, device_hash TEXT NOT NULL, client TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, scope TEXT NOT NULL, expires INTEGER NOT NULL);`);
 }
 resource(slug){return `${this.origin}/domain/note/${slug}/mcp`;}
 discovery(slug){return {resource:this.resource(slug),authorization_servers:[this.origin+issuerPath],scopes_supported:[read,write],bearer_methods_supported:['header'],resource_name:'나래 노트 MCP'};}
 metadata(){const issuer=this.origin+issuerPath;return {issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:issuer+'/token',registration_endpoint:issuer+'/register',response_types_supported:['code'],grant_types_supported:['authorization_code'],token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256'],scopes_supported:[read,write]};}
 device(owner,slug){const r=this.notes.binding(owner,slug);if(!r)throw fail(404,'내 계정에 연결된 기기가 아닙니다.');return r;}
 keys(owner,slug){const d=this.device(owner,slug);return this.db.prepare('SELECT id,label,scope,expires FROM note_mcp_keys WHERE owner=? AND slug=? AND device_hash=? AND expires>? ORDER BY expires DESC').all(owner,slug,d.hash,Date.now());}
 issue(owner,slug,input,client=null){
  const d=this.device(owner,slug);const rights=scope(input.scope);const label=typeof input.label==='string'?input.label.trim().slice(0,80):'';if(!label)throw fail(400,'연결 이름을 입력해 주세요.');
  if(this.keys(owner,slug).length>=24)throw fail(409,'이 기기의 이전 MCP 연결을 먼저 폐기해 주세요.');
  this.db.prepare('DELETE FROM note_mcp_keys WHERE expires<=?').run(Date.now());
  const access_token=random(),id=random(),expires_in=client?86400:30*86400;
  this.db.prepare('INSERT INTO note_mcp_keys VALUES(?,?,?,?,?,?,?,?,?)').run(digest(access_token),id,owner,slug,d.hash,label,rights,Date.now()+expires_in*1000,client);
  return {id,access_token,expires_in,scope:scopeString(rights),token_type:'Bearer'};
 }
 revoke(owner,slug,id){this.device(owner,slug);this.db.prepare('DELETE FROM note_mcp_keys WHERE owner=? AND slug=? AND id=?').run(owner,slug,id);}
 auth(header,slug){
  const t=String(header||'').match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];if(!t)return null;
  return this.db.prepare(`SELECT k.* FROM note_mcp_keys k JOIN admins a ON k.owner=a.id AND a.enabled=1 JOIN note_devices n ON k.slug=n.slug AND k.owner=n.owner AND k.device_hash=n.hash WHERE k.hash=? AND k.slug=? AND k.expires>?`).get(digest(t),slug,Date.now())||null;
 }
 register(input,ip){
  const now=Date.now();for(const [k,v] of this.registerRate)if(now>v.expires)this.registerRate.delete(k);
  const rate=this.registerRate.get(ip)||{count:0,expires:now+3600000};
  if(rate.count>=25||this.registerRate.size>=5000)throw fail(429,'Registration limit');rate.count++;this.registerRate.set(ip,rate);
  if(!plain(input)||!Array.isArray(input.redirect_uris)||input.redirect_uris.length<1||input.redirect_uris.length>5||!input.redirect_uris.every(redirectURI)||!['none',undefined].includes(input.token_endpoint_auth_method)||input.grant_types&&(!Array.isArray(input.grant_types)||!input.grant_types.includes('authorization_code'))||input.response_types&&(!Array.isArray(input.response_types)||!input.response_types.includes('code')))throw fail(400,'Invalid client metadata');
  if(this.db.prepare('SELECT COUNT(*) n FROM note_mcp_clients').get().n>=5000)throw fail(429,'Registration limit');
  const client_id=random(),client_name=typeof input.client_name==='string'?input.client_name.trim().slice(0,80)||'MCP client':'MCP client';
  this.db.prepare('INSERT INTO note_mcp_clients VALUES(?,?,?,?)').run(client_id,client_name,JSON.stringify(input.redirect_uris),now);
  return {client_id,client_name,redirect_uris:input.redirect_uris,token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code']};
 }
 begin(query){
  const q=Object.fromEntries(query),slug=q.resource?.slice((this.origin+'/domain/note/').length).split('/')[0];
  const c=key.test(q.client_id||'')&&this.db.prepare('SELECT * FROM note_mcp_clients WHERE id=?').get(q.client_id);
  if(!c||!validSlug.test(slug||'')||q.resource!==this.resource(slug)||q.response_type!=='code'||q.code_challenge_method!=='S256'||!key.test(q.code_challenge||'')||!JSON.parse(c.redirects).includes(q.redirect_uri)||q.state?.length>2048)throw fail(400,'Invalid authorization request');
  const now=Date.now();for(const [id,p] of this.pending)if(p.expires<now)this.pending.delete(id);
  if(this.pending.size>=2000)throw fail(429,'Authorization limit');
  const id=random();this.pending.set(id,{slug,client:c.id,label:c.name,challenge:q.code_challenge,redirect:q.redirect_uri,state:q.state,scope:scope(q.scope),expires:now+300000});
  return `/domain/note/${slug}/?approve=${id}`;
 }
 approval(owner,slug,id,decision){
  const d=this.device(owner,slug),p=this.pending.get(id);
  if(!p||p.expires<Date.now()||p.slug!==slug)throw fail(404,'승인 요청이 만료되었습니다. MCP 클라이언트에서 다시 연결하세요.');
  if(decision===undefined)return {label:p.label,scope:p.scope,clientHost:new URL(p.redirect).host,device:d.label};
  if(!['approve','deny'].includes(decision))throw fail(400,'Invalid decision');
  this.pending.delete(id);const next=new URL(p.redirect);
  if(p.state!==undefined)next.searchParams.set('state',p.state);
  if(decision==='deny')next.searchParams.set('error','access_denied');
  else {
   const code=random();this.db.prepare('DELETE FROM note_mcp_codes WHERE expires<=?').run(Date.now());
   this.db.prepare('INSERT INTO note_mcp_codes VALUES(?,?,?,?,?,?,?,?,?)').run(digest(code),owner,slug,d.hash,p.client,p.redirect,p.challenge,p.scope,Date.now()+120000);
   next.searchParams.set('code',code);
  }
  return {redirect:next.toString()};
 }
 exchange(form){
  const q=Object.fromEntries(form);
  if(q.grant_type!=='authorization_code'||!key.test(q.code||'')||!/^[A-Za-z0-9._~-]{43,128}$/.test(q.code_verifier||''))throw fail(400,'invalid_grant');
  const p=this.db.prepare('SELECT c.*, l.name FROM note_mcp_codes c JOIN note_mcp_clients l ON c.client=l.id JOIN admins a ON c.owner=a.id AND a.enabled=1 WHERE c.hash=? AND c.expires>?').get(digest(q.code),Date.now());
  if(!p||p.device_hash!==this.notes.binding(p.owner,p.slug)?.hash||p.redirect!==q.redirect_uri||p.client!==q.client_id||q.resource!==undefined&&q.resource!==this.resource(p.slug)||p.challenge!==createHash('sha256').update(q.code_verifier).digest('base64url'))throw fail(400,'invalid_grant');
  if(!this.db.prepare('DELETE FROM note_mcp_codes WHERE hash=?').run(p.hash).changes)throw fail(400,'invalid_grant');
  const {id,...token}=this.issue(p.owner,p.slug,{label:p.name,scope:p.scope},p.client);
  return token;
 }
 async rpc(actor,slug,msg,header){
  const response=(id,result)=>({jsonrpc:'2.0',id,result});const error=(id,code,message)=>({jsonrpc:'2.0',id,error:{code,message}});
  if(!plain(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||Object.hasOwn(msg,'id')&&!['string','number'].includes(typeof msg.id))return error(null,-32600,'Invalid Request');
  if(!Object.hasOwn(msg,'id'))return null;
  const {id,method,params}=msg;
  if(header&&!protocol.includes(header))return error(id,-32600,'Unsupported MCP-Protocol-Version');
  if(method==='initialize')return response(id,{protocolVersion:protocol.includes(params?.protocolVersion)?params.protocolVersion:protocol[0],capabilities:{tools:{}},serverInfo:{name:'narae-note',version:'1.0.0'}});
  if(method==='ping')return response(id,{});
  const tools=actor.scope===write?schemas:schemas.filter(x=>x.annotations.readOnlyHint);
  if(method==='tools/list')return response(id,{tools});
  if(method!=='tools/call')return error(id,-32601,'Method not found');
  const tool=tools.find(t=>t.name===params?.name),args=params?.arguments??{};
  if(!tool||!plain(args)||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k))||tool.inputSchema.required.some(k=>!Object.hasOwn(args,k)))return error(id,-32602,'Tool or arguments not allowed');
  for(const [k,v] of Object.entries(args)){const schema=tool.inputSchema.properties[k];if(schema.const===true?v!==true:typeof v!=='string'||v.length<(schema.minLength||0)||v.length>(schema.maxLength||1048576)||schema.pattern&&!sha.test(v)||k==='content'&&Buffer.byteLength(v)>1024*1024)return error(id,-32602,'Invalid tool arguments');}
  const op=ops[tool.name][0],{path,folder,...rest}=args, name=path??folder??'';
  try{
   let out=await this.notes.read(actor.owner,slug,op,name,rest);
   if(!this.db.prepare('SELECT 1 FROM note_mcp_keys WHERE id=? AND expires>?').get(actor.id,Date.now())||!this.db.prepare('SELECT 1 FROM admins WHERE id=? AND enabled=1').get(actor.owner))throw fail(403,'MCP 연결이 폐기되었습니다.');
   if(op==='read')out={path:name,content:out.text,sha256:digest(out.text)};
   return response(id,{content:[{type:'text',text:JSON.stringify(out)}],structuredContent:out});
  }catch(e){return response(id,{isError:true,content:[{type:'text',text:e.status?e.message:'노트 요청을 완료하지 못했습니다.'}],structuredContent:{status:e.status||500}});}
 }
}
