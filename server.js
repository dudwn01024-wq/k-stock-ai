const {createKisQuoteService}=require('./services/kisQuoteService');
const {buildAnalysisExtensions}=require('./services/analysisExtensions');
const {readKisScreeningSnapshot,storedKisScreeningSnapshot,createKisRecommendationFastScreen,createScreeningSnapshotReuse}=require('./services/kisRecommendationDaily');
const { dataFreshness, dateConsistency, sourceDate, withDataMetadata } = require('./services/dataFreshness');
const {selectAnalysisPrice,analysisMetadata}=require('./services/analysisProvenance');
const {assessRecommendationVolume,isIntradayVolumePending}=require('./services/recommendationVolumePolicy');
const express = require('express');
const dotenv = require('dotenv');
const {AsyncLocalStorage}=require('node:async_hooks');

dotenv.config();

const {
  fetchKisDailyOHLCV, fetchKisChartOHLCV, fetchKisQuoteData
} = require('./services/kisMarketData');

const {
  analyzeMovingAverages
} = require('./services/chartAnalysis');
const {
  calculateTradingStrategy
} = require('./services/tradingStrategy');

const app = express();
const PORT = process.env.PORT || 5000;
const {installPrivateSite}=require('./services/privateSiteAccess');
const privateSite=installPrivateSite(app,{env:process.env});
require('./services/kisChartRoutes').registerKisChartRoutes(app,{readChart:fetchKisChartOHLCV});
const recommendationRequestContext=new AsyncLocalStorage();
const recommendationFetch=async (...args)=>{
  const context=recommendationRequestContext.getStore();
  if(context){
    const url=String(args[0]);
    const category=url.includes('/api/news/stock/')?'news':'deep';
    context.recordRequest(category);
    try{
      // Expanded-only provider calls have one bounded attempt per existing request.
      const options={...(args[1]||{}),redirect:'error',signal:AbortSignal.timeout(15000)};
      const response=await fetch(args[0],options);
      if(!response.ok)context.recordFailure(category);
      return response;
    }catch(error){context.recordFailure(category);throw error;}
  }
  return fetch(...args);
};
const {resolveExecutionMode,installExecutionMode}=require('./services/executionMode');
const executionMode=resolveExecutionMode(process.env.KSTOCK_EXECUTION_MODE,process.env.NODE_ENV);

// Register private routes only for the explicitly enabled local server.
installExecutionMode(app,executionMode);
const {createSiteHoldingGuidance,registerSiteHoldingGuidanceRoutes}=require('./services/siteHoldingGuidance');
const holdingGuidanceAccess=createSiteHoldingGuidance(privateSite.access);
registerSiteHoldingGuidanceRoutes(app,holdingGuidanceAccess,privateSite.access);
const {createKisSupplyRuntime,projectScreeningRecommendations}=require('./services/kisSupplyRuntime');
const {createRenderScheduledQuota}=require('./services/kisScheduledQuota');
const scheduledQuota=createRenderScheduledQuota({render:process.env.RENDER,serviceId:process.env.RENDER_SERVICE_ID,instanceId:process.env.RENDER_INSTANCE_ID});
scheduledQuota.initialize({allowCreate:process.env.KIS_SCHEDULED_SUPPLY_ENABLED!=='true'});
const {registerIntradaySupplyRoutes}=require('./services/intradaySupplyApi');
const {createRenderKisRecommendationStore}=require('./services/kisRecommendationStore');
const {createAutonomousKisRecommendations,registerLatestKisRecommendations}=require('./services/kisAutonomousRecommendations');
const kisRecommendationStore=createRenderKisRecommendationStore({quota:scheduledQuota});
kisRecommendationStore.initialize({allowCreate:process.env.KIS_AUTONOMOUS_RECOMMENDATIONS_ENABLED!=='true'});
const autonomousKis=createAutonomousKisRecommendations({env:process.env,store:kisRecommendationStore,quota:scheduledQuota,
  audit:event=>console.log('[K-Stock AI] Autonomous KIS event '+JSON.stringify(event)),calculateDetail:calculateTradingStrategy,
  projectRecommendations:(items,resolve)=>projectScreeningRecommendations(items,resolve,{score:getRecommendationScore,grade:getFinalRecommendationGrade,
    reason:buildRecommendationReason,risk:calculateRiskReward,rank:rankRecommendationResults})});
const kisSupplyRuntime=autonomousKis.runtime;
const scheduledSupply=kisSupplyRuntime.scheduled;
registerIntradaySupplyRoutes(app,kisSupplyRuntime.adapter,privateSite.access,scheduledSupply);
// Autonomous worker is started after the recommendation calculators are initialized.
console.log(`[K-Stock AI] Scheduled supply startup enabled=${scheduledSupply.status().enabled} scoreEnabled=${scheduledSupply.status().scoreEnabled}`);
console.log('[K-Stock AI] Scheduled supply quota '+JSON.stringify({ready:scheduledQuota.status().ready,reason:scheduledQuota.status().reason,
  version:scheduledQuota.status().version,rollbackProtection:scheduledQuota.status().rollbackProtection,
  queriesReservedToday:scheduledQuota.status().queriesReservedToday,httpReservedToday:scheduledQuota.status().httpReservedToday,httpAttemptsToday:scheduledQuota.status().httpAttemptsToday}));
app.use(express.json());

const NAVER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
};

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const {selectKisAiSupply,withoutAiSupply,buildSingleSupplyAiInput}=require('./services/aiAnalysisInput');
const PRIMARY_GEMINI_MODEL =
  process.env.GEMINI_MODEL ||
  'gemini-3.8-flash';

// Official model IDs; unavailable 2.5 is excluded. Existing successful/503/timeout models remain fallback choices.
const GEMINI_FALLBACK_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite'
];

const GEMINI_REQUEST_TIMEOUT_MS = 15000;
const MAX_GEMINI_CALLS = 5;
const GEMINI_UNAVAILABLE_MESSAGE =
  'AI 해설 서비스를 일시적으로 이용하기 어렵습니다. 잠시 후 다시 시도해 주세요.';

const RECOMMENDATION_WATCHLIST = [
  { symbol: '005930', name: '삼성전자' },
  { symbol: '000660', name: 'SK하이닉스' },
  { symbol: '373220', name: 'LG에너지솔루션' },
  { symbol: '207940', name: '삼성바이오로직스' },
  { symbol: '005380', name: '현대차' },
  { symbol: '000270', name: '기아' },
  { symbol: '068270', name: '셀트리온' },
  { symbol: '035420', name: 'NAVER' },
  { symbol: '035720', name: '카카오' },
  { symbol: '005490', name: 'POSCO홀딩스' },
  { symbol: '105560', name: 'KB금융' },
  { symbol: '055550', name: '신한지주' },
  { symbol: '086790', name: '하나금융지주' },
  { symbol: '316140', name: '우리금융지주' },
  { symbol: '028260', name: '삼성물산' },
  { symbol: '006400', name: '삼성SDI' },
  { symbol: '051910', name: 'LG화학' },
  { symbol: '012450', name: '한화에어로스페이스' },
  { symbol: '329180', name: 'HD현대중공업' },
  { symbol: '042660', name: '한화오션' },
  { symbol: '034020', name: '두산에너빌리티' },
  { symbol: '064350', name: '현대로템' },
  { symbol: '015760', name: '한국전력' },
  { symbol: '033780', name: 'KT&G' },
  { symbol: '017670', name: 'SK텔레콤' },
  { symbol: '066570', name: 'LG전자' },
  { symbol: '009150', name: '삼성전기' },
  { symbol: '003490', name: '대한항공' },
  { symbol: '090430', name: '아모레퍼시픽' },
  { symbol: '352820', name: '하이브' },
  { symbol: '010140', name: '삼성중공업' },
  { symbol: '011200', name: 'HMM' },
  { symbol: '010950', name: 'S-Oil' },
  { symbol: '096770', name: 'SK이노베이션' },
  { symbol: '003670', name: '포스코퓨처엠' },
  { symbol: '247540', name: '에코프로비엠' },
  { symbol: '086520', name: '에코프로' },
  { symbol: '003230', name: '삼양식품' },
  { symbol: '004170', name: '신세계' },
  { symbol: '139480', name: '이마트' },
  { symbol: '035250', name: '강원랜드' },
  { symbol: '010130', name: '고려아연' },
  { symbol: '018260', name: '삼성에스디에스' },
  { symbol: '259960', name: '크래프톤' },
  { symbol: '251270', name: '넷마블' },
  { symbol: '323410', name: '카카오뱅크' },
  { symbol: '377300', name: '카카오페이' },
  { symbol: '402340', name: 'SK스퀘어' },
  { symbol: '267250', name: 'HD현대' },
  { symbol: '011070', name: 'LG이노텍' }
];

const RECOMMENDATION_CONCURRENCY = 2;
const RECOMMENDATION_AI_LIMIT = 3;

const sleep = (ms) =>
  new Promise((resolve) =>
    setTimeout(resolve, ms)
  );

const parseNumber = (value) => {
  if (
    value === null ||
    value === undefined ||
    value === ''
  ) {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? value
      : null;
  }

  if (typeof value !== 'string') {
    return null;
  }

  const cleaned =
    value
      .replace(/,/g, '')
      .replace(/\s/g, '')
      .trim();

  if (!cleaned) {
    return null;
  }

  const num =
    Number(cleaned);

  return Number.isFinite(num)
    ? num
    : null;
};

const round2 = (value) =>
  Number.isFinite(value)
    ? Number(
        value.toFixed(2)
      )
    : null;

const average = (numbers) => {
  if (
    !Array.isArray(numbers) ||
    numbers.length === 0
  ) {
    return null;
  }

  if (
    numbers.some(
      (value) =>
        !Number.isFinite(value)
    )
  ) {
    return null;
  }

  return Math.round(
    numbers.reduce(
      (sum, value) =>
        sum + value,
      0
    ) / numbers.length
  );
};

const validateSymbol = (symbol) =>
  /^\d{6}$/.test(
    String(symbol || '')
  );
const getIntegrationInfoValue = (
  integrationData,
  code
) => {
  if (
    !integrationData ||
    !Array.isArray(
      integrationData.totalInfos
    )
  ) {
    return null;
  }

  const found =
    integrationData.totalInfos.find(
      (item) =>
        item &&
        item.code === code
    );

  return found
    ? found.value
    : null;
};

const getLatestDealTrend = (
  integrationData
) => {
  if (
    !integrationData ||
    !Array.isArray(
      integrationData.dealTrendInfos
    )
  ) {
    return null;
  }

  const list =
    integrationData.dealTrendInfos.filter(
      Boolean
    );

  if (
    list.length === 0
  ) {
    return null;
  }

  const getDateValue =
    (item) =>
      item.localTradedAt ||
      item.tradeDate ||
      item.bizdate ||
      item.date ||
      item.localDate ||
      null;

  const withDate =
    list.filter((item) =>
      getDateValue(item)
    );

  if (
    withDate.length ===
    list.length
  ) {
    return [...list].sort(
      (a, b) =>
        String(
          getDateValue(b)
        ).localeCompare(
          String(
            getDateValue(a)
          )
        )
    )[0];
  }

  return list[0];
};

const findMatchingStock = (
  data,
  queryName
) => {
  const targetName =
    String(
      queryName || ''
    )
      .trim()
      .toLowerCase();

  if (!targetName) {
    return null;
  }

  const normalizeCode =
    (value) => {
      if (
        value === null ||
        value === undefined
      ) {
        return null;
      }

      const code =
        String(value).trim();

      return /^\d{6}$/.test(
        code
      )
        ? code
        : null;
    };

  const inspectNode =
    (node) => {
      if (!node) {
        return null;
      }

      if (
        Array.isArray(node)
      ) {
        const strings =
          node
            .filter(
              (value) =>
                typeof value ===
                'string'
            )
            .map(
              (value) =>
                value.trim()
            );

        const exactName =
          strings.find(
            (value) =>
              value.toLowerCase() ===
              targetName
          );

        const codeValue =
          node.find(
            (value) =>
              normalizeCode(
                value
              )
          );

        const code =
          normalizeCode(
            codeValue
          );

        if (
          exactName &&
          code
        ) {
          return {
            symbol:
              code,

            name:
              exactName
          };
        }
      } else if (
        typeof node ===
        'object'
      ) {
        const name =
          node.name ||
          node.stockName ||
          node.title ||
          node.nm ||
          node.itemName ||
          null;

        const code =
          normalizeCode(
            node.code ||
            node.itemCode ||
            node.symbol ||
            node.cd ||
            node.stockCode ||
            null
          );

        if (
          typeof name ===
            'string' &&
          name
            .trim()
            .toLowerCase() ===
            targetName &&
          code
        ) {
          return {
            symbol:
              code,

            name:
              name.trim()
          };
        }
      }

      return null;
    };

  const traverse =
    (node) => {
      if (!node) {
        return null;
      }

      const direct =
        inspectNode(node);

      if (direct) {
        return direct;
      }

      if (
        Array.isArray(node)
      ) {
        for (
          const child of node
        ) {
          const result =
            traverse(child);

          if (result) {
            return result;
          }
        }
      } else if (
        typeof node ===
        'object'
      ) {
        for (
          const key of
          Object.keys(node)
        ) {
          const result =
            traverse(
              node[key]
            );

          if (result) {
            return result;
          }
        }
      }

      return null;
    };

  return traverse(data);
};

const mapWithConcurrency =
  async (
    items,
    limit,
    worker
  ) => {
    const results =
      new Array(
        items.length
      );

    let nextIndex = 0;

    const runWorker =
      async () => {
        while (true) {
          const currentIndex =
            nextIndex;

          nextIndex += 1;

          if (
            currentIndex >=
            items.length
          ) {
            return;
          }

          results[currentIndex] =
            await worker(
              items[currentIndex],
              currentIndex
            );
        }
      };

    const workerCount =
      Math.max(
        1,
        Math.min(
          limit,
          items.length
        )
      );

    await Promise.all(
      Array.from(
        {
          length:
            workerCount
        },
        () =>
          runWorker()
      )
    );

    return results;
  };

// ========================================
// STOCK QUOTE DATA
// ========================================

const {fetchStockNewsBySymbol}=require('./services/naverMarketData').createNaverMarketData({fetchImpl:recommendationFetch});
const fetchStockQuoteData=createKisQuoteService({fetchQuote:fetchKisQuoteData,getRequestContext:()=>recommendationRequestContext.getStore()});
const {createStockDetailNews}=require('./services/stockDetailNews');
const stockDetailNews=createStockDetailNews({fetchNews:fetchStockNewsBySymbol});

// ========================================
// STOCK NEWS DATA
// ========================================

// ========================================
// STRATEGY CALCULATION
// ========================================

