export const INDUSTRY_CATEGORIES = Object.freeze([
  {
    code: 'korean',
    label: '한식',
    subcategories: [
      { code: 'korean-home-meal', label: '백반•가정식' },
      { code: 'korean-soup', label: '국밥•탕' },
      { code: 'korean-grill', label: '고기•구이' },
      { code: 'korean-jokbal-bossam', label: '족발•보쌈' },
    ],
  },
  {
    code: 'japanese',
    label: '일식',
    subcategories: [
      { code: 'japanese-sushi', label: '초밥' },
      { code: 'japanese-tonkatsu', label: '돈까스' },
      { code: 'japanese-ramen-udon', label: '라멘•우동' },
    ],
  },
  {
    code: 'chinese',
    label: '중식',
    subcategories: [
      { code: 'chinese-jajang-jjamppong', label: '짜장•짬뽕' },
      { code: 'chinese-malatang', label: '마라탕' },
    ],
  },
  { code: 'chicken', label: '치킨', subcategories: [] },
  { code: 'pizza', label: '피자', subcategories: [] },
  { code: 'burger', label: '햄버거', subcategories: [] },
]);

const categoryIndustries = INDUSTRY_CATEGORIES.flatMap(category =>
  category.subcategories.length
    ? category.subcategories.map(subcategory => ({
      code: subcategory.code,
      label: `${category.label} · ${subcategory.label}`,
    }))
    : [{ code: category.code, label: category.label }],
);

export const INDUSTRIES = Object.freeze([
  ...categoryIndustries,
  { code: 'cafe', label: '카페 · 디저트' },
  { code: 'korean', label: '한식 음식점' },
  { code: 'snack', label: '분식 · 간편식' },
]);

export const ANALYSIS_RADIUS_M = 500;
const SAVED_CANDIDATE_RADII = Object.freeze([300, 500, 1000]);
export const MAX_CANDIDATES = 3;
export const STORAGE_KEY = 'mildang-randomforest-annual-comparison-v1';

const INDUSTRY_FACTORS = Object.freeze({
  'korean-home-meal': 1.21,
  'korean-soup': 1.21,
  'korean-grill': 1.21,
  'korean-jokbal-bossam': 1.21,
  'japanese-sushi': 1.08,
  'japanese-tonkatsu': 1.08,
  'japanese-ramen-udon': 1.08,
  'chinese-jajang-jjamppong': 1.15,
  'chinese-malatang': 1.15,
  'snack-tteokbokki': 0.79,
  'snack-gimbap': 0.79,
  chicken: 0.86,
  pizza: 1.03,
  burger: 0.92,
  cafe: 1,
  korean: 1.21,
  snack: 0.79,
});
const METRICS = Object.freeze([
  { key: 'sales', label: '예상 연매출', unit: '원' },
  { key: 'foot_traffic', label: '행정동 평균 유동인구', unit: '명' },
  { key: 'competitor_count', label: '동종 점포 수', unit: '곳' },
]);

export class AnalysisError extends Error {
  constructor(message, code = 'UNKNOWN') {
    super(message);
    this.name = 'AnalysisError';
    this.code = code;
  }
}

function abortError() {
  return new DOMException('요청이 취소되었습니다.', 'AbortError');
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    function onAbort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function validateInput({ industry, latitude, longitude, radius }) {
  if (!INDUSTRY_FACTORS[industry]) throw new AnalysisError('지원하지 않는 업종입니다.', 'UNSUPPORTED_INDUSTRY');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new AnalysisError('유효한 지도 위치를 선택해 주세요.', 'INVALID_LOCATION');
  }
  if (radius !== undefined && radius !== ANALYSIS_RADIUS_M) {
    throw new AnalysisError('분석 반경은 500m로 고정되어 있습니다.', 'INVALID_RADIUS');
  }
}

