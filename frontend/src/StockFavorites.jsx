import React,{useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import PageMeta from './components/PageMeta.jsx';
import './favorites.css';

const symbolValid=s=>/^\d{6}$/.test(s);
const format=(x,suffix)=>Number.isFinite(x)?x.toLocaleString('ko-KR')+suffix:'미확인';
const clock=x=>x&&Number.isFinite(Date.parse(x))?new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'}).format(new Date(x)):'미확인';
async function request(symbol=null,body=null,signal){
  const res=await fetch('/api/stock/favorites'+(symbol?'/'+symbol:''),{signal,...(body?{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  if(!res.ok) throw Error(res.status===409?'즐겨찾기는 최대 20종목까지 등록할 수 있어요.':res.status===400?'6자리 종목코드를 확인해 주세요.':'즐겨찾기 저장소에 연결하지 못했어요.');
  const data=await res.json();
  if(!Array.isArray(data?.items))throw Error('즐겨찾기를 확인하지 못했어요.');
  return data;
}
function useFavorites(){
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const generation=useRef(0),pending=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();let timer;
    async function read(){
      const current=generation.current;
      if(!pending.current){
        try{const next=await request(null,null,controller.signal);if(!controller.signal.aborted&&current===generation.current&&!pending.current){setData(next);setError('');}}
        catch(e){if(!controller.signal.aborted&&current===generation.current&&!pending.current)setError(e.message);}
      }
      if(!controller.signal.aborted)timer=setTimeout(read,60000);
    }
    void read();
    return()=>{controller.abort();generation.current++;clearTimeout(timer);};
  },[]);
  async function set(symbol,name,enabled){
    if(pending.current||!symbolValid(symbol))return false;
    const current=++generation.current;pending.current=true;setBusy(true);setError('');
    try{const next=await request(symbol,{name,enabled});if(current===generation.current)setData(next);return true;}
    catch(e){if(current===generation.current)setError(e.message);return false;}
    finally{pending.current=false;if(current===generation.current)setBusy(false);}
  }
  return {data,error,busy,set};
}
export function FavoriteToggle({symbol,name}){
  const {data,error,busy,set}=useFavorites(),active=data?.items.some(x=>x.symbol===symbol)===true;
  if(!symbolValid(symbol))return null;
  return <div className="favorite-toggle"><button type="button" className="home-secondary" aria-pressed={active} disabled={!data||busy}
    onClick={()=>void set(symbol,name||'',!active)}>{active?'★ 즐겨찾기 해제':'☆ 즐겨찾기 추가'}</button>{error&&<span role="alert">{error}</span>}</div>;
}
function FavoriteCard({item,remove,busy,today}){
  const {symbol,name,market,supply,news}=item;
  return <li className="favorite-card">
    <header><h2><Link to={'/stocks/'+symbol}>{name||symbol}</Link>{name&&<small>{symbol}</small>}</h2>
      <button type="button" className="favorite-link" onClick={remove} disabled={busy} aria-label={(name||symbol)+' 즐겨찾기 해제'}>해제</button></header>
    <dl>
      <div><dt>종가 · 거래량</dt><dd>{format(market?.close,'원')} · {format(market?.volume,'주')}</dd>
        <dd className="favorite-meta">{market?'KIS · '+market.date+' 기준 · 조회 '+clock(market.receivedAt)+(market.date!==today?' · 이전 자료':''):'아직 저장된 가격·거래량 없음'}</dd></div>
      <div><dt>외국인 · 기관 순매수</dt><dd>{format(supply?.foreignerNet,'주')} · {format(supply?.institutionNet,'주')}</dd>
        <dd className="favorite-meta">{supply?'KIS · '+supply.sourceTradeDate+' 기준 · 조회 '+clock(supply.observedAt)+(supply.sourceTradeDate!==today?' · 이전 자료':'')+' · 최종 확정 여부 미확인':'아직 저장된 수급 없음'}</dd></div>
    </dl>
    <h3>뉴스</h3>
    {news&&<p className="favorite-meta">네이버 뉴스 · 조회 {clock(news.receivedAt)}{news.date!==today?' · 이전 자료':''}</p>}
    {news?.articles?.length?<ul className="favorite-news">{news.articles.map((a,i)=><li key={i}>{a.url?<a href={a.url} target="_blank" rel="noopener noreferrer">{a.title}</a>:a.title}
      {a.publisher&&<small>{a.publisher}</small>}{a.date&&<small>{a.date}</small>}</li>)}</ul>:<p>{news?'이 조회에서 확인한 기사 없음':'아직 저장된 뉴스 없음'}</p>}
  </li>;
}
export default function StockFavorites(){
  const {data,error,busy,set}=useFavorites(),[symbol,setSymbol]=useState('');
  return <main className="favorites-page">
    <PageMeta path="/favorites"/>
    <Link to="/" className="favorite-link">← 기본 분석으로</Link>
    <h1>즐겨찾기</h1>
    <p>내가 등록한 종목만 장 마감 후 종가·거래량·수급·뉴스를 확인합니다. 이 화면은 저장된 자료를 보여주며 실시간 시세가 아닙니다.</p>
    {data&&<p role="status" className="favorite-meta">{data.refresh?.enabled?'자동 갱신 켜짐'+(data.refresh.ready?'':' · 오늘 수집 조건 확인 대기'):'자동 갱신 아직 꺼짐'} · {data.items.length} / {data.max}</p>}
    {error&&<p role="alert">{error}</p>}
    <form onSubmit={async e=>{e.preventDefault();if(await set(symbol,'',true))setSymbol('');}}>
      <label htmlFor="favorite-symbol">6자리 종목코드</label>
      <input id="favorite-symbol" inputMode="numeric" maxLength={6} value={symbol} onChange={e=>setSymbol(e.target.value.replace(/\D/g,''))} placeholder="예: 005930" />
      <button type="submit" disabled={!data||busy||!symbolValid(symbol)}>즐겨찾기 추가</button>
    </form>
    {data?.items.length?<ul className="favorite-list">{data.items.map(item=><FavoriteCard key={item.symbol} item={item} busy={busy} today={data.refresh?.date}
      remove={()=>void set(item.symbol,'',false)} />)}</ul>:data?<p>등록된 종목이 없어요. 종목을 추가해 주세요.</p>:!error&&<p role="status">즐겨찾기를 확인하는 중이에요.</p>}
  </main>;
}
