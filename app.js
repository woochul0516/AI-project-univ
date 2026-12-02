import {
  INDUSTRIES, INDUSTRY_CATEGORIES, RADII, MAX_CANDIDATES, COMPARISON_METRICS,
  addCandidate, analyzeLocation, createCandidate, displayMoney,
  formatAnnualSales, generateReport, metricText, readCandidates,
  sameCandidatePlace, writeCandidates,
} from './analysis-model.mjs?v=admin-dong-foot-traffic-1';
import { collectNearbyPlaces } from './nearby-store-model.mjs?v=live-competitor-count-1';
import { askConsultant } from './chatbot-model.mjs?v=gemini-consultation-1';
import {
  filterCandidatesWithinBoundary,
  findFeatureAtPoint,
  getBoundarySearchCenter,
} from './geo-boundary.mjs?v=anyang-search-filter-2';

const OUTSIDE_ANYANG_MESSAGE = '안양시 내의 위치를 선택해주세요';
const MODEL_SUPPORTED_INDUSTRIES = new Set([
  'korean-home-meal', 'korean-soup', 'korean-grill', 'korean-jokbal-bossam',
  'japanese-sushi', 'japanese-tonkatsu', 'japanese-ramen-udon',
  'chinese-jajang-jjamppong', 'chinese-malatang',
]);
const mapElement = document.getElementById('map');
const mapLoading = document.getElementById('map-loading');
const notice = document.getElementById('notice');
const noticeText = document.getElementById('notice-text');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('address-input');
const searchButton = document.getElementById('search-button');
const searchResults = document.getElementById('search-results');
const addressElement = document.getElementById('selection-address');
const dongElement = document.getElementById('dong-name');
const commercialAreaElement = document.getElementById('commercial-area');
const latitudeElement = document.getElementById('latitude');
const longitudeElement = document.getElementById('longitude');
const selectedCheck = document.getElementById('selected-check');
const industrySelect = document.getElementById('industry');
const subcategoryGroup = document.getElementById('subcategory-group');
const subcategorySelect = document.getElementById('subcategory');
const analyzeButton = document.getElementById('analyze-button');
const analysisResult = document.getElementById('analysis-result');
const analysisLoading = document.getElementById('analysis-loading');
const analysisError = document.getElementById('analysis-error');
const analysisContent = document.getElementById('analysis-content');
const candidateList = document.getElementById('candidate-list');
const candidateCount = document.getElementById('candidate-count');
const compareButton = document.getElementById('compare-button');
const clearCandidatesButton = document.getElementById('clear-candidates');
const comparisonDialog = document.getElementById('comparison-dialog');
const reportDialog = document.getElementById('report-dialog');
const consultationButton = document.getElementById('open-consultation');
const consultationButtonLabel = document.getElementById('consultation-button-label');
const consultationPanel = document.getElementById('consultation-panel');
const consultationMessagesElement = document.getElementById('consultation-messages');
const consultationLoading = document.getElementById('consultation-loading');
const consultationError = document.getElementById('consultation-error');
const consultationForm = document.getElementById('consultation-form');
const consultationInput = document.getElementById('consultation-input');
const consultationSendButton = document.getElementById('consultation-send');
const guideDialog = document.getElementById('guide-dialog');
const toastElement = document.getElementById('toast');
const themeToggle = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('theme-icon');
const themeLabel = document.getElementById('theme-label');
const brand = document.querySelector('.brand');
const brandSlogan = brand?.querySelector('.brand-slogan');
const THEME_STORAGE_KEY = 'mildang-theme';
const FIRST_VISIT_GUIDE_KEY = 'mildang-first-visit-guide';
const systemColorScheme = window.matchMedia('(prefers-color-scheme: dark)');

const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();
let candidates = [];
let storageNotice = '';
let themeHasUserOverride = false;
try {
  candidates = readCandidates(storage);
} catch (error) {
  storageNotice = error.message;
}
try {
  const savedTheme = storage?.getItem(THEME_STORAGE_KEY);
  themeHasUserOverride = savedTheme === 'dark' || savedTheme === 'light';
} catch (error) {
  console.error('Unable to read saved theme preference:', error);
}

let map;
let comparisonMap;
let comparisonMapOverlays = [];
let candidateMapOverlays = [];
let marker;
let nearbyStoreOverlays = [];
let radiusCircle;
let geocoder;
let placeService;
let addressRequestId = 0;
let searchRequestId = 0;
let searchCandidates = [];
let boundaryFeatures = [];
let boundarySearchCenter;
let commercialFeatures = [];
let boundariesReady = false;
let radius = 500;
let currentSelection = null;
let currentAnalysis = null;
let currentAnalysisContext = null;
let liveCompetitorCountPending = false;
let analysisController = null;
let reportController = null;
let consultationController = null;
let analysisRequestId = 0;
let reportRequestId = 0;
let consultationRequestId = 0;
let toastTimer;
let currentReport = null;
let consultationMessages = [];
const MAX_CONSULTATION_MESSAGES = 12;

function setNotice(message, type = '') {
  notice.className = `notice${type ? ` ${type}` : ''}`;
  noticeText.textContent = message;
}

function applyTheme(theme) {
  const isDark = theme === 'dark';
  const nextTheme = isDark ? 'dark' : 'light';
  const targetThemeLabel = isDark ? '라이트 모드' : '다크 모드';
  document.documentElement.dataset.theme = nextTheme;
  document.querySelector('meta[name="theme-color"]').content =
    isDark ? '#0c1422' : '#f7f9fc';
  themeIcon.textContent = isDark ? '☀' : '☾';
  themeLabel.textContent = targetThemeLabel;
  themeToggle.setAttribute('aria-label', `${targetThemeLabel}로 전환`);
  themeToggle.title = `${targetThemeLabel}로 전환`;
  updateRadiusCircleStyle();
}

function updateRadiusCircleStyle() {
  if (!radiusCircle) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  const color = dark ? '#ff6b9a' : '#d81b60';
  radiusCircle.setOptions({
    strokeColor: color,
    strokeWeight: 3,
    strokeOpacity: 1,
    fillColor: color,
    fillOpacity: dark ? 0.1 : 0.07,
  });
}

function saveThemePreference(theme) {
  themeHasUserOverride = true;
  applyTheme(theme);
  try {
    if (!storage) throw new Error('localStorage is unavailable.');
    storage.setItem(THEME_STORAGE_KEY, theme);
  } catch (error) {
    console.error('Unable to save theme preference:', error);
    setNotice('테마는 변경했지만 설정을 저장하지 못했습니다.', 'error');
  }
}

function openGuideForFirstVisit() {
  if (storage) {
    try {
      const isFirstVisit = storage.length === 0;
      if (!storage.getItem(FIRST_VISIT_GUIDE_KEY)) {
        storage.setItem(FIRST_VISIT_GUIDE_KEY, 'shown');
      }
      if (isFirstVisit && !guideDialog.open) guideDialog.showModal();
      return;
    } catch (error) {
      console.warn('Unable to check first-visit guide state:', error);
    }
  }

  try {
    if (window.sessionStorage.getItem(FIRST_VISIT_GUIDE_KEY)) return;
    if (!guideDialog.open) guideDialog.showModal();
    window.sessionStorage.setItem(FIRST_VISIT_GUIDE_KEY, 'shown');
  } catch (error) {
    console.warn('Unable to show first-visit guide:', error);
  }
}