function validateAnalysisResponse(response) {
  if (!response || response.status !== 'success' ||
      typeof response.sales !== 'number' || !Number.isFinite(response.sales) || response.sales < 0 ||
      response.radius !== ANALYSIS_RADIUS_M ||
      ['competitor_count', 'foot_traffic', 'accessibility_score'].some(key =>
        response[key] !== undefined && response[key] !== null &&
        (typeof response[key] !== 'number' || !Number.isFinite(response[key]) || response[key] < 0)) ||
      (response.annual_sales !== undefined &&
        (typeof response.annual_sales !== 'number' || !Number.isFinite(response.annual_sales) || response.annual_sales < 0)) ||
      (response.mock !== undefined && typeof response.mock !== 'boolean')) {
    throw new AnalysisError('응답 형식 오류가 발생했습니다. 다시 시도해 주세요.', 'INVALID_RESPONSE');
  }
  return response;
}

export async function analyzeLocation(input, { signal, scenario = 'success', apiUrl } = {}) {
  validateInput(input);
  if (scenario === 'slow') await delay(2400, signal);

  const scenarioErrors = {
    data_unavailable: ['데이터가 없습니다. 다른 위치를 선택해 주세요.', 'DATA_UNAVAILABLE'],
    model_unavailable: ['예측 모델 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.', 'MODEL_UNAVAILABLE'],
    server_error: ['서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.', 'SERVER_ERROR'],
  };
  if (scenarioErrors[scenario]) {
    const [message, code] = scenarioErrors[scenario];
    throw new AnalysisError(message, code);
  }
  if (scenario === 'invalid_response') {
    return validateAnalysisResponse({ status: 'success', sales: 'invalid', radius: ANALYSIS_RADIUS_M });
  }

  const { latitude, longitude, industry } = input;
  if (apiUrl) {
    const query = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      industry,
    });
    let response;
    let result;
    try {
      response = await fetch(`${apiUrl}?${query}`, { signal });
      result = await response.json();
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw abortError();
      if (error instanceof SyntaxError) {
        throw new AnalysisError('예측 서버가 올바른 응답을 보내지 않았습니다.', 'INVALID_RESPONSE');
      }
      throw new AnalysisError('랜덤 포레스트 서버에 연결할 수 없습니다. 서버를 실행한 뒤 다시 시도해 주세요.', 'SERVER_UNAVAILABLE');
    }
    if (!response.ok) {
      throw new AnalysisError(result?.error || '분석 요청에 실패했습니다. 조건을 확인해 주세요.', 'ANALYSIS_FAILED');
    }
    if (result?.mock !== false || result.radius !== ANALYSIS_RADIUS_M || !Number.isInteger(result.reference_year) ||
        !Number.isFinite(result.reference_distance_m) || !Number.isFinite(result.annual_sales) ||
        typeof result.reference_market_id !== 'string' ||
        !Number.isFinite(result.reference_latitude) || result.reference_latitude < -90 || result.reference_latitude > 90 ||
        !Number.isFinite(result.reference_longitude) || result.reference_longitude < -180 || result.reference_longitude > 180 ||
        (result.age_profile !== null && (!result.age_profile ||
          typeof result.age_profile.district_name !== 'string' ||
          !/^\d{6}$/.test(result.age_profile.month) ||
          !['10대', '20대', '30대', '40대', '50대', '60대 이상'].includes(result.age_profile.dominant_age_group) ||
          !Number.isFinite(result.age_profile.hourly_average) || result.age_profile.hourly_average < 0 ||
          !Number.isFinite(result.age_profile.share_percent) ||
          result.age_profile.share_percent < 0 || result.age_profile.share_percent > 100)) ||
        !Array.isArray(result.nearby_markets) ||
        !result.nearby_markets.some(market => market.market_id === result.reference_market_id) ||
        !result.nearby_markets.every(market => typeof market.market_id === 'string' &&
          Number.isFinite(market.latitude) && market.latitude >= -90 && market.latitude <= 90 &&
          Number.isFinite(market.longitude) && market.longitude >= -180 && market.longitude <= 180 &&
          Number.isFinite(market.distance_m) && market.distance_m >= 0 &&
          Number.isInteger(market.competitor_count) && market.competitor_count >= 0)) {
      throw new AnalysisError('예측 응답 형식이 올바르지 않습니다. 다시 시도해 주세요.', 'INVALID_RESPONSE');
    }
    const benchmark = result.peer_benchmark;
    const evaluation = result.model_evaluation;
    const validPercentile = value => value === null ||
      (Number.isInteger(value) && value >= 0 && value <= 100);
    if (!benchmark || benchmark.year !== result.reference_year ||
        !Number.isInteger(benchmark.sample_count) || benchmark.sample_count < 0 ||
        !['annual_sales_percentile', 'competitor_count_percentile', 'foot_traffic_percentile']
          .every(key => validPercentile(benchmark[key])) ||
        !evaluation || evaluation.split !== 'group_80_20' ||
        !Number.isInteger(evaluation.test_rows) || evaluation.test_rows < 1 ||
        !Number.isFinite(evaluation.r2) || !Number.isFinite(evaluation.mae_annual) || evaluation.mae_annual < 0) {
      throw new AnalysisError('예측 근거 자료의 형식이 올바르지 않습니다. 다시 시도해 주세요.', 'INVALID_RESPONSE');
    }
    return validateAnalysisResponse(result);
  }

  const seed = Math.abs(Math.round(latitude * 100000) * 31 + Math.round(longitude * 100000) * 19 + ANALYSIS_RADIUS_M);
  return validateAnalysisResponse({
    status: 'success',
    sales: Math.round(((2100 + (seed % 550) * 2) * INDUSTRY_FACTORS[industry]) / 10) * 100000,
    competitor_count: seed % 13 === 0 ? null : 8 + (seed % 24),
    foot_traffic: seed % 7 === 0 ? null : 3200 + (seed % 14) * 530,
    accessibility_score: seed % 11 === 0 ? null : 58 + (seed % 36),
    radius: ANALYSIS_RADIUS_M,
    mock: true,
  });
}

