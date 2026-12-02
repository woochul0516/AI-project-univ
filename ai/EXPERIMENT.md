# 안양시 음식점 점포당 연매출 추정

경진대회 최종 모델은 랜덤 포레스트 회귀입니다. 밀당 지도 화면에 붙이려면 [프론트엔드 패치와 실행 방법](integration/README.md)을 참고하세요.

## 서비스 실행과 재학습에 쓰는 파일

| 파일 | 남긴 이유 |
|---|---|
| [`src/serve_randomforest.py`](src/serve_randomforest.py) | 기존 지도 화면의 분석 요청을 받아 저장된 모델 예측값을 반환합니다. |
| [`integration/frontend.patch`](integration/frontend.patch), [연동 가이드](integration/README.md) | 팀원의 완성된 웹앱에 분석 API를 연결하고 실행하는 데 필요합니다. |
| [`results/randomforest_model.pkl`](results/randomforest_model.pkl) | 학습된 전처리와 랜덤 포레스트가 들어 있습니다. 서비스에서 재학습 없이 사용합니다. |
| [`annual_per_store_training.csv`](data/processed/training/annual_per_store_training.csv), [입력 명세](data/processed/training/annual_training_manifest.json) | 서버가 인근 관측 상권을 찾고 모델의 9개 입력을 구성합니다. 재학습에서도 같은 데이터를 사용합니다. |
| [`src/train_single_model.py`](src/train_single_model.py), [`requirements-training.txt`](requirements-training.txt) | 기존 전처리와 80:20 분할로 모델을 다시 학습하는 데 필요합니다. |
| [`results/randomforest_metrics.csv`](results/randomforest_metrics.csv) | 팀원이 기존 학습·테스트 성능을 확인하고 재학습과 비교할 기준입니다. |
| 원본 데이터 및 `.gitattributes` | 약 4.2GB의 원본 CSV 535개와 약 421MB의 통합 유동인구 CSV는 용량 때문에 패키지에서 제외했습니다. LFS 규칙은 `ai/.gitattributes`에 보존했습니다. |

## 재학습

Python 3.13에서 저장소 루트를 기준으로 실행합니다. 예시 명령은 기존 모델과 평가 파일을 보존하도록 새 폴더에 결과를 씁니다.

```bash
python -m pip install -r requirements-training.txt
python src/train_single_model.py --results-dir work/retrained
```

2023·2024년 상권·업종별 682개 기준 표본을 각각 300m·500m·1km 입력으로 확장해 총 2,046행을 학습합니다. 같은 상권 ID에 속한 모든 반경 행은 같은 분할에 남도록 그룹 80:20 평가를 사용하고, 학습 그룹 안의 3겹 그룹 교차 검증으로 트리 깊이와 잎 크기를 고릅니다. 현재 선택값은 `max_depth=6`, `max_features=0.7`, `min_samples_leaf=5`입니다. 교차 검증 R²는 -0.166, 홀드아웃 상권 테스트 R²는 0.114, MAE는 약 2억 2,436만 원입니다. 서비스는 호환되는 학습 모델에서 500m 행만 사용합니다. 테스트 성능은 낮으며, 이 모델이 새 상권에서 평균값보다 안정적으로 좋은 예측을 한다고 보기 어렵습니다.

학습 목표는 상권·업종별 4개 분기 추정매출 합계를 해당 연도의 관측 점포 수로 나눈 **점포당 연매출 참고값**입니다. 입력은 산업분류코드, 위도·경도, 분석 반경, 반경 안의 전체·동종 점포 수와 최근거리, 행정동 평균 유동인구(시간대 자료 평균)·저녁 평균·20~30대 비율, 10대·20대·30대·40대·50대·60대 이상별 시간당 평균 유동인구입니다. 앱은 2024년 인근 동일 업종·500m 반경 대표점의 입력값으로 점포당 연매출을 추정하며, 반경 입력은 500m로 고정합니다.

학습은 포함된 최종 학습표를 사용하므로 원본 자료 없이도 재현할 수 있습니다. 위 수치는 보관된 학습 결과이며, 실행 환경과 라이브러리 버전에 따라 재학습 결과가 달라질 수 있습니다.

## 발표에서 확인할 과정과 결과

