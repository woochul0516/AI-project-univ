# 밀당: 안양시 음식점 입지 분석

밀당은 안양시에서 음식점을 열 위치를 살펴볼 수 있는 웹 앱입니다. 지도에서 위치와 업종, 분석 반경을 고르면 주변 점포 수와 유동인구 특성을 보여주고, 저장된 랜덤 포레스트 모델로 점포당 연매출 참고값을 계산합니다. 여러 후보지를 저장해 비교하고 입지 분석 리포트와 Gemini 기반 맞춤형 창업 상담도 이용할 수 있습니다.

> 모델 결과는 과거 상권 자료로 계산한 참고 추정치입니다. 실제 점포 매출이나 창업 성과를 보장하지 않습니다.

## 프로젝트 구조

```text
AI-project-univ/
├── index.html                              # 페이지 구조, 지도 영역, 입력 폼과 결과 UI
├── styles.css                              # 화면 배치와 라이트·다크 테마 스타일
├── app.js                                  # 지도, 검색, 입력, API 호출, 후보 비교와 리포트 화면
├── analysis-model.mjs                      # API 응답 검증, 비교 후보 저장, 리포트 문구 생성
├── chatbot-model.mjs                       # 상담 API 요청과 응답 검증
├── geo-boundary.mjs                        # 좌표가 GeoJSON 경계 안에 있는지 판정하는 함수
├── config.js                               # 로컬 Kakao 키와 서버 전용 Gemini API 키 설정 파일
├── data/
│   └── geojson/
│       ├── anyang-si.geojson                # 서비스가 위치를 안양시 안으로 제한할 때 쓰는 경계
│       ├── anyang-commercial-areas.geojson   # 지도에 표시하는 안양시 상권 경계
│       └── HangJeongDong_ver20261001.geojson # 행정동 경계 자료; 현재 웹 서버가 직접 제공하지는 않음
├── tests/
│   ├── analysis-model.test.mjs              # 분석 응답·후보·리포트 로직 테스트
│   ├── chatbot-model.test.mjs                # 상담 API 요청·응답 검증 테스트
│   ├── geo-boundary.test.mjs                # 경계 안팎 좌표 판정 테스트
│   └── test_gemini_consultant.py             # Gemini 상담·재시도 동작 테스트
├── ai/
│   ├── .gitattributes                       # 큰 원본 CSV를 Git LFS로 관리하는 규칙
│   ├── requirements-training.txt             # 모델 서버와 학습에 필요한 Python 패키지
│   ├── EXPERIMENT.md                        # 학습 데이터 구성, 평가 결과, 재현 관련 설명
│   ├── src/
│   │   ├── serve_randomforest.py             # 웹 앱, 예측 API와 상담 API를 같은 서버에서 실행
│   │   ├── gemini_consultant.py               # 상담 프롬프트, 요청 검증과 Gemini API 호출
│   │   ├── train_single_model.py              # 전처리 파이프라인과 랜덤 포레스트 학습·평가
│   │   ├── build_training_data.py             # 원본 매출·점포 CSV에서 분기별 상권 자료 생성
│   │   ├── build_sales_training_pilot.py      # 매출·상권 원본을 읽어 기초 매출 자료 생성
│   │   ├── build_annual_training_source.py    # 연매출 목표값과 반경별 점포 특성 생성
│   │   ├── prepare_model_data.py               # 행정동 경계·유동인구를 결합하고 학습표 검증
│   │   ├── build_population_age_profiles.py   # 리포트에서 쓰는 연령대 유동인구 요약 생성
│   │   └── precess_population.py               # 유동인구 원본 CSV를 통합하는 전처리 스크립트
│   ├── data/processed/training/
│   │   ├── annual_per_store_training.csv       # 서비스와 학습에 쓰는 최종 행 단위 자료
│   │   ├── annual_training_manifest.json       # 목표값·입력 변수·분할 등 학습표 명세
│   │   ├── annual_training_audit.csv           # 연매출 목표값 산출 검산 자료
│   │   ├── annual_per_store_proxy.csv           # 관측 점포 수를 이용해 만든 연매출 중간 자료
│   │   ├── quarterly_market_sales.csv           # 분기별 상권·업종 매출 집계
│   │   ├── quarterly_per_store_sales.csv        # 분기별 점포당 매출 참고값
│   │   ├── market_audit.csv                      # 상권 ID·이름 매칭 및 포함 근거
│   │   ├── period_audit.csv                      # 연도·분기별 사용 자료 확인표
│   │   ├── dong_population_features.csv          # 행정동·월별 유동인구 입력 특성
│   │   ├── population_age_profiles.csv           # 리포트용 연령대 유동인구 요약
│   │   └── dataset_manifest.json                 # 기초 데이터셋 변수·행 수 명세
│   └── results/
│       ├── randomforest_model.pkl                # 저장된 전처리기와 랜덤 포레스트 모델
│       ├── randomforest_metrics.csv               # 학습·테스트 성능 지표
│       ├── randomforest_predictions.csv           # 테스트 행의 실제값·예측값·오차
│       ├── randomforest_feature_importance.csv     # 입력 변수별 중요도
│       └── randomforest_feature_importance.png     # 변수 중요도 그래프
└── .gitignore                              # 로컬 키, 가상환경, 캐시 등 Git 제외 규칙
```