function showToast(message, type = 'success') {
  window.clearTimeout(toastTimer);
  toastElement.textContent = message;
  toastElement.className = `toast toast-${type}`;
  toastElement.hidden = false;
  toastTimer = window.setTimeout(() => { toastElement.hidden = true; }, 4200);
}

function setAnalyzeAvailability() {
  analyzeButton.disabled = !currentSelection || !boundariesReady || Boolean(analysisController);
}

function clearMapMarkers() {
  nearbyStoreOverlays.forEach(overlay => overlay.setMap(null));
  nearbyStoreOverlays = [];
}

function createPlacePin(position, color, label, zIndex, storeKey, onSelect) {
  const measureCanvas = document.createElement('canvas');
  const measureContext = measureCanvas.getContext('2d');
  if (measureContext) measureContext.font = '700 11px sans-serif';
  const labelWidth = Math.ceil((measureContext?.measureText(label).width ?? 150) + 18);
  const overlayWidth = 28 + 5 + labelWidth;
  const content = document.createElement('button');
  content.type = 'button';
  content.className = 'nearby-market-pin-wrap';
  content.style.width = `${overlayWidth}px`;
  content.setAttribute('aria-label', `${label} 주변 점포 목록에서 선택`);
  content.setAttribute('aria-pressed', 'false');
  content.title = `${label} 선택`;
  content.addEventListener('click', () => onSelect(storeKey, true));
  const pin = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  pin.setAttribute('class', 'nearby-market-pin');
  pin.setAttribute('viewBox', '0 0 28 38');
  pin.setAttribute('aria-hidden', 'true');
  const head = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  head.setAttribute('d', 'M14 1C6.82 1 1 6.82 1 14c0 9.2 13 23 13 23s13-13.8 13-23C27 6.82 21.18 1 14 1Z');
  head.setAttribute('fill', color);
  head.setAttribute('stroke', '#fff');
  head.setAttribute('stroke-width', '2');
  const center = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  center.setAttribute('cx', '14');
  center.setAttribute('cy', '14');
  center.setAttribute('r', '4.5');
  center.setAttribute('fill', '#fff');
  pin.append(head, center);
  content.append(pin);
  const name = createElement('span', 'nearby-market-pin-name', label);
  name.style.width = `${labelWidth}px`;
  content.append(name);
  const overlay = new kakao.maps.CustomOverlay({
    map,
    position,
    content,
    xAnchor: 14 / overlayWidth,
    yAnchor: 1,
    clickable: true,
    zIndex,
  });
  overlay.nearbyStoreButton = content;
  return overlay;
}

const STORE_SEARCH_TERMS = {
  'korean-home-meal': ['백반', '가정식'], 'korean-soup': ['국밥', '곰탕'],
  'korean-grill': ['고기구이', '삼겹살'], 'korean-jokbal-bossam': ['족발', '보쌈'],
  'japanese-sushi': ['초밥', '스시'], 'japanese-tonkatsu': ['돈까스', '돈가스'],
  'japanese-ramen-udon': ['라멘', '우동'], 'chinese-jajang-jjamppong': ['중국집', '짜장면', '짬뽕'],
  'chinese-malatang': ['마라탕'],
};

