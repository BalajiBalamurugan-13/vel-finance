import base64
import json
import os
import re
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

os.environ.setdefault("SUPABASE_URL", "https://example-dl.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "sb_secret_test_placeholder")
os.environ.setdefault("DL_ALLOWED_EMAILS", "me@family.test,father@family.test,mother@family.test")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend import main as dl_main
from backend.services import auth as auth_svc


def _fake_jwt(exp_offset: int = 3600, sub: str = "user-1") -> str:
    header = base64.urlsafe_b64encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    payload = base64.urlsafe_b64encode(
        json.dumps({"sub": sub, "exp": int(time.time()) + exp_offset}).encode()
    ).rstrip(b"=").decode()
    return f"{header}.{payload}.sig"


def _mock_http_response(status_code: int, payload: dict) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    return resp


class _MockClientCM:
    def __init__(self, handler):
        self.handler = handler

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def get(self, url, headers=None):
        return self.handler("GET", url, headers, None)

    def post(self, url, headers=None, json=None):
        return self.handler("POST", url, headers, json)


class TestR4AuthUnitAndRouteProtection(unittest.TestCase):
    ENV = {
        "DL_SUPABASE_URL": "https://example-dl.supabase.co",
        "DL_SUPABASE_AUTH_KEY": "sb_publishable_test_key",
        "DL_SUPABASE_SECRET_KEY": "sb_secret_test_key",
        "DL_ALLOWED_EMAILS": "me@family.test, father@family.test , mother@family.test",
    }

    def setUp(self):
        self.client = TestClient(dl_main.app)

    def test_public_endpoints_accessible_without_token(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.get("/health").status_code, 200)
        self.assertEqual(self.client.head("/health").status_code, 200)

    def test_docs_and_openapi_disabled_in_production(self):
        import importlib
        with patch.dict(os.environ, {"DL_ENV": "production"}, clear=False):
            reloaded = importlib.reload(dl_main)
            prod_client = TestClient(reloaded.app)
            self.assertEqual(prod_client.get("/openapi.json").status_code, 404)
            self.assertEqual(prod_client.get("/docs").status_code, 404)
            self.assertEqual(prod_client.get("/redoc").status_code, 404)
        # Restore module state for subsequent tests
        importlib.reload(dl_main)

    def test_every_non_public_route_rejects_missing_token_with_401(self):
        public_paths = {
            ("GET", "/"),
            ("GET", "/health"),
            ("HEAD", "/health"),
            ("POST", "/auth/login"),
            ("POST", "/auth/refresh"),
            ("POST", "/auth/logout"),
            ("GET", "/openapi.json"),
            ("HEAD", "/openapi.json"),
            ("GET", "/docs"),
            ("HEAD", "/docs"),
            ("GET", "/docs/oauth2-redirect"),
            ("HEAD", "/docs/oauth2-redirect"),
            ("GET", "/redoc"),
            ("HEAD", "/redoc"),
        }
        protected_checked = 0
        with patch.dict(os.environ, self.ENV, clear=False):
            for route in dl_main.app.routes:
                path = getattr(route, "path", None)
                methods = getattr(route, "methods", None) or set()
                if not path:
                    continue
                for method in methods:
                    if method == "OPTIONS" or (method, path) in public_paths:
                        continue
                    test_path = re.sub(r"\{[^}]+\}", "1", path)
                    resp = self.client.request(method, test_path)
                    self.assertEqual(
                        resp.status_code,
                        401,
                        f"Expected 401 for unauthenticated {method} {path}, got {resp.status_code}",
                    )
                    protected_checked += 1
        # Confirm we checked all 40 financial/customer/place/report endpoints + /auth/me
        self.assertGreaterEqual(protected_checked, 40)

    def test_invalid_malformed_and_expired_tokens_rejected_401(self):
        with patch.dict(os.environ, self.ENV, clear=False):
            for bad_header in [
                {"Authorization": "Basic abcdef"},
                {"Authorization": "Bearer not-a-jwt"},
                {"Authorization": f"Bearer {_fake_jwt(exp_offset=-60)}"},
            ]:
                resp = self.client.get("/auth/me", headers=bad_header)
                self.assertEqual(resp.status_code, 401, f"Failed for header {bad_header}")

    def test_fail_closed_when_auth_config_missing(self):
        for missing_var in ("DL_ALLOWED_EMAILS",):
            env = dict(self.ENV)
            env[missing_var] = "   "
            with patch.dict(os.environ, env, clear=False):
                self.assertEqual(
                    self.client.get("/customers/", headers={"Authorization": f"Bearer {_fake_jwt()}"}).status_code,
                    503,
                )
                self.assertEqual(
                    self.client.post("/auth/login", json={"email": "me@family.test", "password": "secret"}).status_code,
                    503,
                )

    def test_modern_publishable_and_legacy_key_headers(self):
        # Modern sb_publishable_* key must NOT be placed in Authorization Bearer header
        h_mod = auth_svc._build_supabase_headers("sb_publishable_abc123")
        self.assertEqual(h_mod["apikey"], "sb_publishable_abc123")
        self.assertNotIn("Authorization", h_mod)

        # Modern sb_secret_* key must NOT be placed in Authorization Bearer header
        h_sec = auth_svc._build_supabase_headers("sb_secret_xyz789")
        self.assertEqual(h_sec["apikey"], "sb_secret_xyz789")
        self.assertNotIn("Authorization", h_sec)

        # User access token overrides Authorization
        h_user = auth_svc._build_supabase_headers("sb_publishable_abc123", user_access_token="tok.abc.def")
        self.assertEqual(h_user["Authorization"], "Bearer tok.abc.def")

        # Legacy JWT key sends both apikey and Authorization
        legacy_jwt = _fake_jwt(exp_offset=9999)
        h_leg = auth_svc._build_supabase_headers(legacy_jwt)
        self.assertEqual(h_leg["apikey"], legacy_jwt)
        self.assertEqual(h_leg["Authorization"], f"Bearer {legacy_jwt}")

    def test_login_approved_user_and_config_extensibility(self):
        tok = _fake_jwt(exp_offset=3600)
        captured_headers = []

        def handler(method, url, headers, body):
            captured_headers.append((method, url, headers))
            if "/auth/v1/token?grant_type=password" in url:
                return _mock_http_response(
                    200,
                    {
                        "access_token": tok,
                        "refresh_token": "ref_123",
                        "expires_in": 3600,
                        "user": {
                            "id": "u-1",
                            "email": "ME@FAMILY.TEST",
                            "email_confirmed_at": "2026-12-29T00:00:00Z",
                        },
                    },
                )
            if url.endswith("/auth/v1/user"):
                return _mock_http_response(
                    200,
                    {
                        "id": "u-1",
                        "email": "me@family.test",
                        "email_confirmed_at": "2026-12-29T00:00:00Z",
                    },
                )
            return _mock_http_response(200, {})

        with patch.dict(os.environ, self.ENV, clear=False), patch.object(
            auth_svc, "_http_client", return_value=_MockClientCM(handler)
        ):
            r_login = self.client.post("/auth/login", json={"email": "me@family.test", "password": "pw"})
            self.assertEqual(r_login.status_code, 200)
            body = r_login.json()
            self.assertEqual(body["user"]["email"], "me@family.test")
            self.assertEqual(body["access_token"], tok)
            # Confirm modern publishable key used cleanly in apikey only
            self.assertEqual(captured_headers[0][2]["apikey"], "sb_publishable_test_key")
            self.assertNotIn("Authorization", captured_headers[0][2])

            # Access protected /auth/me with approved token
            r_me = self.client.get("/auth/me", headers={"Authorization": f"Bearer {tok}"})
            self.assertEqual(r_me.status_code, 200)
            self.assertEqual(r_me.json()["user"]["email"], "me@family.test")

        # Add 4th family member purely through config (no code change)
        env_4 = dict(self.ENV, DL_ALLOWED_EMAILS=self.ENV["DL_ALLOWED_EMAILS"] + ", sister@family.test")
        with patch.dict(os.environ, env_4, clear=False):
            self.assertIn("sister@family.test", auth_svc.get_allowed_emails())

    def test_unapproved_unconfirmed_and_banned_users_rejected_and_revoked(self):
        tok = _fake_jwt(exp_offset=3600)
        for label, user_payload in [
            ("unapproved", {"id": "u-9", "email": "stranger@evil.test", "email_confirmed_at": "2026-12-29T00:00:00Z"}),
            ("unconfirmed", {"id": "u-2", "email": "mother@family.test", "email_confirmed_at": None}),
            ("banned", {"id": "u-3", "email": "father@family.test", "email_confirmed_at": "2026-12-29T00:00:00Z", "banned_until": "2099-01-01T00:00:00Z"}),
        ]:
            logout_called = []

            def handler(method, url, headers, body, up=user_payload, lc=logout_called):
                if "/auth/v1/token" in url:
                    return _mock_http_response(
                        200,
                        {"access_token": tok, "refresh_token": "ref_bad", "expires_in": 3600, "user": up},
                    )
                if "/auth/v1/logout" in url:
                    lc.append(headers.get("Authorization"))
                    return _mock_http_response(204, {})
                if url.endswith("/auth/v1/user"):
                    return _mock_http_response(200, up)
                return _mock_http_response(404, {})

            with patch.dict(os.environ, self.ENV, clear=False), patch.object(
                auth_svc, "_http_client", return_value=_MockClientCM(handler)
            ):
                r_login = self.client.post("/auth/login", json={"email": user_payload["email"], "password": "pw"})
                self.assertEqual(r_login.status_code, 403, label)
                self.assertEqual(logout_called, [f"Bearer {tok}"], f"Token must be revoked on {label} login")

                r_ref = self.client.post("/auth/refresh", json={"refresh_token": "ref_bad"})
                self.assertEqual(r_ref.status_code, 403, label)

                r_me = self.client.get("/auth/me", headers={"Authorization": f"Bearer {tok}"})
                self.assertEqual(r_me.status_code, 403, label)

    def test_invalid_credentials_refresh_and_logout(self):
        tok = _fake_jwt(exp_offset=3600)

        def handler(method, url, headers, body):
            if "grant_type=password" in url:
                return _mock_http_response(400, {"error": "invalid_grant"})
            if "grant_type=refresh_token" in url:
                return _mock_http_response(
                    200,
                    {
                        "access_token": tok,
                        "refresh_token": "ref_new",
                        "expires_in": 3600,
                        "user": {
                            "id": "u-1",
                            "email": "mother@family.test",
                            "email_confirmed_at": "2026-12-29T00:00:00Z",
                        },
                    },
                )
            if "/auth/v1/logout" in url:
                return _mock_http_response(204, {})
            return _mock_http_response(401, {})

        with patch.dict(os.environ, self.ENV, clear=False), patch.object(
            auth_svc, "_http_client", return_value=_MockClientCM(handler)
        ):
            self.assertEqual(
                self.client.post("/auth/login", json={"email": "me@family.test", "password": "wrong"}).status_code,
                401,
            )
            r_ref = self.client.post("/auth/refresh", json={"refresh_token": "ref_old"})
            self.assertEqual(r_ref.status_code, 200)
            self.assertEqual(r_ref.json()["refresh_token"], "ref_new")

            r_out = self.client.post("/auth/logout", headers={"Authorization": f"Bearer {tok}"})
            self.assertEqual(r_out.status_code, 200)


class TestR4DatabaseLockdownAndFrontendSecrets(unittest.TestCase):
    APPLY_SQL = Path(ROOT_DIR) / "backend" / "migrations" / "r4_security_lockdown_apply.sql"
    ROLLBACK_SQL = Path(ROOT_DIR) / "backend" / "migrations" / "r4_security_lockdown_rollback.sql"

    def test_r4_lockdown_sql_covers_verified_objects_and_no_public_reopen(self):
        apply_sql = self.APPLY_SQL.read_text(encoding="utf-8")
        rollback_sql = self.ROLLBACK_SQL.read_text(encoding="utf-8")

        # Exact 10 verified permissive policies dropped
        expected_policies = [
            ('cashbook', 'allow to insert'),
            ('cashbook', 'allow to read'),
            ('customers', 'Allow Delete'),
            ('customers', 'Allow insert for all'),
            ('customers', 'Enable read access for all users'),
            ('expenses', 'Select'),
            ('expenses', 'insert'),
            ('transactions', 'Allow Delete'),
            ('transactions', 'Allow insert for all'),
            ('transactions', 'Enable read access for all users'),
        ]
        for tbl, pol in expected_policies:
            self.assertIn(f'DROP POLICY IF EXISTS "{pol}" ON public.{tbl};', apply_sql)

        # Exact 6 business tables revoked (table + column privileges)
        for tbl in ("app_settings", "cashbook", "customers", "expenses", "places", "transactions"):
            self.assertRegex(apply_sql, rf"REVOKE ALL ON TABLE public\.{tbl}\s+FROM PUBLIC, anon, authenticated;")
        self.assertIn("REVOKE ALL (%s) ON TABLE public.%I FROM PUBLIC, anon, authenticated;", apply_sql)

        # Exact 5 sequences revoked (with mixed-case double-quoted names)
        for seq in (
            'public."Customers_customer_id_seq"',
            'public."Transactions_id_seq"',
            'public.cashbook_id_seq',
            'public.expenses_id_seq',
            'public.places_id_seq',
        ):
            self.assertIn(seq, apply_sql)

        # Both exposed reporting RPCs revoked; ensure_rls & rls_auto_enable preserved
        self.assertIn("REVOKE ALL ON FUNCTION public.get_profit_by_category() FROM PUBLIC, anon, authenticated;", apply_sql)
        self.assertIn("REVOKE ALL ON FUNCTION public.get_profit_summary()     FROM PUBLIC, anon, authenticated;", apply_sql)
        self.assertNotIn("REVOKE ALL ON FUNCTION public.rls_auto_enable", apply_sql)
        self.assertIn("evtname = 'ensure_rls'", apply_sql)

        # Narrowly scoped: NO snapshot table, NO cross-owner default ACL changes, NO GRANT ALL on R3 audit table
        self.assertNotIn("r4_security_snapshot", apply_sql)
        self.assertNotIn("ALTER DEFAULT PRIVILEGES", apply_sql)
        self.assertNotIn("GRANT ALL ON TABLE public.financial_operation_keys", apply_sql)

        # Transactional post-change verification assertions present
        self.assertIn("has_table_privilege", apply_sql)
        self.assertIn("has_sequence_privilege", apply_sql)
        self.assertIn("has_function_privilege", apply_sql)
        self.assertIn("SET LOCAL lock_timeout = '5s';", apply_sql)
        self.assertIn("SET LOCAL lock_timeout = '5s';", rollback_sql)

        # Recovery script MUST NOT reopen anon/authenticated/PUBLIC or restore legacy policies
        self.assertNotIn("TO anon", rollback_sql)
        self.assertNotIn("TO authenticated", rollback_sql)
        self.assertNotIn("TO PUBLIC", rollback_sql)
        self.assertNotIn("CREATE POLICY", rollback_sql)
        self.assertNotIn("DISABLE ROW LEVEL SECURITY", rollback_sql)
        self.assertNotIn("GRANT ALL ON TABLE public.financial_operation_keys", rollback_sql)

    def test_frontend_contains_no_supabase_secret_keys(self):
        src_dir = Path(ROOT_DIR) / "frontend" / "src"
        for file_path in src_dir.rglob("*"):
            if file_path.suffix not in (".js", ".jsx", ".ts", ".tsx", ".css", ".html"):
                continue
            text = file_path.read_text(encoding="utf-8", errors="ignore")
            self.assertNotIn("sb_secret_", text, str(file_path))
            self.assertNotIn("service_role", text, str(file_path))
            self.assertNotIn("SUPABASE_KEY", text, str(file_path))
            self.assertNotIn("DL_SUPABASE_SECRET_KEY", text, str(file_path))
            self.assertNotIn("DL_ALLOWED_EMAILS", text, str(file_path))


if __name__ == "__main__":
    unittest.main()
