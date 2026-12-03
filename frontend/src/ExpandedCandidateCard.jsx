import {formatKRW} from './utils/numbers.js';
import React from 'react';
import './expanded-recommendation.css';
import {recommendationDataDates} from './recommendationDataDates.js';
import {strategyExplanation} from './utils/strategyExplanation.js';
import {detailSupplyPresentation} from './utils/detailSupply.js';

const gradeLabels={PRIORITY_CANDIDATE:'조건 우수 후보',CHASE_CAUTION:'가격 추격 주의',WATCH_CANDIDATE:'관심 후보'};
const numeric=value=>typeof value==='number'&&Number.isFinite(value);
const number=value=>numeric(value)?value.toLocaleString('ko-KR'):'미확인';
const price=value=>numeric(value)&&value>0?formatKRW(value,'미확인'):'미확인';
const percent=value=>numeric(value)?`${value>0?'+':''}${number(value)}%`:'미확인';
const text=value=>typeof value==='string'&&value.trim()?value:'미확인';
const count=value=>Number.isSafeInteger(value)&&value>=0?number(value):'미확인';
const condition=value=>value===true?'통과':value===false?'미충족':'미확인';
const words=value=>Array.isArray(value)?value.filter(x=>typeof x==='string').join(' · ')||'없음':'미확인';
export const safeEvidenceUrl=value=>{
  if(typeof value!=='string')return null;
  try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password?url.href:null;}
  catch{return null;}
};
const volumeFields=[['currentVolume','거래량'],['averageVolume20','20일 평균 거래량'],['volumeRatio','거래량 비율'],
  ['foreignerNet','외국인 순수급'],['institutionNet','기관 순수급']];
const kisTime=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?
  new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'medium'}).format(new Date(value))+' KST':'미조회';

