'use strict';
// One-owner access only. No provider, account, order, or credential-generation API.
const crypto=require('node:crypto'),path=require('node:path');
const {renderDeviceRegistry,DEVICE_TTL_MS,INVITE_MAX_MS,hash,hashOK,inviteOK}=require('./siteDeviceRegistry');
const COOKIE='__Host-kstock-site',TTL_MS=60*60*1000,WINDOW_MS=15*60*1000,MAX_FAILURES=5,MAX_SESSIONS=50;
const issue=(code,status)=>Object.assign(Error(code),{code,status});
const equal=(a,b)=>{if(typeof a!=='string'||typeof b!=='string')return false;
  const x=crypto.createHash('sha256').update(a).digest(),y=crypto.createHash('sha256').update(b).digest();return crypto.timingSafeEqual(x,y);};
function createPrivateSiteAccess({env={},now=Date.now,random=()=>crypto.randomBytes(24),testOnly=false,deviceRegistry=undefined}={}){
  const password=env.SITE_ACCESS_PASSWORD,secret=env.SITE_SESSION_SECRET;
  let origin=null;
  try{const u=new URL(env.SITE_PUBLIC_ORIGIN);if((u.protocol==='https:'||(testOnly===true&&u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname)))&&
    !u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash)origin=u.origin;}catch{}
  const mode=env.KSTOCK_DEVICE_ACCESS_MODE??'off';
  const baseReady=typeof secret==='string'&&Buffer.byteLength(secret)>=32&&Buffer.byteLength(secret)<=4096&&origin!==null;
  const passwordEnabled=baseReady&&['off','pairing'].includes(mode)&&typeof password==='string'&&password.length>=12&&Buffer.byteLength(password)<=1024;
  const deviceEnabled=baseReady&&['pairing','devices-only'].includes(mode);
  const enabled=passwordEnabled||deviceEnabled;
  const registry=deviceRegistry??(deviceEnabled?renderDeviceRegistry(env,now):null);
  const inviteHash=env.KSTOCK_DEVICE_PAIRING_TOKEN_HASH;
  const inviteUntil=Date.parse(env.KSTOCK_DEVICE_PAIRING_EXPIRES_AT??'');
  const hmac=(scope,value)=>crypto.createHmac('sha256',secret).update(scope+'\0'+value).digest('base64url');
  const verifier=passwordEnabled?crypto.scryptSync(password,hmac('password-salt',origin),32):null;
  const deviceMac=id=>hmac('registered-browser',origin+'\0'+id);
  const canPair=()=>{
    const current=now();
    return deviceEnabled&&hashOK(inviteHash)&&Number.isFinite(inviteUntil)&&inviteUntil>current&&inviteUntil-current<=INVITE_MAX_MS;
  };
  const sessions=new Map(),attempts=new Map();let totalFailures=0,globalUntil=0;
  const prune=()=>{const time=now();for(const [id,s]of sessions)if(time>=s.expiresAt)sessions.delete(id);
    for(const [id,a]of attempts)if(time>=a.until)attempts.delete(id);if(time>=globalUntil){totalFailures=0;globalUntil=time+WINDOW_MS;}};
  const ready=()=>{if(!enabled)throw issue('SITE_ACCESS_UNAVAILABLE',503);};
  const checkOrigin=(value,required=false)=>{ready();if((required&&value!==origin)||(value!==undefined&&value!==origin))throw issue('SITE_ORIGIN_REJECTED',403);};
  function session(cookie){
    ready();prune();if(typeof cookie!=='string'||cookie.length>8192)throw issue('SITE_AUTH_REQUIRED',401);
    const values=cookie.split(';').map(x=>x.trim()).filter(x=>x.startsWith(COOKIE+'='));
    if(values.length!==1)throw issue('SITE_AUTH_REQUIRED',401);
    const value=values[0].slice(COOKIE.length+1),match=/^([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/.exec(value);
    if(!match)throw issue('SITE_AUTH_REQUIRED',401);
    const id=match[1],registered=deviceEnabled&&equal(match[2],deviceMac(id));
    const s=registered?registry.get(id):passwordEnabled&&equal(match[2],hmac('session',id))?sessions.get(id):null;
    if(!s||now()>=s.expiresAt)throw issue('SITE_AUTH_REQUIRED',401);
    return {id,expiresAt:s.expiresAt,csrfToken:hmac(registered?'device-csrf':'csrf',id),...(registered?{registered:true}:{})};
  }
  function newId(){
    const bytes=random();if(!Buffer.isBuffer(bytes)||bytes.length!==24)throw issue('SITE_ACCESS_UNAVAILABLE',503);
    const id=bytes.toString('base64url');if(sessions.has(id))throw issue('SITE_ACCESS_UNAVAILABLE',503);
    return id;
  }
  const cookieValue=(id,mac,ttl)=>COOKIE+'='+id+'.'+mac+'; Path=/; Max-Age='+ttl/1000+'; Secure; HttpOnly; SameSite=Strict';
  return {enabled,origin,session,passwordEnabled,deviceEnabled,canPair,
    pair(token,requestOrigin){
      checkOrigin(requestOrigin,true);
      if(!canPair()||!inviteOK(token)||!equal(hash(token),inviteHash))throw issue('SITE_PAIR_TOKEN_INVALID',401);
      const id=newId(),{expiresAt}=registry.enroll(id,inviteHash,inviteUntil);
      return {cookie:cookieValue(id,deviceMac(id),DEVICE_TTL_MS),expiresAt};
    },
    login(value,peer,requestOrigin){
      if(!passwordEnabled)throw issue('SITE_PASSWORD_DISABLED',403);
      ready();checkOrigin(requestOrigin,true);prune();
      const key=typeof peer==='string'?peer:'unknown',a=attempts.get(key);
      if((a?.count??0)>=MAX_FAILURES||totalFailures>=20||(!a&&attempts.size>=1000))throw issue('SITE_LOGIN_RATE_LIMITED',429);
      const valid=typeof value==='string'&&value.length>0&&Buffer.byteLength(value)<=1024;
      const candidate=valid?crypto.scryptSync(value,hmac('password-salt',origin),32):null;
      if(!candidate||!crypto.timingSafeEqual(candidate,verifier)){
        attempts.set(key,{count:(a?.count??0)+1,until:a?.until??now()+WINDOW_MS});totalFailures++;
        throw issue('SITE_AUTH_REQUIRED',401);
      }
      attempts.delete(key);if(sessions.size>=MAX_SESSIONS)throw issue('SITE_SESSION_LIMIT',429);
      const id=newId(),expiresAt=now()+TTL_MS;sessions.set(id,{expiresAt});
      return {cookie:cookieValue(id,hmac('session',id),TTL_MS),expiresAt};
    },
    check(cookie,csrf,requestOrigin,{write=false}={}){const s=session(cookie);checkOrigin(requestOrigin,write);
      if(!equal(csrf,s.csrfToken))throw issue('SITE_CSRF_REJECTED',403);return s;},
    logout(cookie,csrf,requestOrigin){const s=this.check(cookie,csrf,requestOrigin,{write:true});
      if(s.registered)registry.revoke(s.id);else sessions.delete(s.id);},
    clearCookie:()=>COOKIE+'=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict'
  };
}
function installPrivateSite(app,{env={},access=createPrivateSiteAccess({env}),dist=path.resolve(__dirname,'../frontend/dist')}={}){
  const express=require('express'),{loginHtml,loginScript,loginCss}=require('./privateSiteLogin');
  const {deviceHtml,deviceJs,connectLink}=require('./siteDevicePage');
  const strictCsp="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  const deny=(res,error)=>{const status=[401,403,429,503].includes(error?.status)?error.status:503;
    if(status===429)res.set('Retry-After',String(WINDOW_MS/1000));return res.status(status).json({error:error?.code??'SITE_ACCESS_UNAVAILABLE'});};
  app.use((req,res,next)=>{res.set('Cache-Control','no-store');res.set('Vary','Cookie');res.set('X-Robots-Tag','noindex, nofollow, noarchive');
    res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');res.set('X-Frame-Options','DENY');
    res.set('Content-Security-Policy',"default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");next();});
  // Keep private trading/collection surfaces closed, even if a local-mode switch is supplied.
  for(const prefix of ['/api/paper','/api/observation'])app.use(prefix,(req,res)=>res.status(404).json({error:'NOT_FOUND'}));
  app.get('/healthz',(req,res)=>res.status(204).end());
  app.get('/login',(req,res)=>{try{access.session(req.headers.cookie);return res.redirect(303,'/');}catch{}
    res.set('Content-Security-Policy',strictCsp);
    const enrollment=access.canPair();
    res.status(access.enabled?200:503).type('html').send(access.deviceEnabled&&!access.passwordEnabled?
      deviceHtml(enrollment,{login:true}):loginHtml(access.enabled,enrollment?connectLink:''));});
  app.get('/connect',(req,res)=>{
    if(!access.deviceEnabled||Object.keys(req.query).length)return res.status(404).end();
    res.set('Content-Security-Policy',strictCsp);
    res.type('html').send(deviceHtml(access.canPair()));
  });
  app.get('/site-connect.js',(_req,res)=>access.deviceEnabled?res.type('application/javascript').send(deviceJs):res.status(404).end());
  app.get('/site-login.js',(req,res)=>res.type('application/javascript').send(loginScript));
  app.get('/site-login.css',(req,res)=>res.type('text/css').send(loginCss));
  const json=express.json({limit:'2kb',strict:true});
  app.post('/api/site-access/login',json,(req,res)=>{try{
    if(Object.keys(req.query).length||!req.body||Array.isArray(req.body)||Object.keys(req.body).length!==1||!Object.hasOwn(req.body,'password'))throw issue('SITE_INPUT_INVALID',403);
    const s=access.login(req.body.password,req.socket?.remoteAddress,req.headers.origin);
    res.set('Set-Cookie',s.cookie);res.json({expiresAt:new Date(s.expiresAt).toISOString()});
  }catch(e){deny(res,e);}finally{if(req.body&&typeof req.body==='object')delete req.body.password;}});
  app.post('/api/site-access/connect',json,(req,res)=>{try{
    if(!access.deviceEnabled||Object.keys(req.query).length||!req.body||Array.isArray(req.body)||
      Object.keys(req.body).length!==1||!Object.hasOwn(req.body,'token'))throw issue('SITE_INPUT_INVALID',403);
    const s=access.pair(req.body.token,req.headers.origin);
    res.set('Set-Cookie',s.cookie);res.json({registered:true,expiresAt:new Date(s.expiresAt).toISOString()});
  }catch(e){deny(res,e);}finally{if(req.body&&typeof req.body==='object')delete req.body.token;}});
  app.all(['/login','/connect','/site-connect.js','/site-login.js','/site-login.css','/healthz','/api/site-access/login','/api/site-access/connect'],(req,res)=>res.status(405).json({error:'METHOD_NOT_ALLOWED'}));
  app.use((error,req,res,next)=>{if(!['/api/site-access/login','/api/site-access/connect'].includes(req.path.toLowerCase().replace(/\/+$/,'')))return next(error);
    res.status(error.type==='entity.too.large'?413:400).json({error:'SITE_INPUT_INVALID'});});
  // Gate every route, including future routes and static fallbacks, before body parsing or providers.
  app.use((req,res,next)=>{try{
    const pathname=req.path.toLowerCase(),api=pathname==='/api'||pathname.startsWith('/api/');
    req.siteSession=access.session(req.headers.cookie);
    if(req.headers.origin!==undefined&&req.headers.origin!==access.origin)throw issue('SITE_ORIGIN_REJECTED',403);
    if((api&&pathname!=='/api/site-access/session')||!['GET','HEAD'].includes(req.method))access.check(req.headers.cookie,req.headers['x-site-csrf'],req.headers.origin,
      {write:!['GET','HEAD'].includes(req.method)});
    next();
  }catch(e){if(!/^\/api(?:\/|$)/i.test(req.path)&&e.status===401)return res.redirect(303,'/login');deny(res,e);}});
  app.get('/api/site-access/session',(req,res)=>res.json({expiresAt:new Date(req.siteSession.expiresAt).toISOString(),csrfToken:req.siteSession.csrfToken,...(req.siteSession.registered?{registered:true}:access.canPair()?{enrollmentAvailable:true}:{})}));
  app.post('/api/site-access/logout',(req,res)=>{try{access.logout(req.headers.cookie,req.headers['x-site-csrf'],req.headers.origin);
    res.set('Set-Cookie',access.clearCookie());res.set('Clear-Site-Data','"cache", "storage"');res.status(204).end();}catch(e){deny(res,e);}});
  const staticFiles=express.static(dist,{index:false,maxAge:0,etag:false,lastModified:false,setHeaders:res=>res.setHeader('Cache-Control','no-store')});
  return {access,serveApp(req,res,next){
    if(/^\/api(?:\/|$)/i.test(req.path))return next();
    if(!['GET','HEAD'].includes(req.method))return res.status(405).json({error:'METHOD_NOT_ALLOWED'});
    staticFiles(req,res,()=>res.sendFile('index.html',{root:dist,headers:{'Cache-Control':'no-store'}},error=>{if(error&&!res.headersSent)res.status(503).json({error:'SITE_UI_UNAVAILABLE'});}));
  }};
}
module.exports={createPrivateSiteAccess,installPrivateSite,COOKIE,TTL_MS,WINDOW_MS,MAX_FAILURES};
