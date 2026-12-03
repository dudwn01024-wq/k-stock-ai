'use strict';
const connectLink='<p><a href="/connect">일회용 연결 코드 입력</a></p>';
const deviceHtml=(canEnroll=false,{login=false}={})=>'<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>K-Stock AI · 기기 연결</title><link rel="stylesheet" href="/site-login.css"></head><body><main><h1>K-Stock AI</h1><p>연결한 앱이나 브라우저에서만 K-Stock을 열 수 있어요.</p>'+
  (canEnroll?(login?connectLink:'<p>한 번 연결하면 다음부터 비밀번호 없이 바로 열려요.</p><form id="pair-form"><div id="pair-code-entry" hidden><label for="pair-code">일회용 연결 코드</label><input id="pair-code" type="password" maxlength="43" autocomplete="off" autocapitalize="off" spellcheck="false" disabled></div><button id="connect" type="submit" disabled>이 브라우저 연결</button></form><p id="pair-status" role="status" aria-live="polite"></p><script src="/site-connect.js" defer></script>'):
    '<p>아직 연결되지 않았어요. 새 일회용 연결 링크나 코드가 필요해요.</p>')+
  '</main></body></html>';
const deviceJs=`'use strict';
const form=document.getElementById('pair-form'),button=document.getElementById('connect'),message=document.getElementById('pair-status');
const input=document.getElementById('pair-code'),entry=document.getElementById('pair-code-entry');
const valid=value=>/^[A-Za-z0-9_-]{43}$/.test(value);
let token=window.location.hash.slice(1);
if(window.location.hash)window.history.replaceState(null,'','/connect');
if(!valid(token)){
  token='';entry.hidden=false;input.disabled=false;button.textContent='이 기기 연결';
  input.addEventListener('input',()=>{button.disabled=!valid(input.value.trim());message.textContent='';});
}else button.disabled=false;
form.addEventListener('submit',async event=>{
  event.preventDefault();
  const candidate=token||input.value.trim();
  if(button.disabled||!valid(candidate))return;
  button.disabled=true;input.disabled=true;message.textContent='연결하는 중이에요.';
  try{
    const res=await fetch('/api/site-access/connect',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({token:candidate})});
    if(res.ok){token='';input.value='';window.location.replace('/');return;}
    if(res.status===401||res.status===403){
      const wasLink=Boolean(token);token='';input.value='';entry.hidden=false;input.disabled=false;button.textContent='이 기기 연결';
      message.textContent=wasLink?'링크가 만료됐거나 이미 사용됐어요. 새 링크나 코드가 필요해요.':'코드가 맞지 않거나 이미 사용됐어요. 확인 후 다시 입력해 주세요.';
    }else if(res.status===429){
      token='';input.value='';message.textContent='더 연결할 수 없어요. 먼저 기존 기기의 연결을 해제해 주세요.';
    }else{message.textContent='지금 연결하지 못했어요. 잠시 후 다시 눌러 주세요.';input.disabled=Boolean(token);button.disabled=false;}
  }catch{message.textContent='인터넷 연결을 확인하고 다시 눌러 주세요.';input.disabled=Boolean(token);button.disabled=false;}
});`;
module.exports={deviceHtml,deviceJs,connectLink};