function loadNearbyStores(context) {
  const list = document.getElementById('nearby-store-list');
  const storeCards = new Map();
  const storeSelectButtons = new Map();
  const markerButtons = new Map();
  const storeOverlays = new Map();
  let selectedStoreKey = null;
  const selectStore = (key, scrollToCard = false) => {
    selectedStoreKey = key;
    storeCards.forEach((card, cardKey) => {
      const selected = cardKey === key;
      card.classList.toggle('is-selected', selected);
      storeSelectButtons.get(cardKey)?.setAttribute('aria-pressed', String(selected));
      if (selected && scrollToCard) {
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    });
    markerButtons.forEach((button, markerKey) => {
      const selected = markerKey === key;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    storeOverlays.forEach((overlay, overlayKey) => {
      overlay.setZIndex(overlayKey === key ? 1000 : 10);
    });
  };
  document.getElementById('nearby-store-radius').textContent =
    `카카오맵 점포 검색 · 선택 반경 ${context.radius}m 이내`;
  nearbyStoreOverlays.forEach(overlay => overlay.setMap(null));
  nearbyStoreOverlays = [];
  list.replaceChildren(createElement('p', 'nearby-store-status', '카카오맵에서 주변 점포를 찾고 있습니다.'));
  const queries = STORE_SEARCH_TERMS[context.industry];
  if (!placeService || !queries) {
    list.replaceChildren(createElement('p', 'nearby-store-status', '이 업종의 카카오맵 점포 검색을 지원하지 않습니다.'));
    setLiveCompetitorCount(context, null);
    return;
  }
  const position = new kakao.maps.LatLng(context.location.lat, context.location.lng);
  const searchResults = [];
  let pending = queries.length;
  let searchFailed = false;
  const renderMatches = () => {
    if (currentAnalysisContext !== context) return;
    const nearbyPlaces = collectNearbyPlaces(searchResults, context.location, context.radius);
    setLiveCompetitorCount(context, searchFailed ? null : nearbyPlaces.length);
    list.replaceChildren();
    const nearestStores = nearbyPlaces.slice(0, 5);
    if (searchFailed) {
      list.append(createElement('p', 'nearby-store-status',
        '일부 카카오맵 검색에 실패해 동종 점포 수를 계산하지 못했습니다.'));
    }
    nearestStores.forEach(({ place, distance }, index) => {
        const key = place.id || place.place_url || `${place.place_name}:${place.x}:${place.y}`;
        const item = createElement('article', 'nearby-store-item');
        storeCards.set(key, item);
        const selectButton = createElement('button', 'nearby-store-select');
        selectButton.type = 'button';
        selectButton.setAttribute('aria-pressed', 'false');
        selectButton.setAttribute('aria-label', `${place.place_name} 지도 마커 선택`);
        storeSelectButtons.set(key, selectButton);
        const details = createElement('div', 'nearby-store-details');
        details.append(createElement('strong', 'nearby-store-name', `${index + 1}. ${place.place_name}`));
        details.append(createElement('small', '', `${Math.round(distance).toLocaleString()}m · ${place.road_address_name || place.address_name || '주소 정보 없음'}`));
        const mapUrl = place.place_url || `https://map.kakao.com/link/search/${encodeURIComponent(place.place_name)}`;
        const link = createElement('a', 'nearby-store-link', '카카오맵');
        link.href = mapUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', `${place.place_name} 카카오맵에서 보기`);
        selectButton.append(details);
        selectButton.addEventListener('click', () => selectStore(key));
        link.addEventListener('click', () => selectStore(key));
        item.append(selectButton, link);
        list.append(item);
      });
    if (map && nearestStores.length) {
      nearbyStoreOverlays = nearestStores.map(({ place }, index) => createPlacePin(
        new kakao.maps.LatLng(Number(place.y), Number(place.x)),
        '#3478f6',
        place.place_name,
        10,
        place.id || place.place_url || `${place.place_name}:${place.x}:${place.y}`,
        selectStore,
      ));
      nearestStores.forEach(({ place }, index) => {
        const key = place.id || place.place_url || `${place.place_name}:${place.x}:${place.y}`;
        const button = nearbyStoreOverlays[index].nearbyStoreButton;
        markerButtons.set(key, button);
        storeOverlays.set(key, nearbyStoreOverlays[index]);
      });
      if (selectedStoreKey) selectStore(selectedStoreKey);
      const bounds = new kakao.maps.LatLngBounds();
      const lat = context.location.lat;
      const lng = context.location.lng;
      const latOffset = context.radius / 111320;
      const lngOffset = context.radius / (111320 * Math.cos(lat * Math.PI / 180));
      bounds.extend(new kakao.maps.LatLng(lat - latOffset, lng - lngOffset));
      bounds.extend(new kakao.maps.LatLng(lat + latOffset, lng + lngOffset));
      nearestStores.forEach(({ place }) => bounds.extend(new kakao.maps.LatLng(Number(place.y), Number(place.x))));
      map.setBounds(bounds, 44);
    }
    if (!list.children.length) {
      list.append(createElement('p', 'nearby-store-status', searchFailed
        ? '카카오맵 점포 검색에 실패했습니다. 지도 키와 검색 API 설정을 확인해 주세요.'
        : `${context.radius}m 안에서 카카오맵 점포 정보를 찾지 못했습니다.`));
    }
  };
  const finishQuery = () => {
    pending -= 1;
    if (pending === 0) renderMatches();
  };
  queries.forEach(query => {
    const handlePage = (places, status, pagination) => {
      if (currentAnalysisContext !== context) return;
      if (status === kakao.maps.services.Status.OK && places) {
        searchResults.push(...places);
        if (pagination?.hasNextPage) {
          pagination.nextPage();
          return;
        }
      } else if (status !== kakao.maps.services.Status.ZERO_RESULT) {
        searchFailed = true;
      }
      finishQuery();
    };
    placeService.keywordSearch(query, handlePage, {
      location: position, radius: context.radius, sort: 'distance', size: 15,
    });
  });
}

function setLiveCompetitorCount(context, count) {
  if (currentAnalysisContext !== context || !currentAnalysis) return;
  liveCompetitorCountPending = false;
  currentAnalysis = {
    ...currentAnalysis,
    competitor_count: count,
    competitor_count_source: count === null ? 'unavailable' : 'kakao_places',
  };
  document.getElementById('competitor-count').textContent = metricText(count);
  document.getElementById('generate-report').disabled = false;
  document.getElementById('open-report').disabled = false;
  updateSaveButton();
}

function resetAnalysis() {
  analysisRequestId += 1;
  reportRequestId += 1;
  analysisController?.abort();
  reportController?.abort();
  resetConsultation();
  analysisController = null;
  reportController = null;
  currentAnalysis = null;
  currentAnalysisContext = null;
  liveCompetitorCountPending = false;
  currentReport = null;
  clearMapMarkers();
  analysisResult.hidden = false;
  analysisLoading.hidden = true;
  analysisError.hidden = true;
  analysisContent.hidden = true;
  reportDialog.querySelector('#report-content').hidden = true;
  reportDialog.querySelector('#report-error').hidden = true;
  reportDialog.querySelector('#report-loading').hidden = true;
  document.getElementById('generate-report').disabled = true;
  document.getElementById('open-report').disabled = true;
  if (reportDialog.open) reportDialog.close();
  analysisResult.hidden = true;
  setAnalyzeAvailability();
  renderCandidates();
}

function formatCoordinate(value) {
  return Number(value).toFixed(6);
}

function updateSelection(position, address, dongName = '—') {
  const lat = position.getLat();
  const lng = position.getLng();
  marker.setPosition(position);
  marker.setMap(map);
  map.panTo(position);
  latitudeElement.textContent = formatCoordinate(lat);
  longitudeElement.textContent = formatCoordinate(lng);
  addressElement.textContent = address || '주소 정보를 찾을 수 없습니다.';
  addressElement.classList.toggle('empty', !address);
  dongElement.textContent = dongName;
  selectedCheck.hidden = false;
  currentSelection = {
    lat,
    lng,
    name: address || '지도에서 선택한 위치',
    dongName,
  };
  const area = updateCommercialArea(position);
  currentSelection.commercialArea = area.name;
  radiusCircle?.setMap(map);
  radiusCircle?.setPosition(position);
  radiusCircle?.setRadius(radius);
  setAnalyzeAvailability();
}

function clearSearchResults() {
  searchCandidates = [];
  searchResults.replaceChildren();
  searchResults.hidden = true;
  searchResults.setAttribute('aria-busy', 'false');
}

function cancelLocationSearch() {
  searchRequestId += 1;
  searchButton.disabled = false;
  clearSearchResults();
}

function findDongAt(position) {
  return findFeatureAtPoint(boundaryFeatures, position.getLat(), position.getLng());
}

function findCommercialAreasAt(position) {
  return commercialFeatures.filter(feature =>
    findFeatureAtPoint([feature], position.getLat(), position.getLng()));
}

function updateCommercialArea(position) {
  const areas = findCommercialAreasAt(position);
  if (areas.length === 0) {
    commercialAreaElement.textContent = '상권 경계 자료 없음';
    return { name: '상권 경계 자료 없음' };
  }

  const names = [...new Set(areas.map(feature => feature.properties.areaName))];
  const types = [...new Set(areas.map(feature => feature.properties.areaType))];
  const name = `${names.join(' · ')} (${types.join('/')})`;
  commercialAreaElement.textContent = name;
  return { name };
}

function drawBoundaries() {
  const bounds = new kakao.maps.LatLngBounds();
  boundaryFeatures.forEach(feature => {
    const geometry = feature.geometry;
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    polygons.forEach(rings => {
      const paths = rings.map(ring => ring.map(([lng, lat]) => {
        const position = new kakao.maps.LatLng(lat, lng);
        bounds.extend(position);
        return position;
      }));
      new kakao.maps.Polygon({
        map,
        path: paths,
        strokeWeight: 2,
        strokeColor: '#245bff',
        strokeOpacity: 0.8,
        strokeStyle: 'solid',
        fillColor: '#245bff',
        fillOpacity: 0.1,
      });
    });
  });
  if (!bounds.isEmpty()) map.setBounds(bounds);
}

function drawCommercialBoundaries() {
  commercialFeatures.forEach(feature => {
    const geometry = feature.geometry;
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    polygons.forEach(rings => {
      const paths = rings.map(ring => ring.map(([lng, lat]) => new kakao.maps.LatLng(lat, lng)));
      const color = feature.properties.areaType === '골목' ? '#d98b43' : '#7560aa';
      new kakao.maps.Polygon({
        map,
        path: paths,
        strokeWeight: 1,
        strokeColor: color,
        strokeOpacity: 0.62,
        strokeStyle: 'solid',
        fillColor: color,
        fillOpacity: 0.08,
      });
    });
  });
}

function loadBoundaries() {
  setNotice('안양시 행정동 경계를 불러오고 있습니다.', 'loading');
  const loadGeoJSON = path => fetch(path).then(response => {
    if (!response.ok) throw new Error(`GeoJSON 요청 실패 (${response.status})`);
    return response.json();
  });
  Promise.all([
    loadGeoJSON('./data/geojson/anyang-si.geojson'),
    loadGeoJSON('./data/geojson/anyang-commercial-areas.geojson'),
  ])
    .then(([adminGeoJSON, commercialGeoJSON]) => {
      [adminGeoJSON, commercialGeoJSON].forEach(geojson => {
        if (geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features) || geojson.features.length === 0) {
          throw new Error('GeoJSON 형식이 올바르지 않습니다.');
        }
      });
      boundaryFeatures = adminGeoJSON.features;
      boundarySearchCenter = getBoundarySearchCenter(boundaryFeatures);
      commercialFeatures = commercialGeoJSON.features;
      drawBoundaries();
      drawCommercialBoundaries();
      boundariesReady = true;
      setAnalyzeAvailability();
      setNotice('안양시 경계 안에서 위치를 선택하고, 상권 정보를 확인할 수 있습니다.');
    })
    .catch(error => {
      boundariesReady = false;
      setAnalyzeAvailability();
      setNotice('경계 파일을 읽지 못했습니다. data/geojson의 GeoJSON 파일과 웹 서버 실행을 확인해 주세요.', 'error');
      console.error('Failed to load Anyang boundaries:', error);
    });
}

function reverseGeocode(position, dongName) {
  const requestId = ++addressRequestId;
  updateSelection(position, '주소를 확인하고 있습니다.', dongName);
  setNotice('선택한 위치의 주소를 확인하고 있습니다.', 'loading');
  geocoder.coord2Address(position.getLng(), position.getLat(), (result, status) => {
    if (requestId !== addressRequestId) return;
    if (status === kakao.maps.services.Status.OK && result.length) {
      const item = result[0];
      const address = item.road_address?.address_name || item.address?.address_name || '';
      updateSelection(position, address, dongName);
      setNotice(address ? '위치가 선택되었습니다.' : '위치는 선택했지만 주소 정보를 찾을 수 없습니다.', address ? 'success' : '');
    } else {
      updateSelection(position, '주소 정보를 찾을 수 없습니다. 좌표를 확인해 주세요.', dongName);
      setNotice('위치는 선택되었지만 해당 좌표의 주소를 확인하지 못했습니다.', 'error');
    }
  });
}

function initMap() {
  try {
    const center = new kakao.maps.LatLng(37.3943, 126.9568);
    map = new kakao.maps.Map(mapElement, { center, level: 7, minLevel: 1, maxLevel: 12 });
    renderCandidateMapMarkers(candidates);
    marker = new kakao.maps.Marker({ position: center });
    radiusCircle = new kakao.maps.Circle({
      map: null,
      center,
      radius,
      strokeWeight: 2,
      strokeColor: '#245bff',
      strokeOpacity: 0.85,
      strokeStyle: 'shortdash',
      fillColor: '#245bff',
      fillOpacity: 0.08,
    });
    updateRadiusCircleStyle();
    geocoder = new kakao.maps.services.Geocoder();
    placeService = new kakao.maps.services.Places();
    kakao.maps.event.addListener(map, 'click', event => {
      if (!boundariesReady) {
        setNotice('안양시 경계 정보를 준비하고 있습니다. 잠시 후 다시 선택해 주세요.', 'loading');
        return;
      }
      cancelLocationSearch();
      const feature = findDongAt(event.latLng);
      if (!feature) {
        setNotice(OUTSIDE_ANYANG_MESSAGE, 'error');
        return;
      }
      resetAnalysis();
      addressRequestId += 1;
      const dongName = feature.properties.adm_nm.replace(/^경기도 /, '');
      reverseGeocode(event.latLng, dongName);
    });
    mapLoading.hidden = true;
    loadBoundaries();
  } catch (error) {
    mapLoading.hidden = true;
    mapElement.classList.add('map-unavailable');
    setNotice('지도를 초기화하지 못했습니다. 앱을 다시 불러오고 설정을 확인해 주세요.', 'error');
    console.error('Kakao map initialization failed:', error);
  }
}

function loadKakaoMaps() {
  const appKey = window.APP_CONFIG?.kakaoMapAppKey?.trim();
  if (!appKey) {
    mapLoading.hidden = true;
    mapElement.classList.add('map-unavailable');
    setNotice('카카오맵 키가 설정되지 않았습니다. config.js에 JavaScript 키를 입력해 주세요.', 'error');
    return;
  }

  if (window.kakao?.maps) {
    kakao.maps.load(initMap);
    return;
  }

  window.kakaoMapSdkFailed = () => {
    mapLoading.hidden = true;
    mapElement.classList.add('map-unavailable');
    setNotice('카카오맵 SDK를 불러오지 못했습니다. 네트워크와 등록 도메인을 확인해 주세요.', 'error');
  };
  const script = document.createElement('script');
  script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(appKey)}&libraries=services&autoload=false&onerror=kakaoMapSdkFailed`;
  script.async = true;
  script.onerror = window.kakaoMapSdkFailed;
  script.onload = () => {
    if (!window.kakao?.maps) {
      window.kakaoMapSdkFailed();
      return;
    }
    kakao.maps.load(initMap);
  };
  document.head.appendChild(script);
}

function selectedIndustryCode() {
  const category = INDUSTRY_CATEGORIES.find(item => item.code === industrySelect.value);
  return category?.subcategories.length ? subcategorySelect.value : category?.code || industrySelect.value;
}

function updateSubcategoryOptions() {
  const category = INDUSTRY_CATEGORIES.find(item => item.code === industrySelect.value);
  const subcategories = (category?.subcategories ?? [])
    .filter(subcategory => MODEL_SUPPORTED_INDUSTRIES.has(subcategory.code));
  subcategorySelect.replaceChildren(...subcategories.map(subcategory => {
    const option = document.createElement('option');
    option.value = subcategory.code;
    option.textContent = subcategory.label;
    return option;
  }));
  subcategoryGroup.hidden = subcategories.length === 0;
}

function setRadius(nextRadius) {
  if (!RADII.includes(nextRadius)) return;
  if (nextRadius !== radius) {
    resetAnalysis();
    radius = nextRadius;
  }
  document.querySelectorAll('[data-radius]').forEach(button => {
    const selected = Number(button.dataset.radius) === radius;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  radiusCircle?.setRadius(radius);
  renderCandidates();
}

function renderCandidates() {
  const entries = [...candidates];
  renderCandidateMapMarkers(entries);
  candidateCount.textContent = `${entries.length}개`;
  compareButton.disabled = entries.length < 2;
  clearCandidatesButton.disabled = entries.length === 0;
  compareButton.title = entries.length < 2
    ? '비교 목록에 후보를 2개 이상 담으면 비교할 수 있습니다.'
    : '비교 목록의 후보를 비교합니다.';
  candidateList.replaceChildren();
  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'studio-tray-empty';
    empty.append('분석 결과를 담아보세요.');
    const hint = document.createElement('span');
    hint.textContent = '업종·반경과 관계없이 최대 3개까지 담을 수 있습니다.';
    empty.append(hint);
    candidateList.append(empty);
    return;
  }

  entries.forEach((item, index) => {
    const card = document.createElement('article');
    card.className = 'studio-tray-item';
    const order = document.createElement('span');
    order.className = 'studio-item-index';
    order.textContent = String.fromCharCode(65 + index);
    const detail = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = INDUSTRIES.find(option => option.code === item.industry)?.label || item.industry;
    const location = document.createElement('span');
    location.textContent = `${item.label} · ${item.radius}m`;
    const sales = document.createElement('b');
    sales.textContent = displayMoney(item.sales);
    const loadButton = createElement('button', 'studio-candidate-load-button', '불러오기');
    loadButton.type = 'button';
    loadButton.setAttribute('aria-label', `${item.label} 후보의 위치와 조건 불러오기`);
    loadButton.addEventListener('click', () => loadCandidate(item));
    detail.append(title, location, sales, loadButton);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'studio-icon-button';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `${item.label} 후보지 삭제`);
    remove.addEventListener('click', () => {
      const next = candidates.filter(candidate => candidate.id !== item.id);
      try {
        writeCandidates(storage, next);
        candidates = next;
        renderCandidates();
        updateSaveButton();
      } catch (error) {
        showToast(error.message, 'error');
      }
    });
    card.append(order, detail, remove);
    candidateList.append(card);
  });
}

function loadCandidate(candidate) {
  if (!map || !boundariesReady) {
    showToast('지도를 준비한 뒤 다시 불러와 주세요.', 'error');
    return;
  }
  const category = INDUSTRY_CATEGORIES.find(item =>
    item.subcategories.some(subcategory => subcategory.code === candidate.industry)) ||
    INDUSTRY_CATEGORIES.find(item => item.code === candidate.industry);
  if (!category) {
    showToast('저장한 업종 조건을 찾을 수 없습니다.', 'error');
    return;
  }
  const position = new kakao.maps.LatLng(candidate.latitude, candidate.longitude);
  const district = findDongAt(position);
  if (!district) {
    showToast('저장 위치가 현재 분석 경계 밖에 있습니다.', 'error');
    return;
  }

  cancelLocationSearch();
  resetAnalysis();
  industrySelect.value = category.code;
  updateSubcategoryOptions();
  if (category.subcategories.length) subcategorySelect.value = candidate.industry;
  setRadius(candidate.radius);
  searchInput.value = '';
  map.setLevel(4);
  updateSelection(position, candidate.label, district.properties.adm_nm.replace(/^경기도 /, ''));
  setNotice(`${candidate.label} 후보 조건을 불러왔습니다. 분석 결과를 갱신합니다.`, 'success');
  handleAnalyze();
}

function renderCandidateMapMarkers(entries) {
  candidateMapOverlays.forEach(overlay => overlay.setMap(null));
  candidateMapOverlays = [];
  if (!map || entries.length === 0) return;

  const positions = entries.map(item => new kakao.maps.LatLng(item.latitude, item.longitude));
  candidateMapOverlays = entries.map((item, index) => {
    const label = String.fromCharCode(65 + index);
    const badge = createElement('span', `comparison-map-marker comparison-map-color-${index}`, label);
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', `${label} 후보지: ${item.label}`);
    return new kakao.maps.CustomOverlay({
      map,
      position: positions[index],
      content: badge,
      xAnchor: 0.5,
      yAnchor: 0.5,
      clickable: false,
      zIndex: 14 - index,
    });
  });

  if (positions.length === 1) {
    map.panTo(positions[0]);
    return;
  }
  const bounds = new kakao.maps.LatLngBounds();
  positions.forEach(position => bounds.extend(position));
  map.setBounds(bounds, 64);
}

function updateSaveButton() {
  const saveButton = document.getElementById('save-candidate');
  if (!currentAnalysis || !currentAnalysisContext) return;
  const duplicate = candidates.some(item => sameCandidatePlace(item, {
    industry: currentAnalysisContext.industry,
    radius: currentAnalysisContext.radius,
    mock: currentAnalysis.mock,
    latitude: currentAnalysisContext.location.lat,
    longitude: currentAnalysisContext.location.lng,
  }));
  const isFull = candidates.length >= MAX_CANDIDATES;
  saveButton.disabled = liveCompetitorCountPending || duplicate || isFull;
  saveButton.textContent = liveCompetitorCountPending ? '점포 수 조회 중…' : duplicate ? '✓ 이미 저장됨' :
    isFull ? '비교 목록 최대 3개' : '＋ 비교 목록에 추가';
}

function renderAnalysis(result, context) {
  liveCompetitorCountPending = true;
  currentAnalysis = {
    ...result,
    competitor_count: null,
    competitor_count_source: 'unavailable',
  };
  currentAnalysisContext = context;
  const industryName = INDUSTRIES.find(item => item.code === context.industry)?.label || context.industry;
  document.getElementById('result-title').textContent = `${context.location.name} · ${industryName}`;
  document.getElementById('annual-sales').textContent = formatAnnualSales(result.annual_sales);
  document.getElementById('competitor-count').textContent = metricText(null);
  document.getElementById('foot-traffic').textContent = metricText(result.foot_traffic);
  analysisLoading.hidden = true;
  analysisError.hidden = true;
  analysisContent.hidden = false;
  analysisResult.hidden = false;
  document.getElementById('generate-report').disabled = true;
  document.getElementById('open-report').disabled = true;
  loadNearbyStores(context);
  updateSaveButton();
  analysisResult.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function handleAnalyze() {
  if (!currentSelection || !boundariesReady || analysisController) return;
  const controller = new AbortController();
  analysisController = controller;
  clearMapMarkers();
  const requestId = ++analysisRequestId;
  const context = {
    industry: selectedIndustryCode(),
    radius,
    location: { ...currentSelection },
  };
  currentAnalysis = null;
  currentAnalysisContext = null;
  liveCompetitorCountPending = false;
  analysisResult.hidden = false;
  analysisError.hidden = true;
  analysisContent.hidden = true;
  analysisLoading.hidden = false;
  setAnalyzeAvailability();
  try {
    const result = await analyzeLocation({
      industry: context.industry,
      latitude: context.location.lat,
      longitude: context.location.lng,
      radius: context.radius,
    }, {
      signal: controller.signal,
      apiUrl: '/api/analysis',
    });
    if (requestId !== analysisRequestId) return;
    renderAnalysis(result, context);
  } catch (error) {
    if (controller.signal.aborted || requestId !== analysisRequestId) return;
    analysisLoading.hidden = true;
    analysisError.hidden = false;
    analysisResult.hidden = false;
    document.getElementById('analysis-error-text').textContent = error.message || '분석 요청에 실패했습니다.';
  } finally {
    if (requestId === analysisRequestId) {
      analysisController = null;
      setAnalyzeAvailability();
    }
  }
}

function saveCurrentCandidate() {
  if (!currentAnalysis || !currentAnalysisContext) return;
  const candidate = createCandidate(currentAnalysis, currentAnalysisContext);
  try {
    const next = addCandidate(candidates, candidate);
    writeCandidates(storage, next);
    candidates = next;
    renderCandidates();
    updateSaveButton();
    showToast('비교 목록에 추가했어요.', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function normalizeSearchCandidate(item, isPlace) {
  const lat = Number(item.y);
  const lng = Number(item.x);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const roadAddress = isPlace
    ? item.road_address_name || ''
    : item.road_address?.address_name || '';
  const parcelAddress = isPlace
    ? item.address_name || ''
    : item.address?.address_name || item.address_name || '';
  const primaryAddress = roadAddress || parcelAddress;
  const title = item.place_name || primaryAddress;
  if (!title) return null;

  return {
    title,
    address: item.place_name ? primaryAddress : (title === primaryAddress ? '' : primaryAddress),
    extraAddress: roadAddress && parcelAddress && roadAddress !== parcelAddress
      ? `지번 ${parcelAddress}`
      : '',
    category: item.category_name || item.category_group_name || (
      item.address_type === 'ROAD_ADDR' ? '도로명 주소' : '주소'
    ),
    lat,
    lng,
  };
}

function matchesSearchQuery(candidate, query) {
  const terms = query.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const searchableText = [
    candidate.title,
    candidate.address,
    candidate.extraAddress,
    candidate.category,
  ].join(' ').normalize('NFKC').toLocaleLowerCase();
  return terms.every(term => searchableText.includes(term));
}

function mergeSearchCandidates(addressResults, placeResults, query) {
  const candidates = [
    ...addressResults.map(item => normalizeSearchCandidate(item, false)),
    ...placeResults
      .map(item => normalizeSearchCandidate(item, true))
      .filter(candidate => candidate && matchesSearchQuery(candidate, query)),
  ].filter(candidate => candidate !== null);
  const seen = new Set();
  const uniqueCandidates = candidates.filter(candidate => {
    const key = `${candidate.lat.toFixed(5)},${candidate.lng.toFixed(5)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return filterCandidatesWithinBoundary(uniqueCandidates, boundaryFeatures).slice(0, 5);
}

function renderSearchResults(candidates) {
  searchCandidates = candidates;
  searchResults.replaceChildren();
  candidates.forEach((candidate, index) => {
    const button = createElement('button', 'search-result');
    button.type = 'button';
    button.dataset.searchIndex = String(index);
    button.append(createElement('strong', 'search-result-title', candidate.title));
    if (candidate.address) {
      button.append(createElement('span', 'search-result-address', candidate.address));
    }
    if (candidate.extraAddress) {
      button.append(createElement('span', 'search-result-extra', candidate.extraAddress));
    }
    button.append(createElement('small', 'search-result-category', candidate.category));
    searchResults.append(button);
  });
  searchResults.hidden = candidates.length === 0;
  searchResults.setAttribute('aria-busy', 'false');
}

function selectSearchCandidate(candidate) {
  const position = new kakao.maps.LatLng(candidate.lat, candidate.lng);
  const feature = findDongAt(position);
  if (!feature) {
    setNotice(OUTSIDE_ANYANG_MESSAGE, 'error');
    return;
  }

  cancelLocationSearch();
  addressRequestId += 1;
  resetAnalysis();
  map.setLevel(3);
  updateSelection(position, candidate.title, feature.properties.adm_nm.replace(/^경기도 /, ''));
  setNotice('선택한 검색 결과로 이동했습니다.', 'success');
}

function searchLocations(query) {
  const requestId = ++searchRequestId;
  searchCandidates = [];
  searchResults.replaceChildren();
  searchResults.hidden = true;
  searchResults.setAttribute('aria-busy', 'true');
  searchButton.disabled = true;
  setNotice('장소와 주소를 검색하고 있습니다.', 'loading');

  let pending = 2;
  let addressResults = [];
  let placeResults = [];
  let addressStatus;
  let placeStatus;
  const finish = (kind, results, status) => {
    if (requestId !== searchRequestId) return;
    if (kind === 'address') {
      addressResults = results || [];
      addressStatus = status;
    } else {
      placeResults = results || [];
      placeStatus = status;
    }
    pending -= 1;
    if (pending > 0) return;

    searchButton.disabled = false;
    const candidates = mergeSearchCandidates(addressResults, placeResults, query);
    const hasFailure = [addressStatus, placeStatus].some(resultStatus =>
      resultStatus !== kakao.maps.services.Status.OK &&
      resultStatus !== kakao.maps.services.Status.ZERO_RESULT);
    if (candidates.length) {
      renderSearchResults(candidates);
      setNotice(
        hasFailure
          ? `일부 검색 결과를 불러오지 못했습니다. 안양시 내 검색 후보 ${candidates.length}개 중 위치를 선택해 주세요.`
          : `안양시 내 검색 결과 ${candidates.length}개를 찾았습니다. 목록에서 위치를 선택해 주세요.`,
        hasFailure ? 'error' : 'success',
      );
    } else if (hasFailure) {
      searchResults.setAttribute('aria-busy', 'false');
      setNotice('검색에 실패했습니다. 잠시 후 다시 시도해 주세요.', 'error');
    } else {
      searchResults.setAttribute('aria-busy', 'false');
      setNotice('안양시 내 검색 결과가 없습니다. 장소명, 역명 또는 주소를 바꿔 검색해 주세요.', 'error');
    }
  };

  placeService.keywordSearch(query, (results, status) => finish('place', results, status), {
    size: 5,
    sort: 'distance',
    location: new kakao.maps.LatLng(boundarySearchCenter.lat, boundarySearchCenter.lng),
    radius: 20000,
  });
  geocoder.addressSearch(query, (results, status) => finish('address', results, status));
}

function renderComparison() {
  document.getElementById('comparison-subtitle').textContent =
    `비교 목록 전체 · ${candidates.length}개 후보`;
  clearCandidatesButton.disabled = candidates.length === 0;
  const container = document.getElementById('comparison-content');
  container.replaceChildren();
  const entries = [...candidates];
  if (entries.length === 0) {
    container.append(createElement('p', 'comparison-empty', '저장된 후보지가 없습니다. 분석 결과를 비교 목록에 추가해 주세요.'));
    comparisonMapOverlays.forEach(overlay => overlay.setMap(null));
    comparisonMapOverlays = [];
    return;
  }

  const locationSection = createElement('section', 'comparison-map-section');
  locationSection.append(createElement('h3', '', '후보 위치'));
  locationSection.append(createElement('div', 'comparison-map', '비교 지도를 불러오는 중입니다.'));
  const legend = createElement('div', 'comparison-map-legend');
  entries.forEach((item, index) => {
    const entry = createElement('div', 'comparison-map-legend-item');
    entry.append(
      createElement('span', `comparison-map-badge comparison-map-color-${index}`, String.fromCharCode(65 + index)),
      createElement('span', '', item.label),
    );
    legend.append(entry);
  });
  locationSection.append(legend);
  container.append(locationSection);

  const details = createElement('section', 'comparison-detail');
  details.append(createElement('h3', '', '지표 비교'));
  const scroller = createElement('div', 'comparison-table-scroll');
  const table = createElement('table', 'comparison-table');
  const thead = document.createElement('thead');
  const headingRow = document.createElement('tr');
  headingRow.append(createElement('th', '', '비교 항목'));
  entries.forEach(item => {
    const th = document.createElement('th');
    th.append(createElement('span', '', item.label));
    headingRow.append(th);
  });
  thead.append(headingRow);
  const tbody = document.createElement('tbody');
  [
    { label: '업종', value: item => INDUSTRIES.find(option => option.code === item.industry)?.label || item.industry },
    { label: '분석 반경', value: item => `${item.radius}m` },
  ].forEach(condition => {
    const row = document.createElement('tr');
    const title = createElement('th', '', condition.label);
    row.append(title);
    entries.forEach(item => row.append(createElement('td', 'comparison-condition', condition.value(item))));
    tbody.append(row);
  });
  COMPARISON_METRICS.forEach(metric => {
    const row = document.createElement('tr');
    const title = document.createElement('th');
    title.append(document.createTextNode(metric.label), createElement('small', '', metric.unit));
    row.append(title);
    const maximum = Math.max(0, ...entries.map(item => item[metric.key] ?? 0));
    entries.forEach((item, index) => {
      const cell = document.createElement('td');
      const rawValue = item[metric.key];
      const available = Number.isFinite(rawValue) && rawValue >= 0;
      const formatted = metric.key === 'sales' ? displayMoney(rawValue) :
        `${metricText(rawValue)}${available ? (metric.key === 'foot_traffic' ? '명' : metric.key === 'competitor_count' ? '곳' : '') : ''}`;
      cell.append(createElement('strong', available ? '' : 'unavailable', formatted));
      const track = createElement('div', 'comparison-table-track');
      if (available) {
        const fill = createElement('span', `comparison-fill comparison-color-${index}`);
        fill.style.width = `${maximum > 0 ? rawValue / maximum * 100 : 0}%`;
        track.append(fill);
      }
      cell.append(track);
      row.append(cell);
    });
    tbody.append(row);
  });
  table.append(thead, tbody);
  scroller.append(table);
  details.append(scroller);
  container.append(details);
  window.requestAnimationFrame(() => renderComparisonMap(entries));
}

function clearSavedCandidates() {
  if (candidates.length === 0 || !window.confirm('저장된 후보지를 모두 삭제할까요?')) return;
  try {
    writeCandidates(storage, []);
    candidates = [];
    renderCandidates();
    updateSaveButton();
    renderComparison();
    showToast('저장된 후보지를 모두 삭제했습니다.', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

function renderComparisonMap(entries) {
  const element = document.querySelector('#comparison-content .comparison-map');
  if (!element || !window.kakao?.maps || entries.length === 0) return;
  element.replaceChildren();
  comparisonMapOverlays.forEach(overlay => overlay.setMap(null));
  comparisonMapOverlays = [];
  const positions = entries.map(item => new kakao.maps.LatLng(item.latitude, item.longitude));
  const center = new kakao.maps.LatLng(
    entries.reduce((sum, item) => sum + item.latitude, 0) / entries.length,
    entries.reduce((sum, item) => sum + item.longitude, 0) / entries.length,
  );
  comparisonMap = new kakao.maps.Map(element, { center, level: 5 });
  const bounds = new kakao.maps.LatLngBounds();
  comparisonMapOverlays = entries.map((item, index) => {
    const badge = createElement('span', `comparison-map-marker comparison-map-color-${index}`, String.fromCharCode(65 + index));
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', `${String.fromCharCode(65 + index)} 후보지: ${item.label}`);
    bounds.extend(positions[index]);
    return new kakao.maps.CustomOverlay({
      map: comparisonMap,
      position: positions[index],
      content: badge,
      xAnchor: 0.5,
      yAnchor: 0.5,
      clickable: false,
    });
  });
  if (entries.length > 1) comparisonMap.setBounds(bounds, 48);
  window.setTimeout(() => comparisonMap?.relayout(), 0);
}

function setConsultationBusy(isBusy) {
  consultationLoading.hidden = !isBusy;
  consultationInput.disabled = isBusy;
  consultationSendButton.disabled = isBusy;
}

function cancelConsultationRequest() {
  if (!consultationController) return;
  consultationRequestId += 1;
  consultationController.abort();
  consultationController = null;
  setConsultationBusy(false);
}

function resetConsultation() {
  cancelConsultationRequest();
  consultationMessages = [];
  consultationMessagesElement.replaceChildren();
  consultationError.textContent = '';
  consultationError.hidden = true;
  consultationForm.reset();
  consultationPanel.hidden = true;
  consultationButton.hidden = true;
  consultationButton.setAttribute('aria-expanded', 'false');
  consultationButtonLabel.textContent = '챗봇과 상담하기';
  setConsultationBusy(false);
}

function renderConsultationText(container, text) {
  let paragraph = [];
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    container.append(createElement('p', '', paragraph.join('\n')));
    paragraph = [];
  };
  text.split('\n').forEach(line => {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      return;
    }
    const heading = trimmed.match(/^#{1,6}\s+(.+)$/) || trimmed.match(/^\d+\.\s+.+$/);
    if (heading) {
      flushParagraph();
      container.append(createElement('h4', '', heading[1] || heading[0]));
      return;
    }
    paragraph.push(line);
  });
  flushParagraph();
}

function renderConsultationMessages() {
  consultationMessagesElement.replaceChildren();
  consultationMessages.forEach(({ role, text }) => {
    const message = createElement('article', `consultation-message consultation-message-${role}`);
    message.append(createElement('strong', 'consultation-message-label',
      role === 'user' ? '나' : 'AI 창업 컨설턴트'));
    const body = createElement('div', 'consultation-message-body');
    renderConsultationText(body, text);
    message.append(body);
    consultationMessagesElement.append(message);
  });
  consultationMessagesElement.scrollTop = consultationMessagesElement.scrollHeight;
}

function addConsultationMessage(message) {
  consultationMessages.push(message);
  if (consultationMessages.length > MAX_CONSULTATION_MESSAGES) {
    const overflow = consultationMessages.length - MAX_CONSULTATION_MESSAGES;
    const removeCount = Math.ceil(overflow / 2) * 2;
    consultationMessages.splice(1, removeCount);
  }
}

function toggleConsultationPanel() {
  const expanded = consultationPanel.hidden;
  consultationPanel.hidden = !expanded;
  consultationButton.setAttribute('aria-expanded', String(expanded));
  consultationButtonLabel.textContent = expanded ? '상담 닫기' : '챗봇과 상담하기';
  if (expanded) consultationInput.focus();
}

async function handleConsultationSubmit(event) {
  event.preventDefault();
  if (
    !currentAnalysis || !currentAnalysisContext || !currentReport ||
    consultationController || currentReport.mock !== false
  ) return;
  const text = consultationInput.value.trim();
  if (!text) {
    consultationInput.focus();
    return;
  }

  consultationError.textContent = '';
  consultationError.hidden = true;
  addConsultationMessage({ role: 'user', text });
  renderConsultationMessages();
  const controller = new AbortController();
  consultationController = controller;
  const requestId = ++consultationRequestId;
  setConsultationBusy(true);
  try {
    const industryName = INDUSTRIES.find(item => item.code === currentAnalysisContext.industry)?.label ||
      currentAnalysisContext.industry;
    const reply = await askConsultant({
      context: {
        location: currentAnalysisContext.location.name,
        industryCode: currentAnalysisContext.industry,
        industryName,
        radius: currentAnalysisContext.radius,
      },
      analysis: {
        mock: currentAnalysis.mock,
        annual_sales: currentAnalysis.annual_sales,
        competitor_count: currentAnalysis.competitor_count,
        foot_traffic: currentAnalysis.foot_traffic,
        peer_benchmark: currentAnalysis.peer_benchmark,
        age_profile: currentAnalysis.age_profile,
        reference_year: currentAnalysis.reference_year,
        reference_market_name: currentAnalysis.reference_market_name,
        reference_distance_m: currentAnalysis.reference_distance_m,
        nearby_markets: currentAnalysis.nearby_markets?.map(({ market_name, distance_m, competitor_count }) => ({
          market_name,
          distance_m,
          competitor_count,
        })),
        model_evaluation: currentAnalysis.model_evaluation,
      },
      report: currentReport,
      messages: consultationMessages,
    }, { signal: controller.signal });
    if (requestId !== consultationRequestId) return;
    addConsultationMessage({ role: 'assistant', text: reply });
    renderConsultationMessages();
    consultationInput.value = '';
  } catch (error) {
    if (controller.signal.aborted || error?.name === 'AbortError' || requestId !== consultationRequestId) return;
    consultationMessages.pop();
    renderConsultationMessages();
    consultationError.textContent = error.message || '상담 요청에 실패했습니다. 다시 시도해 주세요.';
    consultationError.hidden = false;
  } finally {
    if (requestId === consultationRequestId) {
      consultationController = null;
      setConsultationBusy(false);
    }
  }
}

async function openReport() {
  if (!currentAnalysis || !currentAnalysisContext) return;
  resetConsultation();
  currentReport = null;
  document.getElementById('report-content').hidden = true;
  document.getElementById('report-error').hidden = true;
  document.getElementById('report-loading').hidden = true;
  document.getElementById('generate-report').hidden = true;
  reportDialog.showModal();
  await handleReport();
}

async function handleReport() {
  if (!currentAnalysis || !currentAnalysisContext || reportController) return;
  const controller = new AbortController();
  reportController = controller;
  const requestId = ++reportRequestId;
  const reportLoading = document.getElementById('report-loading');
  const reportError = document.getElementById('report-error');
  const reportContent = document.getElementById('report-content');
  const generateReportButton = document.getElementById('generate-report');
  generateReportButton.hidden = true;
  consultationButton.hidden = true;
  reportLoading.hidden = false;
  reportError.hidden = true;
  try {
    currentReport = await generateReport(currentAnalysisContext, {
      signal: controller.signal,
      analysis: currentAnalysis,
    });
    if (requestId !== reportRequestId) return;
    reportContent.replaceChildren();
    currentReport.sections.forEach(({ title, text }) => {
      const item = createElement('article', 'report-line');
      item.append(createElement('strong', '', title));
      text.split('\n').forEach(line => item.append(createElement('p', '', line)));
      reportContent.append(item);
    });
    reportContent.hidden = false;
    consultationButton.hidden = currentReport.mock !== false;
  } catch (error) {
    if (controller.signal.aborted || requestId !== reportRequestId) return;
    document.getElementById('report-error-text').textContent = error.message || '리포트 생성에 실패했습니다.';
    reportError.hidden = false;
    generateReportButton.hidden = false;
  } finally {
    if (requestId === reportRequestId) {
      reportLoading.hidden = true;
      reportController = null;
    }
  }
}

updateSubcategoryOptions();
industrySelect.addEventListener('change', () => {
  updateSubcategoryOptions();
  resetAnalysis();
  renderCandidates();
});
subcategorySelect.addEventListener('change', () => {
  resetAnalysis();
  renderCandidates();
});
document.querySelectorAll('[data-radius]').forEach(button => {
  button.addEventListener('click', () => setRadius(Number(button.dataset.radius)));
});
document.querySelectorAll('.quick-location-grid button').forEach(button => {
  button.addEventListener('click', () => {
    if (!map || !boundariesReady) {
      setNotice('지도를 준비하고 있습니다. 잠시 후 다시 시도해 주세요.', 'loading');
      return;
    }
    cancelLocationSearch();
    const position = new kakao.maps.LatLng(Number(button.dataset.lat), Number(button.dataset.lng));
    const feature = findDongAt(position);
    if (!feature) {
      setNotice(OUTSIDE_ANYANG_MESSAGE, 'error');
      return;
    }
    resetAnalysis();
    addressRequestId += 1;
    reverseGeocode(position, feature.properties.adm_nm.replace(/^경기도 /, ''));
  });
});
analyzeButton.addEventListener('click', handleAnalyze);
document.getElementById('retry-analysis').addEventListener('click', handleAnalyze);
document.getElementById('save-candidate').addEventListener('click', saveCurrentCandidate);
document.getElementById('open-report').addEventListener('click', openReport);
document.getElementById('generate-report').addEventListener('click', handleReport);
consultationButton.addEventListener('click', toggleConsultationPanel);
consultationForm.addEventListener('submit', handleConsultationSubmit);
consultationInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    consultationForm.requestSubmit();
  }
});
reportDialog.addEventListener('close', cancelConsultationRequest);
document.getElementById('open-guide').addEventListener('click', () => guideDialog.showModal());
compareButton.addEventListener('click', () => {
  renderComparison();
  comparisonDialog.showModal();
});
clearCandidatesButton.addEventListener('click', clearSavedCandidates);
document.querySelectorAll('[data-close-dialog]').forEach(button => {
  button.addEventListener('click', () => document.getElementById(button.dataset.closeDialog).close());
});
document.getElementById('reset-button').addEventListener('click', () => {
  cancelLocationSearch();
  resetAnalysis();
  industrySelect.value = INDUSTRY_CATEGORIES[0].code;
  updateSubcategoryOptions();
  setRadius(500);
  currentSelection = null;
  marker?.setMap(null);
  radiusCircle?.setMap(null);
  addressElement.textContent = '지도에서 위치를 선택해 주세요.';
  addressElement.classList.add('empty');
  dongElement.textContent = '—';
  commercialAreaElement.textContent = '—';
  latitudeElement.textContent = '—';
  longitudeElement.textContent = '—';
  selectedCheck.hidden = true;
  setAnalyzeAvailability();
  renderCandidates();
  setNotice('업종과 반경을 초기화했습니다. 지도에서 위치를 선택해 주세요.');
  document.querySelector('.studio-panel-content').scrollTo({ top: 0, behavior: 'smooth' });
});

searchInput.addEventListener('input', () => {
  const searchWasActive = !searchResults.hidden || searchResults.getAttribute('aria-busy') === 'true';
  cancelLocationSearch();
  if (searchWasActive) setNotice('검색어가 변경되었습니다. 다시 검색해 주세요.');
});
searchResults.addEventListener('click', event => {
  const button = event.target.closest('[data-search-index]');
  if (!button) return;
  const candidate = searchCandidates[Number(button.dataset.searchIndex)];
  if (candidate) selectSearchCandidate(candidate);
});

searchForm.addEventListener('submit', event => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (!query) {
    setNotice('검색할 장소명이나 주소를 입력해 주세요.', 'error');
    searchInput.focus();
    return;
  }
  if (!geocoder || !placeService) {
    setNotice('지도를 사용할 수 없습니다. 카카오맵 키와 도메인 설정을 확인해 주세요.', 'error');
    return;
  }
  if (!boundariesReady) {
    setNotice('안양시 경계 정보를 준비하고 있습니다. 잠시 후 다시 검색해 주세요.', 'loading');
    return;
  }
  searchLocations(query);
});