function percentileBand(percentile) {
  if (!Number.isFinite(percentile)) return '비교 자료 부족';
  if (percentile >= 75) return '상위 25% 범위';
  if (percentile <= 25) return '하위 25% 범위';
  return '중간 범위';
}

function formatPercentile(label, percentile) {
  return Number.isFinite(percentile)
    ? `${label}: 약 ${percentile}백분위(${percentileBand(percentile)})`
    : `${label}: 비교 표본이 부족해 표시하지 않습니다.`;
}

const MENU_TEST_IDEAS = {
  '10대·20대': {
    direction: '1인·옵션형: 단품 가격과 토핑·맵기 선택을 시험합니다.',
    menu: {
      'korean-home-meal': '제육덮밥 1인분, 맵기·토핑 선택', 'korean-soup': '국밥 1인 세트, 토핑 선택',
      'korean-grill': '1인 구이 또는 고기덮밥', 'korean-jokbal-bossam': '보쌈 1인 도시락',
      'japanese-sushi': '초밥 6피스·롤 1인 세트', 'japanese-tonkatsu': '돈까스 덮밥·카레 선택',
      'japanese-ramen-udon': '맵기·토핑 선택 라멘',
      'chinese-jajang-jjamppong': '짜장·짬뽕 단품과 맵기 선택', 'chinese-malatang': '재료·맵기 직접 선택 마라탕',
    },
  },
  '30대·40대': {
    direction: '정식·공유형: 식사와 사이드를 묶은 2인·가족 구성을 시험합니다.',
    menu: {
      'korean-home-meal': '찌개를 곁들인 2인 제육 정식', 'korean-soup': '국밥·수육 2인 세트',
      'korean-grill': '2인 모둠구이·찌개 세트', 'korean-jokbal-bossam': '족발·보쌈 반반과 막국수 세트',
      'japanese-sushi': '초밥 10피스·우동 정식', 'japanese-tonkatsu': '돈까스 정식·미니 우동 세트',
      'japanese-ramen-udon': '라멘·교자·미니덮밥 세트',
      'chinese-jajang-jjamppong': '짜장·짬뽕과 탕수육 소 세트', 'chinese-malatang': '마라탕·꿔바로우 공유 세트',
    },
  },
  '50대 이상': {
    direction: '기본·선택형: 대표 메뉴를 중심으로 간·맵기·양 선택을 시험합니다.',
    menu: {
      'korean-home-meal': '생선·불고기 백반, 반찬 선택', 'korean-soup': '맑은 곰탕·국밥, 양념 별도',
      'korean-grill': '소금구이·불고기, 양념 별도', 'korean-jokbal-bossam': '보쌈 정식, 양과 반찬 선택',
      'japanese-sushi': '흰살생선 초밥·따뜻한 우동', 'japanese-tonkatsu': '등심 돈까스, 소스 별도',
      'japanese-ramen-udon': '우동·담백한 라멘, 맵기 선택',
      'chinese-jajang-jjamppong': '기본 짜장·짬뽕, 맵기 선택', 'chinese-malatang': '맵기를 낮춘 마라탕, 재료 선택',
    },
  },
};

