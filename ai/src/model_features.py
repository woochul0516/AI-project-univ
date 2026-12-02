"""Feature transformations shared by Random Forest training and serving."""

import numpy as np
import pandas as pd


AGE_FEATURES = (
    "행정동_10대_시간대평균_유동인구",
    "행정동_20대_시간대평균_유동인구",
    "행정동_30대_시간대평균_유동인구",
    "행정동_40대_시간대평균_유동인구",
    "행정동_50대_시간대평균_유동인구",
    "행정동_60대 이상_시간대평균_유동인구",
)
DERIVED_FEATURES = (
    "유동인구_1천명당_동종점포수",
    "동종점포당_유동인구",
    "전체음식점_중_동종점포비율",
    "전체음식점_제곱km당밀도",
    "동종점포_제곱km당밀도",
    "저녁_유동인구구성비",
    *(f"{name.removeprefix('행정동_').removesuffix('_시간대평균_유동인구')}_유동인구구성비"
      for name in AGE_FEATURES),
)


def identity_features(frame):
    return frame


def add_derived_features(frame):
    result = frame.copy()
    population = result["행정동_시간대평균_유동인구"].replace(0, np.nan)
    evening = result["행정동_저녁시간대평균_유동인구"]
    restaurants = result["반경내_음식점수"].replace(0, np.nan)
    competitors = result["반경내_동종점포수"]
    area_km2 = np.pi * (result["분석반경_m"] / 1000) ** 2
    age_total = result[list(AGE_FEATURES)].sum(axis=1).replace(0, np.nan)

    result["유동인구_1천명당_동종점포수"] = competitors / (population / 1000)
    result["동종점포당_유동인구"] = population / competitors.replace(0, np.nan)
    result["전체음식점_중_동종점포비율"] = competitors / restaurants
    result["전체음식점_제곱km당밀도"] = result["반경내_음식점수"] / area_km2
    result["동종점포_제곱km당밀도"] = competitors / area_km2
    result["저녁_유동인구구성비"] = evening / population
    for column in AGE_FEATURES:
        age_group = column.removeprefix("행정동_").removesuffix("_시간대평균_유동인구")
        result[f"{age_group}_유동인구구성비"] = result[column] / age_total
    return result