`config.js`는 저장소에 포함하지 않습니다. `ai/data/raw/`의 원본 CSV와 통합 유동인구 원본도 현재 제출 파일에 포함되어 있지 않습니다. 따라서 저장된 최종 학습표와 모델로 서비스·재학습은 가능하지만, 원본부터 전체 전처리를 다시 만들려면 해당 원본 자료가 별도로 필요합니다.

`tests/`는 자동 검증 코드로, 앱을 실행하거나 시연하는 데 필요하지는 않습니다. `ai/results/`는 모델 실행 결과를 보관하는 폴더이며, 서버는 시작할 때 `randomforest_model.pkl`과 `randomforest_metrics.csv`를 읽습니다. 예측 내역과 변수 중요도 파일은 모델 평가·설명 자료입니다. 저장소 루트의 빈 `results/` 폴더는 앱에서 사용하지 않으며, Git은 빈 폴더를 추적하지 않습니다.

## 실행하기

### 준비물

- Python 3.13 권장
- 카카오 디벨로퍼스에서 발급한 JavaScript 키
- 최신 브라우저

저장소 루트에 `config.js` 파일을 만들고 키를 설정합니다. [Google AI Studio API 키 페이지](https://aistudio.google.com/apikey)에서 API 키를 생성해 `geminiApiKey`에 입력하세요.

```js
window.APP_CONFIG = {
  kakaoMapAppKey: '발급받은 JavaScript 키',
  webAppOrigin: 'http://your-domain.example',
  geminiApiKey: 'Google AI Studio API 키',
};
```

그다음 프로젝트 루트에서 의존성을 설치하고 서버를 실행합니다.
`webAppOrigin`에는 운영 페이지의 정확한 출처(예: `https://your-domain.example`)를 설정하세요. 이 값은 서버의 상담 API 요청 출처 검사에만 사용되며 브라우저에 전달되지 않습니다.

```bash
python -m pip install -r ai/requirements-training.txt
python ai/src/serve_randomforest.py --frontend .
```

브라우저에서 `http://127.0.0.1:8000`을 엽니다. `config.js`는 `.gitignore`에 포함되어 있으므로 API 키를 저장소에 커밋하지 마세요. Gemini API 키는 서버에서만 읽고 브라우저에 제공되는 설정에서는 제외됩니다. 모델·프로젝트에 따라 무료 사용량이나 결제 조건이 다를 수 있으므로 AI Studio에서 현재 사용량을 확인하세요. 카카오 지도 JavaScript 키는 브라우저에 전달되므로 카카오 디벨로퍼스에서 사용 도메인을 제한해야 합니다.

## 화면에서 할 수 있는 일

- 안양시 지도에서 위치를 고르거나 주소·장소를 검색합니다.
- 지원 업종과 300m, 500m, 1km 반경을 선택해 분석합니다.
- 선택한 업종·반경 안에서 카카오맵 키워드 검색으로 찾은 동종 점포 수와 행정동 유동인구, 연매출 참고 추정치를 확인합니다. 점포 수는 중복을 제거한 검색 결과이며 실제 전체 점포 수와 다를 수 있습니다.
- 가장 가까운 동종 점포를 확인하고 카카오맵으로 이동합니다.
- 후보를 최대 3개까지 브라우저에 저장하고 지도와 지표를 나란히 비교합니다. 저장한 조건을 다시 불러올 수도 있습니다.
- 연령대별 유동인구가 가장 많은 그룹을 확인하고 메뉴 테스트 아이디어를 참고합니다. 이 아이디어는 유동인구를 구매 선호와 동일시하지 않는 가설입니다.
- 입지 분석 리포트 아래의 `챗봇과 상담하기`에서 창업 계획을 입력하면 Gemini가 리포트를 근거로 사용자의 질문에 답합니다. 전체 리포트 요약은 요청한 경우에만 제공하며, 429 요청 한도 오류는 한 번만 재시도하고 기본 모델이 재시도 후에도 503을 반환하면 `gemini-3.5-flash-lite`로 한 번 더 요청합니다. 상담 요청에는 리포트와 사용자가 입력한 대화가 Google Gemini API로 전송되므로 민감한 개인정보는 입력하지 마세요.

세부 업종 선택지는 학습 자료의 산업분류코드에 연결됩니다. 한식 가정식·국/탕, 구이·족발/보쌈, 일식 초밥·돈카츠·라멘/우동, 중식 짜장/짬뽕·마라탕 분류를 해당 상위 업종 코드에 매핑합니다.

## AI가 연매출을 계산하는 방법

모델은 사용자가 찍은 좌표 자체를 바로 랜덤 포레스트에 넣지 않습니다. 서버가 같은 업종과 선택 반경을 가진 관측 상권 자료 중 선택 위치에서 가장 가까운 행을 찾고, 그 행의 입력값으로 예측합니다.

### 1. 학습 목표값

각 상권·업종의 분기별 추정매출을 그 분기 말에 관측한 점포 수로 나눈 뒤, 네 분기의 점포당 참고 매출을 더해 연간 목표값을 만듭니다.

```text
점포당 연매출 참고값
  = Σ(1분기부터 4분기까지)
      분기별 상권·업종 추정매출 ÷ 해당 분기 말 관측 점포 수
```

최종 학습표는 이 연매출 참고값을 목표값으로 사용합니다. 이는 개별 가게의 POS 매출을 모은 값이 아니며, 상권 자료와 점포 수로 만든 비교용 기준입니다.

### 2. 입력 변수

학습 명세에는 다음 16개 입력이 있습니다.

- 업종 코드
- 위도와 경도
- 분석 반경
- 반경 안 전체 음식점 수와 동종 점포 수
- 가장 가까운 동종 점포까지 거리
- 행정동 시간대 평균 유동인구, 저녁 평균 유동인구, 20~30대 비율
- 10대, 20대, 30대, 40대, 50대, 60대 이상별 시간대 평균 유동인구

### 3. 위치와 반경에 맞는 관측 행 선택

지원 반경은 `r ∈ {300, 500, 1000}`미터입니다. 서버는 업종 코드와 반경이 같은 관측 행만 남기고, 각 행의 상권 좌표와 선택 위치 사이의 거리를 하버사인 공식으로 계산합니다.

```text
a = sin²(Δ위도 / 2) + cos(위도₁) × cos(위도₂) × sin²(Δ경도 / 2)
d = 2 × 6,371,008.8m × asin(√a)
```

거리 `d`가 가장 작은 관측 행을 사용하며, 그 행이 선택 위치에서 1km보다 멀면 분석을 중단합니다. 선택한 반경은 입력 변수와 점포 집계에 적용되고, 1km 조건은 사용할 기준 상권을 찾을 수 있는 최대 거리입니다.

화면의 동종 점포 수는 위 모델의 관측 상권 점포 수가 아니라, 선택 위치·업종·반경으로 카카오맵에서 검색한 결과를 페이지별로 모아 중복 제거한 값입니다. 키워드 검색의 범위와 결과 제한 때문에 실제 영업 점포 전체 수를 보장하지는 않습니다. 비교 목록의 기존 저장 후보는 이전 참고값을 새 검색 결과로 오인하지 않도록 점포 수를 비워두며, 다시 분석해 저장하면 갱신됩니다.

### 4. 랜덤 포레스트 예측

수치 입력의 결측치는 학습 데이터 중앙값으로 채우고, 업종 코드는 원-핫 인코딩합니다. 이후 랜덤 포레스트 회귀의 여러 결정 트리가 각각 연매출을 예측하고, 그 평균을 최종 예측값으로 사용합니다.

```text
예측 연매출 = (트리 1의 예측 + 트리 2의 예측 + ... + 트리 T의 예측) ÷ T
```

화면에는 `예측 연매출`을 표시하며, API의 `sales` 값은 참고용 월 환산값으로 `예측 연매출 ÷ 12`입니다. 반경 선택에 따라 같은 위치라도 기준 상권 행과 입력 특성이 달라질 수 있습니다.

## 학습과 평가

다시 학습할 때는 최종 학습표를 사용합니다.

```bash
python ai/src/train_single_model.py
```

학습 스크립트는 상권 ID 단위로 80:20 그룹 분할을 하고, 학습 그룹 안에서 3겹 그룹 교차 검증으로 트리 깊이, 잎 최소 표본 수, 사용할 변수 비율을 고릅니다. 같은 상권의 반경별 행이 학습과 테스트에 나뉘어 들어가지 않게 해, 이미 본 상권을 맞히는 문제를 줄이도록 구성했습니다.

현재 저장된 테스트 성능은 `randomforest_metrics.csv`에 기록되어 있습니다. 테스트 R²는 약 `0.114`, MAE는 약 `224,360,168원`입니다. R²가 낮고 오차가 커서 실제 매출을 정밀하게 맞히는 도구로 볼 수 없습니다. 변수 중요도도 예측 과정에서 변수가 사용된 정도를 보여줄 뿐, 해당 요소가 매출을 직접 증가 또는 감소시킨다는 뜻은 아닙니다.

## API

`serve_randomforest.py`는 정적 웹 파일과 분석 API를 한 주소에서 제공합니다.

```text
GET /api/analysis?latitude=위도&longitude=경도&industry=업종키&radius=반경(m)
```

정상 응답에는 연매출·월 환산값, 모델 기준 동종 점포 수, 유동인구, 기준 상권 정보, 가까운 관측 상권 목록, 연령대 요약이 포함됩니다. 브라우저 화면의 동종 점포 수는 별도로 카카오맵 검색 결과를 사용합니다. 좌표나 업종이 잘못됐거나 안양시 밖 위치를 선택했을 때는 오류 응답을 반환합니다.

## 테스트

Node.js 테스트와 Python 상담 테스트를 각각 실행할 수 있습니다.

```bash
node --test
python -m unittest discover -s tests -p 'test_*.py'
```
