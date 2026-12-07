'use strict';
const {randomUUID}=require('node:crypto');
const {setTimeout:pause}=require('node:timers/promises');
const {kst}=require('./kisIntradaySupplyPolicy');
const {createKisDailyInvestor,assessDailyInvestor}=require('./kisDailyInvestor');

function createReportSupply({env,quota,factory=createKisDailyInvestor,now=Date.now,sleep=pause,manual=false,calendar=()=>false}){
  let scope=null;
  const adapter=factory({env,quota,now,authorize:(symbol,input)=>scope===input&&scope.targetDate===kst(now())?.date&&scope.symbols.includes(symbol)});
  const ready=(count=40)=>{const s=quota.status();return s.ready===true&&s.rollbackProtection==='VERIFIED_V3_ANCHOR'&&
    !s.leaseActive&&(!manual||!s.manualClose)&&s.queriesReservedToday+count<=610&&s.httpReservedToday+2*count<=1220&&adapter.availability().enabled===true;};
  async function collect(targets,sourceAnalysisId,onDiagnostics=()=>{}){
    const out=new Map(),clock=kst(now());
    const symbols=targets.map(x=>x.symbol),endMinute=manual?1435:1185;
    const diagnostics={attempted:0,ready:0,dateMismatch:0,unavailable:0,requestFailures:0,stop:'COMPLETE'};
    const finish=stop=>{try{onDiagnostics({...diagnostics,unattempted:Math.max(0,symbols.length-diagnostics.attempted),stop});}catch{}return out;};
    if(scope)return finish('BUSY');
    if(!clock||clock.minute<1050||clock.minute>=endMinute)return finish('OUTSIDE_WINDOW');
    if(manual&&!calendar(clock.date))return finish('CALENDAR_UNVERIFIED');
    if(symbols.length<1||symbols.length>40||(!manual&&symbols.length!==40)||new Set(symbols).size!==symbols.length||symbols.some(s=>!/^[0-9]{6}$/.test(s)))return finish('INVALID_TARGETS');
    if(!ready(symbols.length))return finish('SUPPLY_NOT_READY');
    const operation={operationId:randomUUID(),targetDate:clock.date,sourceAnalysisId,symbols,...(manual?{manual:true}:{})};
    let failures=0;scope=operation;
    try{
      quota.beginAfterClose(operation); // Uses the existing, separate 40-symbol lease and shared daily caps.
      for(const symbol of symbols){
        const current=kst(now());
        if(current?.date!==clock.date||current.minute>=endMinute){diagnostics.stop='WINDOW_EXPIRED';break;}
        if(failures>=3){diagnostics.stop='ERROR_LIMIT';break;}
        const budget=quota.status();
        if(!budget.ready||budget.leaseActive){diagnostics.stop='QUOTA_BLOCKED';break;}
        await sleep(Math.max(0,budget.nextAt-now()));
        const atDispatch=kst(now());
        if(atDispatch?.date!==clock.date||atDispatch.minute>=endMinute){diagnostics.stop='WINDOW_EXPIRED';break;}
        try{
          diagnostics.attempted++;
          const data=await adapter.query(symbol,operation);
          const assessment=assessDailyInvestor(data,{now:now(),scoreEnabled:true});
          if(assessment?.status==='READY'){out.set(symbol,assessment);diagnostics.ready++;}
          else if(data?.status==='DATE_MISMATCH')diagnostics.dateMismatch++;
          else diagnostics.unavailable++;
          failures=0;
        }catch{failures++;diagnostics.requestFailures++;}
      }
    }catch{diagnostics.stop='COLLECTOR_FAILED';}finally{scope=null;}
    return finish(diagnostics.stop);
  }
  return {ready,collect};
}
module.exports={createReportSupply};
