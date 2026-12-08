'use strict';
const assert=require('node:assert/strict'), test=require('node:test');
const fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path');
const {createAfterCloseDiscord,formatReport,reportRows,webhookEndpoint}=require('../services/afterCloseDiscord');
const day='2026-12-07', started=day+'T08:30:00Z', done=day+'T08:42:00Z', now=()=>Date.parse(done);
function row(i=1){return {symbol:String(i).padStart(6,'0'),stockName:'테스트'+i,grade:'PRIORITY_CANDIDATE',requiredDataStatus:'VALID',
  dataMetadata:{daily:{sourceBusinessDate:day}},supplyAssessment:{source:'KIS_DAILY_INVESTOR',status:'READY',dateBasis:'PROVIDER_BUSINESS_DATE',sourceTradeDate:day,provisional:true,eligibleForSupplyScore:true,
    kind:'AFTER_CLOSE_DAILY_AGGREGATE',market:'J',finality:'UNKNOWN',sourceUpdatedAt:null,sumBasis:'DERIVED_FOREIGN_PLUS_INSTITUTION',
    observedAt:done,targetDate:day,observedDate:day,foreignerNet:20,institutionNet:30,netSupplyTotal:50,screeningPassed:true},
  strategy:{signal:'BUY_CANDIDATE',priceBasis:'KIS_DAILY_CLOSE',foreignerNet:20,institutionNet:30,currentPrice:10100,entryPrice:10010,stopLossPrice:9750,takeProfitPrice:11050}}}
const run=(rows=Array.from({length:8},(_,i)=>row(i+1)))=>({runId:'fixture',status:'COMPLETED',scanStartedAt:started,scanCompletedAt:done,recommendations:rows});
const channelId='123456789012345678', endpoint='https://discord.com/api/webhooks/123456789012345678/'+('a'.repeat(40));
const env={KSTOCK_DISCORD_REPORT_ENABLED:'true',KSTOCK_DISCORD_CHANNEL_ID:channelId,KSTOCK_DISCORD_WEBHOOK_URL:endpoint};
test('exact existing prices appear inline, at most 5 unique; no links',()=>{
  const x=formatReport(run([row(),row(),...run().recommendations]),day);
  assert.match(x,/5종목/);assert.match(x,/기준가 10,100원 · 진입가 10,010원/);assert.match(x,/손절가 9,750원 · 익절가 11,050원/);
  assert.ok(!x.includes('http'));assert.equal((x.match(/테스트1 /g)||[]).length,1);
});
test('missing, stale, provisional intraday and nonsensical levels never qualify',()=>{
  const fixtures=[row(1),row(2),row(3),row(4),row(5),row(6)];
  fixtures[0].strategy.entryPrice=null;fixtures[1].supplyAssessment.sourceTradeDate='2026-12-04';
  fixtures[2].dataMetadata.daily.sourceBusinessDate='2026-12-04';fixtures[3].supplyAssessment.source='KIS_INTRADAY_ESTIMATE';
  fixtures[4].strategy.stopLossPrice=10011;fixtures[5].grade='CHASE_CAUTION';
  assert.deepEqual(reportRows(run(fixtures),day),[]);
  assert.equal(formatReport({...run(),scanStartedAt:day+'T05:45:00Z'},day),null);
  assert.equal(formatReport({...run(),status:'FAILED'},day),null);
});
test('Discord-only webhook with confirmation and no redirects or mentions',()=>{
  assert.match(webhookEndpoint(endpoint),/\?wait=true$/);
  for(const u of ['https://discord.com.evil.example','http://discord.com/api/webhooks/x','https://a@discord.com/api/webhooks/x',endpoint+'?thread_id=123'])
    assert.equal(webhookEndpoint(u),null);
});
async function setup(t,o={}){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'kstock-discord-test-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const calls=[];
  const options={env,directory,calendar:date=>date===day,canRun:()=>true,now,
    runs:{isRunning:()=>false,start:()=>({runId:'fixture'}),wait:async()=>run()},
    fetchImpl:async(url,req)=>{
      calls.push(req.method);
      assert.equal(req.redirect,'error');
      if(req.method==='POST'){assert.equal(new URL(url).searchParams.get('wait'),'true');assert.deepEqual(JSON.parse(req.body).allowed_mentions,{parse:[]});}
      return {status:200,json:async()=>({channel_id:channelId,id:'876543210987654321'})};
    },...o};
  return {calls,options};
}
test('one confirmed delivery only, even after restart',async t=>{
  const {calls,options}=await setup(t);
  const a=createAfterCloseDiscord(options);
  assert.equal(await a.tick(),'SENT');
  assert.equal(await createAfterCloseDiscord(options).tick(),'ALREADY_CLAIMED');
  assert.deepEqual(calls,['GET','POST']);
});
test('mismatched channel never sends or scans',async t=>{
  let count=0;
  const {options}=await setup(t,{fetchImpl:async()=>({status:200,json:async()=>({channel_id:'wrong'})}),
    runs:{isRunning:()=>false,start:()=>{count++}}});
  assert.equal(await createAfterCloseDiscord(options).tick(),'CHANNEL_NOT_VERIFIED');
  assert.equal(count,0);
});
test('network ambiguity is not retried after restart',async t=>{
  let post=0;
  const {options}=await setup(t,{fetchImpl:async(url,req)=>{
    if(req.method==='POST'){post++;throw new Error('timeout');}
    return {status:200,json:async()=>({channel_id:channelId})};
  }});
  assert.equal(await createAfterCloseDiscord(options).tick(),'REPORT_STOPPED');
  assert.equal(await createAfterCloseDiscord(options).tick(),'ALREADY_CLAIMED');
  assert.equal(post,1);
});
test('unconfigured, holidays, early hours or unready data do not contact Discord',async t=>{
  const {calls,options}=await setup(t);
  for(const change of [{env:{}},{calendar:()=>false},{canRun:()=>false},{now:()=>Date.parse(day+'T06:00:00Z')}])
    assert.equal(await createAfterCloseDiscord({...options,...change}).tick(),'IDLE');
  assert.deepEqual(calls,[]);
});

