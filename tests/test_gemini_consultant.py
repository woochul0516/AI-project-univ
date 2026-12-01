import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError, URLError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ai" / "src"))

from gemini_consultant import (  # noqa: E402
    ConsultantError,
    FALLBACK_GEMINI_URL,
    GEMINI_URL,
    load_gemini_api_key,
    load_web_app_origin,
    public_config_source,
    request_consultation,
)


def consultation_payload():
    return {
        "context": {
            "location": "범계역 일대",
            "industryCode": "korean-soup",
            "industryName": "한식 · 국밥·탕",
            "radius": 500,
        },
        "analysis": {
            "mock": False,
            "annual_sales": 120000000,
            "competitor_count": 7,
            "foot_traffic": 1200,
            "peer_benchmark": {"annual_sales_percentile": 55},
            "age_profile": None,
            "nearby_markets": [],
        },
        "report": {
            "mock": False,
            "sections": [{"title": "동종 상권 비교", "text": "관측 상권 자료를 참고합니다."}],
        },
        "messages": [
            {"role": "user", "text": "저녁 포장 중심으로 운영하고 싶어요."},
            {"role": "assistant", "text": "포장 메뉴를 별도로 구성해 볼 수 있습니다."},
            {"role": "user", "text": "예산은 3000만 원 정도예요."},
        ],
    }


class FakeResponse:
    def __init__(self, value):
        self.value = value

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self):
        return json.dumps(self.value, ensure_ascii=False).encode("utf-8")