const calculateStrategy =
  async (symbol, {intradayVolume=false,dailySnapshot}={}) => {
    const emptyResult =
      () => ({
        decisionRole: 'SCREENING',
        symbol,

        currentPrice:
          null,

        ma5:
          null,

        ma20:
          null,

        recentHigh20:
          null,

        recentLow20:
          null,

        nearestSupport:
          null,

        nearestResistance:
          null,

        currentVolume:
          null,

        averageVolume20:
          null,

        volumeRatio:
          null,

        foreignerNet:
          null,

        institutionNet:
          null,

        netSupplyTotal:
          null,

        trendPassed:
          null,

        volumePassed:
          null,

        supplyPassed:
          null,

        signal:
          'INSUFFICIENT_DATA',

        entryPrice:
          null,

        takeProfitPrice:
          null,

        stopLossPrice:
          null,

        dataPoints:
          0
      });

    const daily = dailySnapshot === undefined
      ? await readKisScreeningSnapshot(symbol,{fetchDaily:fetchKisDailyOHLCV})
      : storedKisScreeningSnapshot(symbol,dailySnapshot);
    if (!daily.available) return {...emptyResult(),priceBasis:'KIS_DAILY_CLOSE',dataIssue:daily.reason};
    const data = daily.rows;
    const receivedAt = daily.receivedAt; // Preserve the exact fast-screen observation during deep reuse.

    const rows =
      data
        .map(
          (item) => ({
            date: item.date,

            close:
              parseNumber(
                item.close
              ),

            high:
              parseNumber(
                item.high
              ),

            low:
              parseNumber(
                item.low
              ),

            volume:
              parseNumber(
                item.volume
              )
          })
        )
        .filter(
          (item) =>
            Number.isFinite(
              item.close
            ) &&
            Number.isFinite(
              item.high
            ) &&
            Number.isFinite(
              item.low
            ) &&
            Number.isFinite(
              item.volume
            )
        );

    if (
      rows.length === 0
    ) {
      return emptyResult();
    }

    const currentPrice =
      rows[0]?.close ??
      null;

    const currentVolume =
      rows[0]?.volume ??
      null;

    const ma5 =
      rows.length >= 5
        ? average(
            rows
              .slice(
                0,
                5
              )
              .map(
                (item) =>
                  item.close
              )
          )
        : null;

    const has20 =
      rows.length >= 20;

    const recent20 =
      has20
        ? rows.slice(
            0,
            20
          )
        : [];

    const ma20 =
      has20
        ? average(
            recent20.map(
              (item) =>
                item.close
            )
          )
        : null;

    const recentHigh20 =
      has20
        ? Math.max(
            ...recent20.map(
              (item) =>
                item.high
            )
          )
        : null;

    const recentLow20 =
      has20
        ? Math.min(
            ...recent20.map(
              (item) =>
                item.low
            )
          )
        : null;

    const hasVolume20 =
      rows.length >= 21;

    const previous20ForVolume =
      hasVolume20
        ? rows.slice(
            1,
            21
          )
        : [];

    const averageVolume20 =
      hasVolume20
        ? average(
            previous20ForVolume.map(
              (item) =>
                item.volume
            )
          )
        : null;

    const volumeRatio =
      Number.isFinite(
        currentVolume
      ) &&
      Number.isFinite(
        averageVolume20
      ) &&
      averageVolume20 > 0
        ? round2(
            currentVolume /
            averageVolume20
          )
        : null;

    // Recommendation supply is KIS-only; a missing cache remains pending.
    const requestContext=recommendationRequestContext.getStore();
    const reportSupply=requestContext?.reportSupply;
    const intradaySupplyAssessment=reportSupply instanceof Map?
      (reportSupply.get(symbol)??{foreignerNet:null,institutionNet:null,screeningPassed:null,metadata:null,status:'UNAVAILABLE'}):
      ((requestContext?.manualExpanded?resolveGeneralSupply(symbol,rows[0]?.date,requestContext.manualSupply):null)??scheduledSupply.resolve(symbol));
    const foreignerNet=intradaySupplyAssessment.foreignerNet;
    const institutionNet=intradaySupplyAssessment.institutionNet;
    const supplyMetadata=intradaySupplyAssessment.metadata;
    const dailyMetadata = daily.metadata;
    const dataMetadata = { price: dailyMetadata, volume: dailyMetadata, supply: supplyMetadata,
      dateConsistency: dateConsistency([dailyMetadata, supplyMetadata]) };
    const netSupplyTotal =
      Number.isFinite(
        foreignerNet
      ) &&
      Number.isFinite(
        institutionNet
      )
        ? foreignerNet +
          institutionNet
        : null;

    if (
      !Number.isFinite(
        currentPrice
      ) ||
      !Number.isFinite(
        ma5
      ) ||
      !Number.isFinite(
        ma20
      ) ||
      !Number.isFinite(
        recentHigh20
      ) ||
      !Number.isFinite(
        recentLow20
      )
    ) {
      return {
        ...emptyResult(),
        dataMetadata,
        priceBasis:'KIS_DAILY_CLOSE',

        currentPrice,
        ma5,
        ma20,
        recentHigh20,
        recentLow20,
        currentVolume,
        averageVolume20,
        volumeRatio,
        foreignerNet,
        institutionNet,
        netSupplyTotal,

        dataPoints:
          Math.min(
            rows.length,
            20
          )
      };
    }

    const supportCandidates =
      [
        ma5,
        ma20,
        recentLow20
      ]
        .filter(
          (value) =>
            Number.isFinite(
              value
            ) &&
            value <=
              currentPrice
        )
        .sort(
          (a, b) =>
            b - a
        );

    const nearestSupport =
      supportCandidates[0] ??
      null;

    const resistanceCandidates =
      [
        ma5,
        ma20,
        recentHigh20
      ]
        .filter(
          (value) =>
            Number.isFinite(
              value
            ) &&
            value >
              currentPrice
        )
        .sort(
          (a, b) =>
            a - b
        );

    const nearestResistance =
      resistanceCandidates[0] ??
      null;

    const trendPassed =
      currentPrice >=
        ma5 &&
      ma5 >=
        ma20;

    const completedVolumePassed =
      Number.isFinite(
        currentVolume
      ) &&
      Number.isFinite(
        averageVolume20
      )
        ? currentVolume >=
          averageVolume20
        : null;

    const volumeAssessment = intradayVolume ? assessRecommendationVolume({
      sourceBusinessDate: rows[0]?.date, observedAt: receivedAt, currentVolume, averageVolume20
    }) : null;
    const volumePassed = intradayVolume ? volumeAssessment.volumePassed : completedVolumePassed;
    const pendingConditions = intradayVolume && isIntradayVolumePending({volumePassed,volumeAssessment}) ? ['거래량'] : [];

    if(intradaySupplyAssessment?.status==='PENDING')pendingConditions.push('수급');
    const supplyPassed = intradaySupplyAssessment.screeningPassed;

    const allConditionsPassed =
      trendPassed === true &&
      volumePassed === true &&
      supplyPassed === true;

    let signal =
      (trendPassed === null || supplyPassed === null || (volumePassed === null && !pendingConditions.length)) ? 'INSUFFICIENT_DATA' : 'WAIT';
    if(intradaySupplyAssessment?.status==='PENDING'&&trendPassed!==null)signal='WAIT_INTRADAY_CONFIRMATION';

    let entryPrice =
      null;

    let takeProfitPrice =
      null;

    let stopLossPrice =
      null;

    if (
      allConditionsPassed
    ) {
      signal =
        'BUY_CANDIDATE';

      entryPrice =
        nearestSupport;

      if (
        Number.isFinite(
          entryPrice
        ) &&
        recentHigh20 >
          entryPrice
      ) {
        takeProfitPrice =
          recentHigh20;
      }

      const stopCandidates =
        [
          ma20,
          recentLow20
        ]
          .filter(
            (value) =>
              Number.isFinite(
                value
              ) &&
              Number.isFinite(
                entryPrice
              ) &&
              value <
                entryPrice
          )
          .sort(
            (a, b) =>
              b - a
          );

      stopLossPrice =
        stopCandidates[0] ??
        null;

      if (
        !Number.isFinite(
          entryPrice
        ) ||
        !Number.isFinite(
          takeProfitPrice
        ) ||
        !Number.isFinite(
          stopLossPrice
        ) ||
        !(
          stopLossPrice <
            entryPrice &&
          entryPrice <
            takeProfitPrice
        )
      ) {
        signal =
          'WAIT';

        entryPrice =
          null;

        takeProfitPrice =
          null;

        stopLossPrice =
          null;
      }
    }

    let tradeSignal = signal === 'INSUFFICIENT_DATA' ? 'INSUFFICIENT_DATA' : 'WAIT';

if (
  signal === 'BUY_CANDIDATE' &&
  Number.isFinite(currentPrice) &&
  Number.isFinite(entryPrice) &&
  Number.isFinite(takeProfitPrice) &&
  Number.isFinite(stopLossPrice)
) {
  if (currentPrice <= stopLossPrice) {
    tradeSignal = 'STOP';
  } else if (currentPrice >= takeProfitPrice) {
    tradeSignal = 'TAKE_PROFIT';
  } else if (currentPrice <= entryPrice) {
    tradeSignal = 'BUY';
  } else {
    tradeSignal = 'WAIT_FOR_ENTRY';
  }
}

return {
  decisionRole: 'SCREENING',
  priceBasis:'KIS_DAILY_CLOSE',
  supplyAssessment:intradaySupplyAssessment,
  dataMetadata,
  symbol,
  currentPrice,
  ma5,
  ma20,
  recentHigh20,
  recentLow20,
  nearestSupport,
  nearestResistance,
  currentVolume,
  averageVolume20,
  volumeRatio,
  foreignerNet,
  institutionNet,
  netSupplyTotal,
  trendPassed,
  volumePassed,
  ...(intradayVolume?{volumeAssessment,pendingConditions}:{}),
  ...(intradaySupplyAssessment&&!intradayVolume?{pendingConditions}:{}),
  supplyPassed,
  signal,
  tradeSignal,
  entryPrice,
  takeProfitPrice,
  stopLossPrice,

    dataPoints:
    Math.min(
      rows.length,
      20
    )
  };
};
// ========================================
// RISK / REWARD CALCULATION
// ========================================
//
// 중요:
// 새로운 가격을 만드는 함수가 아닙니다.
//
// calculateStrategy()가 실제 가격 데이터로 만든
// 현재가 / 진입 고려가 / 목표가 / 손절가를 이용해
// 거리와 비율만 계산합니다.
//
// 1) 현재가 → 목표가 남은 상승 여력
// 2) 현재가 → 손절가 위험
// 3) 진입 고려가 → 목표가 기대수익
// 4) 진입 고려가 → 손절가 위험
// 5) 각각의 손익비
//
// ========================================

const calculateRiskReward =
  (strategy) => {
    const empty =
      {
        available:
          false,

        currentUpsideAmount:
          null,

        currentUpsidePercent:
          null,

        currentDownsideAmount:
          null,

        currentDownsidePercent:
          null,

        currentRiskRewardRatio:
          null,

        entryRewardAmount:
          null,

        entryRewardPercent:
          null,

        entryRiskAmount:
          null,

        entryRiskPercent:
          null,

        entryRiskRewardRatio:
          null,

        rewardGreaterThanRisk:
          null,

        currentPriceBelowTarget:
          null,

        classification:
          'NOT_AVAILABLE',

        reason:
          '손익비 계산에 필요한 가격 데이터가 부족합니다.'
      };

    if (
      !strategy ||
      strategy.signal !==
        'BUY_CANDIDATE'
    ) {
      return {
        ...empty,

        reason:
          '현재 전략 판정이 매수 후보가 아니어서 손익비를 계산하지 않습니다.'
      };
    }

    const currentPrice =
      strategy.currentPrice;

    const entryPrice =
      strategy.entryPrice;

    const targetPrice =
      strategy.takeProfitPrice;

    const stopPrice =
      strategy.stopLossPrice;

    if (
      !Number.isFinite(
        currentPrice
      ) ||
      !Number.isFinite(
        entryPrice
      ) ||
      !Number.isFinite(
        targetPrice
      ) ||
      !Number.isFinite(
        stopPrice
      )
    ) {
      return empty;
    }

    if (
      !(
        stopPrice <
          entryPrice &&
        entryPrice <
          targetPrice
      )
    ) {
      return {
        ...empty,

        reason:
          '진입 고려가·목표가·손절가의 가격 관계가 유효하지 않습니다.'
      };
    }

    const currentUpsideAmount =
      targetPrice -
      currentPrice;

    const currentDownsideAmount =
      currentPrice -
      stopPrice;

    const entryRewardAmount =
      targetPrice -
      entryPrice;

    const entryRiskAmount =
      entryPrice -
      stopPrice;

    const currentUpsidePercent =
      currentPrice > 0
        ? round2(
            (
              currentUpsideAmount /
              currentPrice
            ) * 100
          )
        : null;

    const currentDownsidePercent =
      currentPrice > 0
        ? round2(
            (
              currentDownsideAmount /
              currentPrice
            ) * 100
          )
        : null;

    const entryRewardPercent =
      entryPrice > 0
        ? round2(
            (
              entryRewardAmount /
              entryPrice
            ) * 100
          )
        : null;

    const entryRiskPercent =
      entryPrice > 0
        ? round2(
            (
              entryRiskAmount /
              entryPrice
            ) * 100
          )
        : null;

    const currentRiskRewardRatio =
      currentDownsideAmount > 0
        ? round2(
            currentUpsideAmount /
            currentDownsideAmount
          )
        : null;

    const entryRiskRewardRatio =
      entryRiskAmount > 0
        ? round2(
            entryRewardAmount /
            entryRiskAmount
          )
        : null;

    const currentPriceBelowTarget =
      currentPrice <
      targetPrice;

    const rewardGreaterThanRisk =
      Number.isFinite(
        currentRiskRewardRatio
      )
        ? currentRiskRewardRatio >=
          1
        : null;

    let classification =
      'CHASE_CAUTION';

    let reason =
      '추세·거래량·수급은 충족했지만 현재가 기준 남은 기대수익이 손절 위험보다 작습니다.';

    if (
      currentPriceBelowTarget ===
        true &&
      rewardGreaterThanRisk ===
        true
    ) {
      classification =
        'PRIORITY_CANDIDATE';

      reason =
        '추세·거래량·수급을 모두 충족했고 현재가 기준 남은 기대수익이 손절 위험보다 크거나 같습니다.';
    } else if (
      currentPriceBelowTarget ===
      false
    ) {
      classification =
        'CHASE_CAUTION';

      reason =
        '현재가가 이미 목표가에 도달했거나 목표가를 넘어 추격 진입에 주의가 필요합니다.';
    }

    return {
      available:
        true,

      currentUpsideAmount:
        currentUpsideAmount,

      currentUpsidePercent:
        currentUpsidePercent,

      currentDownsideAmount:
        currentDownsideAmount,

      currentDownsidePercent:
        currentDownsidePercent,

      currentRiskRewardRatio:
        currentRiskRewardRatio,

      entryRewardAmount:
        entryRewardAmount,

      entryRewardPercent:
        entryRewardPercent,

      entryRiskAmount:
        entryRiskAmount,

      entryRiskPercent:
        entryRiskPercent,

      entryRiskRewardRatio:
        entryRiskRewardRatio,

      rewardGreaterThanRisk:
        rewardGreaterThanRisk,

      currentPriceBelowTarget:
        currentPriceBelowTarget,

      classification:
        classification,

      reason:
        reason
    };
  };
// ========================================
// LATEST NEWS / DISCLOSURE-LIKE NEWS CHECK
// ========================================
// 실제로 가져온 최신 뉴스 제목/요약만 사용합니다.
// 새로운 사실이나 가격을 만들지 않습니다.
// 명확한 악재 키워드가 있으면 최우선 추천을 막고,
// 호재/중립 뉴스는 기존 차트·거래량·수급 판단을 유지합니다.

const assessLatestNews = require('./services/naverMarketData').assessLatestNews;

// ========================================
// RECOMMENDATION SCORE
// ========================================

const getRecommendationScore =
  (
    strategy,
    newsAssessment
  ) => {
    if (
      !strategy ||
      typeof strategy !==
        'object'
    ) {
      return 0;
    }

    let score = 0;

    if (
      strategy.trendPassed ===
      true
    ) {
      score += 1;
    }

    if (
      strategy.volumePassed ===
      true
    ) {
      score += 1;
    }

    if (
      strategy.supplyPassed ===
      true
    ) {
      score += 1;
    }

    if (
      newsAssessment
        ?.newsPassed ===
      true
    ) {
      score += 1;
    }

    return score;
  };

