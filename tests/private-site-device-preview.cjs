'use strict';
require('./helpers/local-only.cjs');
const express=require('express'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createDeviceRegistry,hash}=require('../services/siteDeviceRegistry');
const {createPrivateSiteAccess,installPrivateSite}=require('../services/privateSiteAccess');
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kstock-test-device-preview-'));
const token=crypto.randomBytes(32).toString('base64url');
const app=express(),server=app.listen(0,'127.0.0.1',()=>{
  const origin='http://127.0.0.1:'+server.address().port;
  const access=createPrivateSiteAccess({testOnly:true,env:{SITE_SESSION_SECRET:'TEST_ONLY_LOCAL_DEVICE_'.repeat(3),SITE_PUBLIC_ORIGIN:origin,
    KSTOCK_DEVICE_ACCESS_MODE:'devices-only',KSTOCK_DEVICE_PAIRING_TOKEN_HASH:hash(token),
    KSTOCK_DEVICE_PAIRING_EXPIRES_AT:new Date(Date.now()+15*60000).toISOString()},
    deviceRegistry:createDeviceRegistry({directory:path.join(root,'registry'),verifyStorage:()=>true})});
  const site=installPrivateSite(app,{access,dist:path.resolve(__dirname,'../frontend/dist')});
  app.get('/api/runtime-config',(_q,s)=>s.json({mode:'public',paperEnabled:false}));
  app.get('/api/stock/recommendation-mode',(_q,s)=>s.json({universeMode:'expanded500',expandedEnabled:true,settings:{aiEnabled:false}}));
  app.get('/api/stock/favorites',(_q,s)=>s.json({items:[],max:20,refresh:{enabled:false}}));
  app.all('/api/*',(_q,s)=>s.status(418).json({error:'TEST_ONLY_NO_EXTERNAL_DATA'}));app.use(site.serveApp);
  console.log(origin+'/connect#'+token);
});
server.on('close',()=>{if(path.basename(root).startsWith('kstock-test-device-preview-'))fs.rmSync(root,{recursive:true,force:true});});
setTimeout(()=>{server.closeAllConnections();server.close();},150000).unref();