class GeminiConsultantTests(unittest.TestCase):
    def test_server_reads_gemini_key_but_public_config_only_contains_kakao_key(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.js"
            config.write_text(
                "window.APP_CONFIG = {\n"
                "  kakaoMapAppKey: 'public-map-key',\n"
                "  webAppOrigin: 'http://room404.iptime.org',\n"
                "  geminiApiKey: 'private-test-key',\n"
                "};\n",
                encoding="utf-8",
            )

            public_source = public_config_source(config)

            self.assertEqual(load_gemini_api_key(config), "private-test-key")
            self.assertIn("public-map-key", public_source)
            self.assertNotIn("geminiApiKey", public_source)
            self.assertNotIn("webAppOrigin", public_source)
            self.assertEqual(load_web_app_origin(config), "http://room404.iptime.org")
            self.assertNotIn("private-test-key", public_source)

    def test_request_uses_report_context_and_extracts_gemini_reply(self):
        captured = {}

        def fake_opener(request, timeout):
            captured["request"] = request
            captured["timeout"] = timeout
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "리포트 근거를 반영한 상담입니다."}]},
                }],
            })

        result = request_consultation(
            consultation_payload(),
            "test-gemini-api-key",
            opener=fake_opener,
        )
        request = captured["request"]
        request_body = json.loads(request.data)
        auth_headers = {
            name.lower(): value
            for name, value in request.header_items()
        }
        conversation = request_body["contents"]
        first_turn = conversation[0]["parts"][0]["text"]
        system_instruction = request_body["systemInstruction"]["parts"][0]["text"]

        self.assertEqual(result["reply"], "리포트 근거를 반영한 상담입니다.")
        self.assertEqual(captured["timeout"], 90)
        self.assertEqual(
            request.full_url,
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
        )
        self.assertEqual(auth_headers["x-goog-api-key"], "test-gemini-api-key")
        self.assertIn("annual_sales_reference_won", first_turn)
        self.assertIn("동종 상권 비교", first_turn)
        self.assertIn("저녁 포장 중심", first_turn)
        self.assertEqual(
            [turn["role"] for turn in conversation],
            ["user", "model", "user"],
        )
        self.assertEqual(request_body["generationConfig"]["maxOutputTokens"], 4096)
        self.assertIn("금액을 가정하거나 예산 활용 항목을 만들지 마세요", system_instruction)
        self.assertIn("반경이 300m가 아니면 300m 점포 수라고 부르지 마세요", system_instruction)
        self.assertIn("실제 매출·순이익·성공 가능성", system_instruction)
        self.assertIn("확인된 사실과 제안·가설은 표현으로 구분", system_instruction)
        self.assertIn("가장 최근 사용자 메시지의 질문이나 요청을 최우선", system_instruction)
        self.assertIn("리포트 전체를 다시 요약하거나", system_instruction)
        self.assertIn("전체 리포트나 종합 컨설팅을 명시적으로 요청받은 경우에만", system_instruction)

    def test_mock_reports_and_invalid_radii_cannot_be_sent_for_consultation(self):
        payload = consultation_payload()
        payload["analysis"]["mock"] = True
        with self.assertRaises(ConsultantError) as error:
            request_consultation(
                payload,
                "test-gemini-api-key",
                opener=lambda *_args, **_kwargs: None,
            )
        self.assertEqual(error.exception.status_code, 422)

        payload = consultation_payload()
        payload["context"]["radius"] = 250
        with self.assertRaises(ConsultantError) as error:
            request_consultation(
                payload,
                "test-gemini-api-key",
                opener=lambda *_args, **_kwargs: None,
            )
        self.assertEqual(error.exception.status_code, 400)

    def test_api_authentication_errors_are_actionable_without_exposing_provider_details(self):
        attempts = 0

        def reject_request(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            raise HTTPError("https://example.invalid", 403, "Forbidden", None, None)

        with self.assertRaises(ConsultantError) as error:
            request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=reject_request,
            )
        self.assertEqual(error.exception.status_code, 502)
        self.assertIn("geminiApiKey", str(error.exception))
        self.assertEqual(attempts, 1)

    def test_payment_required_error_is_actionable(self):
        attempts = 0

        def payment_required(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            raise HTTPError("https://example.invalid", 402, "Payment Required", None, None)

        with self.assertRaises(ConsultantError) as error:
            request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=payment_required,
            )

        self.assertEqual(error.exception.status_code, 402)
        self.assertIn("결제 또는 크레딧", str(error.exception))
        self.assertEqual(attempts, 1)

    def test_bad_request_is_not_retried(self):
        attempts = 0

        def reject_request(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            raise HTTPError("https://example.invalid", 400, "Bad Request", None, None)

        with self.assertRaises(ConsultantError) as error:
            request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=reject_request,
            )

        self.assertEqual(error.exception.status_code, 502)
        self.assertEqual(attempts, 1)

    def test_missing_gemini_api_key_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.js"
            config.write_text(
                "window.APP_CONFIG = {\n"
                "  geminiApiKey: '',\n"
                "};\n",
                encoding="utf-8",
            )
            with self.assertRaises(ConsultantError) as error:
                load_gemini_api_key(config)
        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("geminiApiKey", str(error.exception))

        with self.assertRaises(ConsultantError) as error:
            request_consultation(consultation_payload(), "")
        self.assertEqual(error.exception.status_code, 503)

    def test_temporary_service_unavailable_retries_once(self):
        attempts = 0

        def recover_request(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise HTTPError("https://example.invalid", 503, "Unavailable", None, None)
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "다시 연결해 생성한 상담입니다."}]},
                }],
            })

        with patch("gemini_consultant.time.sleep") as sleep, patch(
            "gemini_consultant.random.uniform", return_value=0,
        ):
            result = request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=recover_request,
            )

        self.assertEqual(attempts, 2)
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [1])
        self.assertEqual(result["reply"], "다시 연결해 생성한 상담입니다.")

    def test_rate_limit_retries_once(self):
        attempts = 0

        def recover_request(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise HTTPError("https://example.invalid", 429, "Rate limited", None, None)
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "다시 연결해 생성한 상담입니다."}]},
                }],
            })

        with patch("gemini_consultant.time.sleep"), patch(
            "gemini_consultant.random.uniform", return_value=0,
        ):
            result = request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=recover_request,
            )

        self.assertEqual(attempts, 2)
        self.assertEqual(result["reply"], "다시 연결해 생성한 상담입니다.")

    def test_primary_rate_limit_retries_then_fallback_succeeds(self):
        request_urls = []

        def rate_limit_primary_then_fallback(request, **_kwargs):
            request_urls.append(request.full_url)
            if request.full_url == GEMINI_URL:
                raise HTTPError("https://example.invalid", 429, "Rate limited", None, None)
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "Lite 모델로 이어간 상담입니다."}]},
                }],
            })

        with patch("gemini_consultant.time.sleep"), patch(
            "gemini_consultant.random.uniform", return_value=0,
        ):
            result = request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=rate_limit_primary_then_fallback,
            )

        self.assertEqual(request_urls, [GEMINI_URL] * 2 + [FALLBACK_GEMINI_URL])
        self.assertEqual(result["reply"], "Lite 모델로 이어간 상담입니다.")

    def test_persistent_rate_limit_stops_after_fallback(self):
        attempts = 0
        request_urls = []

        def rate_limited_request(request, **_kwargs):
            nonlocal attempts
            attempts += 1
            request_urls.append(request.full_url)
            raise HTTPError("https://example.invalid", 429, "Rate limited", None, None)

        with patch("gemini_consultant.time.sleep") as sleep, patch(
            "gemini_consultant.random.uniform", return_value=0,
        ), self.assertRaises(ConsultantError) as error:
            request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=rate_limited_request,
            )

        self.assertEqual(attempts, 3)
        self.assertEqual(request_urls, [GEMINI_URL] * 2 + [FALLBACK_GEMINI_URL])
        self.assertEqual([call.args[0] for call in sleep.call_args_list], [1])
        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("요청 한도에 도달했습니다", str(error.exception))

    def test_request_timeout_retries_once(self):
        attempts = 0

        def recover_request(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise HTTPError("https://example.invalid", 408, "Request Timeout", None, None)
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "시간 초과 후 다시 연결했습니다."}]},
                }],
            })

        with patch("gemini_consultant.time.sleep"), patch(
            "gemini_consultant.random.uniform", return_value=0,
        ):
            result = request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=recover_request,
            )

        self.assertEqual(attempts, 2)
        self.assertEqual(result["reply"], "시간 초과 후 다시 연결했습니다.")

    def test_network_error_retries_once(self):
        attempts = 0

        def recover_request(*_args, **_kwargs):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise URLError("temporary network issue")
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "네트워크 재시도에 성공했습니다."}]},
                }],
            })

        with patch("gemini_consultant.time.sleep"), patch(
            "gemini_consultant.random.uniform", return_value=0,
        ):
            result = request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=recover_request,
            )

        self.assertEqual(attempts, 2)
        self.assertEqual(result["reply"], "네트워크 재시도에 성공했습니다.")

    def test_service_unavailable_uses_all_retries(self):
        attempts = 0
        request_urls = []

        def unavailable_request(request, **_kwargs):
            nonlocal attempts
            attempts += 1
            request_urls.append(request.full_url)
            raise HTTPError("https://example.invalid", 503, "Unavailable", None, None)

        with patch("gemini_consultant.time.sleep") as sleep, patch(
            "gemini_consultant.random.uniform", return_value=0,
        ), self.assertRaises(ConsultantError) as error:
            request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=unavailable_request,
            )

        self.assertEqual(attempts, 6)
        self.assertEqual(request_urls[:5], [GEMINI_URL] * 5)
        self.assertEqual(request_urls[5], FALLBACK_GEMINI_URL)
        self.assertEqual(
            [call.args[0] for call in sleep.call_args_list],
            [1, 2, 4, 8],
        )
        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("일시적으로 응답하지 않습니다", str(error.exception))

    def test_primary_model_503_retries_then_fallback_succeeds(self):
        request_urls = []

        def fail_primary_then_fallback(request, **_kwargs):
            request_urls.append(request.full_url)
            if request.full_url == GEMINI_URL:
                raise HTTPError("https://example.invalid", 503, "Unavailable", None, None)
            return FakeResponse({
                "candidates": [{
                    "content": {"parts": [{"text": "Lite 모델로 이어간 상담입니다."}]},
                }],
            })

        with patch("gemini_consultant.time.sleep"), patch(
            "gemini_consultant.random.uniform", return_value=0,
        ):
            result = request_consultation(
                consultation_payload(),
                "test-gemini-api-key",
                opener=fail_primary_then_fallback,
            )

        self.assertEqual(request_urls, [GEMINI_URL] * 5 + [FALLBACK_GEMINI_URL])
        self.assertEqual(result["reply"], "Lite 모델로 이어간 상담입니다.")


if __name__ == "__main__":
    unittest.main()
