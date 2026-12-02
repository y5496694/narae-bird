// These are operations provided by the trusted gateway, not capabilities of connector HTML.
export const featureLabels=Object.freeze({microphone:'마이크 녹음',camera:'카메라 사진',geolocation:'현재 위치', 'display-capture':'화면 녹화'});
const features=Object.keys(featureLabels);
const blocked=['accelerometer','bluetooth','clipboard-read','clipboard-write','gyroscope','hid','idle-detection','local-fonts','magnetometer','midi','payment','publickey-credentials-create','publickey-credentials-get','serial','speaker-selection','storage-access','usb','window-management','xr-spatial-tracking'];
export function normalizePermissions(value){
 if(!Array.isArray(value)||value.some(x=>!features.includes(x))||new Set(value).size!==value.length)return null;
 return features.filter(x=>value.includes(x));
}
export function storedPermissions(site){try{return normalizePermissions(JSON.parse(site?.browser_permissions))||[];}catch{return [];}}
export function policy(allowed=[]){return [...features,...blocked].map(x=>`${x}=(${allowed.includes(x)?'self':''})`).join(', ');}
export const toolPath=slug=>'/domain/permissions/'+slug;
export function renderTools(site,permissions,version,esc){
 const title=esc(site.title),slug=esc(site.slug),heading=`${title} · 브라우저 권한 도구`;
 return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading}</title><link rel="stylesheet" href="/domain/assets/style.css"><script src="/domain/assets/permission-tools.js" defer></script></head><body><main class="site"><a href="/domain">나래 도메인</a><h1>${heading}</h1>
 <p>이 화면은 나래 도메인이 제공합니다. 아래 버튼을 누른 기능만 브라우저에 요청합니다. 결과는 이 탭에만 남으며 서버나 연결된 기기로 자동 전송하지 않습니다.</p>
 <section class="panel" id="permission-tools" data-status-url="${toolPath(slug)}/status" data-version="${version}"><h2>허용된 기능</h2><div class="actions">${permissions.map(x=>`<button type="button" data-feature="${x}" disabled>${featureLabels[x]}</button>`).join('')}<button type="button" id="stop-capture" class="quiet" hidden>녹화·녹음 끝내기</button></div><p id="permission-status" role="status" aria-live="polite">설정을 확인하고 있습니다.</p><div id="permission-result"></div></section>
 <p><a href="/${slug}/">${title} 열기</a> · 음성은 파일로 저장한 뒤, 사이트가 파일 선택을 지원하면 직접 전달할 수 있습니다.</p></main></body></html>`;
}