test('report audits stale data and strategy exclusions without sending or logging contents',async t=>{
  const stale=row(1), weak=row(2), missing=row(3), bad=row(4);
  stale.dataMetadata.daily.sourceBusinessDate='2026-12-04';
  weak.grade='WATCH_CANDIDATE';weak.strategy.trendPassed=false;
  delete missing.supplyAssessment;
  bad.strategy.stopLossPrice=bad.strategy.entryPrice;
  const result={...run([stale,weak,missing,bad]),status:'PARTIAL',
    stats:{fastFailed:2,fastInsufficient:3,deepTargetCount:40,deepFailed:1},requestStats:{failedRequests:4},
    reportDiagnostics:{supply:{attempted:40,ready:38,dateMismatch:1,unavailable:0,requestFailures:1,stop:'COMPLETE',raw:'private-marker'},
      deepRequestFailures:1,newsRequestFailures:1}};
  const audit=[];
  const {calls,options}=await setup(t,{audit:x=>audit.push(x),runs:{isRunning:()=>false,start:()=>result,wait:async()=>result}});
  assert.equal(await createAfterCloseDiscord(options).tick(),'NO_VERIFIED_RECOMMENDATIONS');
  assert.deepEqual(calls,['GET']);
  assert.deepEqual(audit.map(x=>x.state),['CLAIMED','SCAN_DIAGNOSTICS','NO_VERIFIED_RECOMMENDATIONS']);
  const x=audit[1].details;
  assert.equal(x.decision,'NO_ELIGIBLE_ROWS');assert.equal(x.beforeCutoff,true);
  assert.equal(x.conditions.trend.failed,1);assert.equal(x.conditions.trend.missing,3);
  assert.deepEqual(x.rejected,{SAME_DAY_KIS_PRICE_UNVERIFIED:1,NOT_PRIORITY_CANDIDATE:1,SAME_DAY_KIS_SUPPLY_UNVERIFIED:1,LEVELS_INVALID:1});
  assert.equal(x.supply.ready,38);assert.equal(x.scan.deepRequestFailures,1);assert.equal(x.scan.newsRequestFailures,1);
  assert.doesNotMatch(JSON.stringify(audit),/private-marker|000001|11050|https:/);
});
test('eligible rows finishing after the cutoff are diagnosed without a dispatch',async t=>{
  const audit=[], result=run([row()]);let finished=false;
  const {calls,options}=await setup(t,{audit:x=>audit.push(x),now:()=>Date.parse(day+(finished?'T11:00:00Z':'T08:30:00Z')),
    runs:{isRunning:()=>false,start:()=>result,wait:async()=>{finished=true;return result;}}});
  assert.equal(await createAfterCloseDiscord(options).tick(),'NO_VERIFIED_RECOMMENDATIONS');
  assert.deepEqual(calls,['GET']);
  assert.equal(audit[1].details.decision,'ELIGIBLE_ROWS');assert.equal(audit[1].details.beforeCutoff,false);
});