1. **원본 수집과 상권 매칭.** 원본 CSV에서 안양시 상권과 매출을 연결했습니다. 원본은 용량 때문에 포함하지 않았지만, [상권 매칭 검산표](data/processed/training/market_audit.csv)에 상권을 포함하거나 제외한 근거를 남겼고, [분기 집계 검산표](data/processed/training/period_audit.csv)에 분기별 점포 관측 여부와 매출 행 수를 기록했습니다. [분기별 상권 매출](data/processed/training/quarterly_market_sales.csv)과 [분기별 점포당 매출](data/processed/training/quarterly_per_store_sales.csv)은 이 단계의 산출물입니다.
2. **목표값과 반경별 경쟁 변수 생성.** 매출이 4분기 모두 있는 상권·업종을 남기고, 연간 추정매출 합계를 해당 연도에 관측한 동종 점포 수로 나눴습니다. [연매출 중간 자료](data/processed/training/annual_per_store_proxy.csv)에는 각 기준 상권의 세 반경별 경쟁 특성과 같은 연매출 참고값이 있습니다. [연매출 검산표](data/processed/training/annual_training_audit.csv)에는 분자·분모와 행정동 매칭 근거가 들어 있습니다.
3. **행정동·연령대 유동인구 결합.** 통합 유동인구 원본은 용량 때문에 포함하지 않았습니다. [월별 행정동 특성](data/processed/training/dong_population_features.csv)과 리포트용 [연령대 요약](data/processed/training/population_age_profiles.csv)을 보관했습니다. 2023년 3월의 누락 하루는 보간하지 않았습니다. 변경 전후 행정동 코드를 대조해 2023·2024년 기준 표본 **682개 모두** 연령대별 특성과 연결했습니다. 행정동은 현재 경계에 맞춰 연결했으므로 과거 경계 모양까지 재현한 자료는 아닙니다.
4. **학습과 결과 해석.** 상권 ID 기준 그룹 분할과 학습 세트 내 그룹 교차 검증을 사용했습니다. [학습·테스트 성능표](results/randomforest_metrics.csv), [테스트 상권 예측값·오차](results/randomforest_predictions.csv), [변수 중요도 표](results/randomforest_feature_importance.csv)와 [발표용 그래프](results/randomforest_feature_importance.png)를 확인할 수 있습니다. 중요도는 모델이 분할에 사용한 정도이며 변수의 인과 효과로 해석할 수 없습니다. 그룹 교차 검증 점수가 음수여서 성능 한계를 함께 설명해야 합니다.
5. **서비스 연결.** [프론트엔드 패치와 API 실행 가이드](integration/README.md)에서 저장된 모델을 지도 화면에 연결하는 방법을 확인할 수 있습니다.

### 전처리 재현 순서

실행 위치는 저장소 루트입니다. 아래 순서는 기본 출력 경로의 중간 자료와 최종 학습 CSV를 다시 생성하므로 별도 체크아웃에서 실행하는 편이 좋습니다. 기존 [팀원 행정동 경계 파일](https://github.com/woochul0516/AI-project-univ/blob/7b0b9939b0b8be6ba5edce07e1d268138589664e/data/geojson/anyang-si.geojson)을 준비합니다.

```bash
python -m pip install -r requirements-training.txt
git lfs pull --include="data/raw/매출/**,data/raw/상권/**,data/raw/상권현황/**,data/processed/안양시_유동인구_2023_2025.csv"
python src/build_training_data.py
python src/build_annual_training_source.py --proxy
python src/prepare_model_data.py --boundary path/to/anyang-si.geojson
```

유동인구 통합 CSV를 원본 36개에서 다시 만들 때는 해당 원본 LFS 자료를 받은 후 `python src/precess_population.py`를 실행합니다. `build_sales_training_pilot.py`는 이름에 파일럿이 들어가지만 분기 매출 코드가 상권 기준과 데이터 키를 이 파일에서 가져오므로 유지합니다.

## 데이터 재생성에 필요한 자료

전체 전처리 코드는 `src/`에 보관했습니다. 원본에서 학습표를 다시 만들려면 원본 저장소의 Git LFS 파일(약 4.2GB)과 통합 유동인구 CSV(약 421MB)를 준비해 각각 `ai/data/raw/`와 `ai/data/processed/` 아래에 두어야 합니다. 이 자료들은 제출 패키지에 포함하지 않았으므로, 현재 패키지만으로 전체 전처리 과정을 처음부터 실행할 수는 없습니다. 이미 생성된 파생 자료와 최종 학습표를 검토하거나 최종 학습표로 재학습하는 데는 원본이 필요하지 않습니다.
