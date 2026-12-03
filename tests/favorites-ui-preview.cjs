'use strict';
require('./helpers/local-only.cjs');
const express=require('express'),path=require('node:path');
const {installPrivateSite,createPrivateSiteAccess}=require('../services/privateSiteAccess');
const app=express();
const server=app.listen(0,'127.0.0.1',()=>{
 const origin='http://127.0.0.1:'+server.address().port;
 const access=createPrivateSiteAccess({env:{SITE_ACCESS_PASSWORD:'TEST_ONLY_LOCAL_UI_PASSWORD',SITE_SESSION_SECRET:'TEST_ONLY_UI_'.repeat(3),SITE_PUBLIC_ORIGIN:origin},testOnly:true});
 const site=installPrivateSite(app,{access,dist:path.resolve(__dirname,'../frontend/dist')});
 app.use(express.json());
 const result={runId:'TEST_ONLY_BROWSER_RUN',status:'COMPLETED',recommendations:[{symbol:'005930',stockName:'TEST_ONLY 추천 카드',
  strategy:{trendPassed:true,volumePassed:true,supplyPassed:true},grade:'WATCH_CANDIDATE',score:3}],stats:{universeCount:500,finalCandidateCount:1}};
 const items=new Map();let starts=0;
 app.get('/api/runtime-config',(_q,s)=>s.json({mode:'public',paperEnabled:false}));
 app.get('/api/stock/recommendation-mode',(_q,s)=>s.json({universeMode:'expanded500',expandedEnabled:true,settings:{aiEnabled:false}}));
 app.get('/api/stock/recommendations/latest-kis',(_q,s)=>s.json({status:'STORED',provider:'KIS_DAILY_INVESTOR',
   recommendations:[{...result.recommendations[0],stockName:'TEST_ONLY AUTOMATIC SHOULD NOT DISPLAY'}]}));
 app.post('/api/stock/recommendation-runs',(_q,s)=>{starts++;s.json(result);});
 const view=()=>({items:[...items.values()],max:20,refresh:{enabled:false,ready:false,date:'2026-12-03'}});
 app.get('/api/stock/favorites',(_q,s)=>s.json(view()));
 app.put('/api/stock/favorites/:symbol',(q,s)=>{const symbol=q.params.symbol;if(!/^\d{6}$/.test(symbol))return s.status(400).end();
   if(q.body.enabled)items.set(symbol,{symbol,name:'TEST_ONLY 즐겨찾기',market:null,supply:null,news:null});else items.delete(symbol);s.json(view());});
 app.get('/api/test-only-count',(_q,s)=>s.json({starts}));
 app.all('/api/*',(q,s)=>s.status(418).json({error:'TEST_ONLY NO EXTERNAL DATA',path:q.path}));
 app.use(site.serveApp);
 console.log(origin);
});
setTimeout(()=>server.close(),180000).unref();
