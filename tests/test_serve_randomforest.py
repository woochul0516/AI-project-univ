from functools import partial
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import sys
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ai" / "src"))

from serve_randomforest import Handler, is_allowed_origin  # noqa: E402


class FixedRadiusPredictor:
    def __init__(self):
        self.calls = []

    def predict(self, latitude, longitude, industry):
        self.calls.append((latitude, longitude, industry))
        return {"status": "success", "sales": 1000, "radius": 500}


class FixedRadiusApiTests(unittest.TestCase):
    def setUp(self):
        self.predictor = FixedRadiusPredictor()
        handler = partial(
            Handler,
            directory=str(Path(__file__).resolve().parents[1]),
            predictor=self.predictor,
        )
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, query):
        connection = HTTPConnection("127.0.0.1", self.server.server_port)
        connection.request("GET", f"/api/analysis?{query}")
        response = connection.getresponse()
        body = response.read()
        connection.close()
        return response.status, body

    def test_api_uses_500m_without_a_radius_and_rejects_other_radii(self):
        status, _ = self.request("latitude=37.39&longitude=126.95&industry=cafe")
        self.assertEqual(status, 200)

        status, _ = self.request("latitude=37.39&longitude=126.95&industry=cafe&radius=300")
        self.assertEqual(status, 400)

        status, body = self.request("latitude=37.39&longitude=126.95&industry=cafe&radius=500")
        self.assertEqual(status, 200)
        self.assertEqual(self.predictor.calls, [(37.39, 126.95, "cafe")] * 2)
        self.assertEqual(json.loads(body)["radius"], 500)


class OriginPolicyTests(unittest.TestCase):
    def test_allows_local_origin_only_on_the_application_port(self):
        self.assertTrue(is_allowed_origin("http://localhost:8000", 8000))
        self.assertFalse(is_allowed_origin("http://localhost:8001", 8000))
        self.assertFalse(is_allowed_origin("https://localhost:8000", 8000))

    def test_allows_only_the_configured_public_origin(self):
        allowed_origin = "http://room404.iptime.org"
        self.assertTrue(is_allowed_origin(allowed_origin, 8000, allowed_origin))
        self.assertFalse(is_allowed_origin("http://attacker.example", 8000, allowed_origin))
        self.assertFalse(is_allowed_origin("https://room404.iptime.org", 8000, allowed_origin))
        self.assertFalse(is_allowed_origin("http://room404.iptime.org/path", 8000, allowed_origin))

    def test_keeps_requests_without_an_origin_header_compatible(self):
        self.assertTrue(is_allowed_origin(None, 8000))


if __name__ == "__main__":
    unittest.main()
