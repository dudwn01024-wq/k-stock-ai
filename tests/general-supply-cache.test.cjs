'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createGeneralSupplyCache}=require('../services/generalSupplyCache');
const {normalizeDailyInvestor,assessDailyInvestor}=require('../services/kisDailyInvestor');
const date='2026-12-07', observedAt=date+'T08:40:00Z';
const ready=(symbol='000001')=>assessDailyInvestor(normalizeDailyInvestor({rt_cd:'0',output:[{stck_bsop_date:'20261207',frgn_ntby_qty:'15',orgn_ntby_qty:'-5'}]},{symbol,targetDate:date,observedAt}),{now:Date.parse(observedAt),scoreEnabled:true});
test('general cache shares only verified exact-symbol and same-day supply across restarts',t=>{
 let at=Date.parse(observedAt), online=true;
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ktest-general-supply-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const opts={directory,storageReady:()=>online,now:()=>at};
 const c=createGeneralSupplyCache(opts), assessment=ready();
 assert.equal(c.reuseContext(),null);
 assert.deepEqual(c.publish(new Map([['000001',{...assessment,unexpected:'do not save'}]])),{saved:true,count:1});
 assert.match(c.reuseContext(),/^[0-9a-f]{64}$/);
 const fresh=createGeneralSupplyCache(opts);
 assert.equal(fresh.reuseContext(),c.reuseContext());
 assert.equal(fresh.resolve('000001',date).netSupplyTotal,10);
 assert.equal(fresh.resolve('000002',date),null);
 assert.equal(fresh.resolve('000001','2026-12-04'),null);
 assert.doesNotMatch(fs.readFileSync(path.join(directory,'verified-general-supply.json'),'utf8'),/do not save/);
 online=false;assert.equal(fresh.resolve('000001',date),null);
 online=true; at+=86400000;
 assert.equal(fresh.resolve('000001','2026-12-08'),null);
 assert.deepEqual(fresh.publish(new Map([['000001',assessment]])),{saved:false,count:0});
});
test('corrupt or mismatched data cannot become a current reading',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ktest-general-invalid-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const c=createGeneralSupplyCache({directory,storageReady:()=>true,now:()=>Date.parse(observedAt)});
 assert.equal(c.publish(new Map([['000002',ready()]])).saved,false);
 assert.equal(c.publish(new Map([['000001',{...ready(),netSupplyTotal:999}]])).saved,false);
 fs.writeFileSync(path.join(directory,'verified-general-supply.json'),JSON.stringify({date,version:1,rows:[{symbol:'000001',status:'READY'}]}));
 assert.equal(c.resolve('000001',date),null);
});


test('detail endpoint and screen share persisted same-day supply without changing the list or creating a price plan',async t=>{
 const {registerLatestKisRecommendations}=require('../services/kisAutonomousRecommendations');
 const {reconcileDetailSupply}=await import('../frontend/src/utils/detailSupply.js');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'ktest-detail-shared-supply-'));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 let at=Date.parse(observedAt),route;
 const opts={directory,storageReady:()=>true,now:()=>at};
 assert.equal(createGeneralSupplyCache(opts).publish(new Map([['000001',ready()]])).saved,true);
 const cache=createGeneralSupplyCache(opts),old={assessment:null,projection:{symbol:'000001'},currentSupplyState:'CLOSED',recommendations:[{symbol:'000001',score:3}],historical:true};
 const app={get:(p,h)=>{assert.equal(p,'/api/stock/recommendations/latest-kis');route=h;}};
 let resolver=(symbol,day)=>cache.resolve(symbol,day);
 registerLatestKisRecommendations(app,{latest:()=>old},{readDetailSupply:(...args)=>resolver(...args),now:()=>at});
 function get(query){let type,status=200,payload;
   const response={set:(k,v)=>{if(k==='Cache-Control')type=v;},status:c=>{status=c;return response;},json:x=>{payload=x;}};
   route({query},response);assert.equal(type,'no-store');return {status,payload};
 }
 assert.equal(get({}).payload,old);
 assert.equal(get({symbol:'000002'}).payload,old);
 const shared=get({symbol:'000001'}).payload;assert.equal(shared.assessment.netSupplyTotal,10);
 assert.equal(shared.assessment.observedAt,observedAt);assert.equal(shared.projection,null);assert.equal(shared.recommendations,old.recommendations);
 const base={symbol:'000001',quote:{currentPrice:130},strategy:{entryPrice:100,dataMetadata:{daily:{sourceBusinessDate:date}},supplyAssessment:shared.assessment,
    technicalAssessment:{conditions:{trend:{status:'FAVORABLE'}}},marketAssessment:{conditions:{supply:{status:'NEUTRAL'}}}}};
 const result=reconcileDetailSupply(base,shared,()=>assert.fail('No provider or stale strategy projection'));
 assert.equal(result.quote.supplyPresentation.available,true);assert.equal(result.quote.supplyDate,date);
 assert.equal(result.quote.foreignerNet,15);assert.equal(result.strategy.institutionNet,-5);
 assert.equal(result.strategy.entryPrice,100);assert.equal(result.strategy.tradeSignal,'WAIT');
 const stale=reconcileDetailSupply({...base,strategy:{...base.strategy,supplyAssessment:null}},shared,()=>assert.fail('No stale projection'));
 assert.equal(stale.strategy.entryPrice,null);
 resolver=()=>ready('000002');assert.equal(get({symbol:'000001'}).payload,old);
 resolver=()=>({...ready(),netSupplyTotal:1000});assert.equal(get({symbol:'000001'}).payload,old);
 resolver=()=>ready();at+=86400000;assert.equal(get({symbol:'000001'}).payload,old);
});