// ========================================
// RECOMMENDATION CONDITION LABELS
// ========================================

const buildRecommendationReason =
  (
    strategy,
    newsAssessment
  ) => {
    const passed = [];
    const failed = [];
    const pending = isIntradayVolumePending(strategy) ? ['거래량'] : [];
    if(strategy.supplyAssessment?.status==='PENDING')pending.push('수급');
    const unknown = [['추세', strategy.trendPassed], ['거래량', strategy.volumePassed],
      ['수급', strategy.supplyPassed], ['뉴스', newsAssessment?.newsPassed]]
      .filter(([label, value]) => typeof value !== 'boolean' && !pending.includes(label)).map(([label]) => label);

    if (
      strategy.trendPassed ===
      true
    ) {
      passed.push(
        '추세'
      );
    } else if (
      strategy.trendPassed ===
      false
    ) {
      failed.push(
        '추세'
      );
    }

    if (
      strategy.volumePassed ===
      true
    ) {
      passed.push(
        '거래량'
      );
    } else if (
      strategy.volumePassed ===
      false
    ) {
      failed.push(
        '거래량'
      );
    }

    if (
      strategy.supplyPassed ===
      true
    ) {
      passed.push(
        '수급'
      );
    } else if (
      strategy.supplyPassed ===
      false
    ) {
      failed.push(
        '수급'
      );
    }

    if (
      newsAssessment
        ?.newsPassed ===
      true
    ) {
      passed.push(
        '최신 뉴스'
      );
    } else if (
      newsAssessment
        ?.newsPassed ===
      false
    ) {
      failed.push(
        '최신 뉴스'
      );
    }

    return {
      unknownConditions: unknown,
      ...(pending.length?{pendingConditions:pending}:{}),
      passedConditions:
        passed,

      failedConditions:
        failed
    };
  };

// ========================================
// FINAL RECOMMENDATION GRADE
// ========================================

const getFinalRecommendationGrade =
  (
    score,
    strategy,
    riskReward,
    newsAssessment
  ) => {
    // 기존 3개 기술 조건
    const baseTechnicalPassed =
      strategy?.trendPassed ===
        true &&
      strategy?.volumePassed ===
        true &&
      strategy?.supplyPassed ===
        true;

    // 최신 뉴스 조건
    const newsPassed =
      newsAssessment
        ?.newsPassed ===
      true;

    // 기술 조건을 모두 통과하지 못하면
    // 최우선/추격 후보가 될 수 없습니다.
    if (
      !baseTechnicalPassed
    ) {
      return score >= 2
        ? 'WATCH_CANDIDATE'
        : 'EXCLUDED';
    }

    // 기술 3조건을 통과했더라도
    // 뉴스 악재 또는 뉴스 확인 불가이면
    // 관심 종목으로 낮춥니다.
    if (
      !newsPassed
    ) {
      return 'WATCH_CANDIDATE';
    }

    // 기술 + 뉴스 모두 통과 후
    // 현재가 손익비까지 좋으면 최우선
    if (
      riskReward
        ?.classification ===
      'PRIORITY_CANDIDATE'
    ) {
      return 'PRIORITY_CANDIDATE';
    }

    // 기술 + 뉴스는 통과했지만
    // 현재가 손익비가 불리하면 추격 주의
    return 'CHASE_CAUTION';
  };

// ========================================
// BUILD ONE RECOMMENDATION RESULT
// ========================================

const buildRecommendationResult =
  async (stock, {intradayVolume=false,dailySnapshot}={}) => {
    const [
      quote,
      strategy,
      news
    ] =
      await Promise.all([
        fetchStockQuoteData(
          stock.symbol, {includeSupply:false}
        ),

        calculateStrategy(
          stock.symbol, {intradayVolume,dailySnapshot}
        ),

        fetchStockNewsBySymbol(
          stock.symbol
        ).catch(
          (error) => {
            console.warn(
              `[K-Stock AI] Recommendation news fetch failed for ${stock.symbol}:`,
              error.message
            );

            return [];
          }
        )
      ]);

    // 실제로 가져온 최신 뉴스만 평가
    const newsAssessment =
      assessLatestNews(
        news
      );

    // 추세 + 거래량 + 수급 + 뉴스
    const score =
      getRecommendationScore(
        strategy,
        newsAssessment
      );

    const conditionReason =
      buildRecommendationReason(
        strategy,
        newsAssessment
      );

    // 기존 실제 가격 기반 손익비
    const riskReward =
      calculateRiskReward(
        strategy
      );

    // Keep scores/price calculations unchanged; missing observations cannot retain BUY labels.
    const requiredDataMissing = conditionReason.unknownConditions.length > 0;
    if (requiredDataMissing) {
      strategy.signal = 'INSUFFICIENT_DATA';
      strategy.tradeSignal = 'INSUFFICIENT_DATA';
    }

    // 최종 등급:
    // 기술조건 + 뉴스 + 손익비
    const grade =
      getFinalRecommendationGrade(
        score,
        strategy,
        riskReward,
        newsAssessment
      );

    return {
      decisionRole: 'SCREENING',
      ...(strategy.supplyAssessment?{supplyAssessment:strategy.supplyAssessment}: {}),
      symbol:
        stock.symbol,

      stockName:
        quote.stockName ||
        stock.name,

      currentPrice:
        quote.currentPrice,

      priceChange:
        quote.priceChange,

      changeRate:
        quote.changeRate,

      score,

      requiredDataStatus: requiredDataMissing ? 'INSUFFICIENT_DATA' : 'VALID',
      unknownConditions: conditionReason.unknownConditions,
      ...((intradayVolume||strategy.supplyAssessment)?{pendingConditions:conditionReason.pendingConditions??[]}:{}),
      // 기존 3점 → 뉴스 포함 4점
      maxScore:
        4,

      grade,

      passedConditions:
        conditionReason
          .passedConditions,

      failedConditions:
        conditionReason
          .failedConditions,

      riskReward,

      // 새로 추가
      newsAssessment,

      // Gemini가 나중에
      // 실제 뉴스 내용을 설명할 수 있도록 보존
      news:
        news.slice(
          0,
          10
        ),

      dataMetadata: withDataMetadata(quote.dataMetadata,{daily:strategy.dataMetadata?.price,
        supply:strategy.dataMetadata?.supply??(recommendationRequestContext.getStore()?.reportSupply?null:scheduledSupply.resolve(stock.symbol).metadata)}),
      strategy: {
        decisionRole: 'SCREENING',
        priceBasis:strategy.priceBasis??null,
        currentPrice: strategy.currentPrice,
        dataMetadata: strategy.dataMetadata ?? null,
        ma5:
          strategy.ma5,

        ma20:
          strategy.ma20,

        recentHigh20:
          strategy.recentHigh20,

        recentLow20:
          strategy.recentLow20,

        nearestSupport:
          strategy.nearestSupport,

        nearestResistance:
          strategy.nearestResistance,

        currentVolume:
          strategy.currentVolume,

        averageVolume20:
          strategy.averageVolume20,

        volumeRatio:
          strategy.volumeRatio,

        foreignerNet:
          strategy.foreignerNet,

        institutionNet:
          strategy.institutionNet,

        netSupplyTotal:
          strategy.netSupplyTotal,

        trendPassed:
          strategy.trendPassed,

        volumePassed:
          strategy.volumePassed,
        ...(intradayVolume?{volumeAssessment:strategy.volumeAssessment??null}:{}),

        supplyPassed:
          strategy.supplyPassed,

        signal:
  strategy.signal,

tradeSignal:
  strategy.tradeSignal,

entryPrice:
  strategy.entryPrice,

        takeProfitPrice:
          strategy.takeProfitPrice,

        stopLossPrice:
          strategy.stopLossPrice
      }
    };
  };
// ========================================
// RECOMMENDATION RANKING
// ========================================

const rankRecommendationResults =
  (results) =>
    [...results].sort(
      (a, b) => {
        const gradePriority = {
          PRIORITY_CANDIDATE:
            4,

          CHASE_CAUTION:
            3,

          WATCH_CANDIDATE:
            2,

          EXCLUDED:
            1
        };

        const aGrade =
          gradePriority[
            a.grade
          ] || 0;

        const bGrade =
          gradePriority[
            b.grade
          ] || 0;

        if (
          bGrade !==
          aGrade
        ) {
          return (
            bGrade -
            aGrade
          );
        }

        // 뉴스 포함 4점 점수 우선
        if (
          b.score !==
          a.score
        ) {
          return (
            b.score -
            a.score
          );
        }

        // 뉴스 상태 우선순위
        const newsPriority = {
          POSITIVE: 3,
          NEUTRAL: 2,
          INSUFFICIENT_DATA: 1,
          CAUTION: 0
        };

        const aNews =
          newsPriority[
            a.newsAssessment
              ?.sentiment
          ] ?? 0;

        const bNews =
          newsPriority[
            b.newsAssessment
              ?.sentiment
          ] ?? 0;

        if (
          bNews !==
          aNews
        ) {
          return (
            bNews -
            aNews
          );
        }

        // 현재가 손익비
        const aRR =
          Number.isFinite(
            a.riskReward
              ?.currentRiskRewardRatio
          )
            ? a.riskReward
                .currentRiskRewardRatio
            : -Infinity;

        const bRR =
          Number.isFinite(
            b.riskReward
              ?.currentRiskRewardRatio
          )
            ? b.riskReward
                .currentRiskRewardRatio
            : -Infinity;

        if (
          bRR !==
          aRR
        ) {
          return (
            bRR -
            aRR
          );
        }

        // 남은 상승 여력
        const aUpside =
          Number.isFinite(
            a.riskReward
              ?.currentUpsidePercent
          )
            ? a.riskReward
                .currentUpsidePercent
            : -Infinity;

        const bUpside =
          Number.isFinite(
            b.riskReward
              ?.currentUpsidePercent
          )
            ? b.riskReward
                .currentUpsidePercent
            : -Infinity;

        if (
          bUpside !==
          aUpside
        ) {
          return (
            bUpside -
            aUpside
          );
        }

        // 거래량 비율
        const aVolume =
          Number.isFinite(
            a.strategy
              ?.volumeRatio
          )
            ? a.strategy
                .volumeRatio
            : -Infinity;

        const bVolume =
          Number.isFinite(
            b.strategy
              ?.volumeRatio
          )
            ? b.strategy
                .volumeRatio
            : -Infinity;

        if (
          bVolume !==
          aVolume
        ) {
          return (
            bVolume -
            aVolume
          );
        }

        // 외국인 + 기관 합산 수급
        const aSupply =
          Number.isFinite(
            a.strategy
              ?.netSupplyTotal
          )
            ? a.strategy
                .netSupplyTotal
            : -Infinity;

        const bSupply =
          Number.isFinite(
            b.strategy
              ?.netSupplyTotal
          )
            ? b.strategy
                .netSupplyTotal
            : -Infinity;

        return (
          bSupply -
          aSupply
        );
      }
    );

// ========================================
// SCAN ALL 50 STOCKS
// ========================================

const scanRecommendationUniverse =
  async () => {
    const results =
      await mapWithConcurrency(
        RECOMMENDATION_WATCHLIST,
        RECOMMENDATION_CONCURRENCY,
        async (stock) => {
          try {
            return await buildRecommendationResult(
              stock
            );
          } catch (error) {
            console.warn(
              `[K-Stock AI] Recommendation scan failed for ${stock.symbol}:`,
              error.message
            );

            return {
              symbol:
                stock.symbol,

              stockName:
                stock.name,

              error:
                'Failed to load recommendation data'
            };
          }
        }
      );

    const validResults =
      results.filter(
        (item) =>
          item &&
          !item.error &&
          Number.isFinite(
            item.score
          )
      );

    const ranked =
      rankRecommendationResults(
        validResults
      );

    return {
      validResults,ranked,
      failures:RECOMMENDATION_WATCHLIST.filter(stock=>!validResults.some(item=>item.symbol===stock.symbol))
        .map(stock=>({symbol:stock.symbol,stockName:stock.name,reason:'LOOKUP_FAILED'}))
    };
  };

// ========================================
// GEMINI RESPONSE HELPERS
// ========================================

const extractGeminiText =
  (payload) => {
    const parts =
      payload?.candidates?.[0]
        ?.content?.parts;

    if (
      !Array.isArray(parts)
    ) {
      return '';
    }

    return parts
      .map((part) =>
        part?.thought !== true && typeof part?.text ===
          'string'
          ? part.text
          : ''
      )
      .join('')
      .trim();
  };

const parseGeminiJson =
  (text) => {
    if (!text) {
      return null;
    }

    try {
      return JSON.parse(text);
    } catch (_) {
      const cleaned =
        text
          .replace(
            /^```json\s*/i,
            ''
          )
          .replace(
            /^```\s*/i,
            ''
          )
          .replace(
            /```$/i,
            ''
          )
          .trim();

      try {
        return JSON.parse(
          cleaned
        );
      } catch (_) {
        return null;
      }
    }
  };

// ========================================
// GEMINI SINGLE MODEL CALL
// ========================================

// Explanation only: keep the existing token, timeout and call limits. Explicitly
// lower reasoning only for model IDs with documented thinking-level support.
const geminiThinkingConfig = model => {
  if (model === 'gemini-3.8-flash') return { thinkingConfig: { thinkingLevel: 'LOW', includeThoughts: false } };
  if (['gemini-3.6-flash', 'gemini-3.5-flash-lite'].includes(model))
    return { thinkingConfig: { thinkingLevel: 'MINIMAL', includeThoughts: false } };
  return {};
};
const geminiFailureReason = error => {
  const allowed = ['TIMEOUT','SERVICE_BUSY','RATE_LIMITED','OUTPUT_LIMIT','INVALID_RESPONSE','CONTENT_BLOCKED','REQUEST_REJECTED','NETWORK_ERROR'];
  if (allowed.includes(error?.reason)) return error.reason;
  if (error?.status === 504 || error?.status === 408) return 'TIMEOUT';
  if (error?.status === 429) return 'RATE_LIMITED';
  if (error?.status >= 500) return 'SERVICE_BUSY';
  if (error?.status >= 400) return 'REQUEST_REJECTED';
  return 'NETWORK_ERROR';
};
const callGeminiModelOnce =
  async ({
    model,
    prompt
  }) => {
    const controller =
      new AbortController();

    const timeoutId =
      setTimeout(
        () => controller.abort(),
        GEMINI_REQUEST_TIMEOUT_MS
      );

    try {
      const response =
        await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            model
          )}:generateContent`,
          {
            method:
              'POST',

            headers: {
              'Content-Type':
                'application/json',

              'x-goog-api-key':
                GEMINI_API_KEY
            },

            signal:
              controller.signal,

            body:
              JSON.stringify({
                contents: [
                  {
                    role:
                      'user',

                    parts: [
                      {
                        text:
                          prompt
                      }
                    ]
                  }
                ],

                generationConfig: {
                  temperature:
                    0.2,

                  maxOutputTokens:
                    1600,

                  responseMimeType:
                    'application/json',
                  ...geminiThinkingConfig(model)
                }
              })
          }
        );

      const rawText =
        await response.text();

      if (
        !response.ok
      ) {
        const error =
          new Error(
            `Gemini API error HTTP ${response.status} for ${model}`
          );

        error.status =
          response.status;

        error.model =
          model;

        throw error;
      }

      let payload;

      try {
        payload =
          JSON.parse(
            rawText
          );
      } catch (_) {
        const error =
          new Error(
            `Gemini returned non-JSON HTTP response for ${model}`
          );
        error.reason = 'INVALID_RESPONSE';

        error.status =
          502;

        error.model =
          model;

        throw error;
      }

      // A truncated or blocked candidate must never be treated as a complete
      // explanation, even if an early JSON object happens to parse.
      const finish = payload?.candidates?.[0]?.finishReason;
      if (finish && finish !== 'STOP') {
        const error = new Error('Gemini explanation did not complete');
        error.status = 502;
        error.reason = ['MAX_TOKENS','CONTINUATION'].includes(finish) ? 'OUTPUT_LIMIT' :
          ['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII'].includes(finish) ? 'CONTENT_BLOCKED' : 'INVALID_RESPONSE';
        throw error;
      }
      const text =
        extractGeminiText(
          payload
        );

      const parsed =
        parseGeminiJson(
          text
        );

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          !((typeof parsed.summary === 'string' && parsed.summary.trim()) || Array.isArray(parsed.recommendations))) {
        const error =
          new Error(
            `Gemini returned invalid analysis JSON for ${model}`
          );
        error.reason = 'INVALID_RESPONSE';

        error.status =
          502;

        error.model =
          model;

        throw error;
      }

      return parsed;
    } catch (error) {
      if (
        error?.name ===
        'AbortError'
      ) {
        const timeoutError =
          new Error(
            `Gemini request timed out after ${GEMINI_REQUEST_TIMEOUT_MS}ms for ${model}`
          );

        timeoutError.reason = 'TIMEOUT';
        timeoutError.status =
          504;

        timeoutError.model =
          model;

        throw timeoutError;
      }

      throw error;
    } finally {
      clearTimeout(
        timeoutId
      );
    }
  };

