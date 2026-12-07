'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createReportSupply}=require('../services/afterCloseDiscordSupply');
const {normalizeDailyInvestor}=require('../services/kisDailyInvestor');
const day='2026-12-07', readyAt=day+'T08:36:00Z';
const symbols=Array.from({length:40},(_,i)=>({symbol:String(i+1).padStart(6,'0')}));
function harness({at=readyAt,quotes=0,fail=false,mixed=false}={}){
  let calls=0,reserved=0;
  const quota={status:()=>({ready:true,rollbackProtection:'VERIFIED_V3_ANCHOR',queriesReservedToday:quotes,httpReservedToday:quotes*2,leaseActive:false,nextAt:0}),
    beginAfterClose:x=>{reserved++;assert.equal(x.symbols.length,40);assert.equal(x.targetDate,day);}};
  const seller=createReportSupply({env:{},quota,now:()=>Date.parse(at),sleep:async()=>{},factory:({authorize})=>({
    availability:()=>({enabled:true}),query:async(s,i)=>{
      assert.ok(authorize(s,i));assert.equal(authorize('999999',i),false);calls++;if(fail||(mixed&&calls>=3))throw Error('fixture');
      return normalizeDailyInvestor({rt_cd:'0',output:[{stck_bsop_date:(mixed?calls===2:calls===1)?'20261204':'20261207',frgn_ntby_qty:'20',orgn_ntby_qty:'30'}]},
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

test('supply audit separates wrong date, failed lookups, and a short input universe',async()=>{
  let d;
  const normal=harness();await normal.seller.collect(symbols,'fixture',x=>d=x);
  assert.deepEqual(d,{attempted:40,ready:39,dateMismatch:1,unavailable:0,requestFailures:0,unattempted:0,stop:'COMPLETE'});
  const failing=harness({fail:true});await failing.seller.collect(symbols,'fixture',x=>d=x);
  assert.deepEqual(d,{attempted:3,ready:0,dateMismatch:0,unavailable:0,requestFailures:3,unattempted:37,stop:'ERROR_LIMIT'});
  const short=harness();await short.seller.collect(symbols.slice(0,39),'fixture',x=>d=x);
  assert.deepEqual(d,{attempted:0,ready:0,dateMismatch:0,unavailable:0,requestFailures:0,unattempted:39,stop:'INVALID_TARGETS'});
});

test('mixed supply attempts distinguish unattempted rows after early stop',async()=>{
 const h=harness({mixed:true});let d;const m=await h.seller.collect(symbols,'fixture',x=>d=x);
 assert.equal(m.size,1);assert.deepEqual(d,{attempted:5,ready:1,dateMismatch:1,unavailable:0,requestFailures:3,unattempted:35,stop:'ERROR_LIMIT'});
});


test('manual fallback can collect just the missing symbols at 21:00, only on a configured trading date',async()=>{
  const now=()=>Date.parse(day+'T12:00:00Z');let blocked=true,calls=0;
  const manual=createReportSupply({manual:true,calendar:d=>!blocked&&d===day,now,sleep:async()=>{},
    quota:{status:()=>({ready:true,rollbackProtection:'VERIFIED_V3_ANCHOR',queriesReservedToday:40,httpReservedToday:80,nextAt:0}),
      beginAfterClose:scope=>{assert.equal(scope.manual,true);assert.equal(scope.symbols.length,2);}},
    factory:({authorize})=>({availability:()=>({enabled:true}),query:async(symbol,scope)=>{
      calls++;assert.ok(authorize(symbol,scope));
      return normalizeDailyInvestor({rt_cd:'0',output:[{stck_bsop_date:'20261207',frgn_ntby_qty:'20',orgn_ntby_qty:'30'}]},
        {symbol,targetDate:day,observedAt:new Date(now()).toISOString()});
    }})});
  assert.equal((await manual.collect(symbols.slice(0,2),'manual')).size,0);assert.equal(calls,0);
  blocked=false;assert.equal((await manual.collect(symbols.slice(0,2),'manual')).size,2);assert.equal(calls,2);
});
