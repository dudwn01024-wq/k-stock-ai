'use strict';
// A trusted Render disk is required for device enrollment and revocation.
// This module never stores the original invitation, cookie, password, or KIS data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const DEVICE_TTL_MS=90*24*60*60*1000,INVITE_MAX_MS=60*60*1000,MAX_DEVICES=5,MAX_USED=64,MAX_BYTES=8192;
const hash=x=>crypto.createHash('sha256').update(x,'utf8').digest('hex');
const idOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{32}$/.test(x);
const hashOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const inviteOK=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const recordOK=(obj,max)=>obj!==null&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length<=max&&
  Object.entries(obj).every(([k,expiry])=>hashOK(k)&&Number.isSafeInteger(expiry)&&expiry>0);
const fail=(code,status)=>Object.assign(Error(code),{code,status});

function createDeviceRegistry({directory,verifyStorage=()=>false,now=Date.now}={}){
  function check(){
    if(!directory||!verifyStorage())throw fail('SITE_DEVICE_STORAGE_UNAVAILABLE',503);
    if(!fs.existsSync(directory))try{fs.mkdirSync(directory,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
    const stat=fs.lstatSync(directory);
    if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(directory)!==path.resolve(directory)||
      process.platform!=='win32'&&(stat.mode&0o077)!==0)throw fail('SITE_DEVICE_STORAGE_UNAVAILABLE',503);
    return path.join(directory,'registry.json');
  }
  function load(){
    const file=check();let st;
    try{st=fs.lstatSync(file);}catch(e){
      if(e.code==='ENOENT')return {file,state:{version:1,devices:{},used:{}}};throw e;
    }
    if(!st.isFile()||st.isSymbolicLink()||st.size>MAX_BYTES)throw fail('SITE_DEVICE_STORAGE_UNAVAILABLE',503);
    const state=JSON.parse(fs.readFileSync(file,'utf8'));
    if(state?.version!==1||!recordOK(state.devices,MAX_DEVICES)||!recordOK(state.used,MAX_USED))
      throw fail('SITE_DEVICE_STORAGE_UNAVAILABLE',503);
    return {file,state};
  }
  function persist(file,state){
    const body=JSON.stringify(state);
    if(Buffer.byteLength(body)>MAX_BYTES)throw fail('SITE_DEVICE_STORAGE_UNAVAILABLE',503);
    const tmp=file+'.'+crypto.randomUUID()+'.tmp';
    try{
      const fd=fs.openSync(tmp,'wx',0o600);
      try{fs.writeFileSync(fd,body,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      fs.renameSync(tmp,file);
      if(process.platform==='linux'){
        const fd=fs.openSync(directory,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      }
    }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
  }
  return {
    get(id){
      if(!idOK(id))return null;
      const expiry=load().state.devices[hash(id)];return expiry>now()?{expiresAt:expiry}:null;
    },
    enroll(id,digest,inviteExpiresAt){
      const time=now();
      if(!idOK(id)||!hashOK(digest)||!Number.isSafeInteger(inviteExpiresAt)||inviteExpiresAt<=time||inviteExpiresAt-time>INVITE_MAX_MS)
        throw fail('SITE_PAIR_TOKEN_INVALID',401);
      const {file,state}=load(),key=hash(id);
      if(Object.hasOwn(state.used,digest))throw fail('SITE_PAIR_TOKEN_INVALID',401);
      for(const [k,expiry] of Object.entries(state.devices))if(expiry<=time)delete state.devices[k];
      // Keep consumed invitation hashes until the device TTL has elapsed, not only until the current deployment's invite expires.
      for(const [k,expiry] of Object.entries(state.used))if(expiry<=time)delete state.used[k];
      if(Object.keys(state.devices).length>=MAX_DEVICES||Object.keys(state.used).length>=MAX_USED||Object.hasOwn(state.devices,key))
        throw fail('SITE_DEVICE_LIMIT',429);
      const expiresAt=time+DEVICE_TTL_MS;
      state.devices[key]=expiresAt;state.used[digest]=expiresAt;
      // One synchronous transaction on the app's single attached disk; a restart cannot replay a successful invite.
      persist(file,state);
      return {expiresAt};
    },
    revoke(id){
      if(!idOK(id))throw fail('SITE_AUTH_REQUIRED',401);
      const {file,state}=load(),key=hash(id);
      if(!Object.hasOwn(state.devices,key))return;
      delete state.devices[key];persist(file,state);
    }
  };
}
function renderDeviceRegistry(env,now){
  const dir='/var/data/k-stock-device-registry-v1';
  return createDeviceRegistry({directory:dir,now,verifyStorage:()=>{
    if(process.platform!=='linux'||env.RENDER!=='true'||env.RENDER_SERVICE_ID!=='srv-dajs02p42hec73fn02h0')return false;
    try{const base='/var/data',st=fs.lstatSync(base);
      return st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(base)===base&&
        fs.readFileSync('/proc/self/mountinfo','utf8').split('\n').some(l=>l.split(' ')[4]===base);
    }catch{return false;}
  }});
}
module.exports={createDeviceRegistry,renderDeviceRegistry,DEVICE_TTL_MS,INVITE_MAX_MS,hash,hashOK,inviteOK};