// ========================================
// GEMINI RETRY + FALLBACK
// ========================================

const callGeminiPromptWithRetry =
  async (prompt) => {
    if (
      !GEMINI_API_KEY
    ) {
      throw new Error(
        'GEMINI_API_KEY is not configured'
      );
    }

    const models =
      [
        PRIMARY_GEMINI_MODEL,
        ...GEMINI_FALLBACK_MODELS
      ].filter(
        (
          model,
          index,
          array
        ) =>
          model &&
          array.indexOf(
            model
          ) === index
      );

    const retryableStatuses =
      new Set([
        408,
        429,
        500,
        502,
        503,
        504
      ]);

    const errors = [];
    let calls = 0;

    for (
      const model of models
    ) {
      const maxAttempts =
        model ===
        PRIMARY_GEMINI_MODEL
          ? 2
          : 1;

      for (
        let attempt = 1;
        attempt <=
        maxAttempts && calls < MAX_GEMINI_CALLS;
        attempt += 1
      ) {
        try {
          calls += 1;
          console.log(
            `[K-Stock AI] Gemini request model=${model} attempt=${attempt}/${maxAttempts}`
          );

          const analysis =
            await callGeminiModelOnce({
              model,
              prompt
            });

          return {
            analysis,

            modelUsed:
              model,

            attemptUsed:
              attempt
          };
        } catch (error) {
          errors.push({
            model,
            attempt,
            reason: geminiFailureReason(error),

            status:
              error.status ||
              null
          });

          console.warn(
            `[K-Stock AI] Gemini failed model=${model} attempt=${attempt}:`,
            { status: error.status || null, reason: geminiFailureReason(error) }
          );

          const shouldRetrySameModel =
            retryableStatuses.has(
              error.status
            ) &&
            error.status !==
              503 &&
            error.status !== 504 &&
            calls < MAX_GEMINI_CALLS &&
            attempt <
              maxAttempts;

          if (
            shouldRetrySameModel
          ) {
            const delayMs =
              attempt === 1
                ? 800
                : 1600;

            await sleep(
              delayMs
            );

            continue;
          }

          break;
        }
      }
    }

    const finalError =
      new Error(
        GEMINI_UNAVAILABLE_MESSAGE
      );

    finalError.code = 'GEMINI_ALL_MODELS_FAILED';
    finalError.failureReasons = [...new Set(errors.map(error => error.reason))];
    finalError.details =
      errors;

    throw finalError;
  };
// ========================================
// INDIVIDUAL STOCK GEMINI ANALYSIS PROMPT
// ========================================

const buildGeminiPrompt =
  ({
    quote,
    strategy,
    riskReward,
    news,
    onInput
  }) => {
    const safeNews =
      Array.isArray(news)
        ? news
            .slice(0, 10)
            .map(
              (
                item,
                index
              ) => ({
                index:
                  index + 1,

                title:
                  item.title ||
                  null,

                publisher:
                  item.publisher ||
                  null,

                dataMetadata: item.dataMetadata ?? null,
                date:
                  item.date ||
                  null,

                summary:
                  item.summary ||
                  null,

                url:
                  item.url ||
                  null
              })
            )
        : [];

    const input=buildSingleSupplyAiInput({quote,strategy,riskReward,suppliedNews:safeNews});
    onInput?.(input);
    return `
너는 K-Stock AI의 국내주식 분석 보조 AI다.

수급은 supply 객체의 단일 KIS 자료만 사용한다. sourceBusinessDate 미확인, dateConsistency의 날짜 차이, direction의 매매 방향 차이, status의 검증 불가를 서로 구분한다. quote나 과거 설명으로 수급을 채우지 마라. '수급 불일치'라고만 쓰지 말고 날짜 차이·외국인/기관 방향 차이·검증 불가 중 어떤 문제인지 구체적으로 설명한다.

날짜 안전 규칙: sourceBusinessDate 또는 sourceTimestamp가 없으면 해당 날짜 또는 시각은 미확인이다. freshnessStatus가 UNKNOWN이면 최신 여부 미확인이다. 오늘·현재·실시간 데이터라고 가정하지 마라. receivedAt은 수신 시각일 뿐이다. 날짜 불일치를 명시하고 날짜를 생성하지 마라.

매우 중요한 규칙:

1. 아래 JSON으로 제공된 데이터만 사용한다.
2. 제공되지 않은 가격, 거래량, 수급, 뉴스, 기업 사실을 만들지 않는다.
3. 인터넷에서 알고 있는 별도 정보나 기억을 추가하지 않는다.
4. 가격을 새로 계산하거나 임의로 제시하지 않는다.
5. 전략 계산 기준가, 상단 가격 기준, 하단 위험 기준은 backend가 실제 가격 데이터로 이미 계산한 값을 그대로 사용한다.
6. 해당 값이 null이면 절대로 숫자를 만들어 채우지 않는다.
7. 뉴스 분석은 반드시 suppliedNews 배열에 포함된 기사만 사용한다.
8. 기사에 없는 사실을 추론해서 확정적으로 말하지 않는다.
9. 투자 수익을 보장하는 표현을 사용하지 않는다.
10. 출력은 반드시 JSON만 반환한다. 각 설명은 1~2문장으로 짧게 작성하고 요인·기사 근거 목록은 각각 최대 3개로 제한한다.

개별 분석의 최종 판정은 상세 ENTRY_GATE 전략의 finalAssessment이다. 추천 SCREENING 결과로 대체하지 마라. 상태와 가격을 재결정하지 말고 전달된 상세 전략을 설명만 하라.
analysisExtensions는 완료된 일봉에서 관측한 별도 분석 후보다. 기존 최종 판정·점수·세 가격을 바꾸는 근거로 사용하지 마라. 진행 중·종가 확인·무효·복수 해석을 구분하고, 파동과 피보나치 참고값을 확정 예측이나 자동 진입·목표가로 바꾸지 마라. 서로 반대인 시나리오는 그대로 설명하고 평균 내거나 손익비가 가장 큰 하나를 고르지 마라. 비용 미반영 손익비는 승률이나 실현 수익률이 아니다.
분석 대상 실제 데이터:

${JSON.stringify(input,null,2)}

다음 JSON 형식으로만 답한다.

{
  "summary": "제공 데이터와 확인된 기준일에 따른 종합 분석",
  "technicalAnalysis": "현재가, 5일·20일 이동평균선, 최근 고가/저가를 이용한 설명",
  "volumeAnalysis": "제공 거래량과 20일 평균 거래량 비교 및 기준일 한계 설명",
  "supplyDemandAnalysis": "외국인/기관 순매수 데이터를 이용한 설명",
  "newsAnalysis": "suppliedNews에 포함된 최신 기사만 이용한 설명",
  "positiveFactors": [
    "실제 데이터에서 확인되는 긍정 요인"
  ],
  "riskFactors": [
    "실제 데이터에서 확인되는 위험 요인"
  ],
  "strategyExplanation": {
    "signal": "backend의 signal 값을 그대로 설명",
    "entryPrice": null,
    "entryReason": "backend가 계산한 전략 계산 기준가의 근거 설명",
    "targetPrice": null,
    "targetReason": "backend가 계산한 상단 가격 기준의 근거 설명",
    "stopLossPrice": null,
    "stopLossReason": "backend가 계산한 하단 위험 기준의 근거 설명"
  },
  "riskRewardExplanation": "현재가 기준 손익비와 전략 계산 기준가 기준 손익비 설명",
  "newsEvidence": [
    {
      "title": "실제로 suppliedNews에 존재하는 기사 제목",
      "date": "실제 기사 날짜 또는 null",
      "url": "실제 기사 URL 또는 null",
      "reason": "이 기사가 분석에 어떤 영향을 주는지"
    }
  ],
  "dataLimitations": [
    "현재 데이터에서 확인할 수 없는 항목"
  ]
}

추가 규칙:

strategyExplanation.entryPrice는
strategy.entryPrice와 정확히 동일해야 한다.

strategyExplanation.targetPrice는
strategy.takeProfitPrice와 정확히 동일해야 한다.

strategyExplanation.stopLossPrice는
strategy.stopLossPrice와 정확히 동일해야 한다.

세 가격 중 backend 값이 null이면
반드시 null을 반환한다.

newsEvidence에는 suppliedNews에 실제 존재하는 기사만 넣는다.

관련성이 낮으면 newsEvidence를 빈 배열로 반환한다.

공개 해설 표현 규칙 (계산·판정 변경 없음):
- 제공된 숫자, 기준일, 상태, 점수, 판정과 불확실성을 그대로 유지하고 설명 문구만 쉽게 쓴다.
- entryPrice는 전략 계산 기준가, takeProfitPrice는 상단 가격 기준, stopLossPrice는 하단 위험 기준으로 부른다. 진입가·목표가·손절가라는 이전 표현은 사용자 설명에서 쓰지 않는다.
- 추격매수 대신 가격 추격이라는 표현을 사용한다. 매수·매도 지시나 수익 보장을 하지 않는다.
- RSI, MACD, ATR, 볼린저밴드라는 지표명은 유지한다. Signal은 신호선, Histogram은 MACD와 신호선의 차이로 설명한다.
- MA5 > MA20 > MA60 정배열 및 MA20 상회는 단기·중기 이동평균선이 상승 방향으로 정렬돼 있고 현재 주가도 20일 이동평균선 위에 있다는 뜻으로 설명한다. 계산식 형태를 그대로 사용자 문장에 노출하지 않는다.
- touches는 제공된 횟수를 그대로 사용해 최근 N회 확인된 지지선·저항선으로 설명한다. 횟수를 추정하지 않는다.
- ATR로 하단 위험 기준을 계산한 근거는 가격 변동폭을 반영해 지지선보다 낮은 위치에 위험 기준을 계산했다는 쉬운 설명을 먼저 쓴다. 제공된 배수·차감 계산 정보는 보조 설명으로 그대로 유지한다.
- 이 표현 규칙은 summary, positiveFactors, riskFactors, strategyExplanation을 포함한 모든 해설 문장에 적용한다. API JSON key, 계산값, backend 판정은 변경하지 않는다.

내부 코드와 MACD 설명 표시 규칙 (계산·판정 변경 없음):
- summary, positiveFactors, riskFactors와 모든 사용자 해설 문장에는 내부 상태 코드명을 그대로 쓰거나 괄호로 병기하지 않는다.
- 신선도 UNKNOWN은 최신 여부 미확인, CHASE_CAUTION은 가격 추격 주의, ENTRY_CANDIDATE는 분석 조건 충족, WAIT는 대기, CAUTION은 주의, DATA_INSUFFICIENT는 판단 보류로 설명한다. 다른 상태도 제공된 의미와 불확실성을 유지해 한국어로 설명한다.
- RSI, MACD 지표명은 유지한다. MACD의 신호선 위·아래 여부와 제공된 양수·음수 판단은 그대로 설명하되 Histogram 계산 구조나 'MACD와 신호선의 차이인' 문구를 반복하지 않는다. 확인되지 않은 신호를 긍정적으로 바꾸지 않는다.
- 예: 확인된 긍정 요인은 'MACD가 신호선 위에 있어 단기 흐름이 비교적 긍정적임'처럼 간단히 설명한다. 제공된 숫자를 바꾸거나 다시 계산하지 않는다.
- API JSON key와 구조화된 enum 필드(signal, grade 등)는 기존 계약과 backend 값 그대로 유지한다. 이 규칙은 해설 문구에만 적용하며 계산·상태·점수·등급·최종 판정을 변경하지 않는다.

한국어로 작성한다.
`.trim();
  };

// ========================================
// INDIVIDUAL STOCK AI ANALYSIS
// ========================================

// ========================================
// API - INDIVIDUAL STOCK AI ANALYSIS
//
// KIS 실제 OHLCV
// → chartAnalysis
// → tradingStrategy
// → AI 설명
// ========================================