// Presentation only: no services, hooks, requests, ranking or price calculations.
export default function ExpandedCandidateCard({item,children,screening=false,onSelect,historical=false,supplyCollectionClosed=false}){
  const strategy=item.strategy??{},assessment=item.newsAssessment??{},metadata=item.dataMetadata?.price;
  const riskReward=item.riskReward;
  const supplyView=detailSupplyPresentation({assessment:item.supplyAssessment,lastKnownAssessment:item.lastKnownSupplyAssessment,historical,
    currentSupplyState:supplyCollectionClosed?'CLOSED':'CURRENT_SESSION'},item.symbol);
  const supplyHistory=supplyView?.historical===true;
  const dataDates=recommendationDataDates(supplyHistory?{...item,strategy:{...strategy,dataMetadata:{...strategy.dataMetadata,supply:supplyView.assessment.metadata}}}:item);
  const volumePending=strategy.volumePassed===null&&strategy.volumeAssessment?.status==='INTRADAY_PENDING';
  const supply=supplyHistory?supplyView.assessment:item.supplyAssessment,collectionClosed=supplyCollectionClosed||supply?.status==='CLOSED';
  const closedSupplyLabel=supply?.reason==='NON_TRADING_DAY'?'휴장':supply?.observedAt?'수집 종료 · 자료 미확인':'오늘 자료 미수집';
  const supplyLabel=supplyHistory?'이전 관측 참고 · 현재 판정 제외':collectionClosed?closedSupplyLabel:supply?.status==='PENDING'?'집계 대기':'미확인';
  const supplyNote=supply?.status==='READY'?(historical||collectionClosed?'저장 당시 회차 관측 추론':'당일 회차 관측 추론'):
    collectionClosed?closedSupplyLabel+(supply?.observedAt||supply?.reason==='NON_TRADING_DAY'?'':' · 수집 종료'):'수급 확인 대기/자료 부족';
  const news=Array.isArray(item.news)?item.news.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)).slice(0,3):null;
  const conditions=[['추세',strategy.trendPassed],['거래량',strategy.volumePassed],['수급',strategy.supplyPassed],['뉴스',assessment.newsPassed]];
  return <>
    <div className="expanded-card-heading">{screening&&onSelect?<button type="button" className="expanded-stock-name" onClick={()=>onSelect({code:item.symbol,name:item.stockName||item.symbol})}>{item.stockName||item.symbol}</button>:<strong>{item.stockName||item.symbol}</strong>}<small>{item.symbol}</small></div>
    <p className={dataDates.hasMissingDates||dataDates.mismatch?"home-warning expanded-basis-warning":"expanded-card-note expanded-basis-warning"}><strong>관측 자료 기준 후보</strong> · {dataDates.basisLabel}</p>
    <p className="expanded-card-grade">{gradeLabels[item.grade]||text(item.grade)} · {historical?'저장 당시 조건 점수':'분석 조건 점수'} {number(item.score)} / 4</p>
    {historical&&<p className="expanded-card-note">과거 저장값입니다. 아래 수급 조건은 저장 당시 판정이며, 오늘 수급 판정은 확인 대기/장 마감으로 구분합니다.</p>}
    {!screening&&<dl className="expanded-card-prices">
      <div className="expanded-card-quote"><dt>분석 당시 조회가</dt><dd>{price(item.currentPrice)}</dd></div>
      <div><dt>등락률</dt><dd>{percent(item.changeRate)}</dd></div>
    </dl>}
    {screening&&<details className="expanded-card-evidence expanded-card-more"><summary>손익비 더보기</summary>
    <p className="expanded-card-note">손익비 참고 상태: {riskReward?.available===true?
      gradeLabels[riskReward.classification]||'판정 미확인':'손익비 미확인'}
      {typeof riskReward?.reason==='string'&&riskReward.reason&&<> · {strategyExplanation(riskReward.reason)}</>}
    </p></details>}
    <ul className="expanded-card-conditions" aria-label="분석 조건">
      {conditions.map(([label,value])=><li key={label} className={value===true?'condition-pass':value===false?'condition-fail':'condition-unknown'}>
        <span>{label}</span><strong>{historical&&label==='수급'?'저장 당시 '+condition(value):label==='수급'&&supply&&value!==true&&value!==false?supplyLabel:label==='거래량'&&volumePending?(collectionClosed?'저장된 장중 자료':'장중 확인 중'):condition(value)}</strong>
      </li>)}
    </ul>
    {volumePending&&<p className="expanded-card-note">{collectionClosed?'저장된 장중 거래량입니다. 장 마감 자료를 새로 확인하지 않았습니다.':'당일 누적 거래량은 장 마감 전 최종 판정하지 않습니다.'}</p>}
    {(supply||supplyView?.directionLabel||item.naverDailySupply)&&<details className="expanded-card-evidence expanded-card-more"><summary>수급 더보기</summary>
    {supply&&(supply.source==='KIS_DAILY_INVESTOR'?<p className="expanded-card-note">KIS 장후 일별 수급 · 제공 거래일 {supply.sourceTradeDate??'미확인'} · 실제 서버 조회 {kisTime(supply.observedAt)} · 제공 갱신시각·최종 확정 여부 미확인 · 외국인+기관 합계는 두 순매수 수량의 합 · {historical||supplyHistory?'저장 당시 관측 · 현재 판정 제외':supply.status==='READY'?'거래일 확인 · 추천 반영':'오늘 자료 미확인 · 추천 미반영'}</p>:<p className="expanded-card-note">KIS 누적 추정 수급 · 원천 거래일·실제 제공 갱신시각 미제공 · 관측일 {supply.observedDate??'미확인'} (추론) · 실제 서버 조회 {kisTime(supply.observedAt)} · 회차 {supply.expectedInputCode??'미확인'} / 입력 일정 {supply.plannedInputTimeKst??'미확인'} KST (다음 조회 시각 아님) · {supplyHistory?'이전 관측 참고 · 현재 수급 점수 제외':supplyNote}</p>)}
    {supplyView?.directionLabel&&<p className="expanded-card-note">{supplyView.directionLabel}</p>}
    {supply?.reusedForAnalysis&&<p className="expanded-card-note">이전 분석에서 관측한 수급 재사용 · 원래 조회시각 유지</p>}
    {item.naverDailySupply&&<p className="expanded-card-note">NAVER 일별 참고(판정 미반영) · 기준일 {item.naverDailySupply.supplyDate??'미확인'} · 외국인 {number(item.naverDailySupply.foreignerNet)} · 기관 {number(item.naverDailySupply.institutionNet)}</p>}
    </details>}
    {screening&&<div className="expanded-selection-reasons">
      <p><strong>분석 근거 · 충족 조건</strong> {words(item.passedConditions)}</p>
      <p><strong>미충족 조건</strong> {words(item.failedConditions)}</p>
      {item.pendingConditions?.length>0&&<p><strong>{collectionClosed?'확인 필요 조건':'장중 확인 중 조건'}</strong> {words(item.pendingConditions)}</p>}
      <p><strong>미확인 조건</strong> {words(item.unknownConditions)}</p>
    </div>}
    <details className="expanded-card-evidence expanded-card-more"><summary>데이터 기준 더보기</summary>
    <section className="expanded-data-dates" aria-label="데이터 기준">
      {dataDates.mismatch&&<p className="expanded-data-date-warning">데이터 기준일이 서로 다릅니다. 아래 항목별 기준을 확인하세요.</p>}
      <dl>{dataDates.rows.map(row=><div key={row.key}>
        <dt>{row.label}</dt><dd><span>{row.value}{row.key==='price'&&dataDates.closeAmount!==null&&<> · {price(dataDates.closeAmount)}</>}</span><small>제공처: {row.source}{row.asOf&&<> · {row.asOf}</>}{row.lookup&&<> · {row.lookup}</>}</small></dd>
      </div>)}</dl>
    </section></details>
    <details className="expanded-card-evidence"><summary>상세 근거 보기</summary>
      <p className="expanded-card-note">{screening?'분석 당시 저장된 선정 근거이며, 시세 최신성과 매수 허가를 뜻하지 않습니다.':'분석 당시 자료입니다. 참고 가격은 주문 지시가 아니며, 시세 최신성을 보장하지 않습니다.'}</p>
      <h4>거래량·수급</h4>
      <dl className="expanded-card-facts">{volumeFields.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{number(supplyHistory&&['foreignerNet','institutionNet'].includes(key)?supply[key]:strategy[key])}</dd></div>)}</dl>
      <p className="expanded-card-note">거래량·수급 단위와 확정 여부는 이 화면에서 추가 검증하지 않습니다.</p>
      <h4>뉴스 필터 근거</h4>
      <dl className="expanded-card-facts">
        <div><dt>뉴스 조건</dt><dd>{condition(assessment.newsPassed)}</dd></div>
        <div><dt>저장된 평가 상태</dt><dd>{text(assessment.sentiment)}</dd></div>
        <div><dt>평가 기사 수</dt><dd>{count(assessment.newsCount)}</dd></div>
        <div><dt>긍정 단서 수</dt><dd>{count(assessment.positiveCount)}</dd></div>
        <div><dt>부정 단서 수</dt><dd>{count(assessment.negativeCount)}</dd></div>
      </dl>
      <p className="home-warning">뉴스 필터 통과는 전체 뉴스 확인·악재 없음·최신성 검증·매수 허가를 뜻하지 않습니다.</p>
      {news?.length?<ol className="expanded-card-news">{news.map((article,index)=>{
        const url=safeEvidenceUrl(article.url);
        return <li key={index}><strong>{text(article.title)}</strong>
          {typeof article.summary==='string'&&article.summary.trim()&&<p className="expanded-card-news-summary">{article.summary}</p>}
          <p>제공처/언론사: {text(article.publisher)}</p>
          <p>제공처 표기 시각: {text(article.date??article.dataMetadata?.sourceTimestamp)}</p>
          {url&&<a href={url} target="_blank" rel="noopener noreferrer">저장된 원문 링크</a>}
        </li>;
      })}</ol>:<p>{news?'저장된 뉴스 없음':'저장된 뉴스 미확인'}</p>}
      <p className="expanded-card-note">저장된 뉴스 중 최대 3건을 표시합니다. 제공처 표기 시각은 최초 발행 시각으로 검증되지 않았으며, 뉴스의 최신성·완전성은 미확인입니다.</p>
      {!screening&&<><h4>손익비 · 분석 당시 조회가 기준</h4>
      {riskReward?.available===true?<dl className="expanded-card-facts">
        <div><dt>상승 여력</dt><dd>{percent(riskReward.currentUpsidePercent)}</dd></div>
        <div><dt>하락 위험</dt><dd>{percent(riskReward.currentDownsidePercent)}</dd></div>
        <div><dt>손익비</dt><dd>{number(riskReward.currentRiskRewardRatio)}</dd></div>
      </dl>:<p>손익비 미확인</p>}
      {typeof riskReward?.reason==='string'&&riskReward.reason&&<p className="expanded-card-note">저장된 손익비 근거: {strategyExplanation(riskReward.reason)}</p>}</>}
      <h4>당시 선정 조건</h4>
      <p>통과: {words(item.passedConditions)}</p><p>미충족: {words(item.failedConditions)}</p><p>미확인: {words(item.unknownConditions)}</p>
      {item.pendingConditions?.length>0&&<p>{collectionClosed?'확인 필요':'장중 확인 중'}: {words(item.pendingConditions)}</p>}
      <p className={metadata?.freshnessStatus==='STALE'?'home-warning':'expanded-card-note'}>
        {metadata?.freshnessStatus==='STALE'?'오래된 자료 · 최신성 재확인 필요':'최신성 미확인 · 실시간 시세가 아닙니다.'}
      </p>
    </details>
    {screening&&onSelect&&<button type="button" className="home-secondary expanded-detail-link" onClick={()=>onSelect({code:item.symbol,name:item.stockName||item.symbol})}>현재 상세 분석 보기</button>}
    {children}
  </>;
}
