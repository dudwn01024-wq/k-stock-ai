'use strict';
const {randomUUID}=require('node:crypto');
const {setTimeout:pause}=require('node:timers/promises');
const {kst}=require('./kisIntradaySupplyPolicy');
const {createKisDailyInvestor,assessDailyInvestor}=require('./kisDailyInvestor');

function createReportSupply({env,quota,factory=createKisDailyInvestor,now=Date.now,sleep=pause}){
  let scope=null;
  const adapter=factory({env,quota,now,authorize:(symbol,input)=>scope===input&&scope.targetDate===kst(now())?.date&&scope.symbols.includes(symbol)});
  const ready=()=>{const s=quota.status();return s.ready===true&&s.rollbackProtection==='VERIFIED_V3_ANCHOR'&&
    !s.leaseActive&&s.queriesReservedToday+40<=610&&s.httpReservedToday+80<=1220&&adapter.availability().enabled===true;};
  async function collect(targets,sourceAnalysisId){
    const out=new Map(),clock=kst(now());
    const symbols=targets.map(x=>x.symbol);
    if(scope||!clock||clock.minute<1050||clock.minute>=1185||!ready()||
      symbols.length!==40||new Set(symbols).size!==40||symbols.some(s=>!/^[0-9]{6}$/.test(s)))return out;
    const operation={operationId:randomUUID(),targetDate:clock.date,sourceAnalysisId,symbols};
    let failures=0;scope=operation;
    try{
      quota.beginAfterClose(operation); // Uses the existing, separate 40-symbol lease and shared daily caps.
      for(const symbol of symbols){
        const current=kst(now());
        if(current?.date!==clock.date||current.minute>=1185||failures>=3)break;
        const budget=quota.status();
        if(!budget.ready||budget.leaseActive)break;
        await sleep(Math.max(0,budget.nextAt-now()));
        try{
          const data=await adapter.query(symbol,operation);
          const assessment=assessDailyInvestor(data,{now:now(),scoreEnabled:true});
          if(assessment?.status==='READY')out.set(symbol,assessment);
          failures=0;
        }catch{failures++;}
      }
    }catch{}finally{scope=null;}
    return out;
  }
  return {ready,collect};
}
module.exports={createReportSupply};
