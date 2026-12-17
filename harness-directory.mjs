// Discovery of old Harness Remote ON records must never turn a public proxy into a private device credential.
const TITLE='하네스 나래 원격 - ';
const MARKER='하네스 나래 원격 제어 엔드포인트 (동일 관리자 전용)';
export const slugPattern=/^(?:[a-z][a-z0-9-]{2,39}\/)?[a-z][a-z0-9-]{2,39}$/;
const uuidPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const legacyId=s=>'hn-legacy-'+s.id.replaceAll('-','');
export function isLegacy(s){return s.kind==='proxy'&&s.published===1&&s.title.startsWith(TITLE)&&s.title.length>TITLE.length&&s.content===MARKER&&slugPattern.test(s.slug)&&uuidPattern.test(s.device)&&uuidPattern.test(s.id);}
export function deviceDirectory(store,harness,tunnels,owner){
 const native=harness.list(owner), domains=new Set(native.map(d=>d.slug).filter(Boolean));
 const connected=new Set(tunnels.list(owner).map(d=>d.id));
 return [...native,...store.sites(owner).filter(s=>isLegacy(s)&&!domains.has(s.slug)).map(s=>({id:legacyId(s),label:`${s.title.slice(TITLE.length)} (${s.slug})`,slug:s.slug,online:connected.has(s.device),control:false,legacy:true}))];
}
