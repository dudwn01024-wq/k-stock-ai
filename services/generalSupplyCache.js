'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {kst}=require('./kisIntradaySupplyPolicy');
const {verifiedDailyAssessment,assessDailyInvestor}=require('./kisDailyInvestor');
const {validDay}=require('./kisAfterClosePolicy');
const maxBytes=65536;
const symbolOk=s=>typeof s==='string'&&/^\d{6}$/.test(s);
const fields=['symbol','source','kind','market','targetDate','observedAt','sourceTradeDate','sourceUpdatedAt',
  'finality','status','reason','availableDates','foreignerNet','institutionNet','netSupplyTotal','sumBasis'];
function accepted(value,date,now){
  if(!symbolOk(value?.symbol)||value.sourceTradeDate!==date||value.status!=='READY')return null;
  const normalized=assessDailyInvestor(value,{now,scoreEnabled:true});
  return normalized?.status==='READY'&&verifiedDailyAssessment(normalized,normalized.foreignerNet,normalized.institutionNet)?normalized:null;
}
function createGeneralSupplyCache({directory,storageReady=()=>false,now=Date.now}){
  let loaded=null;
  const file=path.join(directory,'verified-general-supply.json');
  const checkedDirectory=()=>{
    if(!storageReady())return false;
    fs.mkdirSync(directory,{recursive:true,mode:0o700});
    const s=fs.lstatSync(directory);
    return s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(directory)===path.resolve(directory);
  };
  const today=()=>kst(now())?.date;
  function view(){
    const date=today();
    if(!date||!storageReady())return null;
    if(loaded?.date===date)return loaded;
    try{
      if(!checkedDirectory())return null;
      const s=fs.lstatSync(file);
      if(!s.isFile()||s.isSymbolicLink()||s.size>maxBytes)return null;
      const raw=fs.readFileSync(file,'utf8'),z=JSON.parse(raw);
      if(z?.version!==1||z.date!==date||!Array.isArray(z.rows)||z.rows.length===0||z.rows.length>40)return null;
      const rows=new Map();
      for(const original of z.rows){
        const item=accepted(original,date,now());
        if(!item||rows.has(item.symbol))return null;
        rows.set(item.symbol,item);
      }
      loaded={date,rows,digest:createHash('sha256').update(raw).digest('hex')};return loaded;
    }catch{return null;}
  }
  function publish(rows){
    const date=today();let temp=null;
    if(!validDay(date)||!(rows instanceof Map)||rows.size===0||rows.size>40)return {saved:false,count:0};
    try{
      const output=[],items=new Map();
      for(const [symbol,assessment] of rows){
        if(symbol!==assessment?.symbol||!verifiedDailyAssessment(assessment,assessment?.foreignerNet,assessment?.institutionNet))return {saved:false,count:0};
        const raw=Object.fromEntries(fields.map(k=>[k,assessment[k]]));
        const item=accepted(raw,date,now());
        if(!item)return {saved:false,count:0};
        output.push(raw);items.set(symbol,item);
      }
      const data=JSON.stringify({version:1,date,rows:output});
      if(Buffer.byteLength(data)>maxBytes||!checkedDirectory())return {saved:false,count:0};
      temp=file+'.'+randomUUID()+'.tmp';
      fs.writeFileSync(temp,data,{flag:'wx',mode:0o600,flush:true});fs.renameSync(temp,file);temp=null;
      loaded={date,rows:items,digest:createHash('sha256').update(data).digest('hex')};
      return {saved:true,count:items.size};
    }catch{return {saved:false,count:0};}
    finally{if(temp)try{fs.unlinkSync(temp);}catch{}}
  }
  return {publish,resolve:(symbol,priceDate)=>{
    if(!symbolOk(symbol)||priceDate!==today())return null;
    const item=view()?.rows.get(symbol);
    return item?structuredClone(item):null;
  },reuseContext:()=>view()?.digest??null};
}
module.exports={createGeneralSupplyCache};
