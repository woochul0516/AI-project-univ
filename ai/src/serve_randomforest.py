"""Serve the competition frontend and the saved Random Forest on one origin."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import pickle
from urllib.parse import parse_qs, urlsplit

import numpy as np
import pandas as pd
from shapely.geometry import Point, shape
from shapely.ops import unary_union
from gemini_consultant import (
    ConsultantError,
    load_gemini_api_key,
    load_web_app_origin,
    public_config_source,
    request_consultation,
)

ROOT = Path(__file__).resolve().parents[1]
TRAINING = ROOT / "data/processed/training"
CODE = "산업분류코드"
COORDS = ["위도", "경도"]
MONTHS_PER_YEAR = 12
MAX_DISTANCE_M = 1000
ANALYSIS_RADIUS_M = 500
EARTH_RADIUS_M = 6371008.8
MAX_CHAT_REQUEST_BYTES = 256 * 1024
ANNUAL_TARGET = "점포당_연매출_참고값"
AGE_GROUP_COLUMNS = {
    "10대": "행정동_10대_시간대평균_유동인구",
    "20대": "행정동_20대_시간대평균_유동인구",
    "30대": "행정동_30대_시간대평균_유동인구",
    "40대": "행정동_40대_시간대평균_유동인구",
    "50대": "행정동_50대_시간대평균_유동인구",
    "60대 이상": "행정동_60대 이상_시간대평균_유동인구",
}


def market_id_key(value):
    value = str(value).strip()
    try:
        return str(int(value))
    except ValueError:
        return value


# 세부 메뉴를 학습 데이터의 한국표준산업분류 단위로 연결한다.
INDUSTRY_CODES = {
    "korean-home-meal": "56111",
    "korean-soup": "56111",
    "korean-grill": "56113",
    "korean-jokbal-bossam": "56113",
    "japanese-sushi": "56122",
    "japanese-tonkatsu": "56122",
    "japanese-ramen-udon": "56122",
    "chinese-jajang-jjamppong": "56121",
    "chinese-malatang": "56121",
}


def percentile_rank(values, value):
    valid = pd.to_numeric(values, errors="coerce").dropna().to_numpy(dtype=float)
    if len(valid) < 5:
        return None
    below = np.count_nonzero(valid < value)
    equal = np.count_nonzero(valid == value)
    return int(round((below + equal / 2) / len(valid) * 100))


def _origin_parts(origin):
    if not isinstance(origin, str) or not origin:
        return None
    try:
        parsed = urlsplit(origin)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
        ):
            return None
        port = parsed.port
    except ValueError:
        return None
    if port is None:
        port = 80 if parsed.scheme == "http" else 443
    return parsed.scheme, parsed.hostname.rstrip(".").lower(), port


def is_allowed_origin(origin, server_port, web_app_origin=None):
    if origin is None:
        return True
    requested_origin = _origin_parts(origin)
    if requested_origin is None:
        return False
    configured_origin = _origin_parts(web_app_origin)
    if configured_origin is not None and requested_origin == configured_origin:
        return True
    scheme, hostname, port = requested_origin
    return (
        scheme == "http"
        and hostname in {"localhost", "127.0.0.1", "::1"}
        and port == server_port
    )


class Predictor:
    def __init__(self, frontend):
        boundary = frontend / "data/geojson/anyang-si.geojson"
        geojson = json.loads(boundary.read_text(encoding="utf-8-sig"))
        self.area = unary_union([shape(item["geometry"]) for item in geojson["features"]])
        manifest = json.loads((TRAINING / "annual_training_manifest.json").read_text(encoding="utf-8-sig"))
        self.features = manifest["feature_columns"]
        data = pd.read_csv(
            TRAINING / "annual_per_store_training.csv",
            dtype={"상권ID": object, CODE: object},
        )
        audit = pd.read_csv(
            TRAINING / "annual_training_audit.csv",
            dtype={"상권ID": object, CODE: object, "행정동코드": object, "특성_점포기준연월": object},
        )
        market_names = pd.read_csv(TRAINING / "market_audit.csv", dtype={"상권ID": object})
        self.market_names = {
            market_id_key(market_id): str(name).strip()
            for market_id, name in zip(market_names["상권ID"], market_names["상권명"])
        }
        audit_keys = ["기준연도", "상권ID", CODE, "분석반경_m"]
        data = data.merge(
            audit[[*audit_keys, "행정동코드", "특성_점포기준연월"]],
            on=audit_keys,
            how="left",
            validate="one_to_one",
        )
        if data[["행정동코드", "특성_점포기준연월"]].isna().any().any():
            raise ValueError("모델 상권의 행정동·유동인구 기준월을 확인할 수 없습니다.")
        self.year = int(data["기준연도"].max())
        self.data = data.loc[data["기준연도"].eq(self.year)].reset_index(drop=True)
        profiles = pd.read_csv(
            TRAINING / "population_age_profiles.csv",
            dtype={"행정동코드": object, "특성_점포기준연월": object},
        )
        self.age_profiles = {
            (str(profile["특성_점포기준연월"]), str(profile["행정동코드"])): profile
            for _, profile in profiles.iterrows()
        }
        with (ROOT / "results/randomforest_model.pkl").open("rb") as source:
            self.model = pickle.load(source)
        metrics = pd.read_csv(ROOT / "results/randomforest_metrics.csv", encoding="utf-8-sig")
        test_metrics = metrics.loc[metrics["split"].eq("test")]
        if len(test_metrics) != 1:
            raise ValueError("랜덤 포레스트 테스트 성능 자료를 찾을 수 없습니다.")
        test = test_metrics.iloc[0]
        self.model_evaluation = {
            "split": "group_80_20",
            "test_rows": int(test["rows"]),
            "r2": float(test["r2"]),
            "mae_annual": float(test["mae"]),
        }
        trained_codes = self.model.named_steps["preprocessor"].named_transformers_[
            "categorical"
        ].named_steps["encoder"].categories_[0]
        if not set(INDUSTRY_CODES.values()).issubset(set(trained_codes) & set(self.data[CODE])):
            raise ValueError("업종 매핑과 학습 모델 또는 관측 자료가 일치하지 않습니다.")
        # 입력은 고정된 관측 행이므로 모든 대표점의 모델 추론을 시작할 때 한 번만 수행한다.
        self.annual_sales = self.model.predict(self.data[self.features])

    def predict(self, latitude, longitude, industry):
        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            raise ValueError("유효한 지도 위치를 선택해 주세요.")
        code = INDUSTRY_CODES.get(industry)
        if code is None:
            raise ValueError("선택한 업종의 학습 자료가 없습니다. 한식·일식·중식의 지원 업종을 선택해 주세요.")
        if not self.area.covers(Point(longitude, latitude)):
            raise ValueError("안양시 안의 위치를 선택해 주세요.")

        candidates = self.data.loc[
            self.data[CODE].eq(code) & self.data["분석반경_m"].eq(ANALYSIS_RADIUS_M)
        ]
        points = np.radians(candidates[COORDS].to_numpy(dtype=float))
        lat, lon = np.radians([latitude, longitude])
        delta_lat = (points[:, 0] - lat) / 2
        delta_lon = (points[:, 1] - lon) / 2
        haversine = np.sin(delta_lat)**2 + np.cos(lat) * np.cos(points[:, 0]) * np.sin(delta_lon)**2
        distances = 2 * EARTH_RADIUS_M * np.arcsin(np.sqrt(np.clip(haversine, 0, 1)))
        nearest = int(distances.argmin())
        if distances[nearest] > MAX_DISTANCE_M:
            raise ValueError("1km 안에 같은 업종의 관측 상권이 없습니다. 다른 위치를 선택해 주세요.")
        row = candidates.iloc[nearest]
        annual = float(self.annual_sales[row.name])
        age_profile = self.age_profiles.get((str(row["특성_점포기준연월"]), str(row["행정동코드"])))
        age_profile_result = None
        if age_profile is not None:
            age_values = {group: float(age_profile[column]) for group, column in AGE_GROUP_COLUMNS.items()}
            age_total = sum(age_values.values())
            if age_total > 0:
                top_age_group = max(age_values, key=age_values.get)
                age_profile_result = {
                    "district_name": str(age_profile["ADMI_NM"]),
                    "month": str(row["특성_점포기준연월"]),
                    "dominant_age_group": top_age_group,
                    "hourly_average": round(age_values[top_age_group], 1),
                    "share_percent": round(age_values[top_age_group] / age_total * 100, 1),
                }
        nearby_markets = candidates.loc[distances <= MAX_DISTANCE_M].copy()
        nearby_markets["_distance_m"] = distances[distances <= MAX_DISTANCE_M]
        nearby_markets = nearby_markets.sort_values("_distance_m")
        peers = candidates
        peer_benchmark = {
            "year": self.year,
            "sample_count": int(len(peers)),
            "annual_sales_percentile": percentile_rank(peers[ANNUAL_TARGET], annual),
            "competitor_count_percentile": percentile_rank(peers["반경내_동종점포수"], row["반경내_동종점포수"]),
            "foot_traffic_percentile": percentile_rank(peers["행정동_시간대평균_유동인구"], row["행정동_시간대평균_유동인구"]),
        }
        return {
            "status": "success",
            "sales": annual / MONTHS_PER_YEAR,
            "annual_sales": annual,
            "competitor_count": int(row["반경내_동종점포수"]),
            "foot_traffic": float(row["행정동_시간대평균_유동인구"]),
            "age_profile": age_profile_result,
            "accessibility_score": None,
            "reference_year": self.year,
            "reference_distance_m": round(float(distances[nearest])),
            "reference_market_id": str(row["상권ID"]),
            "reference_market_name": self.market_names.get(market_id_key(row["상권ID"]), "상권명 자료 없음"),
            "reference_latitude": float(row[COORDS[0]]),
            "reference_longitude": float(row[COORDS[1]]),
            "nearby_markets": [
                {
                    "market_id": str(market["상권ID"]),
                    "market_name": self.market_names.get(market_id_key(market["상권ID"]), "상권명 자료 없음"),
                    "latitude": float(market[COORDS[0]]),
                    "longitude": float(market[COORDS[1]]),
                    "distance_m": round(float(market["_distance_m"])),
                    "competitor_count": int(market["반경내_동종점포수"]),
                }
                for _, market in nearby_markets.iterrows()
            ],
            "peer_benchmark": peer_benchmark,
            "model_evaluation": self.model_evaluation,
            "radius": ANALYSIS_RADIUS_M,
            "mock": False,
        }


class Handler(SimpleHTTPRequestHandler):
    web_paths = {
        "/", "/index.html", "/styles.css", "/config.js", "/app.js",
        "/analysis-model.mjs", "/chatbot-model.mjs", "/geo-boundary.mjs",
        "/nearby-store-model.mjs",
        "/assets/guide-location.svg", "/assets/guide-map.svg",
        "/data/geojson/anyang-si.geojson", "/data/geojson/anyang-commercial-areas.geojson",
    }

    def send_head(self):
        path = urlsplit(self.path).path
        target = Path(self.translate_path(path)).resolve()
        if path not in self.web_paths or not target.is_relative_to(Path(self.directory)):
            self.send_error(404)
            return None
        return super().send_head()

    def __init__(self, *args, predictor, **kwargs):
        self.predictor = predictor
        super().__init__(*args, **kwargs)

    def do_GET(self):
        request = urlsplit(self.path)
        if request.path == "/config.js":
            source = public_config_source(Path(self.directory) / "config.js")
            if source is not None:
                body = source.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
        if request.path != "/api/analysis":
            return super().do_GET()

        params = parse_qs(request.query)
        status = 200
        try:
            latitude = float(params["latitude"][0])
            longitude = float(params["longitude"][0])
            industry = params["industry"][0]
        except (KeyError, ValueError):
            status, result = 400, {"error": "좌표와 업종을 확인해 주세요."}
        else:
            requested_radius = params.get("radius")
            if requested_radius:
                try:
                    radius = int(requested_radius[0])
                except ValueError:
                    status, result = 400, {"error": "분석 반경은 500m로 고정되어 있습니다."}
                else:
                    if radius != ANALYSIS_RADIUS_M:
                        status, result = 400, {"error": "분석 반경은 500m로 고정되어 있습니다."}
            if status == 200:
                try:
                    result = self.predictor.predict(latitude, longitude, industry)
                except ValueError as error:
                    status, result = 422, {"error": str(error)}

        body = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, status, result):
        body = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _is_allowed_origin(self):
        return is_allowed_origin(
            self.headers.get("Origin"),
            self.server.server_port,
            load_web_app_origin(Path(self.directory) / "config.js"),
        )

    def do_POST(self):
        if urlsplit(self.path).path != "/api/chat":
            self.send_error(404)
            return
        if not self._is_allowed_origin():
            self._send_json(403, {"error": "허용된 웹 앱 주소에서만 상담 API를 사용할 수 있습니다."})
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "상담 요청 크기를 확인해 주세요."})
            return
        if content_length <= 0:
            self._send_json(400, {"error": "상담 내용을 입력해 주세요."})
            return
        if content_length > MAX_CHAT_REQUEST_BYTES:
            self._send_json(413, {"error": "상담 내용이 너무 깁니다. 메시지를 나누어 보내 주세요."})
            return
        try:
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"error": "상담 요청 형식이 올바르지 않습니다."})
            return
        try:
            api_key = load_gemini_api_key(Path(self.directory) / "config.js")
            result = request_consultation(payload, api_key)
        except ConsultantError as error:
            self._send_json(error.status_code, {"error": str(error)})
            return
        self._send_json(200, result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend", required=True, type=Path, help="패치를 적용한 웹앱 경로")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    frontend = args.frontend.resolve()
    if not (frontend / "index.html").is_file():
        parser.error("--frontend에 웹앱 루트 경로를 지정하세요.")
    handler = partial(Handler, directory=str(frontend), predictor=Predictor(frontend))
    with ThreadingHTTPServer((args.host, args.port), handler) as server:
        print(f"http://{args.host}:{server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
