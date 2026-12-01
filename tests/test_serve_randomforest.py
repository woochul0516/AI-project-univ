import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ai" / "src"))

from serve_randomforest import is_allowed_origin  # noqa: E402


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
