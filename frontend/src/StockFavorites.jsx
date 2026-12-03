import React,{useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import PageMeta from './components/PageMeta.jsx';
import './favorites.css';

const symbolValid=s=>/^\d{6}$/.test(s);
const format=(x,suffix)=>Number.isFinite(x)?x.toLocaleString('ko-KR')+suffix:'미확인';
const clock=x=>x&&Number.isFinite(Date.parse(x))?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'}).format(new Date(x)):'미확인';
const errors={FAVORITE_LIMIT:'즐겨찾기는 최대 20종목까지 등록할 수 있어요.',
  FAVORITE_INPUT_INVALID:'종목코드를 확인해 주세요.',FAVORITE_WAIT_FOR_SCHEDULE:'오후 5:30 이후에 직접 불러올 수 있어요.',
  FAVORITE_REFRESH_BUSY:'다른 분석 또는 갱신이 진행 중이에요. 잠시 후 다시 눌러 주세요.',
  FAVORITE_ALREADY_ATTEMPTED:'오늘 이 종목의 자료 요청은 이미 했어요.',
  FAVORITE_NOT_REGISTERED:'즐겨찾기에 등록된 종목만 불러올 수 있어요.'};
const outcomes={LOADED:'확인한 자료를 저장했어요.',ALREADY_CURRENT:'오늘 자료가 이미 저장돼 있어요.',
  NO_NEW_DATA:'새 자료를 확인하지 못했어요. 기존 자료는 그대로예요.'};
async function request(url='/api/stock/favorites',method='GET',body,signal){
  const res=await fetch(url,{method,signal,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json().catch(()=>null);
  if(!res.ok)throw Error(errors[data?.error]??'즐겨찾기 자료를 불러오지 못했어요.');
  if(!Array.isArray(data?.items))throw Error('즐겨찾기를 확인하지 못했어요.');
  return data;
}
async function findStock(query){
  if(symbolValid(query))return {symbol:query,name:''}; // The number can be registered without another quote request.
  if(query.length<2)throw Error('종목명을 두 글자 이상 입력해 주세요.');
  const res=await fetch('/api/stock/search?query='+encodeURIComponent(query));
  if(res.status===404)throw Error('일치하는 종목이 없어요. 정확한 종목명을 입력해 주세요.');
  if(!res.ok)throw Error('종목을 검색하지 못했어요. 잠시 후 다시 시도해 주세요.');
  const x=await res.json();
  if(!symbolValid(x?.symbol)||typeof x?.stockName!=='string'||!x.stockName.trim())throw Error('등록 가능한 국내 종목을 확인하지 못했어요.');
  return {symbol:x.symbol,name:x.stockName.trim().slice(0,70)};
}
function useFavorites(){
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const generation=useRef(0),pending=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();let timer;
    async function read(){
      const current=generation.current;
      if(!pending.current){
        try{const next=await request(undefined,'GET',null,controller.signal);if(!controller.signal.aborted&&current===generation.current&&!pending.current)setData(next);}
        catch(e){if(!controller.signal.aborted&&current===generation.current&&!pending.current)setError(e.message);}
      }
      if(!controller.signal.aborted)timer=setTimeout(read,60000);
    }
    void read();
    return()=>{controller.abort();generation.current++;clearTimeout(timer);};
  },[]);
  async function mutate(symbol,body){
    if(pending.current||!symbolValid(symbol))return null;
    const current=++generation.current;pending.current=true;setBusy(true);setError('');
    try{
      const next=await request('/api/stock/favorites/'+symbol+(body?'':'/load'),body?'PUT':'POST',body);
      if(current===generation.current)setData(next);
      return next;
    }catch(e){if(current===generation.current)setError(e.message);return null;}
    finally{pending.current=false;if(current===generation.current)setBusy(false);}
  }
  return {data,error,busy,set:(symbol,name,enabled)=>mutate(symbol,{name,enabled}),load:symbol=>mutate(symbol,null)};
}
export function FavoriteToggle({symbol,name}){
  const {data,error,busy,set}=useFavorites(),active=data?.items.some(x=>x.symbol===symbol)===true;
  if(!symbolValid(symbol))return null;
  return <div className="favorite-toggle"><button type="button" className="home-secondary" aria-pressed={active} disabled={!data||busy}
    onClick={()=>void set(symbol,name||'',!active)}>{active?'★ 즐겨찾기 해제':'☆ 즐겨찾기 추가'}</button>{error&&<span role="alert">{error}</span>}</div>;
}
function FavoriteArticle({article:a}){
  return <li>{a.url?<a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a>:a.title}
    {(a.publisher||a.date)&&<small>{[a.publisher,a.date].filter(Boolean).join(' · ')}</small>}</li>;
}
function FavoriteCard({item,remove,load,busy,refresh,notice}){
  const {symbol,name,market,supply,news}=item,today=refresh?.date;
  const label=name||symbol,fresh=market?.date===today&&news?.date===today;
  return <li className="favorite-card">
    <header><h2><Link to={'/stocks/'+symbol}>{label}</Link>{name&&<small>{symbol}</small>}</h2>
      <button type="button" className="favorite-quiet" onClick={remove} disabled={busy} aria-label={label+' 즐겨찾기 해제'}>해제</button></header>
    <dl className="favorite-metrics">
      <div><dt>종가</dt><dd>{format(market?.close,'원')}</dd></div>
      <div><dt>거래량</dt><dd>{format(market?.volume,'주')}</dd></div>
    </dl>
    <p className="favorite-meta">{market?'KIS · '+market.date+' 기준'+(market.date!==today?' · 이전 거래일':'')+' · 조회 '+clock(market.receivedAt):'아직 저장된 종가·거래량이 없어요.'}</p>
    <details className="favorite-section"><summary>수급 {supply?<span>{supply.sourceTradeDate}</span>:<span>갱신 대기</span>}</summary>
      {supply?<><p>외국인 {format(supply.foreignerNet,'주')} · 기관 {format(supply.institutionNet,'주')}</p>
        <p className="favorite-meta">KIS · {supply.sourceTradeDate} 기준{today!==supply.sourceTradeDate?' · 이전 자료':''} · 조회 {clock(supply.observedAt)} · 최종 확정 여부 미확인</p></>:<p>장 마감 후 자동 갱신에서 확인해요.</p>}
    </details>
    <section className="favorite-section favorite-headlines" aria-label="뉴스">
      <h3>뉴스 {news&&<span>{news.articles.length}건</span>}</h3>
      {news&&<p className="favorite-meta">네이버 뉴스 · 조회 {clock(news.receivedAt)}{news.date!==today?' · 이전 조회':''}</p>}
      {news?.articles?.length?<ul className="favorite-news"><FavoriteArticle article={news.articles[0]}/></ul>:<p>{news?'이 조회에서 확인한 기사 없음':'아직 저장된 뉴스가 없어요.'}</p>}
      {news?.articles?.length>1&&<details><summary>뉴스 더보기</summary><ul className="favorite-news">
        {news.articles.slice(1).map((article,i)=><FavoriteArticle key={i} article={article}/>)}</ul></details>}
    </section>
    {!fresh&&<div className="favorite-actions"><button type="button" className="favorite-load" onClick={load} disabled={busy||!refresh?.manualAvailable}>가격·거래량·뉴스 불러오기</button>
      {!refresh?.manualAvailable&&<small>오후 5:30 이후에 직접 불러올 수 있어요.</small>}</div>}
    {notice&&<p role="status" className="favorite-meta">{notice}</p>}
  </li>;
}
export default function StockFavorites(){
  const {data,error,busy,set,load}=useFavorites();
  const [query,setQuery]=useState(''),[match,setMatch]=useState(null),[searching,setSearching]=useState(false),[searchError,setSearchError]=useState(''),[notice,setNotice]=useState(null);
  const searchGen=useRef(0);
  async function search(e){
    e.preventDefault();const input=query.trim();
    if(!input||searching)return;
    const current=++searchGen.current;
    setMatch(null);setSearchError('');setSearching(true);
    try{const next=await findStock(input);if(current===searchGen.current)setMatch(next);}
    catch(err){if(current===searchGen.current)setSearchError(err.message);}
    finally{if(current===searchGen.current)setSearching(false);}
  }
  const refresh=data?.refresh;
  const scheduled=refresh?.reason==='DAILY_AFTER_CLOSE_NOT_STARTED'&&refresh.startDate?
    refresh.startDate.slice(5).replace('-','/')+'부터 자동 갱신':refresh?.enabled?'장 마감 후 자동 갱신':'자동 갱신 꺼짐';
  const duplicate=match&&data?.items.some(item=>item.symbol===match.symbol);
  return <main className="favorites-page">
    <PageMeta path="/favorites"/>
    <Link to="/" className="favorite-link">← 기본 분석으로</Link>
    <div className="favorite-title"><h1>즐겨찾기</h1>{data&&<span>{data.items.length} / {data.max}종목</span>}</div>
    <p className="favorite-intro">{data&&<span>{scheduled} · </span>}실시간 시세가 아닌 저장 자료예요.</p>
    {error&&<p role="alert" className="favorite-error">{error}</p>}
    <form className="favorite-search" onSubmit={search}>
      <label htmlFor="favorite-symbol">종목 검색</label>
      <div><input id="favorite-symbol" maxLength={70} value={query} onChange={e=>{
        searchGen.current++;setQuery(e.target.value);setMatch(null);setSearchError('');setSearching(false);
      }} placeholder="예: 삼성전자 또는 005930" />
      <button type="submit" disabled={!query.trim()||searching}>{searching?'검색 중':'검색'}</button></div>
      {searchError&&<p role="alert" className="favorite-error">{searchError}</p>}
      {match&&<div className="favorite-match"><span><strong>{match.name||match.symbol}</strong>{match.name&&<small>{match.symbol}</small>}</span>
        <button type="button" disabled={!data||busy||duplicate} onClick={async()=>{if(await set(match.symbol,match.name,true)){setMatch(null);setQuery('');}}}>{duplicate?'등록됨':'추가'}</button></div>}
    </form>
    {data?.items.length?<ul className="favorite-list">{data.items.map(item=><FavoriteCard key={item.symbol} item={item} busy={busy} refresh={refresh}
      notice={notice?.symbol===item.symbol?notice.text:null} remove={()=>void set(item.symbol,'',false)}
      load={async()=>{setNotice(null);const next=await load(item.symbol);if(next)setNotice({symbol:item.symbol,text:outcomes[next.outcome]??'자료를 확인했어요.'});}}/>)}</ul>:
      data?<p className="favorite-empty">등록된 종목이 없어요. 이름으로 검색해서 추가해 보세요.</p>:!error&&<p role="status">즐겨찾기를 확인하는 중이에요.</p>}
  </main>;
}
