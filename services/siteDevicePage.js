'use strict';
const deviceHtml=(canEnroll=false)=>'<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>K-Stock AI · 기기 연결</title><link rel="stylesheet" href="/site-login.css"></head><body><main><h1>K-Stock AI</h1><p>연결한 브라우저에서만 K-Stock을 열 수 있어요.</p>'+
  (canEnroll?'<p>이 브라우저를 연결하면 다음부터 비밀번호 없이 바로 열려요.</p><button id="connect" type="button" disabled>이 브라우저 연결</button><p id="pair-status" role="status" aria-live="polite"></p><script src="/site-connect.js" defer></script>':'<p>아직 연결되지 않은 브라우저예요. 새 일회용 연결 링크로 접속해 주세요.</p>')+
  '</main></body></html>';
const deviceJs=`'use strict';
const button=document.getElementById('connect'),message=document.getElementById('pair-status');
let token=window.location.hash.slice(1);
window.history.replaceState(null,'','/connect');
if(!/^[A-Za-z0-9_-]{43}$/.test(token)){
  token='';message.textContent='일회용 연결 링크가 필요해요.';
}else button.disabled=false;
button.addEventListener('click',async()=>{
  if(!token||button.disabled)return;
  button.disabled=true;message.textContent='브라우저를 연결하는 중이에요.';
  try{
    const res=await fetch('/api/site-access/connect',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
    if(res.ok){token='';window.location.replace('/');return;}
    if(res.status===401||res.status===403){
      token='';message.textContent='링크가 만료됐거나 이미 사용됐어요. 새 링크로 열어 주세요.';
    }else if(res.status===429){
      token='';message.textContent='더 연결할 수 없어요. 먼저 기존 브라우저의 연결을 해제해 주세요.';
    }else{message.textContent='지금 연결하지 못했어요. 잠시 후 다시 눌러 주세요.';button.disabled=false;}
  }catch{message.textContent='인터넷 연결을 확인하고 다시 눌러 주세요.';button.disabled=false;}
});`;
module.exports={deviceHtml,deviceJs};
