// The operator binds two exclusive HTTPS origins to a single site and its connector.
// The browser shell is trusted; connector HTML is only rendered as a cross-origin frame.
export const features=['microphone','camera','geolocation','display-capture'];
const otherFeatures=['accelerometer','ambient-light-sensor','bluetooth','clipboard-read','clipboard-write','gyroscope','hid','idle-detection','local-fonts','magnetometer','midi','payment','publickey-credentials-create','publickey-credentials-get','serial','speaker-selection','storage-access','usb','window-management','xr-spatial-tracking'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const invalid=()=>{throw Error('Invalid SITE_PERMISSION_ORIGINS: expected unique dedicated HTTPS shell and content origins bound to a site ID, owner and connector');};
function httpsOrigin(value,management){
 let url;
 try{url=new URL(value);}catch{invalid();}
 const host=url.hostname;
 if(value!==url.origin||url.protocol!=='https:'||!/^([a-z0-9-]+\.)+[a-z0-9-]+$/.test(host)||/^\d/.test(host.split('.').at(-1))||host===management||host.endsWith('.'+management)||management.endsWith('.'+host))invalid();
 return url;
}
export function permissionOrigins(input,adminOrigin){
 const management=new URL(adminOrigin).hostname,bySite=new Map(),byHost=new Map(),hostnames=new Set();
 if(!input||typeof input!=='object'||Array.isArray(input))invalid();
 for(const [id,b] of Object.entries(input)){
  if(!uuid.test(id)||!b||typeof b.owner!=='string'||!b.owner||typeof b.device!=='string'||!/^[-a-zA-Z0-9_]{3,80}$/.test(b.device))invalid();
  const shell=httpsOrigin(b.shell,management),content=httpsOrigin(b.content,management);
  const binding={id,owner:b.owner,device:b.device,shell:shell.origin,content:content.origin};
  for(const [role,url] of [['shell',shell],['content',content]]){
   if(hostnames.has(url.hostname))invalid();hostnames.add(url.hostname);
   byHost.set(url.host,{...binding,role});
  }
  bySite.set(id,binding);
 }
 return {bySite,byHost,hostnames};
}
export function bindingFor(site,origins){const b=origins.bySite.get(site?.id);return site?.kind==='proxy'&&b?.owner===site.owner&&b.device===site.device?b:null;}
export function normalizePermissions(value){
 if(!Array.isArray(value)||value.some(x=>!features.includes(x))||new Set(value).size!==value.length)return null;
 return features.filter(x=>value.includes(x));
}
export function storedPermissions(site){try{return normalizePermissions(JSON.parse(site?.browser_permissions))||[];}catch{return [];}}
export function policy(allowed=[],delegatedOrigin){
 return [...features,...otherFeatures].map(x=>`${x}=(${allowed.includes(x)?'self'+(delegatedOrigin?' "'+delegatedOrigin+'"':''):''})`).join(', ');
}
export const legacySandbox="sandbox allow-scripts allow-forms allow-downloads; frame-ancestors 'self'";
export const siteSandbox='allow-scripts allow-forms allow-downloads allow-same-origin';