function ageBandFor(ageGroup) {
  return ['10대', '20대'].includes(ageGroup) ? '10대·20대'
    : ['30대', '40대'].includes(ageGroup) ? '30대·40대' : '50대 이상';
}

function menuIdeaFor(industry, band) {
  const ideas = MENU_TEST_IDEAS[band];
  return `메뉴 테스트 아이디어: ${ideas.direction}\n메뉴 예시: ${ideas.menu[industry] || '대표 메뉴의 1인분·세트 구성을 비교해 보세요.'}.`;
}

export async function generateReport({ location, industry }, {
  signal, scenario = 'success', analysis,
} = {}) {
  if (!location || !INDUSTRY_FACTORS[industry]) {
    throw new AnalysisError('분석 조건을 확인한 뒤 다시 시도해 주세요.', 'INVALID_REQUEST');
  }
  await delay(scenario === 'report_error' ? 500 : 450, signal);
  if (scenario === 'report_error') {
    throw new AnalysisError('리포트 생성 오류입니다. 기본 분석 결과는 유지됩니다.', 'REPORT_FAILED');
  }

  if (analysis && !analysis.mock) {
    const benchmark = analysis.peer_benchmark;
    if (!benchmark) {
      throw new AnalysisError('리포트에 필요한 비교 근거가 없습니다. 다시 분석해 주세요.', 'MISSING_REPORT_DATA');
    }
    const industryName = INDUSTRIES.find(item => item.code === industry)?.label || industry;
    const summary = `${location.name}의 ${industryName} 예상 연매출 참고값은 ${displayMoney(analysis.annual_sales)}입니다.`;
    const nearbyCompetitorCount = analysis.competitor_count_source === 'kakao_places' &&
      Number.isFinite(analysis.competitor_count)
      ? `카카오맵 키워드 검색 결과: 반경 ${ANALYSIS_RADIUS_M}m 내 ${analysis.competitor_count.toLocaleString('ko-KR')}곳 (실제 전체 점포 수와 차이가 날 수 있습니다).`
      : '카카오맵 키워드 검색 결과를 확인할 수 없습니다.';
    const comparison = [
      `${benchmark.year}년 ${industryName} 관측 상권 ${benchmark.sample_count}곳 기준. 매출 예측값을 관측된 점포당 연매출 참고값 분포와 비교했습니다.`,
      formatPercentile('연매출 예측값', benchmark.annual_sales_percentile),
      nearbyCompetitorCount,
      formatPercentile(`관측 상권의 ${ANALYSIS_RADIUS_M}m 동종 점포 수`, benchmark.competitor_count_percentile),
      formatPercentile('행정동 평균 유동인구', benchmark.foot_traffic_percentile),
    ].join('\n');
    const ageProfile = analysis.age_profile;
    const ageGroupSection = ageProfile
      ? (() => {
        const topBand = ageBandFor(ageProfile.dominant_age_group);
        return `${ageProfile.month.slice(0, 4)}년 ${Number(ageProfile.month.slice(4)).toString()}월 ${ageProfile.district_name}의 시간당 평균 유동인구 중 ${ageProfile.dominant_age_group}가 가장 많습니다 (${Math.round(ageProfile.hourly_average).toLocaleString('ko-KR')}명, 연령대 합계의 ${ageProfile.share_percent.toLocaleString('ko-KR')}%).\n${menuIdeaFor(industry, topBand)}\n이 연령대 유동인구 자료는 구매·메뉴 선호를 직접 측정한 결과가 아니므로, 메뉴 제안은 현장에서 반응을 확인할 가설입니다.`;
      })()
      : '예측 기준 행정동의 연령대별 유동인구 자료를 찾지 못했습니다. 메뉴 추천은 제공하지 않습니다.';
    const recommendations = [];
    if (Number.isFinite(benchmark.competitor_count_percentile)) {
      if (benchmark.competitor_count_percentile >= 75) {
        recommendations.push('동종 점포 수가 비교 상권보다 많은 편입니다. 메뉴·가격·운영시간 차별화와 주변 점포의 실제 영업 여부를 확인하세요.');
      } else if (benchmark.competitor_count_percentile <= 25) {
        recommendations.push('동종 점포 수가 비교 상권보다 적은 편입니다. 경쟁이 적다는 이유만으로 수요가 충분하다고 보지 말고 유동과 고객층을 현장에서 확인하세요.');
      } else {
        recommendations.push('동종 점포 수는 비교 상권의 중간 범위입니다. 주변 점포의 메뉴와 가격대를 직접 살펴보세요.');
      }
    }
    if (Number.isFinite(benchmark.foot_traffic_percentile)) {
      if (benchmark.foot_traffic_percentile >= 75) {
        recommendations.push('행정동 평균 유동인구가 비교 상권보다 높은 편입니다. 선택한 지점의 점심·저녁 및 평일·주말 유동을 따로 확인하세요.');
      } else if (benchmark.foot_traffic_percentile <= 25) {
        recommendations.push('행정동 평균 유동인구가 비교 상권보다 낮은 편입니다. 시간대별 방문 수요와 목적 방문 가능성을 현장에서 확인하세요.');
      } else {
        recommendations.push('행정동 평균 유동인구는 비교 상권의 중간 범위입니다. 실제 점포 앞 유동과 시간대 차이를 확인하세요.');
      }
    }
    recommendations.push('임대료·인건비·원가 자료는 포함되지 않았습니다. 해당 지점의 비용을 직접 확인하고 손익분기점을 따로 계산하세요.');
    return {
      mock: false,
      sections: [
        { title: '매출 참고 추정', text: summary },
        { title: '동종 상권 비교', text: comparison },
        { title: '연령대 유동인구·메뉴 아이디어', text: ageGroupSection },
        { title: '현장 확인 제안', text: recommendations.join('\n') },
      ],
    };
  }

  return {
    mock: true,
    strengths: `${location.name} 인근 ${INDUSTRIES.find(item => item.code === industry).label} 입지를 검토하기 위한 참고 자료입니다.`,
    risks: `매출은 인근 관측 상권 대표점을 이용한 모델 참고값입니다. 실제 점포 현황과 임대료를 별도로 확인해야 합니다.`,
    strategy: '시간대별 수요와 주변 점포를 직접 조사하고, 임대료·인건비를 포함한 손익분기점을 계산해 보세요.',
  };
}

