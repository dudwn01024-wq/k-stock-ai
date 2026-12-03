'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {kst}=require('./kisIntradaySupplyPolicy');
const {createAfterCloseDaily}=require('./kisAfterCloseDaily');
const {phaseAt,validDay}=require('./kisAfterClosePolicy');
const {validDailySnapshot}=require('./kisDailyInvestor');
const MAX=20, BYTES=256*1024, SCOPE='favorites-v1';
const symbolOK=x=>typeof x==='string'&&/^\d{6}$/.test(x);
const timeOK=x=>typeof x==='string'&&Number.isFinite(Date.parse(x));
const text=(x,n)=>typeof x==='string'?x.trim().slice(0,n):'';
const urlOK=x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password&&u.href.length<=700?u.href:null;}catch{return null;}};
function article(x){return {title:text(x?.title,200),publisher:text(x?.publisher,80),date:text(x?.date,60),url:urlOK(x?.url)};}
function validState(s){
  return s?.version===1&&(s.budget===null||validDay(s.budget?.date)&&Array.isArray(s.budget.symbols)&&s.budget.symbols.length<=MAX&&s.budget.symbols.every(symbolOK)&&new Set(s.budget.symbols).size===s.budget.symbols.length)&&Array.isArray(s.items)&&s.items.length<=MAX&&new Set(s.items.map(x=>x?.symbol)).size===s.items.length&&s.items.every(x=>
    symbolOK(x?.symbol)&&typeof x.name==='string'&&x.name.length<=70&&timeOK(x.addedAt)&&
    (x.dailyAttempt===null||validDay(x.dailyAttempt))&&
    (x.market===null||(validDay(x.market.date)&&timeOK(x.market.receivedAt)&&kst(x.market.receivedAt)?.date===x.market.date&&
      Number.isFinite(x.market.close)&&x.market.close>0&&Number.isSafeInteger(x.market.volume)&&x.market.volume>=0))&&
    (x.supply===null||(x.supply.symbol===x.symbol&&validDailySnapshot(x.supply)&&x.supply.status==='READY'))&&
    (x.news===null||(validDay(x.news.date)&&timeOK(x.news.receivedAt)&&kst(x.news.receivedAt)?.date===x.news.date&&
      Array.isArray(x.news.articles)&&x.news.articles.length<=5&&x.news.articles.every(a=>JSON.stringify(a)===JSON.stringify(article(a))))));
}
function createFavoriteStore({directory,verifyStorage=()=>false,now=Date.now}={}){
  let ready=false,state={version:1,items:[],budget:null};
  const file=directory&&path.join(directory,'favorites.json');
  function storage(){
    if(!file||!verifyStorage())throw Error('FAVORITE_STORAGE_UNAVAILABLE');
    if(!fs.existsSync(directory))fs.mkdirSync(directory,{mode:0o700});
    const s=fs.lstatSync(directory);
    if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==path.resolve(directory))throw Error('FAVORITE_STORAGE_UNAVAILABLE');
  }
  function save(next){
    storage();if(!validState(next))throw Error('FAVORITE_STORAGE_INVALID');
    const data=JSON.stringify(next);if(Buffer.byteLength(data)>BYTES)throw Error('FAVORITE_STORAGE_LIMIT');
    const temporary=file+'.'+randomUUID()+'.tmp';
    try{
      const fd=fs.openSync(temporary,'wx',0o600);
      try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      fs.renameSync(temporary,file);
      if(process.platform==='linux'){const dir=fs.openSync(directory,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
    }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
    state=next;
  }
  function open(){try{storage();if(fs.existsSync(file)){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>BYTES)throw Error('FAVORITE_STORAGE_INVALID');
    const loaded=JSON.parse(fs.readFileSync(file,'utf8'));if(!validState(loaded))throw Error('FAVORITE_STORAGE_INVALID');state=loaded;}
    ready=true;
  }catch{ready=false;}return ready;}
  function mutate(edit){if(!ready)throw Error('FAVORITE_STORAGE_UNAVAILABLE');const next=structuredClone(state);
    if(edit(next.items)===false)return;try{save(next);}catch(e){ready=false;throw e;}}
  return {open,ready:()=>ready,items:()=>structuredClone(state.items),has:symbol=>state.items.some(x=>x.symbol===symbol),
    set(symbol,name,enabled){
      if(!symbolOK(symbol)||typeof enabled!=='boolean')throw Error('FAVORITE_INPUT_INVALID');
      mutate(items=>{const i=items.findIndex(x=>x.symbol===symbol);
        if(!enabled){if(i<0)return false;items.splice(i,1);return;}
        if(i>=0)return false;if(items.length>=MAX)throw Error('FAVORITE_LIMIT');
        items.push({symbol,name:text(name,70),addedAt:new Date(now()).toISOString(),dailyAttempt:null,market:null,supply:null,news:null});});
    },
    reserve(symbol,addedAt,date){
      if(!ready)throw Error('FAVORITE_STORAGE_UNAVAILABLE');
      const next=structuredClone(state),row=next.items.find(x=>x.symbol===symbol&&x.addedAt===addedAt);
      if(!row||!validDay(date)||next.budget?.date>date)return false;
      if(next.budget?.date!==date)next.budget={date,symbols:[]};
      if(next.budget.symbols.includes(symbol)||next.budget.symbols.length>=MAX)return false;
      next.budget.symbols.push(symbol);row.dailyAttempt=date;
      try{save(next);}catch(e){ready=false;throw e;}return true;
    },
    canReserve(symbol,date){return state.budget?.date!==date||state.budget.symbols.length<MAX&&!state.budget.symbols.includes(symbol);},
    patch(symbol,addedAt,values){mutate(items=>{const item=items.find(x=>x.symbol===symbol&&x.addedAt===addedAt);if(!item)return false;Object.assign(item,values);});}
  };
}
function createFavoriteRefresh({enabled=false,startDate,quota,store,makeAdapter,readMarket,readNews,calendar=()=>null,canRun=()=>true,now=Date.now}={}){
  let daily,busy=false;
  const calendarState=()=>{const today=kst(now());return today&&calendar(today.date)==='STANDARD_OPEN'?'STANDARD_OPEN':'UNKNOWN';};
  const registered=symbol=>store.items().find(x=>x.symbol===symbol);
  const getScope=()=>({storageReady:store.ready(),reviewSymbols:store.items().map(x=>x.symbol),sourceAnalysisId:SCOPE,calendarState:calendarState()});
  const adapter=makeAdapter((symbol,input)=>input.sourceAnalysisId===SCOPE&&store.has(symbol)&&daily.authorized(symbol,input));
  daily=createAfterCloseDaily({enabled,startDate,quota,adapter,now,getScope,eligible:symbol=>store.has(symbol),
    getStored:symbol=>registered(symbol)?.supply??null,onResult:(snapshot,input)=>{
      const entry=registered(snapshot.symbol);
      if(entry&&input.sourceAnalysisId===SCOPE&&validDailySnapshot(snapshot)&&Date.parse(snapshot.observedAt)<=now()&&snapshot.status==='READY'&&Date.parse(snapshot.observedAt)>=Date.parse(entry.addedAt))
        store.patch(entry.symbol,entry.addedAt,{supply:snapshot});
    }});
  async function tick(){
    const clock=kst(now()),phase=phaseAt(clock);
    if(busy||!enabled||!canRun()||!store.ready()||!phase||!validDay(startDate)||clock.date<startDate||calendarState()!=='STANDARD_OPEN')return;
    if(!store.items().length)return;
    busy=true;
    try{
      const plan=quota.status();
      if(!adapter.availability().enabled||!plan.ready||plan.rollbackProtection!=='VERIFIED_V3_ANCHOR'||plan.dailyClose&&plan.dailyClose.sourceAnalysisId!==SCOPE)return;
      // A prior plan can contain a removed favorite; its adapter must not send that request.
      await daily.tick();
      const available=quota.status();
      if(!available.ready||available.queriesReservedToday>=610||available.httpReservedToday+2>1220)return;
      if(phase.pass!==0||phaseAt(kst(now()))?.pass!==0)return;
      const next=store.items().find(x=>x.dailyAttempt!==clock.date&&store.canReserve(x.symbol,clock.date));
      if(!next)return;
      if(!store.reserve(next.symbol,next.addedAt,clock.date))return; // persist the attempt before external I/O
      const still=()=>store.ready()&&canRun()&&registered(next.symbol)?.addedAt===next.addedAt&&phaseAt(kst(now()))?.pass===0&&kst(now())?.date===clock.date;
      if(!still())return;
      try{
        const m=await readMarket(next.symbol),b=m?.rows?.[0],receivedAt=m?.receivedAt,stamp=kst(receivedAt);
        if(still()&&m?.available===true&&m.symbol===next.symbol&&m.requestMarket==='J'&&m.requestPeriod==='D'&&m.requestAdjustment==='0'&&
          b?.date===clock.date&&stamp?.date===clock.date&&stamp.minute>=940&&Date.parse(receivedAt)<=now()&&Number.isFinite(b.close)&&b.close>0&&Number.isSafeInteger(b.volume)&&b.volume>=0)
          store.patch(next.symbol,next.addedAt,{market:{date:b.date,receivedAt,close:b.close,volume:b.volume}});
      }catch{}
      if(!still())return;
      try{const n=await readNews(next.symbol);
        if(still()&&Array.isArray(n))store.patch(next.symbol,next.addedAt,{news:{date:clock.date,receivedAt:new Date(now()).toISOString(),
          articles:n.map(article).filter(x=>x.title).slice(0,5)}});
      }catch{}
    }finally{busy=false;}
  }
  const view=()=>{
    const {ready,reason,serverDate}=daily.readiness();
    return {enabled,ready,date:serverDate,reason};
  };
  function summary(){
    const status=view(), items=store.items();
    return {...status,storageReady:store.ready(),registered:items.length,
      attempted:items.filter(x=>x.dailyAttempt===status.date).length,
      priceAndVolume:items.filter(x=>x.market?.date===status.date).length,
      supply:items.filter(x=>x.supply?.sourceTradeDate===status.date).length,
      news:items.filter(x=>x.news?.date===status.date).length};
  }
  return {tick,view,summary};
}
function registerFavoriteRoutes(app,{store,refresh}){
  const result=()=>({items:store.items(),max:MAX,refresh:refresh.view()});
  const unavailable=res=>res.status(503).json({error:'FAVORITE_STORAGE_UNAVAILABLE'});
  app.get('/api/stock/favorites',(_req,res)=>store.ready()?res.json(result()):unavailable(res));
  app.put('/api/stock/favorites/:symbol',(req,res)=>{
    if(!store.ready())return unavailable(res);
    if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).some(k=>k!=='name'&&k!=='enabled')||
      req.body.name!==undefined&&(typeof req.body.name!=='string'||req.body.name.length>70))return res.status(400).json({error:'FAVORITE_INPUT_INVALID'});
    try{store.set(req.params.symbol,req.body.name,req.body.enabled);return res.json(result());}
    catch(e){return e.message==='FAVORITE_LIMIT'?res.status(409).json({error:e.message}):e.message==='FAVORITE_INPUT_INVALID'?res.status(400).json({error:e.message}):unavailable(res);}
  });
}
module.exports={createFavoriteStore,createFavoriteRefresh,registerFavoriteRoutes,MAX};