function waitRow(i=1){
  const x=row(i);
  x.grade='CHASE_CAUTION';
  x.newsAssessment={newsPassed:true};
  Object.assign(x.strategy,{trendPassed:true,volumePassed:true,supplyPassed:true,
    currentPrice:10400,entryPrice:10000,stopLossPrice:9700,takeProfitPrice:11000});
  x.riskReward={available:true,classification:'CHASE_CAUTION',currentRiskRewardRatio:0.86,entryRiskRewardRatio:3.33};
  return x;
}
test('when there are zero recommendations, verified entry watch is distinctly labeled with the existing levels',()=>{
  const r=run([waitRow()]);
  assert.deepEqual(reportRows(r,day),[]);
  const message=formatReport(r,day);
  assert.match(message,/장 마감 추천 0종목/);
  assert.match(message,/진입 대기 1종목/);
  assert.match(message,/기준가 10,400원 · 대기 진입가 10,000원/);
  assert.match(message,/손절가 9,700원 · 익절가 11,000원/);
  assert.doesNotMatch(message,/https?:/);
});
test('wait list excludes stale, unverified, incomplete, weaker and at-target cases',()=>{
  const rows=Array.from({length:13},(_,i)=>waitRow(i+1));
  rows[0].dataMetadata.daily.sourceBusinessDate='2026-12-04';
  rows[1].supplyAssessment.sourceTradeDate='2026-12-04';
  rows[2].newsAssessment.newsPassed=false;
  rows[3].strategy.supplyPassed=false;
  rows[4].strategy.trendPassed=null;
  rows[5].strategy.volumePassed=false;
  rows[6].strategy.signal='WAIT';
  rows[7].riskReward.entryRiskRewardRatio=0.99;
  rows[8].riskReward.currentRiskRewardRatio=1;
  rows[9].strategy.currentPrice=rows[9].strategy.takeProfitPrice;
  rows[10].strategy.stopLossPrice=null;
  rows[11].requiredDataStatus='INSUFFICIENT_DATA';
  rows[12].riskReward.available=false;
  assert.equal(formatReport(run(rows),day),null);
  assert.equal(formatReport({...run([waitRow()]),status:'FAILED'},day),null);
});
test('priority recommendations keep their places and both sections share the existing five-row limit',()=>{
  const rows=[waitRow(1),waitRow(11),waitRow(11),waitRow(12),waitRow(13),row(1),row(2),row(3),row(4)];
  const r=run(rows);
  assert.deepEqual(reportRows(r,day).map(x=>x.code),['000001','000002','000003','000004']);
  const message=formatReport(r,day);
  assert.match(message,/장 마감 추천 4종목/);assert.match(message,/진입 대기 1종목/);
  assert.match(message,/대기 1\. 테스트11 /);assert.doesNotMatch(message,/대기 1\. 테스트1 |테스트12 |테스트13 /);
  const full=formatReport(run([...rows,row(5)]),day);
  assert.match(full,/장 마감 추천 5종목/);assert.doesNotMatch(full,/진입 대기/);
});
test('wait-only report posts once on the existing schedule, with count only in audit',async t=>{
  const audit=[], result=run([waitRow()]);
  const {calls,options}=await setup(t,{audit:x=>audit.push(x),runs:{isRunning:()=>false,start:()=>result,wait:async()=>result}});
  let body;
  const fetchImpl=async(url,req)=>{if(req.method==='POST')body=JSON.parse(req.body);return options.fetchImpl(url,req);};
  const a=createAfterCloseDiscord({...options,fetchImpl});
  assert.equal(await a.tick(),'SENT');
  assert.equal(await createAfterCloseDiscord({...options,fetchImpl}).tick(),'ALREADY_CLAIMED');
  assert.deepEqual(calls,['GET','POST']);
  assert.match(body.content,/장 마감 추천 0종목/);assert.match(body.content,/진입 대기 1종목/);
  assert.equal(audit[1].details.decision,'ENTRY_WATCH_ONLY');
  assert.equal(audit[1].details.selected,0);
  assert.equal(audit[1].details.waitingSelected,1);
  assert.doesNotMatch(JSON.stringify(audit),/테스트|10,400|000001/);
});
test('wait-only report is not sent at or after the existing cutoff',async t=>{
  const result=run([waitRow()]);let finished=false;
  const {calls,options}=await setup(t,{now:()=>Date.parse(day+(finished?'T11:00:00Z':'T08:30:00Z')),
    runs:{isRunning:()=>false,start:()=>result,wait:async()=>{finished=true;return result;}}});
  assert.equal(await createAfterCloseDiscord(options).tick(),'NO_VERIFIED_RECOMMENDATIONS');
  assert.deepEqual(calls,['GET']);
});
