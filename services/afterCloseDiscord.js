'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {sourceDate}=require('./dataFreshness');
const {kst}=require('./kisIntradaySupplyPolicy');
const {verifiedDailyAssessment}=require('./kisDailyInvestor');

const sendAfter=17*60+30, sendBefore=20*60, maxRows=5;
const format=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:2});
function reportName(value){return typeof value==='string'?value.replace(/[^\p{L}\p{N} .()&+-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,45):'';}
function entryWatch(item){
  const s=item.strategy, rr=item.riskReward;
  if(item.grade!=='CHASE_CAUTION'||s.signal!=='BUY_CANDIDATE'||
    ![s.trendPassed,s.volumePassed,s.supplyPassed,item.newsAssessment?.newsPassed].every(x=>x===true)||
    rr?.available!==true||rr.classification!=='CHASE_CAUTION'||
    !Number.isFinite(rr.currentRiskRewardRatio)||rr.currentRiskRewardRatio<=0||rr.currentRiskRewardRatio>=1||
    !Number.isFinite(rr.entryRiskRewardRatio)||rr.entryRiskRewardRatio<1)return null;
  const {currentPrice,entryPrice,stopLossPrice,takeProfitPrice}=s;
  if(![currentPrice,entryPrice,stopLossPrice,takeProfitPrice].every(x=>Number.isFinite(x)&&x>0&&x<=1e9)||
    !(stopLossPrice<entryPrice&&entryPrice<currentPrice&&currentPrice<takeProfitPrice))return null;
  const name=reportName(item.stockName);
  return name?{name,code:item.symbol,currentPrice,entryPrice,stopLossPrice,takeProfitPrice}:null;
}
function classifyReport(run,date){
  const diagnostics={decision:'INVALID_SCAN',rowsReviewed:0,eligible:0,selected:0,rejected:{},
    conditions:{trend:{missing:0,failed:0},volume:{missing:0,failed:0},supply:{missing:0,failed:0},news:{missing:0,failed:0}}};
  const rows=[], waiting=[], watchCandidates=[];
  if(sourceDate(date)!==date||!['COMPLETED','PARTIAL'].includes(run?.status)||
    kst(run.scanStartedAt)?.date!==date||kst(run.scanStartedAt)?.minute<15*60+40||
    kst(run.scanCompletedAt)?.date!==date) return {rows,waiting,diagnostics};
  const used=new Set();
  const reject=reason=>{diagnostics.rejected[reason]=(diagnostics.rejected[reason]??0)+1;};
  for(const item of run.recommendations??[]){
    diagnostics.rowsReviewed++;
    const s=item?.strategy, a=item?.supplyAssessment;
    for(const [key,value] of [['trend',s?.trendPassed],['volume',s?.volumePassed],['supply',s?.supplyPassed],['news',item?.newsAssessment?.newsPassed]]){
      if(value===false)diagnostics.conditions[key].failed++;
      else if(value!==true)diagnostics.conditions[key].missing++;
    }
    if(!/^\d{6}$/.test(item?.symbol??'')||used.has(item.symbol)){reject('INVALID_OR_DUPLICATE_SYMBOL');continue;}
    if(s?.priceBasis!=='KIS_DAILY_CLOSE'||
      sourceDate(item.dataMetadata?.daily?.sourceBusinessDate??s.dataMetadata?.price?.sourceBusinessDate)!==date){reject('SAME_DAY_KIS_PRICE_UNVERIFIED');continue;}
    if(a?.source!=='KIS_DAILY_INVESTOR'||a.status!=='READY'||a.dateBasis!=='PROVIDER_BUSINESS_DATE'||
      sourceDate(a.sourceTradeDate)!==date||!verifiedDailyAssessment(a,s.foreignerNet,s.institutionNet)){reject('SAME_DAY_KIS_SUPPLY_UNVERIFIED');continue;}
    if(item.requiredDataStatus!=='VALID'){reject('REQUIRED_DATA_INCOMPLETE');continue;}
    if(item.grade!=='PRIORITY_CANDIDATE'){
      reject('NOT_PRIORITY_CANDIDATE');
      const watch=entryWatch(item);
      if(watch)watchCandidates.push(watch);
      continue;
    }
    if(s.signal!=='BUY_CANDIDATE'){reject('NOT_BUY_CANDIDATE');continue;}
    const {currentPrice,entryPrice,stopLossPrice,takeProfitPrice}=s;
    if(![currentPrice,entryPrice,stopLossPrice,takeProfitPrice].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<=1e9)||
      !(stopLossPrice<entryPrice&&entryPrice<=currentPrice&&currentPrice<takeProfitPrice)){reject('LEVELS_INVALID');continue;}
    const name=reportName(item.stockName);
    if(!name){reject('NAME_MISSING');continue;}
    used.add(item.symbol);diagnostics.eligible++;
    if(rows.length<maxRows)rows.push({name,code:item.symbol,currentPrice,entryPrice,stopLossPrice,takeProfitPrice});
  }
  for(const watch of watchCandidates){
    if(rows.length+waiting.length>=maxRows)break;
    if(used.has(watch.code))continue;
    used.add(watch.code);waiting.push(watch);
  }
  diagnostics.selected=rows.length;
  diagnostics.waitingSelected=waiting.length;
  diagnostics.decision=rows.length?'ELIGIBLE_ROWS':waiting.length?'ENTRY_WATCH_ONLY':'NO_ELIGIBLE_ROWS';
  return {rows,waiting,diagnostics};
}
function reportRows(run,date){return classifyReport(run,date).rows;}
function formatReport(run,date){
  const {rows,waiting}=classifyReport(run,date);
  return formatRows(rows,date,waiting);
}
function formatRows(rows,date,waiting){
  if(!rows.length&&!waiting.length)return null;
  const out=[`K-Stock | ${date} 장 마감 추천 ${rows.length}종목`,'기준가 = 해당 거래일 KRX 종가'];
  for(const [i,r] of rows.entries())out.push(`\n${i+1}. ${r.name} (${r.code})`,
    `기준가 ${format.format(r.currentPrice)}원 · 진입가 ${format.format(r.entryPrice)}원`,
    `손절가 ${format.format(r.stopLossPrice)}원 · 익절가 ${format.format(r.takeProfitPrice)}원`);
  if(waiting.length){
    out.push(`\n진입 대기 ${waiting.length}종목 · 진입가 부근에서 지지가 확인되는지 다시 판단`);
    for(const [i,r] of waiting.entries())out.push(`\n대기 ${i+1}. ${r.name} (${r.code})`,
      `기준가 ${format.format(r.currentPrice)}원 · 대기 진입가 ${format.format(r.entryPrice)}원`,
      `손절가 ${format.format(r.stopLossPrice)}원 · 익절가 ${format.format(r.takeProfitPrice)}원`);
  }
  out.push('\n앱에서 계산한 참고가이며 자동 주문하지 않습니다.');
  return out.join('\n');
}
function webhookEndpoint(value){
  let u;try{u=new URL(value);}catch{return null;}
  if(u.origin!=='https://discord.com'||u.username||u.password||u.search||u.hash||
    !/^\/api\/webhooks\/\d{16,22}\/[A-Za-z0-9_-]{30,180}$/.test(u.pathname))return null;
  u.searchParams.set('wait','true');return u.toString();
}
async function postReport({endpoint,channelId,text,fetchImpl=fetch}){
  const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/json'},body:JSON.stringify({content:text,allowed_mentions:{parse:[]},flags:4})});
  if(response.status!==200)return 'UNCONFIRMED';
  const body=await response.json().catch(()=>null);
  return body?.channel_id===channelId&&/^\d{16,22}$/.test(body?.id??'')?'SENT':'UNCONFIRMED';
}
async function validateChannel({endpoint,channelId,fetchImpl=fetch}){
  const u=new URL(endpoint);u.search='';
  const response=await fetchImpl(u.toString(),{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000)});
  if(response.status!==200)return false;
  const body=await response.json().catch(()=>null);
  return body?.channel_id===channelId;
}
function createAfterCloseDiscord({env={},runs,calendar=()=>false,canRun=()=>false,directory,now=Date.now,fetchImpl=fetch,audit=()=>{}}={}){
  const endpoint=webhookEndpoint(env.KSTOCK_DISCORD_WEBHOOK_URL), channelId=env.KSTOCK_DISCORD_CHANNEL_ID;
  const enabled=env.KSTOCK_DISCORD_REPORT_ENABLED==='true'&&!!endpoint&&/^\d{16,22}$/.test(channelId??'')&&!!directory;
  let inFlight=false,lastDate=null;
  const record=(date,state,details)=>{try{audit({date,state,...(details?{details}:{})});}catch{}return state;};
  async function tick(){
    const clock=kst(now()), date=clock?.date;
    if(!enabled||inFlight||!date||clock.minute<sendAfter||clock.minute>=sendBefore||
      date===lastDate||!calendar(date)||!canRun()||runs.isRunning())return 'IDLE';
    inFlight=true;
    let file;
    try{
      await fs.mkdir(directory,{recursive:true,mode:0o700});
      const st=await fs.lstat(directory);
      if(!st.isDirectory()||st.isSymbolicLink()||await fs.realpath(directory)!==path.resolve(directory))return record(date,'REPORT_STORAGE_UNVERIFIED');
      try{file=await fs.open(path.join(directory,date+'.jsonl'),'ax',0o600);}
      catch(e){if(e.code==='EEXIST'){lastDate=date;return 'ALREADY_CLAIMED';}throw e;}
      lastDate=date;
      const append=async(state)=>{await file.writeFile(JSON.stringify({date,state})+'\n');await file.sync();record(date,state);};
      await append('CLAIMED');
      if(!await validateChannel({endpoint,channelId,fetchImpl})){await append('CHANNEL_NOT_VERIFIED');return 'CHANNEL_NOT_VERIFIED';}
      if(!canRun()||runs.isRunning()){await append('SCAN_BUSY');return 'SCAN_BUSY';}
      const start=runs.start({reportOnly:true});
      const result=await runs.wait(start.runId);
      const sendClock=kst(now()), {rows,waiting,diagnostics}=classifyReport(result,date);
      const beforeCutoff=sendClock?.date===date&&sendClock.minute<sendBefore;
      const content=formatRows(rows,date,waiting);
      const n=value=>Number.isSafeInteger(value)&&value>=0?value:null;
      const scan=result?.stats, requests=result?.requestStats, extra=result?.reportDiagnostics;
      const supply=extra?.supply;
      const supplyStopCodes=['COMPLETE','BUSY','OUTSIDE_WINDOW','SUPPLY_NOT_READY','INVALID_TARGETS',
        'WINDOW_EXPIRED','ERROR_LIMIT','QUOTA_BLOCKED','COLLECTOR_FAILED'];
      record(date,'SCAN_DIAGNOSTICS',{...diagnostics,beforeCutoff,
        scanStatus:['FAILED','PARTIAL','COMPLETED'].includes(result?.status)?result.status:'UNKNOWN',
        scan:{fastFailed:n(scan?.fastFailed),fastInsufficient:n(scan?.fastInsufficient),deepTargets:n(scan?.deepTargetCount),
          deepFailed:n(scan?.deepFailed),requestFailures:n(requests?.failedRequests),
          deepRequestFailures:n(extra?.deepRequestFailures),newsRequestFailures:n(extra?.newsRequestFailures)},
        supply:supply?{attempted:n(supply.attempted),unattempted:n(supply.unattempted),ready:n(supply.ready),dateMismatch:n(supply.dateMismatch),
          unavailable:n(supply.unavailable),requestFailures:n(supply.requestFailures),
          stop:supplyStopCodes.includes(supply.stop)?supply.stop:'UNKNOWN'}:null});
      if(!content||!beforeCutoff){await append('NO_VERIFIED_RECOMMENDATIONS');return 'NO_VERIFIED_RECOMMENDATIONS';}
      await append('DISPATCH_RESERVED'); // A restart or ambiguous response never causes another post.
      const state=await postReport({endpoint,channelId,text:content,fetchImpl});
      await append(state);return state;
    }catch{return record(date,'REPORT_STOPPED');}
    finally{if(file)await file.close().catch(()=>{});inFlight=false;}
  }
  return {enabled,tick};
}
module.exports={createAfterCloseDiscord,formatReport,reportRows,webhookEndpoint};