app.get(
  '/api/stock/ai-analysis',
  async (req, res) => {
    try {
      const symbol =
        String(
          req.query.symbol ||
          ''
        ).trim();


      if (
        !validateSymbol(
          symbol
        )
      ) {
        return res
          .status(400)
          .json({
            error:
              '올바른 6자리 종목코드가 필요합니다.'
          });
      }


      // An opaque server ID is the only reusable news input. Missing IDs retain the legacy explicit API contract.
      if(Object.keys(req.query).some(key=>!['symbol','newsSnapshotId'].includes(key)))
        return res.status(400).json({error:'AI_QUERY_INVALID'});
      let detailNewsSnapshot=null;
      if(req.query.newsSnapshotId!==undefined){
        try{detailNewsSnapshot=stockDetailNews.get(req.query.newsSnapshotId,symbol);}
        catch(error){return res.status(error.status||400).json({error:error.code,message:error.message});}
      }

      if (
        !GEMINI_API_KEY
      ) {
        return res
          .status(503)
          .json({
            error:
              'GEMINI_UNAVAILABLE',
            message: GEMINI_UNAVAILABLE_MESSAGE
          });
      }


      // ==================================
      // 실제 데이터 조회
      // ==================================

      const [
        quote,
        rows,
        news
      ] =
        await Promise.all([

          fetchStockQuoteData(
            symbol,{includeSupply:false}
          ),

          fetchKisDailyOHLCV(
            symbol,
            {
              maxBars: 130
            }
          ),

          (detailNewsSnapshot
            ? Promise.resolve(detailNewsSnapshot.news)
            : fetchStockNewsBySymbol(symbol)).catch(
            (error) => {
              console.warn(
                `[K-Stock AI] AI analysis news fetch failed for ${symbol}:`,
                error.message
              );

              return [];
            }
          )
        ]);


      // ==================================
      // 실제 KIS 차트 분석
      // ==================================

      const chartAnalysis =
        analyzeMovingAverages(
          rows
        );


      const latestRow =
        rows.length > 0
          ? rows[
              rows.length - 1
            ]
          : null;


      // ==================================
      // 이전 20거래일 평균 거래량
      // 최신 거래일은 제외
      // ==================================

      const previous20Rows =
        rows.length >= 21
          ? rows.slice(
              -21,
              -1
            )
          : [];


      const previous20Volumes =
        previous20Rows
          .map(
            (item) =>
              parseNumber(
                item?.volume
              )
          )
          .filter(
            (value) =>
              Number.isFinite(
                value
              )
          );


      const averageVolume20 =
        previous20Volumes.length ===
          20
          ? previous20Volumes
              .reduce(
                (
                  sum,
                  value
                ) =>
                  sum + value,
                0
              ) / 20
          : null;


      const currentVolume =
        parseNumber(
          latestRow?.volume
        );
      // Use the actual latest KIS daily date and one observation time per request.
      const observedAt = new Date().toISOString();
      const volumeAssessment = assessRecommendationVolume({
        sourceBusinessDate: sourceDate(latestRow?.dataMetadata?.sourceBusinessDate ?? latestRow?.date),
        observedAt,
        currentVolume,
        averageVolume20
      });


      // ==================================
      // 최근 20일 실제 고가 / 저가
      // AI 설명용
      // ==================================

      const recent20Rows =
        rows.slice(
          -20
        );


      const recentHighValues =
        recent20Rows
          .map(
            (item) =>
              parseNumber(
                item?.high
              )
          )
          .filter(
            (value) =>
              Number.isFinite(
                value
              )
          );


      const recentLowValues =
        recent20Rows
          .map(
            (item) =>
              parseNumber(
                item?.low
              )
          )
          .filter(
            (value) =>
              Number.isFinite(
                value
              )
          );


      const recentHigh20 =
        recentHighValues.length >
        0
          ? Math.max(
              ...recentHighValues
            )
          : null;


      const recentLow20 =
        recentLowValues.length >
        0
          ? Math.min(
              ...recentLowValues
            )
          : null;


      // ==================================
      // 실제 뉴스 평가
      // ==================================

      const newsAssessment = detailNewsSnapshot
        ? detailNewsSnapshot.newsAssessment
        : assessLatestNews(news);


      let hasCautionSignal =
        null;


      if (
        newsAssessment
          ?.sentiment ===
        'CAUTION'
      ) {
        hasCautionSignal =
          true;

      } else if (
        newsAssessment
          ?.newsPassed ===
        true
      ) {
        hasCautionSignal =
          false;
      }


      // ==================================
      // 실제 수급
      // ==================================

      const currentSupply=selectKisAiSupply(symbol,scheduledSupply.resolve(symbol));
      const foreignerNet = currentSupply.foreignerNet;


      const institutionNet = currentSupply.institutionNet;


      const quoteCurrentPrice =
        parseNumber(
          quote
            ?.currentPrice
        );


      const analysisPrice=selectAnalysisPrice(quote,latestRow);
      const currentPrice=analysisPrice.currentPrice;
      const dataMetadata=analysisMetadata(withoutAiSupply(quote,currentSupply.metadata),latestRow,analysisPrice,currentSupply.metadata);


      // ==================================
      // 시장 데이터 완전성 검사
      // ==================================

      const marketContextComplete =
        Number.isFinite(
          currentVolume
        ) &&

        Number.isFinite(
          averageVolume20
        ) &&

        Number.isFinite(
          foreignerNet
        ) &&

        Number.isFinite(
          institutionNet
        ) &&

        typeof hasCautionSignal ===
          'boolean';


      const rawMarketContext = {
        volumeAssessment,
        volume:
          currentVolume,

        averageVolume20,

        foreignerNet,

        institutionNet,

        newsAssessment: {
          hasCautionSignal,

          newsPassed:
            newsAssessment
              ?.newsPassed ??
            null,

          sentiment:
            newsAssessment
              ?.sentiment ??
            null,

          newsCount:
            newsAssessment
              ?.newsCount ??
            0,

          positiveCount:
            newsAssessment
              ?.positiveCount ??
            0,

          negativeCount:
            newsAssessment
              ?.negativeCount ??
            0
        }
      };


      // 측정값을 유지하고 엔진에서 필수 데이터 부족을 차단
      if(currentSupply)rawMarketContext.supplyAssessment=currentSupply;
      const strategyMarketContext = rawMarketContext; // Preserve measured conditions; engine gates missing requirements.


      // ==================================
      // 새 tradingStrategy.js 실행
      // ==================================

      const strategy =
        calculateTradingStrategy({
          symbol,

          currentPrice,

          chartAnalysis,

          marketContext:
            strategyMarketContext,
          sourceIntegrity: rows.latestSourceIntegrity
        });
      strategy.priceBasis=analysisPrice.priceBasis;
      strategy.dataMetadata=dataMetadata;
      const analysisExtensions=buildAnalysisExtensions({rows,legacyPricePlan:{
        entryPrice:strategy.entryPrice,stopLossPrice:strategy.stopLossPrice,takeProfitPrice:strategy.takeProfitPrice,
        riskRewardRatio:strategy.riskRewardRatio,decisionRole:strategy.decisionRole,dataMetadata},
        sourceMetadata:dataMetadata.daily,currentPrice,atr14:chartAnalysis?.atr14});


      // ==================================
      // 기존 Gemini Prompt와 호환시키면서
      // 새 고급 데이터 전체 전달
      // ==================================

      const trendStatus =
        strategy
          ?.technicalAssessment
          ?.conditions
          ?.trend
          ?.status;


      const volumeStatus =
        strategy
          ?.marketAssessment
          ?.conditions
          ?.volume
          ?.status;


      const supplyStatus =
        strategy
          ?.marketAssessment
          ?.conditions
          ?.supply
          ?.status;


      const netSupplyTotal =
        Number.isFinite(
          foreignerNet
        ) &&
        Number.isFinite(
          institutionNet
        )
          ? foreignerNet +
            institutionNet
          : null;


      const strategyForAI = {
        ...strategy,
        analysisExtensions,
        priceBasis:analysisPrice.priceBasis,
        dataMetadata,

        // 기존 AI prompt 호환값
        signal:
          strategy
            ?.finalAssessment
            ?.status ??
          'DATA_INSUFFICIENT',

        tradeSignal:
          strategy
            ?.finalAssessment
            ?.status ??
          'DATA_INSUFFICIENT',

        ma5:
          chartAnalysis
            ?.ma5 ??
          null,

        ma20:
          chartAnalysis
            ?.ma20 ??
          null,

        ma60:
          chartAnalysis
            ?.ma60 ??
          null,

        ma120:
          chartAnalysis
            ?.ma120 ??
          null,

        recentHigh20,

        recentLow20,

        currentVolume,

        averageVolume20,

        volumeRatio:
          Number.isFinite(
            currentVolume
          ) &&
          Number.isFinite(
            averageVolume20
          ) &&
          averageVolume20 >
            0
            ? round2(
                currentVolume /
                averageVolume20
              )
            : null,

        foreignerNet,

        institutionNet,

        netSupplyTotal,

        trendPassed:
          trendStatus ===
            'FAVORABLE'
            ? true
            : trendStatus ===
                'CAUTION'
              ? false
              : null,

        volumePassed:
          volumeStatus ===
            'FAVORABLE'
            ? true
            : volumeStatus ===
                'CAUTION'
              ? false
              : null,

        supplyPassed:
          supplyStatus ===
            'FAVORABLE'
            ? true
            : supplyStatus ===
                'CAUTION'
              ? false
              : null,

        // 새 고급 분석값
        chartAnalysis,

        marketContext:
          rawMarketContext
      };


      // ==================================
      // Gemini는 설명만
      // ==================================

      const result =
        await analyzeStockWithGemini({
          quote:withoutAiSupply(quote,currentSupply.metadata),

          strategy:
            strategyForAI,

          news
        });


      // ==================================
      // RESULT
      // ==================================

      return res.json({
        symbol,
        newsSnapshotId:detailNewsSnapshot?.id ?? null,
        newsReceivedAt:detailNewsSnapshot?.receivedAt ?? null,

        stockName:
          quote
            ?.stockName ??
          symbol,

        quote:withoutAiSupply(quote,currentSupply.metadata),

        chartAnalysis,
        analysisExtensions,
        priceBasis:analysisPrice.priceBasis,
        dataMetadata,

        marketContext: {
          complete:
            marketContextComplete&&(!currentSupply||currentSupply.eligibleForSupplyScore===true),

          supplyDate:currentSupply?currentSupply.sourceTradeDate??null:quote?.supplyDate??null,
          ...rawMarketContext
        },

        // 실제 프로그램 계산 결과
        strategy,

        riskReward:
          result.riskReward,

        news,

        newsAssessment,

        // AI 설명의 수급 기준은 생성 당시의 단일 KIS 관측입니다.
        supplyContext:result.supplyContext??null,
        analysis:
          result.analysis,

        modelUsed:
          result.modelUsed,

        attemptUsed:
          result.attemptUsed,

        dataUsage: {
          priceSource:
            'KIS + actual quote data',

          aiGeneratedPrice:
            false,

          aiRole:
            '계산된 실제 데이터와 전략 결과 설명만 수행'
        },

        fetchedAt:
          new Date()
            .toISOString()
      });

    } catch (error) {

      console.error(
        '[K-Stock AI] AI analysis API error:',
        { code: error?.code || null, status: error?.status || null }
      );

      if (error?.code === 'GEMINI_ALL_MODELS_FAILED') {
        return res.status(503).json({ error: error.code, message: GEMINI_UNAVAILABLE_MESSAGE,
          failureReasons: Array.isArray(error.failureReasons) ? error.failureReasons.filter(reason =>
            ['TIMEOUT','SERVICE_BUSY','RATE_LIMITED','OUTPUT_LIMIT','INVALID_RESPONSE','CONTENT_BLOCKED','REQUEST_REJECTED','NETWORK_ERROR'].includes(reason)).slice(0,8) : undefined });
      }

      return res
        .status(500)
        .json({
          error:
            'AI 종합 분석을 완료하지 못했습니다.'
        });
    }
  }
);
// ========================================
// INDIVIDUAL STOCK AI ANALYSIS
// ========================================

const analyzeStockWithGemini =
  async ({
    quote,
    strategy,
    news
  }) => {

    // Only normalize missing values here; do not strip commas or internal spaces.
    const parseAnalysisNumber = (value) => {
      if (typeof value !== 'number' && typeof value !== 'string') return null;
      if (typeof value === 'string' && value.trim() === '') return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };

    let riskReward;


    // 새 tradingStrategy.js의
    // 실제 계산된 손익비 사용
    if (
      strategy
        ?.riskRewardAssessment
        ?.available === true
    ) {
      const currentPrice =
        parseNumber(
          strategy?.currentPrice
        );

      const entryPrice =
        parseNumber(
          strategy?.entryPrice
        );

      const targetPrice =
        parseNumber(
          strategy?.takeProfitPrice
        );

      const stopPrice =
        parseNumber(
          strategy?.stopLossPrice
        );


      const currentUpsideAmount =
        Number.isFinite(currentPrice) &&
        Number.isFinite(targetPrice)
          ? targetPrice - currentPrice
          : null;


      const currentDownsideAmount =
        Number.isFinite(currentPrice) &&
        Number.isFinite(stopPrice)
          ? currentPrice - stopPrice
          : null;


      const currentUpsidePercent =
        Number.isFinite(currentUpsideAmount) &&
        Number.isFinite(currentPrice) &&
        currentPrice > 0
          ? round2(
              (
                currentUpsideAmount /
                currentPrice
              ) * 100
            )
          : null;


      const currentDownsidePercent =
        Number.isFinite(currentDownsideAmount) &&
        Number.isFinite(currentPrice) &&
        currentPrice > 0
          ? round2(
              (
                currentDownsideAmount /
                currentPrice
              ) * 100
            )
          : null;


      const currentRiskRewardRatio =
        Number.isFinite(currentUpsideAmount) &&
        Number.isFinite(currentDownsideAmount) &&
        currentDownsideAmount > 0
          ? round2(
              currentUpsideAmount /
              currentDownsideAmount
            )
          : null;


      riskReward = {
        available: true,

        currentUpsideAmount,

        currentUpsidePercent,

        currentDownsideAmount,

        currentDownsidePercent,

        currentRiskRewardRatio,

        entryRewardAmount:
          strategy?.expectedReward ??
          null,

        entryRewardPercent:
          strategy?.entryToTargetRate ??
          null,

        entryRiskAmount:
          strategy?.expectedRisk ??
          null,

        entryRiskPercent:
          Number.isFinite(
            parseAnalysisNumber(
              strategy?.entryToStopRate
            )
          )
            ? Math.abs(
                parseAnalysisNumber(
                  strategy.entryToStopRate
                )
              )
            : null,

        entryRiskRewardRatio:
          strategy?.riskRewardRatio ??
          null,

        rewardGreaterThanRisk:
          Number.isFinite(
            parseAnalysisNumber(
              strategy?.riskRewardRatio
            )
          )
            ? parseAnalysisNumber(
                strategy.riskRewardRatio
              ) >= 1
            : null,

        currentPriceBelowTarget:
          Number.isFinite(currentPrice) &&
          Number.isFinite(targetPrice)
            ? currentPrice < targetPrice
            : null,

        classification:
          strategy
            ?.finalAssessment
            ?.status ??
          'NOT_AVAILABLE',

        reason:
          strategy
            ?.finalAssessment
            ?.reason ??
          null
      };

    } else {

      // 기존 전략과의 호환 유지
      riskReward =
        calculateRiskReward(
          strategy
        );
    }


    let promptInput;
    const prompt =
      buildGeminiPrompt({
        quote,
        strategy,
        riskReward,
        news,
        onInput:input=>{promptInput=input;}
      });


    const geminiResult =
      await callGeminiPromptWithRetry(
        prompt
      );


    const analysis =
      geminiResult?.analysis &&
      typeof geminiResult.analysis ===
        'object'
        ? geminiResult.analysis
        : {};


    // ====================================
    // AI가 가격을 바꿔도
    // 실제 backend 계산값으로 강제 덮어쓰기
    // ====================================

    if (
      !analysis.strategyExplanation ||
      typeof analysis
        .strategyExplanation !==
        'object'
    ) {
      analysis.strategyExplanation =
        {};
    }


    analysis.strategyExplanation.decisionRole = strategy?.decisionRole ?? null;
    analysis.strategyExplanation.signal =
      strategy
        ?.finalAssessment
        ?.status ??
      strategy?.signal ??
      'DATA_INSUFFICIENT';


    analysis.strategyExplanation.finalLabel =
      strategy
        ?.finalAssessment
        ?.label ??
      null;


    analysis.strategyExplanation.entryPrice =
      parseAnalysisNumber(strategy?.entryPrice);


    analysis.strategyExplanation.targetPrice =
      parseAnalysisNumber(strategy?.takeProfitPrice);


    analysis.strategyExplanation.stopLossPrice =
      parseAnalysisNumber(strategy?.stopLossPrice);


    analysis.strategyExplanation.riskRewardRatio =
      parseAnalysisNumber(strategy?.riskRewardRatio);


    return {
      analysis,
      supplyContext:promptInput?.supply??null,

      modelUsed:
        geminiResult.modelUsed,

      attemptUsed:
        geminiResult.attemptUsed,

      riskReward
    };
  };
// ========================================
// RECOMMENDATION GEMINI PROMPT
// ========================================

