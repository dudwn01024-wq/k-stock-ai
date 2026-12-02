
'use strict';
require('./helpers/local-only.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {setTimeout:delay}=require('node:timers/promises');
const {createScreeningSnapshotReuse,createKisRecommendationFastScreen}=require('../services/kisRecommendationDaily');
const {createExpandedRecommendationRuns}=require('../services/expandedRecommendationRuns');
const {hash}=require('../services/recommendationHistory');
const stocks=Array.from({length:500},(_,i)=>({symbol:String(i+1).padStart(6,'0'),name:'TEST_ONLY_'+i,market:i%2?'KOSDAQ':'KOSPI',marketValue:500-i}));
const settled=Date.parse('2026-12-02T07:00:00Z');
function bars(symbol, now, {source=now, complete=true}={}){
  const rows=Array.from({length:30},(_,i)=>{
    const date=new Date(source+9*3600000-i*86400000).toISOString().slice(0,10);
    const close=1000+Number(symbol)-i;
    return {date,open:close,low:close-1,high:close+1,close,volume:1000+Number(symbol)*(i===0?1:0),
      dataMetadata:{sourceBusinessDate:date,receivedAt:new Date(now).toISOString()}};
  });
  rows.latestSourceIntegrity={complete,sourceBusinessDate:rows[0].date};
  return rows;
}
test('original receipt is retained; stale, untrusted, intraday and wrong-day data are never reused',async()=>{
  let clock=settled,reads=0,opts={};
  const cache=createScreeningSnapshotReuse({now:()=>clock});
  const stock=stocks[0];
  async function run(){
    const s=createKisRecommendationFastScreen({reuse:cache,fetchDaily:async(symbol,{onDataRequest})=>{
      onDataRequest();reads++;return bars(symbol,clock,opts);
    }});
    const result=await s.screen(stock);return {result,snapshot:s.snapshot(stock.symbol)};
  }
  cache.put(stock.symbol,{available:true,receivedAt:new Date(clock).toISOString(),rows:bars(stock.symbol,clock)});
  const first=await run();assert.equal(first.result.requestCount,1);
  clock+=599999;const hit=await run();
  assert.equal(hit.result.requestCount,0);assert.equal(hit.snapshot,first.snapshot);
  assert.equal(hit.result.receivedAt,first.result.receivedAt);
  clock+=1;assert.equal((await run()).result.requestCount,1);
  clock=settled+8*3600000+1;assert.equal((await run()).result.requestCount,1);
  clock=settled-3600000;assert.equal((await run()).result.requestCount,1);assert.equal((await run()).result.requestCount,1);
  clock=settled;opts={source:clock-86400000};assert.equal((await run()).result.requestCount,1);assert.equal((await run()).result.requestCount,1);
  opts={complete:false};assert.equal((await run()).result.status,'INSUFFICIENT_DATA');assert.equal((await run()).result.status,'INSUFFICIENT_DATA');
  assert.equal(reads,9);
});
test('500/40 full rerun with changed supply context preserves ranking and removes repeated mock daily calls',async t=>{
  async function bench(useCache){
    let clock=settled, context='a'.repeat(64), daily=0, deep=0, screen;
    const reuse=useCache?createScreeningSnapshotReuse({now:()=>clock}):null;
    const manager=createExpandedRecommendationRuns({
      codeVersion:'TEST_ONLY',now:()=>clock,getReuseContext:()=>context,logTiming:()=>{},
      loadUniverse:async()=>{
        screen=createKisRecommendationFastScreen({testOnly:true,reuse,fetchDaily:async(symbol,{onDataRequest})=>{
          onDataRequest();daily++;await delay(8);return bars(symbol,clock);
        }});
        return {stocks,testOnly:true,requestCount:0,universeFingerprint:hash(stocks.map(s=>s.symbol)),snapshotFingerprint:hash(stocks)};
      },
      fastScreen:s=>screen.screen(s),
      deepReview:async s=>{
        assert.equal(screen.snapshot(s.symbol).symbol,s.symbol);
        deep++;await delay(5);return {symbol:s.symbol,stockName:s.name,score:2,grade:'WATCH_CANDIDATE'};
      },
      rank:items=>items
    });
    async function run(){
      daily=0;deep=0;const tick=performance.now();
      const out=await manager.wait(manager.start().runId);
      assert.equal(out.status,'COMPLETED');
      assert.equal(out.stats.fastCompleted,500);assert.equal(out.stats.deepTargetCount,40);
      assert.equal(out.stats.deepCompleted,40);assert.equal(out.requestStats.fastScreenRequests,daily);
      return {out,daily,deep,ms:Math.round(performance.now()-tick)};
    }
    const cold=await run();assert.equal(cold.daily,500);
    const same=manager.start();assert.equal(same.reused,true);
    clock+=30000;context='b'.repeat(64);
    return {cold,second:await run()};
  }
  const before=(await bench(false)).second,{cold,second:after}=await bench(true);
  assert.equal(before.daily,500);assert.equal(after.daily,0);
  assert.equal(before.deep,40);assert.equal(after.deep,40);
  assert.deepEqual(after.out.recommendations.map(x=>[x.symbol,x.score,x.grade]),before.out.recommendations.map(x=>[x.symbol,x.score,x.grade]));
  assert.deepEqual(after.out.fastResults.map(x=>[x.symbol,x.preScreenScore,x.deepReviewSelected]),before.out.fastResults.map(x=>[x.symbol,x.preScreenScore,x.deepReviewSelected]));
  assert.ok(after.out.fastResults.every(x=>x.receivedAt===new Date(settled).toISOString()));
  for(const stage of ['universe','fastScreen','deepReview','total'])assert.ok(Number.isInteger(after.out.timingsMs[stage]));
  t.diagnostic(JSON.stringify({beforeMs:before.ms,afterMs:after.ms,coldMs:cold.ms,beforePhases:before.out.timingsMs,afterPhases:after.out.timingsMs,beforeDaily:before.daily,afterDaily:after.daily,deep:after.deep}));
});
