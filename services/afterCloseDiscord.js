'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {sourceDate}=require('./dataFreshness');
const {kst}=require('./kisIntradaySupplyPolicy');
const {verifiedDailyAssessment}=require('./kisDailyInvestor');

const sendAfter=17*60+30, sendBefore=20*60, maxRows=5;
const format=new Intl.NumberFormat('ko-KR',{maximumFractionDigits:2});
function reportRows(run,date){
  if(sourceDate(date)!==date||!['COMPLETED','PARTIAL'].includes(run?.status)||
    kst(run.scanStartedAt)?.date!==date||kst(run.scanStartedAt)?.minute<15*60+40||
    kst(run.scanCompletedAt)?.date!==date) return [];
  const used=new Set(), rows=[];
  for(const item of run.recommendations??[]){
    const s=item?.strategy, a=item?.supplyAssessment;
    if(!/^\d{6}$/.test(item?.symbol??'')||used.has(item.symbol)||item.grade!=='PRIORITY_CANDIDATE'||
      item.requiredDataStatus!=='VALID'||s?.signal!=='BUY_CANDIDATE'||s.priceBasis!=='KIS_DAILY_CLOSE'||
      sourceDate(item.dataMetadata?.daily?.sourceBusinessDate??s.dataMetadata?.price?.sourceBusinessDate)!==date||
      a?.source!=='KIS_DAILY_INVESTOR'||a.status!=='READY'||a.dateBasis!=='PROVIDER_BUSINESS_DATE'||
      sourceDate(a.sourceTradeDate)!==date||!verifiedDailyAssessment(a,s.foreignerNet,s.institutionNet))continue;
    const {currentPrice,entryPrice,stopLossPrice,takeProfitPrice}=s;
    if(![currentPrice,entryPrice,stopLossPrice,takeProfitPrice].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<=1e9)||
      !(stopLossPrice<entryPrice&&entryPrice<=currentPrice&&currentPrice<takeProfitPrice))continue;
    const name=typeof item.stockName==='string'?item.stockName.replace(/[^\p{L}\p{N} .()&+-]/gu,' ').replace(/\s+/g,' ').trim().slice(0,45):'';
    if(!name)continue;
    used.add(item.symbol); rows.push({name,code:item.symbol,currentPrice,entryPrice,stopLossPrice,takeProfitPrice});
    if(rows.length===maxRows)break;
  }
  return rows;
}
function formatReport(run,date){
  const rows=reportRows(run,date);
  if(!rows.length)return null;
  const out=[`K-Stock | ${date} 장 마감 추천 ${rows.length}종목`,'기준가 = 해당 거래일 KRX 종가'];
  for(const [i,r] of rows.entries())out.push(`\n${i+1}. ${r.name} (${r.code})`,
    `기준가 ${format.format(r.currentPrice)}원 · 진입가 ${format.format(r.entryPrice)}원`,
    `손절가 ${format.format(r.stopLossPrice)}원 · 익절가 ${format.format(r.takeProfitPrice)}원`);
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
  const record=(date,state)=>{try{audit({date,state});}catch{}return state;};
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
      const sendClock=kst(now()), content=formatReport(result,date);
      if(!content||sendClock?.date!==date||sendClock.minute>=sendBefore){await append('NO_VERIFIED_RECOMMENDATIONS');return 'NO_VERIFIED_RECOMMENDATIONS';}
      await append('DISPATCH_RESERVED'); // A restart or ambiguous response never causes another post.
      const state=await postReport({endpoint,channelId,text:content,fetchImpl});
      await append(state);return state;
    }catch{return record(date,'REPORT_STOPPED');}
    finally{if(file)await file.close().catch(()=>{});inFlight=false;}
  }
  return {enabled,tick};
}
module.exports={createAfterCloseDiscord,formatReport,reportRows,webhookEndpoint};