export function formatWonToManwon(value) {
  if (value === null || value === undefined) return '—';
  return Math.round(value / 10000).toLocaleString('ko-KR');
}

export function formatAnnualSales(value) {
  if (value === null || value === undefined) return '—';
  const manwon = Math.round(value / 10000);
  if (manwon < 10000) return manwon.toLocaleString('ko-KR');
  const eok = Math.floor(manwon / 10000);
  const remainingManwon = String(manwon % 10000).padStart(4, '0');
  return `${eok.toLocaleString('ko-KR')}억 ${remainingManwon}`;
}

export function displayMoney(value) {
  if (value === null || value === undefined) return '—';
  const manwon = Math.round(value / 10000);
  return manwon >= 10000 ? `${(manwon / 10000).toFixed(1)}억 원` : `${manwon.toLocaleString('ko-KR')}만 원`;
}

export function metricText(value) {
  return value === null || value === undefined ? '자료 없음' : Number(value).toLocaleString('ko-KR');
}

function sameScenario(left, right) {
  return left.industry === right.industry &&
    left.radius === right.radius &&
    left.mock === right.mock;
}

export function sameCandidatePlace(left, right) {
  return sameScenario(left, right) &&
    Math.abs(left.latitude - right.latitude) < 0.00015 &&
    Math.abs(left.longitude - right.longitude) < 0.00015;
}