if (brand && brandSlogan) {
  const finishBrandIntro = () => brand.classList.remove('brand-intro');
  const expandBrand = () => {
    finishBrandIntro();
    brand.classList.add('brand-expanded');
  };
  const collapseBrand = () => {
    if (!brand.matches(':hover, :focus-within')) brand.classList.remove('brand-expanded');
  };

  brandSlogan.addEventListener('animationend', finishBrandIntro, { once: true });
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finishBrandIntro();
  } else {
    window.setTimeout(finishBrandIntro, 3200);
  }
  brand.addEventListener('pointerenter', expandBrand);
  brand.addEventListener('pointerleave', collapseBrand);
  brand.addEventListener('focusin', expandBrand);
  brand.addEventListener('focusout', event => {
    if (!brand.contains(event.relatedTarget)) collapseBrand();
  });
}

themeToggle.addEventListener('click', () => {
  const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  saveThemePreference(nextTheme);
});
systemColorScheme.addEventListener('change', event => {
  if (!themeHasUserOverride) applyTheme(event.matches ? 'dark' : 'light');
});
applyTheme(document.documentElement.dataset.theme);

renderCandidates();
setAnalyzeAvailability();
if (storageNotice) showToast(storageNotice, 'error');
openGuideForFirstVisit();
const scrollTopButton = document.getElementById('scroll-to-top');
const scrollableContainers = [window, document.querySelector('.studio-panel-content')].filter(Boolean);
const updateScrollTopButton = () => {
  const shouldShow = scrollableContainers.some(container =>
    (container === window ? window.scrollY : container.scrollTop) > 220);
  scrollTopButton.classList.toggle('is-visible', shouldShow);
  scrollTopButton.setAttribute('aria-hidden', String(!shouldShow));
  scrollTopButton.tabIndex = shouldShow ? 0 : -1;
};
scrollableContainers.forEach(container =>
  container.addEventListener('scroll', updateScrollTopButton, { passive: true }));
scrollTopButton.addEventListener('click', () => {
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  scrollableContainers.forEach(container => container.scrollTo({ top: 0, behavior }));
});
loadKakaoMaps();
