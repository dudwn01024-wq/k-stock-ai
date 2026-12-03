'use strict';
require('./helpers/local-only.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createFavoriteStore,createFavoriteRefresh,registerFavoriteRoutes}=require('../services/stockFavorites');
const {normalizeDailyInvestor}=require('../services/kisDailyInvestor');
const makeQuota=require('./helpers/scheduled-quota-fixture.cjs');
const DAY='2026-12-03';
function fixture(t,opts={}){
  let now=Date.parse(DAY+'T16:10:00+09:00'),calls=[];
  const root=fs.realpathSync(os.tmpdir()),tmp=fs.mkdtempSync(path.join(root,'kstock-favorite-test-'));
  t.after(()=>{assert.equal(path.dirname(tmp),root);assert.ok(path.basename(tmp).startsWith('kstock-favorite-test-'));fs.rmSync(tmp,{recursive:true,force:true});});
  const directory=path.join(tmp,'list'),quota=makeQuota(t,()=>now);
  const open=()=>{const s=createFavoriteStore({directory,verifyStorage:()=>true,now:()=>now});assert.ok(s.open());return s;};
  const store=open(), build=s=>createFavoriteRefresh({enabled:true,startDate:DAY,store:s,quota,now:()=>now,
    calendar:()=>opts.calendar??'STANDARD_OPEN',canRun:()=>opts.canRun!==false,
    makeAdapter:authorize=>({availability:()=>({enabled:true}),query:async(symbol,input)=>{
      if(!authorize(symbol,input))throw Error('TEST_ONLY_SCOPE_REJECTED');
      const ticket=quota.reserveDailyClose({...input,symbol});calls.push(['supply',symbol]);
      quota.beforeHttp(ticket,'data');quota.finish(ticket);
      return normalizeDailyInvestor({rt_cd:'0',output:[{stck_bsop_date:input.targetDate.replaceAll('-',''),frgn_ntby_qty:'-20',orgn_ntby_qty:'0'}]},
        {symbol,targetDate:input.targetDate,observedAt:new Date(now).toISOString()});
    }}),
    readMarket:async symbol=>{calls.push(['market',symbol]);return {symbol,available:true,requestMarket:'J',requestPeriod:'D',requestAdjustment:'0',
      receivedAt:new Date(now).toISOString(),rows:[{date:opts.marketDate??new Date(now+9*3600000).toISOString().slice(0,10),close:1000,volume:0}]};},
    readNews:async symbol=>{calls.push(['news',symbol]);if(opts.newsFailure)throw Error('TEST_ONLY');return [{title:'TEST_ONLY',publisher:'TEST_ONLY',url:'javascript:alert(1)'}];},
    ...opts.override});
  return {store,build,open,quota,directory,calls,setClock:t=>{now=Date.parse(t);},advance:ms=>{now+=ms;}};
}
test('TEST_ONLY only registered favorites refresh market, volume, supply and news; restart preserves both results and attempt ledger',async t=>{
  const f=fixture(t);f.store.set('005930','TEST_ONLY 삼성',true);f.store.set('000660','TEST_ONLY SK',true);
  const r=f.build(f.store);await r.tick();f.advance(2500);await r.tick();
  assert.deepEqual(f.calls,[['supply','005930'],['market','005930'],['news','005930'],['supply','000660'],['market','000660'],['news','000660']]);
  const stored=f.open();assert.deepEqual(stored.items(),f.store.items());assert.equal(stored.items()[0].market.volume,0);
  assert.equal(stored.items()[0].supply.foreignerNet,-20);assert.equal(stored.items()[0].news.articles[0].url,null);
  f.advance(2500);await f.build(stored).tick();assert.equal(f.calls.length,6);
});
test('TEST_ONLY removing a favorite before its turn avoids calls, and an old lane cannot run under the favorites switch',async t=>{
  const f=fixture(t);f.store.set('005930','',true);f.store.set('000660','',true);f.store.set('035420','',true);
  const r=f.build(f.store);await r.tick();f.store.set('000660','',false);f.advance(2500);await r.tick();
  assert.deepEqual(f.calls,[['supply','005930'],['market','005930'],['news','005930'],['supply','035420'],['market','035420'],['news','035420']]);
  const old=fixture(t);old.store.set('005930','',true);
  old.quota.beginDailyClose({targetDate:DAY,sourceAnalysisId:'old-plan',symbols:['000660']});
  await old.build(old.store).tick();assert.deepEqual(old.calls,[]);
});
test('TEST_ONLY holiday, unknown calendar, disabled, outside window, manual scan, empty favorites and stale/failed sources fail closed',async t=>{
  for(const opts of [{calendar:'CLOSED'},{calendar:'UNKNOWN'},{canRun:false},{override:{enabled:false}}]){
    const f=fixture(t,opts);f.store.set('005930','',true);await f.build(f.store).tick();assert.deepEqual(f.calls,[]);
  }
  const stale=fixture(t,{marketDate:'2026-12-02',newsFailure:true});await stale.build(stale.store).tick();assert.deepEqual(stale.calls,[]);
  stale.store.set('005930','',true);stale.setClock(DAY+'T17:35:00+09:00');await stale.build(stale.store).tick();assert.deepEqual(stale.calls,[]);
  stale.setClock(DAY+'T16:10:00+09:00');await stale.build(stale.store).tick();
  const row=stale.store.items()[0];assert.equal(row.market,null);assert.equal(row.news,null);assert.equal(row.supply.status,'READY');
});
test('TEST_ONLY remove and re-add cannot exceed durable daily data-attempt limit',t=>{
  const f=fixture(t);for(let i=1;i<=21;i++){
    const code=String(i).padStart(6,'0');f.store.set(code,'',true);const row=f.store.items()[0];
    assert.equal(f.store.reserve(code,row.addedAt,DAY),i<=20);f.store.set(code,'',false);
  }
  const reopened=f.open();reopened.set('005930','',true);assert.equal(reopened.reserve('005930',reopened.items()[0].addedAt,DAY),false);
  assert.throws(()=>reopened.set('0067AZ','',true),{message:'FAVORITE_INPUT_INVALID'});
});
test('TEST_ONLY manual load waits for the scheduled window and shares its durable cap without supply calls',async t=>{
  const f=fixture(t,{marketDate:'2026-12-02'}),r=f.build(f.store);
  f.store.set('005930','TEST_ONLY',true);
  assert.equal(await r.loadNow('000660'),'FAVORITE_NOT_REGISTERED');
  assert.equal(await r.loadNow('005930'),'FAVORITE_WAIT_FOR_SCHEDULE');
  assert.deepEqual(f.calls,[]);
  f.setClock(DAY+'T17:30:00+09:00');
  assert.equal(await r.loadNow('005930'),'LOADED');
  assert.deepEqual(f.calls,[['market','005930'],['news','005930']]);
  const stored=f.open(),row=stored.items()[0];
  assert.equal(row.market,null);assert.equal(row.referenceMarket.date,'2026-12-02');
  assert.equal(row.news.date,DAY);assert.equal(row.supply,null);
  stored.set('005930','',false);stored.set('005930','TEST_ONLY',true);
  assert.equal(await f.build(stored).loadNow('005930'),'FAVORITE_ALREADY_ATTEMPTED');
  assert.equal(f.calls.length,2);
});
test('TEST_ONLY later scheduled reading still refreshes the next session and removes no old data',async t=>{
  const f=fixture(t),r=f.build(f.store);
  f.store.set('005930','',true);
  f.setClock(DAY+'T17:35:00+09:00');assert.equal(await r.loadNow('005930'),'LOADED');
  assert.equal(f.store.items()[0].market.date,DAY);
  assert.equal(await r.loadNow('005930'),'ALREADY_CURRENT');
  f.setClock('2026-12-04T16:10:00+09:00');await r.tick();
  assert.deepEqual(f.calls.slice(2),[['supply','005930'],['market','005930'],['news','005930']]);assert.equal(f.store.items()[0].market.date,'2026-12-04');
});
test('TEST_ONLY favorites API uses existing private login and CSRF; reading it never refreshes external data',async t=>{
  const express=require('express'),{createPrivateSiteAccess,installPrivateSite}=require('../services/privateSiteAccess');
  const f=fixture(t),app=express(),origin='https://private.example.test';
  const password='TEST_ONLY_PASSWORD_LONG',access=createPrivateSiteAccess({env:{SITE_ACCESS_PASSWORD:password,
    SITE_SESSION_SECRET:'TEST_ONLY_SK_'.repeat(3),SITE_PUBLIC_ORIGIN:origin}});
  installPrivateSite(app,{access});app.use(express.json());registerFavoriteRoutes(app,{store:f.store,refresh:f.build(f.store)});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
  const base='http://127.0.0.1:'+server.address().port+'/api/stock/favorites';
  const cookie=access.login(password,'TEST_ONLY',origin).cookie.split(';')[0],csrf=access.session(cookie).csrfToken;
  assert.equal((await fetch(base)).status,401);assert.equal((await fetch(base,{headers:{cookie}})).status,403);
  const headers={cookie,origin,'X-Site-CSRF':csrf,'Content-Type':'application/json'};
  const put=(sym,body)=>fetch(base+'/'+sym,{method:'PUT',headers,body:JSON.stringify(body)});
  assert.equal((await put('bad',{enabled:true})).status,400);
  assert.equal((await put('005930',{enabled:true,unauthorized:1})).status,400);
  assert.equal((await put('005930',{enabled:true,name:'TEST_ONLY'})).status,200);
  assert.deepEqual((await (await fetch(base,{headers})).json()).items.map(x=>x.symbol),['005930']);
  const url=base+'/005930/load';
  assert.equal((await fetch(url,{method:'POST'})).status,401);
  assert.equal((await fetch(url,{method:'POST',headers:{cookie,origin}})).status,403);
  assert.equal((await fetch(url,{method:'POST',headers})).status,409);assert.deepEqual(f.calls,[]);
  f.setClock(DAY+'T17:45:00+09:00');
  const loaded=await fetch(url,{method:'POST',headers});assert.equal(loaded.status,200);
  assert.equal((await loaded.json()).items[0].market.close,1000);
  assert.equal((await put('005930',{enabled:false})).status,200);
  assert.deepEqual((await (await fetch(base,{headers})).json()).items,[]);
  assert.deepEqual(f.calls,[['market','005930'],['news','005930']]);
});
