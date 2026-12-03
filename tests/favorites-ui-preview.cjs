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
 const day='2026-12-03',stamp='2026-12-03T09:31:00Z',quoteMeta={source:'KIS_CURRENT_QUOTE',sourceBusinessDate:null,receivedAt:stamp};
 const dailyMeta={source:'KIS_DAILY_OHLCV',sourceBusinessDate:day,receivedAt:stamp};
 const supplyMeta={source:'KIS_DAILY_INVESTOR',sourceBusinessDate:day,receivedAt:stamp};
 Object.assign(result.recommendations[0],{dataMetadata:{price:quoteMeta},supplyAssessment:{source:'KIS_DAILY_INVESTOR',sourceTradeDate:day,status:'READY'},
   strategy:{...result.recommendations[0].strategy,currentPrice:1234,priceBasis:'KIS_DAILY_CLOSE',dataMetadata:{price:dailyMeta,volume:dailyMeta,supply:supplyMeta},
     volumeAssessment:{status:'COMPLETED_PASS',partial:false,observedAt:stamp,sourceBusinessDate:day}}});
 const items=new Map();let starts=0;
 app.get('/api/stock/search',(q,s)=>q.query.query==='삼성전자'?s.json({symbol:'005930',stockName:'삼성전자'}):s.status(404).end());
 app.post('/api/stock/favorites/:symbol/load',(q,s)=>{const item=items.get(q.params.symbol);if(!item)return s.status(404).end();
   item.market={date:day,receivedAt:stamp,close:1234,volume:5678};
   item.news={date:day,receivedAt:stamp,articles:[{title:'TEST_ONLY 테스트 뉴스',publisher:'TEST_ONLY',date:day,url:null}]};
   return s.json({...view(),outcome:'LOADED'});
 });
 app.get('/api/runtime-config',(_q,s)=>s.json({mode:'public',paperEnabled:false}));
 app.get('/api/stock/recommendation-mode',(_q,s)=>s.json({universeMode:'expanded500',expandedEnabled:true,settings:{aiEnabled:false}}));
 app.get('/api/stock/recommendations/latest-kis',(_q,s)=>s.json({status:'STORED',provider:'KIS_DAILY_INVESTOR',
   recommendations:[{...result.recommendations[0],stockName:'TEST_ONLY AUTOMATIC SHOULD NOT DISPLAY'}]}));
 app.post('/api/stock/recommendation-runs',(_q,s)=>{starts++;s.json(result);});
 const view=()=>({items:[...items.values()],max:20,refresh:{enabled:false,ready:false,date:'2026-12-03',manualAvailable:true}});
 app.get('/api/stock/favorites',(_q,s)=>s.json(view()));
 app.put('/api/stock/favorites/:symbol',(q,s)=>{const symbol=q.params.symbol;if(!/^\d{6}$/.test(symbol))return s.status(400).end();
   if(q.body.enabled)items.set(symbol,{symbol,name:q.body.name||'TEST_ONLY 즐겨찾기',market:null,supply:null,news:null});else items.delete(symbol);s.json(view());});
 app.get('/api/test-only-count',(_q,s)=>s.json({starts}));
 app.all('/api/*',(q,s)=>s.status(418).json({error:'TEST_ONLY NO EXTERNAL DATA',path:q.path}));
 app.use(site.serveApp);
 console.log(origin);
});
setTimeout(()=>server.close(),180000).unref();