const buildRecommendationGeminiPrompt =
  (candidates,onInput) => {
    const safeCandidates =
      candidates.map(
        (candidate) => ({
          symbol:
            candidate.symbol,

          stockName:
            candidate.stockName,

          currentPrice:
            candidate.currentPrice,

          changeRate:
            candidate.changeRate,

          score:
            candidate.score,

          maxScore:
            candidate.maxScore,

          grade:
            candidate.grade,

          passedConditions:
            candidate.passedConditions,

          failedConditions:
            candidate.failedConditions,

          dataMetadata: candidate.dataMetadata ?? null,
          strategy:
            candidate.strategy,

          riskReward:
            candidate.riskReward,

          newsAssessment:
            candidate.newsAssessment,

          suppliedNews:
            Array.isArray(
              candidate.news
            )
              ? candidate.news
                  .slice(
                    0,
                    5
                  )
                  .map(
                    (
                      item,
                      index
                    ) => ({
                      index:
                        index + 1,

                      title:
                        item.title ||
                        null,

                      publisher:
                        item.publisher ||
                        null,

                      dataMetadata: item.dataMetadata ?? null,
                      date:
                        item.date ||
                        null,

                      summary:
                        item.summary ||
                        null,

                      url:
                        item.url ||
                        null
                    })
                  )
              : []
        })
      );

    const projectedCandidates=safeCandidates.map(candidate=>{
      const input=buildSingleSupplyAiInput({quote:{symbol:candidate.symbol,stockName:candidate.stockName,currentPrice:candidate.currentPrice,changeRate:candidate.changeRate,dataMetadata:candidate.dataMetadata},strategy:candidate.strategy,riskReward:candidate.riskReward,suppliedNews:candidate.suppliedNews});
      return {symbol:candidate.symbol,stockName:candidate.stockName,currentPrice:candidate.currentPrice,changeRate:candidate.changeRate,score:candidate.score,maxScore:candidate.maxScore,grade:candidate.grade,passedConditions:candidate.passedConditions,failedConditions:candidate.failedConditions,newsAssessment:candidate.newsAssessment,dataMetadata:withoutAiSupply(candidate.dataMetadata,input.supply),...input};
    });
    onInput?.(projectedCandidates);
    return `
너는 K-Stock AI 스크리닝 후보 설명 AI다.
수급은 각 후보의 supply 객체만 사용한다. 날짜 차이, 매매 방향 차이, 검증 불가를 구분하고 다른 출처나 과거 설명으로 수급을 채우지 마라. '수급 불일치'라는 말만 쓰지 말고 원인을 구체적으로 설명한다.
SCREENING은 분석 후보 탐색이며 주문 허가가 아니다. 최종 진입 조건은 별도 조회한 상세 ENTRY_GATE 전략만 판단한다.
날짜 안전 규칙: sourceBusinessDate 또는 sourceTimestamp가 없으면 해당 날짜 또는 시각은 미확인이다. freshnessStatus가 UNKNOWN이면 최신 여부 미확인이다. 오늘·현재·실시간 데이터라고 가정하지 마라. receivedAt으로 원본 날짜를 대체하지 마라. 날짜 불일치를 명시하고 날짜를 생성하지 마라.

중요:
최종 추천 등급은 backend가 이미 결정했다.

너는 추천 등급이나 가격을 변경할 권한이 없다.

반드시 아래 제공 데이터만 사용한다.

절대 규칙:

1. 새로운 종목을 추가하지 않는다.
2. suppliedNews에 없는 뉴스를 만들지 않는다.
3. 제공되지 않은 공시를 만들지 않는다.
4. 제공되지 않은 기업 이벤트를 만들지 않는다.
5. 현재가를 변경하지 않는다.
6. 진입 고려가를 변경하지 않는다.
7. 목표가를 변경하지 않는다.
8. 손절가를 변경하지 않는다.
9. score를 변경하지 않는다.
10. grade를 변경하지 않는다.
11. 손익비를 임의로 변경하지 않는다.
12. 투자 수익을 보장하지 않는다.
13. JSON 이외의 텍스트를 출력하지 않는다.

backend가 계산한 실제 후보 데이터:

${JSON.stringify(
  projectedCandidates,
  null,
  2
)}

각 후보에 대해 다음 형식으로 반환한다.

{
  "recommendations": [
    {
      "symbol": "6자리 종목코드",
      "stockName": "종목명",
      "grade": "backend grade 그대로",
      "summary": "왜 현재 등급인지 간단한 종합 설명",
      "chartExplanation": "차트 조건 설명",
      "volumeExplanation": "거래량 조건 설명",
      "supplyDemandExplanation": "외국인/기관 수급 설명",
      "newsExplanation": "suppliedNews에 있는 기사만 이용한 설명",
      "riskRewardExplanation": "현재가 기준 손익비 설명",
      "positiveFactors": [
        "실제 제공 데이터에 근거한 긍정 요인"
      ],
      "riskFactors": [
        "실제 제공 데이터에 근거한 위험 요인"
      ],
      "newsEvidence": [
        {
          "title": "suppliedNews에 실제 존재하는 기사 제목",
          "date": "기사 날짜 또는 null",
          "url": "기사 URL 또는 null"
        }
      ]
    }
  ]
}

내부 코드와 MACD 설명 표시 규칙 (계산·판정 변경 없음):
- summary, positiveFactors, riskFactors와 모든 사용자 해설 문장에는 내부 상태 코드명을 그대로 쓰거나 괄호로 병기하지 않는다.
- 신선도 UNKNOWN은 최신 여부 미확인, CHASE_CAUTION은 가격 추격 주의, ENTRY_CANDIDATE는 분석 조건 충족, WAIT는 대기, CAUTION은 주의, DATA_INSUFFICIENT는 판단 보류로 설명한다. 다른 상태도 제공된 의미와 불확실성을 유지해 한국어로 설명한다.
- RSI, MACD 지표명은 유지한다. MACD의 신호선 위·아래 여부와 제공된 양수·음수 판단은 그대로 설명하되 Histogram 계산 구조나 'MACD와 신호선의 차이인' 문구를 반복하지 않는다. 확인되지 않은 신호를 긍정적으로 바꾸지 않는다.
- 예: 확인된 긍정 요인은 'MACD가 신호선 위에 있어 단기 흐름이 비교적 긍정적임'처럼 간단히 설명한다. 제공된 숫자를 바꾸거나 다시 계산하지 않는다.
- API JSON key와 구조화된 enum 필드(signal, grade 등)는 기존 계약과 backend 값 그대로 유지한다. 이 규칙은 해설 문구에만 적용하며 계산·상태·점수·등급·최종 판정을 변경하지 않는다.

한국어로 작성한다.
`.trim();
  };

// ========================================
// RECOMMENDATION AI ANALYSIS
// ========================================

const analyzeRecommendationsWithGemini =
  async (candidates,{onInput}={}) => {
    if (
      !Array.isArray(
        candidates
      ) ||
      candidates.length === 0
    ) {
      return {
        recommendations:
          [],

        modelUsed:
          null
      };
    }

    const limitedCandidates =
      candidates.slice(
        0,
        RECOMMENDATION_AI_LIMIT
      );

    let suppliedInput;
    const prompt=buildRecommendationGeminiPrompt(limitedCandidates,input=>{suppliedInput=input;});
    await onInput?.({prompt,input:suppliedInput,promptVersion:'PUBLIC_RECOMMENDATION_PROMPT_V1'});

    const geminiResult =
      await callGeminiPromptWithRetry(
        prompt
      );

    const rawRecommendations =
      Array.isArray(
        geminiResult.analysis
          ?.recommendations
      )
        ? geminiResult.analysis
            .recommendations
        : [];

    // ====================================
    // GEMINI OUTPUT VALIDATION
    // ====================================
    // AI가 후보에 없던 종목을 추가하거나
    // grade를 바꾸지 못하게 backend에서 재검증

    const validated =
      limitedCandidates.map(
        (candidate) => {
          const aiItem =
            rawRecommendations.find(
              (item) =>
                String(
                  item?.symbol ||
                    ''
                ) ===
                candidate.symbol
            );

          if (!aiItem) {
            return {
              symbol:
                candidate.symbol,

              stockName:
                candidate.stockName,

              grade:
                candidate.grade,

              summary:
                null,

              chartExplanation:
                null,

              volumeExplanation:
                null,

              supplyDemandExplanation:
                null,

              newsExplanation:
                null,

              riskRewardExplanation:
                null,

              positiveFactors:
                [],

              riskFactors:
                [],

              newsEvidence:
                []
            };
          }

          const allowedNews =
            Array.isArray(
              candidate.news
            )
              ? candidate.news
              : [];

          const validatedEvidence =
            Array.isArray(
              aiItem.newsEvidence
            )
              ? aiItem.newsEvidence
                  .filter(
                    (evidence) =>
                      allowedNews.some(
                        (news) =>
                          news.title &&
                          evidence?.title ===
                            news.title
                      )
                  )
                  .map(
                    (evidence) => {
                      const source =
                        allowedNews.find(
                          (news) =>
                            news.title ===
                            evidence.title
                        );

                      return {
                        title:
                          source?.title ||
                          null,

                        date:
                          source?.date ||
                          null,

                        url:
                          source?.url ||
                          null
                      };
                    }
                  )
              : [];

          return {
            symbol:
              candidate.symbol,

            stockName:
              candidate.stockName,

            // AI 결과가 아니라 backend 값 강제 사용
            grade:
              candidate.grade,

            summary:
              typeof aiItem.summary ===
              'string'
                ? aiItem.summary
                : null,

            chartExplanation:
              typeof aiItem.chartExplanation ===
              'string'
                ? aiItem.chartExplanation
                : null,

            volumeExplanation:
              typeof aiItem.volumeExplanation ===
              'string'
                ? aiItem.volumeExplanation
                : null,

            supplyDemandExplanation:
              typeof aiItem.supplyDemandExplanation ===
              'string'
                ? aiItem.supplyDemandExplanation
                : null,

            newsExplanation:
              typeof aiItem.newsExplanation ===
              'string'
                ? aiItem.newsExplanation
                : null,

            riskRewardExplanation:
              typeof aiItem.riskRewardExplanation ===
              'string'
                ? aiItem.riskRewardExplanation
                : null,

            positiveFactors:
              Array.isArray(
                aiItem.positiveFactors
              )
                ? aiItem.positiveFactors
                    .filter(
                      (item) =>
                        typeof item ===
                        'string'
                    )
                    .slice(
                      0,
                      5
                    )
                : [],

            riskFactors:
              Array.isArray(
                aiItem.riskFactors
              )
                ? aiItem.riskFactors
                    .filter(
                      (item) =>
                        typeof item ===
                        'string'
                    )
                    .slice(
                      0,
                      5
                    )
                : [],

            newsEvidence:
              validatedEvidence
          };
        }
      );

    return {
      recommendations:
        validated,

      modelUsed:
        geminiResult.modelUsed,

      attemptUsed:
        geminiResult.attemptUsed
    };
  };
// ========================================
// API - HEALTH CHECK
// ========================================

app.get(
  '/api/health',
  (req, res) => {
    res.json({
      ok: true,
      service: 'K-Stock AI Backend',
      recommendationProtocol: 'RECOMMENDATION_SCAN_V1',
      recommendationHistoryProtocol:'RECOMMENDATION_HISTORY_V1',
      recommendationHistory:recommendationHistory.status(),
      recommendationOutcomes:recommendationOutcomes.status(),
      recommendationUniverseMode,
      expandedRecommendationProtocol:'RECOMMENDATION_EXPANDED_RUN_V1',
      buildCommit: process.env.RENDER_GIT_COMMIT || null,
      geminiConfigured:
        Boolean(GEMINI_API_KEY),
      timestamp:
        new Date().toISOString()
    });
  }
);

// ========================================
// API - STOCK SEARCH
// ========================================

app.get(
  '/api/stock/search',
  async (req, res) => {
    try {
      const query =
        String(
          req.query.query || ''
        ).trim();

      if (!query) {
        return res.status(400).json({
          error:
            '검색어를 입력해주세요.'
        });
      }

      // 6자리 종목코드가 직접 입력된 경우
      if (validateSymbol(query)) {
        try {
          const quote =
            await fetchStockQuoteData(
              query
            );

          return res.json({
            symbol:
              query,

            stockName:
              quote.stockName,

            source:
              'KIS_CURRENT_QUOTE'
          });
        } catch (error) {
          return res.status(404).json({
            error:
              '해당 종목코드를 찾을 수 없습니다.'
          });
        }
      }

      const searchUrl =
        `https://ac.stock.naver.com/ac?q=${encodeURIComponent(
          query
        )}&target=stock`;

      const response =
        await fetch(
          searchUrl,
          {
            headers:
              NAVER_HEADERS
          }
        );

      if (!response.ok) {
        throw new Error(
          `Stock search failed: HTTP ${response.status}`
        );
      }

      const data =
        await response.json();

      const matched =
        findMatchingStock(
          data,
          query
        );

      if (!matched) {
        return res.status(404).json({
          error:
            '일치하는 국내주식 종목을 찾을 수 없습니다.'
        });
      }

      return res.json({
        symbol:
          matched.symbol,

        stockName:
          matched.name,

        source:
          'Naver stock search data'
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] Search API error:',
        error
      );

      return res.status(500).json({
        error:
          '종목 검색 중 오류가 발생했습니다.'
      });
    }
  }
);

// ========================================
// API - STOCK QUOTE
// ========================================

app.get(
  '/api/stock/quote',
  async (req, res) => {
    try {
      const symbol =
        String(
          req.query.symbol || ''
        ).trim();

      if (!validateSymbol(symbol)) {
        return res.status(400).json({
          error:
            '올바른 6자리 종목코드가 필요합니다.'
        });
      }

      const quote =
        await fetchStockQuoteData(
          symbol
        );

      const currentSupply=scheduledSupply.resolve(symbol);
      return res.json({
        ...quote,
        ...(currentSupply?{foreignerNet:currentSupply.foreignerNet,institutionNet:currentSupply.institutionNet,supplyDate:currentSupply.sourceTradeDate??null,
          supplyAssessment:currentSupply,dataMetadata:withDataMetadata(quote.dataMetadata,{supply:currentSupply.metadata})}: {}),

        source:
          'KIS_CURRENT_QUOTE',

        fetchedAt:
          new Date().toISOString()
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] Quote API error:',
        error
      );

      return res.status(500).json({
        error:
          '주가 데이터를 불러오지 못했습니다.'
      });
    }
  }
);

// ========================================
// API - STOCK CHART
// ========================================