function isCandidate(value) {
  return value && typeof value.id === 'string' && typeof value.label === 'string' &&
    INDUSTRY_FACTORS[value.industry] && SAVED_CANDIDATE_RADII.includes(value.radius) &&
    typeof value.mock === 'boolean' &&
    Number.isFinite(value.latitude) && Number.isFinite(value.longitude) &&
    Number.isFinite(value.sales) && value.sales >= 0 &&
    [value.foot_traffic, value.accessibility_score].every(metric =>
      metric === null || (typeof metric === 'number' && Number.isFinite(metric) && metric >= 0)) &&
    (value.competitor_count === undefined || value.competitor_count === null ||
      (typeof value.competitor_count === 'number' && Number.isFinite(value.competitor_count) && value.competitor_count >= 0)) &&
    (value.competitor_count_source === undefined ||
      ['kakao_places', 'unavailable', 'legacy'].includes(value.competitor_count_source)) &&
    typeof value.saved_at === 'string';
}

export function readCandidates(storage) {
  if (!storage) throw new Error('브라우저 저장 공간을 사용할 수 없습니다.');
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('저장된 비교 목록을 읽을 수 없습니다. 목록을 초기화하고 다시 시도해 주세요.');
  }
  if (!Array.isArray(parsed) || !parsed.every(isCandidate)) {
    throw new Error('저장된 비교 목록의 형식이 올바르지 않습니다.');
  }
  return parsed.map(candidate => candidate.competitor_count_source === undefined
    ? { ...candidate, competitor_count: null, competitor_count_source: 'legacy' }
    : candidate);
}

export function writeCandidates(storage, candidates) {
  if (!storage) throw new Error('브라우저 저장 공간을 사용할 수 없습니다.');
  storage.setItem(STORAGE_KEY, JSON.stringify(candidates));
}

export function filterCandidates(candidates, filters) {
  return candidates.filter(item => sameScenario(item, filters));
}

export function addCandidate(candidates, candidate) {
  if (!isCandidate(candidate)) throw new Error('저장할 분석 결과의 형식이 올바르지 않습니다.');
  if (candidates.length >= MAX_CANDIDATES) {
    throw new Error('비교 목록에는 후보지를 최대 3개까지 담을 수 있습니다.');
  }
  if (candidates.some(item => sameCandidatePlace(item, candidate))) {
    throw new Error('같은 조건과 가까운 위치의 후보지가 이미 저장되어 있습니다.');
  }
  return [...candidates, candidate];
}

export function createCandidate(result, context) {
  return {
    id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
    label: context.location.name,
    industry: context.industry,
    radius: ANALYSIS_RADIUS_M,
    latitude: context.location.lat,
    longitude: context.location.lng,
    sales: result.annual_sales ?? result.sales,
    foot_traffic: result.foot_traffic,
    competitor_count: result.competitor_count,
    competitor_count_source: result.competitor_count_source || 'unavailable',
    accessibility_score: result.accessibility_score,
    mock: result.mock,
    saved_at: new Date().toISOString(),
  };
}

export const COMPARISON_METRICS = METRICS;
