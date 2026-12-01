// Closed remote desktop operations; never a socket/URL/command proxy.
const KEYS = new Set(['enter','esc','backspace','delete','tab','space','up','down','left','right','home','end','pageup','pagedown']);
const coordinate=n=>Number.isInteger(n)&&n>=0&&n<=10000;
const modifier=n=>['left','right','double'].includes(n);
export function cleanInput(b){
 if(!b||typeof b!=='object'||typeof b.view!=='string'||!/^[-a-f0-9]{36}$/.test(b.view))return null;
 const types={pointer:['x','y','button'],drag:['x','y','toX','toY'],scroll:['x','y','amount'],key:['key'],text:['text']};
 const p=Object.hasOwn(types,b.kind)?types[b.kind]:null;
 if(!p||Object.keys(b).length!==p.length+2||!p.every(k=>Object.hasOwn(b,k)))return null;
 if(['pointer','drag','scroll'].includes(b.kind)&&(!coordinate(b.x)||!coordinate(b.y)))return null;
 if(b.kind==='pointer'&&!modifier(b.button))return null;
 if(b.kind==='drag'&&(!coordinate(b.toX)||!coordinate(b.toY)))return null;
 if(b.kind==='scroll'&&(!Number.isInteger(b.amount)||!b.amount||Math.abs(b.amount)>8))return null;
 if(b.kind==='key'&&!KEYS.has(b.key))return null;
 if(b.kind==='text'&&(typeof b.text!=='string'||!b.text.trim()||b.text.length>160||/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(b.text)))return null;
 const out={kind:b.kind};for(const key of p)out[key]=b[key];return out;
}
export function cleanFrame(m){
 if(typeof m.jpeg!=='string'||m.jpeg.length>1_200_000||m.jpeg.length<32||!/^\/9j\/[a-zA-Z0-9+/]*={0,2}$/.test(m.jpeg)||m.jpeg.length%4)return null;
 const b=Buffer.from(m.jpeg,'base64');if(b[b.length-2]!==255||b[b.length-1]!==217)return null;
 if(!Number.isInteger(m.width)||m.width<1||m.width>1440||!Number.isInteger(m.height)||m.height<1||m.height>1080)return null;
 return {jpeg:m.jpeg,width:m.width,height:m.height};
}