app.get(
  '/api/stock/chart',
  async (req, res) => {
    try {
      const symbol =
        String(
          req.query.symbol || ''
        ).trim();

      const timeframe =
        String(
          req.query.timeframe ||
            '1D'
        )
          .trim()
          .toUpperCase();

      if (!validateSymbol(symbol)) {
        return res.status(400).json({
          error:
            '올바른 6자리 종목코드가 필요합니다.'
        });
      }

      const timeframeMap = {
        '1D': 30, // Daily candles, not intraday minutes.
        '1W': 7,
        '1M': 30,
        '3M': 90,
        '6M': 180,
        '1Y': 365
      };

      const requestedDays =
        timeframeMap[
          timeframe
        ];

      if (!requestedDays) {
        return res.status(400).json({
          error:
            '지원하지 않는 차트 기간입니다.'
        });
      }

      // 거래일 기준 여유분을 포함해서 요청
      const pageSize =
        timeframe === '1Y'
          ? 300
          : timeframe === '6M'
            ? 150
            : timeframe === '3M'
              ? 80
              : timeframe === '1M' || timeframe === '1D'
                ? 30
                : 10;

      const response =
        await fetch(
          `https://m.stock.naver.com/api/stock/${symbol}/price?pageSize=${pageSize}&page=1`,
          {
            headers:
              NAVER_HEADERS
          }
        );

      if (!response.ok) {
        throw new Error(
          `Chart fetch failed: HTTP ${response.status}`
        );
      }

      const rawData =
        await response.json();

      if (
        !Array.isArray(
          rawData
        )
      ) {
        throw new Error(
          'Invalid chart response'
        );
      }

      const chartReceivedAt = new Date().toISOString();
      const descendingRows =
        rawData
          .map(
            (item) => ({
              dataMetadata: dataFreshness({ source: 'Naver daily price', date: item.localTradedAt ?? item.bizdate ?? null, timestamp: item.localTradedAt ?? null, receivedAt: chartReceivedAt }),
              date:
                item.localTradedAt ||
                item.bizdate ||
                null,

              price:
                parseNumber(
                  item.closePrice
                ),

              close: parseNumber(item.closePrice),

              open:
                parseNumber(
                  item.openPrice
                ),

              high:
                parseNumber(
                  item.highPrice
                ),

              low:
                parseNumber(
                  item.lowPrice
                ),

              volume:
                parseNumber(
                  item.accumulatedTradingVolume ??
                  item.volume
                )
            })
          )
          .filter(
            (item) =>
              item.date && [item.open, item.high, item.low, item.close].every(value => Number.isFinite(value) && value > 0) &&
              item.high >= Math.max(item.open, item.close) && item.low <= Math.min(item.open, item.close) && item.high >= item.low
          )
          .sort((a, b) => String(b.date).localeCompare(String(a.date)));

      // Naver 데이터는 최신 → 과거 순서이므로
      // MA 계산 후 차트 표시용으로 과거 → 최신 순서로 변경
      const withMovingAverage =
        descendingRows.map(
          (row, index) => {
            const ma5Rows =
              descendingRows.slice(
                index,
                index + 5
              );

            const ma20Rows =
              descendingRows.slice(
                index,
                index + 20
              );

            const ma5 =
              ma5Rows.length === 5
                ? average(
                    ma5Rows.map(
                      (item) =>
                        item.price
                    )
                  )
                : null;

            const ma20 =
              ma20Rows.length === 20
                ? average(
                    ma20Rows.map(
                      (item) =>
                        item.price
                    )
                  )
                : null;

            return {
              ...row,
              ma5,
              ma20
            };
          }
        );

      const chartData =
        [...withMovingAverage]
          .reverse();

      return res.json({
        symbol,
        timeframe,

        chart:
          chartData,

        source:
          'Naver stock daily price data',

        fetchedAt:
          new Date().toISOString()
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] Chart API error:',
        error
      );

      return res.status(500).json({
        error:
          '차트 데이터를 불러오지 못했습니다.'
      });
    }
  }
);

// ========================================
// API - STOCK NEWS
// ========================================

app.get(
  '/api/stock/news',
  async (req, res) => {
    try {
      let symbol =
        String(
          req.query.symbol || ''
        ).trim();

      const query =
        String(
          req.query.query || ''
        ).trim();

      if (
        !validateSymbol(
          symbol
        )
      ) {
        if (!query) {
          return res.status(400).json({
            error:
              '종목코드 또는 종목명이 필요합니다.'
          });
        }

        if (
          validateSymbol(
            query
          )
        ) {
          symbol =
            query;
        } else {
          const searchResponse =
            await fetch(
              `https://ac.stock.naver.com/ac?q=${encodeURIComponent(
                query
              )}&target=stock`,
              {
                headers:
                  NAVER_HEADERS
              }
            );

          if (
            !searchResponse.ok
          ) {
            throw new Error(
              `News stock search failed: HTTP ${searchResponse.status}`
            );
          }

          const searchData =
            await searchResponse.json();

          const matched =
            findMatchingStock(
              searchData,
              query
            );

          if (!matched) {
            return res.status(404).json({
              error:
                '뉴스를 조회할 종목을 찾지 못했습니다.'
            });
          }

          symbol =
            matched.symbol;
        }
      }

      const news =
        await fetchStockNewsBySymbol(
          symbol
        );

      const newsAssessment =
        assessLatestNews(
          news
        );

      return res.json({
        symbol,

        news,

        newsAssessment,

        source:
          'Naver stock news data',

        fetchedAt:
          new Date().toISOString()
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] News API error:',
        error
      );

      return res.status(500).json({
        error:
          '최신 뉴스를 불러오지 못했습니다.'
      });
    }
  }
);

// ========================================
// API - STOCK STRATEGY
// ========================================

app.get(
  '/api/stock/strategy',
  async (req, res) => {
    try {
      const symbol =
        String(
          req.query.symbol || ''
        ).trim();

      if (!validateSymbol(symbol)) {
        return res.status(400).json({
          error:
            '올바른 6자리 종목코드가 필요합니다.'
        });
      }

      const strategy =
        await calculateStrategy(
          symbol
        );

      const riskReward =
        calculateRiskReward(
          strategy
        );

      return res.json({
        ...strategy,

        riskReward,

        source:
          'Calculated from retrieved stock price, volume and supply-demand data',

        fetchedAt:
          new Date().toISOString()
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] Strategy API error:',
        error
      );

      return res.status(500).json({
        error:
          '전략 계산 중 오류가 발생했습니다.'
      });
    }
  }
);
// ========================================
// API - INDIVIDUAL STOCK AI ANALYSIS
// ========================================



// ========================================
// API - 50 STOCK RECOMMENDATION SCAN
// ========================================

const {createRecommendationScans,registerRecommendationRoutes}=require('./services/recommendationScans');
const {historyFromEnvironment,registerHistoryRoutes,hash}=require('./services/recommendationHistory');
const {createRecommendationUniverse}=require('./services/recommendationUniverse');
const {createExpandedRecommendationRuns,registerExpandedRecommendationRoutes,settings:expandedSettings}=require('./services/expandedRecommendationRuns');
const recommendationHistory=historyFromEnvironment();
const {outcomesFromEnvironment,registerOutcomeRoutes}=require('./services/recommendationOutcomes');
const recommendationOutcomes=outcomesFromEnvironment({history:recommendationHistory});
registerOutcomeRoutes(app,recommendationOutcomes);
const recommendationUniverseMode=process.env.RECOMMENDATION_UNIVERSE_MODE==='expanded500'?'expanded500':'legacy50';
const recommendationScans=createRecommendationScans({
  history:recommendationHistory,universe:RECOMMENDATION_WATCHLIST,onCompleted:input=>autonomousKis.adopt(input),
  codeVersion:process.env.RENDER_GIT_COMMIT||('SOURCE_SHA256:'+hash([buildRecommendationResult,calculateStrategy,calculateRiskReward,assessLatestNews,getRecommendationScore,getFinalRecommendationGrade,rankRecommendationResults,buildRecommendationGeminiPrompt].map(fn=>fn.toString()).join('\n'))),
  scan:scanRecommendationUniverse,analyze:analyzeRecommendationsWithGemini,
  totalCount:RECOMMENDATION_WATCHLIST.length,aiLimit:RECOMMENDATION_AI_LIMIT,
  aiConfigured:()=>Boolean(GEMINI_API_KEY)
});
registerRecommendationRoutes(app,recommendationScans);
const expandedConfig=expandedSettings(process.env);
const expandedUniverse=createRecommendationUniverse({headers:NAVER_HEADERS});
const screeningSnapshotReuse=createScreeningSnapshotReuse();
let currentFastScreen=null;
const {createReportSupply}=require('./services/afterCloseDiscordSupply');
const kstockReportSupply=createReportSupply({env:process.env,quota:scheduledQuota});
const {createGeneralSupplyCache}=require('./services/generalSupplyCache');
const generalSupplyCache=createGeneralSupplyCache({directory:'/var/data/k-stock-general-supply-v1',storageReady:()=>scheduledQuota.status().ready===true});
const manualSupplyCache=createGeneralSupplyCache({directory:'/var/data/k-stock-manual-supply-v1',storageReady:()=>scheduledQuota.status().ready===true});
const kstockManualSupply=createReportSupply({env:process.env,quota:scheduledQuota,manual:true,calendar:date=>favoriteDates.has(date)});
function resolveGeneralSupply(symbol,date,manualSupply){
  const live=manualSupply?.get(symbol);
  return (live?.sourceTradeDate===date&&live?.status==='READY'?live:null)??manualSupplyCache.resolve(symbol,date)??generalSupplyCache.resolve(symbol,date);
}
const expandedRuns=createExpandedRecommendationRuns({
  prepareManualSupply:async (targets,runId)=>{
    const day=require('./services/kisIntradaySupplyPolicy').kst(Date.now())?.date;
    const missing=targets.slice(0,40).filter(({symbol})=>{
      const priceDate=currentFastScreen.snapshot(symbol)?.rows?.[0]?.date;
      return /^\d{6}$/.test(symbol)&&priceDate===day&&!resolveGeneralSupply(symbol,day);
    });
    if(missing.length===0)return null;
    const rows=await kstockManualSupply.collect(missing,runId,diagnostics=>console.info('[K-Stock AI] General analysis supply direct '+JSON.stringify(diagnostics)));
    manualSupplyCache.publish(rows);
    return rows;
  },
  prepareReportSupply:async (...args)=>{
    const supply=await kstockReportSupply.collect(...args);
    const result=generalSupplyCache.publish(supply);
    console.info('[K-Stock AI] General analysis supply refresh '+JSON.stringify(result));
    return supply;
  },
  getReuseContext:()=>{
    const saved=generalSupplyCache.reuseContext(),manual=manualSupplyCache.reuseContext(),scheduled=scheduledSupply.reuseContext();
    return saved||manual?require('node:crypto').createHash('sha256').update(JSON.stringify([scheduled,saved,manual])).digest('hex'):scheduled;
  },onCompleted:input=>autonomousKis.adopt(input),
  loadUniverse:async()=>{
    currentFastScreen=createKisRecommendationFastScreen({fetchDaily:fetchKisDailyOHLCV,reuse:screeningSnapshotReuse});
    return expandedUniverse.load();
  },
  fastScreen:stock=>currentFastScreen.screen(stock),
  deepReview:(stock,{recordRequest,recordFailure,reportSupply,manualSupply})=>
    recommendationRequestContext.run({recordRequest,recordFailure,reportSupply,manualSupply,manualExpanded:!(reportSupply instanceof Map)},()=>buildRecommendationResult(stock,{intradayVolume:true,dailySnapshot:currentFastScreen.snapshot(stock.symbol)})),
  rank:rankRecommendationResults,history:recommendationHistory,
  codeVersion:process.env.RENDER_GIT_COMMIT||('SOURCE_SHA256:'+hash([buildRecommendationResult,calculateStrategy,rankRecommendationResults].map(fn=>fn.toString()).join('\n'))),
  analyze:analyzeRecommendationsWithGemini,deepLimit:expandedConfig.deepLimit,
  fastConcurrency:expandedConfig.fastConcurrency,deepConcurrency:expandedConfig.deepConcurrency,
  aiEnabled:expandedConfig.aiEnabled
});
registerExpandedRecommendationRoutes(app,expandedRuns,{mode:recommendationUniverseMode,history:recommendationHistory});
registerLatestKisRecommendations(app,autonomousKis,{readDetailSupply:resolveGeneralSupply});
// Same private site and disk. Favorites refresh is explicitly opt-in and never runs alongside the old scheduler.
const favoriteAutomatic=process.env.KSTOCK_FAVORITES_AUTO_REFRESH_ENABLED==='true';
const {createFavoriteStore,createFavoriteRefresh,registerFavoriteRoutes}=require('./services/stockFavorites');
const {createKisDailyInvestor}=require('./services/kisDailyInvestor');
const favoriteStore=createFavoriteStore({directory:'/var/data/k-stock-favorites-v1',verifyStorage:()=>scheduledQuota.status().ready===true});
favoriteStore.open();
const favoriteCalendarEnv=process.env.KSTOCK_FAVORITES_STANDARD_OPEN_DATES===undefined?process.env:{
  ...process.env,KIS_SCHEDULED_SUPPLY_ENABLED:'true',
  KIS_SCHEDULED_SUPPLY_STANDARD_OPEN_DATES:process.env.KSTOCK_FAVORITES_STANDARD_OPEN_DATES
};
const favoriteDates=new Set(require('./services/kisIntradaySupplyPolicy').loadScheduledSupplySettings(favoriteCalendarEnv).marketDates);
const favoriteNews=require('./services/naverMarketData').createNaverMarketData({
  fetchImpl:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(10000),redirect:'error'})});
const favoriteRefresh=createFavoriteRefresh({enabled:favoriteAutomatic,startDate:process.env.KSTOCK_FAVORITES_AUTO_START_DATE,
  quota:scheduledQuota,store:favoriteStore,calendar:date=>favoriteDates.has(date)?'STANDARD_OPEN':'UNKNOWN',
  canRun:()=>!expandedRuns.isRunning(),
  makeAdapter:authorize=>createKisDailyInvestor({env:process.env,quota:scheduledQuota,authorize}),
  readMarket:symbol=>readKisScreeningSnapshot(symbol,{fetchDaily:fetchKisDailyOHLCV}),
  readNews:favoriteNews.fetchStockNewsBySymbol});
registerFavoriteRoutes(app,{store:favoriteStore,refresh:favoriteRefresh});
if(favoriteAutomatic){
  let lastFavoriteRefreshSummary;
  const reportFavoriteRefresh=()=>{
    const summary=JSON.stringify(favoriteRefresh.summary());
    if(summary!==lastFavoriteRefreshSummary){
      console.log('[K-Stock AI] Favorite refresh summary '+summary);
      lastFavoriteRefreshSummary=summary;
    }
  };
  reportFavoriteRefresh();
  setInterval(()=>favoriteRefresh.tick()
    .catch(()=>console.warn('[K-Stock AI] Favorite refresh paused for this tick')),2000).unref();
  setInterval(reportFavoriteRefresh,60000).unref();
}else autonomousKis.start(); // Existing live behavior is preserved until explicit opt-in.
const autonomousKisStartup=autonomousKis.status();
console.log('[K-Stock AI] Autonomous KIS startup '+JSON.stringify({enabled:autonomousKisStartup.enabled,scoreEnabled:autonomousKisStartup.scoreEnabled,
  candidatePoolCount:autonomousKisStartup.candidatePoolCount,sourceAnalysisId:autonomousKisStartup.sourceAnalysisId,storage:kisRecommendationStore.status()}));
console.log('[K-Stock AI] After-close KIS readiness '+JSON.stringify(autonomousKis.afterCloseStatus()));
console.log('[K-Stock AI] Daily after-close KIS schedule '+JSON.stringify(autonomousKis.dailyScheduleStatus()));
console.log('[K-Stock AI] Restored KIS observations '+JSON.stringify(autonomousKis.restorationEvidence()));
if(!favoriteAutomatic)autonomousKis.runAfterCloseOnce().catch(()=>console.error('[K-Stock AI] After-close KIS startup failed'));
registerHistoryRoutes(app,recommendationHistory,()=>[
  ...recommendationScans.pendingIds(),...expandedRuns.pendingIds()
]);
const {createAfterCloseDiscord}=require('./services/afterCloseDiscord');
const afterCloseDiscord=createAfterCloseDiscord({
  env:process.env,runs:expandedRuns,directory:'/var/data/k-stock-discord-v1',
  calendar:date=>favoriteDates.has(date),
  canRun:()=>recommendationUniverseMode==='expanded500'&&kstockReportSupply.ready(),
  audit:status=>console.info('[K-Stock AI] After-close Discord '+JSON.stringify(status))
});
if(afterCloseDiscord.enabled)setInterval(()=>{void afterCloseDiscord.tick();},30000).unref();


