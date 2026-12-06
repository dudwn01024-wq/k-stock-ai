'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createReportSupply}=require('../services/afterCloseDiscordSupply');
const {normalizeDailyInvestor}=require('../services/kisDailyInvestor');
const day='2026-12-07', readyAt=day+'T08:36:00Z';
const symbols=Array.from({length:40},(_,i)=>({symbol:String(i+1).padStart(6,'0')}));
function harness({at=readyAt,quotes=0,fail=false}={}){
  let calls=0,reserved=0;
  const quota={status:()=>({ready:true,rollbackProtection:'VERIFIED_V3_ANCHOR',queriesReservedToday:quotes,httpReservedToday:quotes*2,leaseActive:false,nextAt:0}),
    beginAfterClose:x=>{reserved++;assert.equal(x.symbols.length,40);assert.equal(x.targetDate,day);}};
  const seller=createReportSupply({env:{},quota,now:()=>Date.parse(at),sleep:async()=>{},factory:({authorize})=>({
    availability:()=>({enabled:true}),query:async(s,i)=>{
      assert.ok(authorize(s,i));assert.equal(authorize('999999',i),false);calls++;if(fail)throw Error('fixture');
      return normalizeDailyInvestor({rt_cd:'0',output:[{stck_bsop_date:calls===1?'20261204':'20261207',frgn_ntby_qty:'20',orgn_ntby_qty:'30'}]},
        {symbol:s,targetDate:day,observedAt:readyAt});}
  })});
  return {seller,counts:()=>({calls,reserved})};
}
test('shared quota reserves only 40 candidates and ignores yesterday supply',async()=>{
 const h=harness();const m=await h.seller.collect(symbols,'fixture');
 assert.equal(m.size,39);assert.equal(m.has(symbols[0].symbol),false);assert.equal(m.get(symbols[1].symbol).screeningPassed,true);
 assert.deepEqual(h.counts(),{calls:40,reserved:1});
});
test('outside the report window, short or ineligible scope, and exhausted quota do not call KIS',async()=>{
 for(const [options,scope] of [[{at:day+'T08:15:00Z'},symbols],[{quotes:571},symbols],[{},symbols.slice(0,39)]]){
  const h=harness(options);assert.equal((await h.seller.collect(scope,'fixture')).size,0);assert.deepEqual(h.counts(),{calls:0,reserved:0});
 }
});
test('three consecutive errors stop without retrying any symbol',async()=>{
 const h=harness({fail:true});assert.equal((await h.seller.collect(symbols,'fixture')).size,0);assert.deepEqual(h.counts(),{calls:3,reserved:1});
});