// ========================================
// KIS OHLCV TEST API
// ========================================

app.get(
  '/api/kis/ohlcv-test',
  async (req, res) => {
    const symbol =
      String(
        req.query.symbol ||
        '005930'
      ).trim();

    if (
      !/^\d{6}$/.test(symbol)
    ) {
      return res
        .status(400)
        .json({
          error:
            '종목코드는 6자리 숫자여야 합니다.'
        });
    }

    try {
      const rows =
        await fetchKisDailyOHLCV(
          symbol,
          {
            maxBars: 20
          }
        );

      return res.json({
        success: true,
        source:
          'KIS_OPEN_API',
        symbol,
        count:
          rows.length,
        latest:
          rows.length > 0
            ? rows[
                rows.length - 1
              ]
            : null,
        rows
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] KIS OHLCV TEST ERROR:',
        error
      );

      return res
        .status(500)
        .json({
          success: false,
          symbol,
          error:
            error.message
        });
    }
  }
);
// ========================================
// KIS CHART ANALYSIS TEST API
// 실제 OHLCV → MA5 / MA20 / MA60 / MA120
// ========================================

app.get(
  '/api/kis/chart-analysis-test',
  async (req, res) => {
    const symbol =
      String(
        req.query.symbol ||
        '005930'
      ).trim();

    if (
      !/^\d{6}$/.test(symbol)
    ) {
      return res
        .status(400)
        .json({
          success: false,
          error:
            '종목코드는 6자리 숫자여야 합니다.'
        });
    }

    try {
      const rows =
        await fetchKisDailyOHLCV(
          symbol,
          {
            maxBars: 130
          }
        );

      const analysis =
        analyzeMovingAverages(
          rows
        );

      return res.json({
        success: true,
        source:
          'KIS_OPEN_API',
        symbol,
        count:
          rows.length,

        latest:
          rows.length > 0
            ? rows[
                rows.length - 1
              ]
            : null,

        analysis
      });
    } catch (error) {
      console.error(
        '[K-Stock AI] KIS CHART ANALYSIS TEST ERROR:',
        error
      );

      return res
        .status(500)
        .json({
          success: false,
          symbol,
          error:
            error.message
        });
    }
  }
);
// ========================================
// ========================================
// KIS TRADING STRATEGY TEST API
// 실제 OHLCV
// + 차트분석
// + 거래량
// + 외국인/기관 수급
// + 실제 뉴스
// → 종합 매매전략
// ========================================

const handleStockDetailAnalysis = (includeNewsSnapshot=false) =>
  async (req, res) => {
    if(includeNewsSnapshot && (Object.keys(req.query).some(key=>key!=='symbol') || typeof req.query.symbol!=='string'))
      return res.status(400).json({error:'DETAIL_QUERY_INVALID'});
    const symbol =
      String(
        req.query.symbol ||
        '005930'
      ).trim();

    if (
      !/^\d{6}$/.test(symbol)
    ) {
      return res
        .status(400)
        .json({
          success: false,

          error:
            '종목코드는 6자리 숫자여야 합니다.'
        });
    }


    // ------------------------------------
    // 안전한 숫자 변환
    // 빈 값은 절대 0으로 만들지 않음
    // ------------------------------------

    const safeNumber = (
      value
    ) => {
      if (
        value === null ||
        value === undefined ||
        (typeof value !== 'number' && typeof value !== 'string') ||
        (typeof value === 'string' && value.trim() === '')
      ) {
        return null;
      }

      const number =
        Number(
          String(value)
            .replace(/,/g, '')
            .trim()
        );

      return Number.isFinite(
        number
      )
        ? number
        : null;
    };


    try {

      // ==================================
      // 실제 데이터 동시 조회
      // ==================================

      const [
        rows,
        quoteResult,
        newsResult
      ] =
        await Promise.all([

          // KIS 실제 OHLCV
          fetchKisDailyOHLCV(
            symbol,
            {
              maxBars: 130
            }
          ),

          // 실제 시세 + 수급
          fetchStockQuoteData(
            symbol
          )
            .then(
              (data) => ({
                ok: true,
                data,
                error: null
              })
            )
            .catch(
              (error) => {
                console.warn(
                  `[K-Stock AI] Strategy quote fetch failed for ${symbol}:`,
                  error.message
                );

                return {
                  ok: false,
                  data: null,
                  error:
                    error.message
                };
              }
            ),

          // 실제 최신 뉴스
          (includeNewsSnapshot
            ? stockDetailNews.create(symbol).then(snapshot=>({snapshot}))
            : fetchStockNewsBySymbol(symbol))
            .then(
              (data) => ({
                ok: data?.snapshot ? data.snapshot.status==='READY' : true,
                data: data?.snapshot ? data.snapshot.news : data,
                snapshot: data?.snapshot ?? null,
                error: null
              })
            )
            .catch(
              (error) => {
                console.warn(
                  `[K-Stock AI] Strategy news fetch failed for ${symbol}:`,
                  error.message
                );

                return {
                  ok: false,
                  data: [],
                  error:
                    error.message
                };
              }
            )
        ]);


      // ==================================
      // 차트 분석
      // ==================================

      const chartAnalysis =
        analyzeMovingAverages(
          rows
        );


      // ==================================
      // KIS 최신 일봉
      // ==================================

      const latestRow =
        rows.length > 0
          ? rows[
              rows.length - 1
            ]
          : null;
// ==================================
// 최근 20거래일 실제 최고가 / 최저가
// KIS OHLCV 기준
// ==================================

const recent20Rows =
  rows.slice(-20);


const recentHighValues =
  recent20Rows
    .map(
      (item) =>
        safeNumber(
          item?.high
        )
    )
    .filter(
      (value) =>
        Number.isFinite(
          value
        )
    );


const recentLowValues =
  recent20Rows
    .map(
      (item) =>
        safeNumber(
          item?.low
        )
    )
    .filter(
      (value) =>
        Number.isFinite(
          value
        )
    );


const recentHigh20 =
  recentHighValues.length > 0
    ? Math.max(
        ...recentHighValues
      )
    : null;


const recentLow20 =
  recentLowValues.length > 0
    ? Math.min(
        ...recentLowValues
      )
    : null;

      // ==================================
      // 이전 20거래일 평균 거래량
      //
      // 최신 봉은 제외
      // ==================================

      const previous20Rows =
        rows.length >= 21
          ? rows.slice(
              -21,
              -1
            )
          : [];


      const previous20Volumes =
        previous20Rows
          .map(
            (item) =>
              safeNumber(
                item?.volume
              )
          )
          .filter(
            (value) =>
              Number.isFinite(
                value
              )
          );


      const averageVolume20 =
        previous20Rows.length ===
          20 &&
        previous20Volumes.length ===
          20
          ? previous20Volumes
              .reduce(
                (
                  sum,
                  value
                ) =>
                  sum + value,
                0
              ) / 20
          : null;


      // ==================================
      // 최신 실제 거래량
      // KIS OHLCV 기준
      // ==================================

      const currentVolume =
        safeNumber(
          latestRow?.volume
        );
      // Use the actual latest KIS daily date and one observation time per request.
      const observedAt = new Date().toISOString();
      const volumeAssessment = assessRecommendationVolume({
        sourceBusinessDate: sourceDate(latestRow?.dataMetadata?.sourceBusinessDate ?? latestRow?.date),
        observedAt,
        currentVolume,
        averageVolume20
      });


      // ==================================
      // 실제 시세 / 수급
      // ==================================

      const quote =
        quoteResult?.data ||
        null;


      const quoteCurrentPrice =
        safeNumber(
          quote?.currentPrice
        );


      const foreignerNet =
        safeNumber(
          quote?.foreignerNet
        );


      const institutionNet =
        safeNumber(
          quote?.institutionNet
        );


      // ==================================
      // 실제 최신 뉴스 평가
      // ==================================

      const news =
        Array.isArray(
          newsResult?.data
        )
          ? newsResult.data
          : [];


      const rawNewsAssessment =
        newsResult?.snapshot ? newsResult.snapshot.newsAssessment :
        newsResult?.ok
          ? assessLatestNews(
              news
            )
          : null;


      // tradingStrategy.js가 사용하는
      // 형식으로 변환
      //
      // 뉴스 없음 = null
      // 악재 있음 = true
      // 악재 없음 = false

      const hasCautionSignal =
        rawNewsAssessment
          ?.newsPassed === false
          ? true

          : rawNewsAssessment
              ?.newsPassed ===
            true
            ? false

            : null;


      // ==================================
      // 실제 현재가
      //
      // 1순위 = 실시간/현재 시세
      // 2순위 = KIS 최신 종가
      // ==================================

      const analysisPrice=selectAnalysisPrice(quote,latestRow);
      const currentPrice=analysisPrice.currentPrice;


      // ==================================
      // Market Context
      // ==================================

      const rawMarketContext = {
        volumeAssessment,

        volume:
          currentVolume,

        averageVolume20,

        foreignerNet,

        institutionNet,

        newsAssessment: {
          hasCautionSignal,

          newsPassed:
            rawNewsAssessment
              ?.newsPassed ??
            null,

          sentiment:
            rawNewsAssessment
              ?.sentiment ??
            null,

          newsCount:
            rawNewsAssessment
              ?.newsCount ??
            0,

          positiveCount:
            rawNewsAssessment
              ?.positiveCount ??
            0,

          negativeCount:
            rawNewsAssessment
              ?.negativeCount ??
            0
        }
      };


      // ==================================
      // 모든 시장 데이터가 있는지 확인
      //
      // 하나라도 없으면
      // 최종 매매판정을 하지 않음
      // ==================================

      const marketContextComplete =
        Number.isFinite(
          currentVolume
        ) &&

        Number.isFinite(
          averageVolume20
        ) &&

        Number.isFinite(
          foreignerNet
        ) &&

        Number.isFinite(
          institutionNet
        ) &&

        typeof hasCautionSignal ===
          'boolean';


      // 측정값을 유지하고 엔진에서 필수 데이터 부족을 차단

      scheduledSupply.rememberDetail(symbol,{symbol,currentPrice,chartAnalysis,marketContext:rawMarketContext,sourceIntegrity:rows.latestSourceIntegrity});
      const currentSupply=resolveGeneralSupply(symbol,latestRow?.date)??scheduledSupply.resolve(symbol);
      if(currentSupply){rawMarketContext.foreignerNet=currentSupply.foreignerNet;rawMarketContext.institutionNet=currentSupply.institutionNet;rawMarketContext.supplyAssessment=currentSupply;}
      const dataMetadata=analysisMetadata(quote,latestRow,analysisPrice,currentSupply?currentSupply.metadata??null:undefined);
      const effectiveForeignerNet=currentSupply?currentSupply.foreignerNet:foreignerNet;
      const effectiveInstitutionNet=currentSupply?currentSupply.institutionNet:institutionNet;
      const strategyMarketContext = rawMarketContext; // Preserve measured conditions; engine gates missing requirements.


      // ==================================
      // 최종 전략 계산
      // ==================================

      const strategy =
        calculateTradingStrategy({
          symbol,

          currentPrice,

          chartAnalysis,

          marketContext:
            strategyMarketContext,
          sourceIntegrity: rows.latestSourceIntegrity
        });
      strategy.priceBasis=analysisPrice.priceBasis;
      strategy.dataMetadata=dataMetadata;
      const analysisExtensions=buildAnalysisExtensions({rows,legacyPricePlan:{
        entryPrice:strategy.entryPrice,stopLossPrice:strategy.stopLossPrice,takeProfitPrice:strategy.takeProfitPrice,
        riskRewardRatio:strategy.riskRewardRatio,decisionRole:strategy.decisionRole,dataMetadata},
        sourceMetadata:dataMetadata.daily,currentPrice,atr14:chartAnalysis?.atr14});


      // Retain only server-calculated detail data for the private, no-fetch judgment.
      if(includeNewsSnapshot)holdingGuidanceAccess.rememberStrategy({symbol,snapshotId:newsResult.snapshot?.id,
        strategy:{...strategy,currentPrice,priceBasis:analysisPrice.priceBasis,dataMetadata}});
      // ==================================
      // RESULT
      // ==================================

      return res.json({
        success: true,

        source:
          'KIS_CURRENT_QUOTE + KIS_OPEN_API + NAVER_STOCK_NEWS',

        symbol,

        ...(includeNewsSnapshot ? {news,newsAssessment:rawNewsAssessment,
          newsSnapshotId:newsResult.snapshot?.id ?? null,newsReceivedAt:newsResult.snapshot?.receivedAt ?? null,
          newsStatus:newsResult.snapshot?.status ?? 'LOOKUP_FAILED'} : {}),

        dataPoints:
          rows.length,

        priceBasis:analysisPrice.priceBasis,
        dataMetadata,
        latestChartDate:
          chartAnalysis
            ?.latestDate ??
          null,

        currentPrice,
recentHigh20,

recentLow20,
        marketContext: {

          volumeAssessment,

          complete:
            Number.isFinite(currentVolume)&&Number.isFinite(averageVolume20)&&
            Number.isFinite(effectiveForeignerNet)&&Number.isFinite(effectiveInstitutionNet)&&
            typeof hasCautionSignal==='boolean'&&(!currentSupply||currentSupply.eligibleForSupplyScore===true),

          volume:
            currentVolume,

          averageVolume20,

          volumeRatio:
            Number.isFinite(
              currentVolume
            ) &&
            Number.isFinite(
              averageVolume20
            ) &&
            averageVolume20 > 0
              ? Number(
                  (
                    currentVolume /
                    averageVolume20
                  ).toFixed(2)
                )
              : null,

          foreignerNet,

          institutionNet,

          supplyDate:
            quote?.supplyDate ??
            null,

          newsAssessment:
            rawNewsAssessment,

          dataStatus: {

            kisOHLCV:
              rows.length > 0,

            quote:
              quoteResult?.ok ===
              true,

            news:
              newsResult?.ok ===
              true
          }
          ,...(currentSupply?{foreignerNet:currentSupply.foreignerNet,institutionNet:currentSupply.institutionNet,supplyDate:currentSupply.sourceTradeDate??null,
            supplyAssessment:currentSupply}: {})
        },

        chartAnalysis,
        analysisExtensions,

        strategy
      });

    } catch (error) {

      console.error(
        '[K-Stock AI] KIS TRADING STRATEGY TEST ERROR:',
        error
      );

      return res
        .status(500)
        .json({
          success: false,

          symbol,

          error:
            error.message
        });
    }
  };
app.get('/api/kis/trading-strategy-test',handleStockDetailAnalysis());
app.get('/api/stock/detail-analysis',handleStockDetailAnalysis(true));
// ========================================
// ROOT
// ========================================

app.use(privateSite.serveApp);

// ========================================
// 404
// ========================================

app.use(
  (req, res) => {
    res.status(404).json({
      error:
        'API endpoint를 찾을 수 없습니다.'
    });
  }
);

// ========================================
// START SERVER
// ========================================

app.listen(
  PORT,
  executionMode.host,
  () => {
    console.log(
      `[K-Stock AI] Backend running on port ${PORT}`
    );

    console.log(
      `[K-Stock AI] Gemini configured: ${Boolean(
        GEMINI_API_KEY
      )}`
    );

    console.log(
      `[K-Stock AI] Primary Gemini model: ${PRIMARY_GEMINI_MODEL}`
    );
  }
);
