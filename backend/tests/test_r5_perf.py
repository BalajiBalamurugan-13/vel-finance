import os
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

os.environ.setdefault("SUPABASE_URL", "https://example-dl.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "sb_secret_test_placeholder")
os.environ.setdefault("DL_ALLOWED_EMAILS", "me@family.test")

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend import main as dl_main
from backend.services import auth as auth_svc
from backend.services.perf_cache import (
    DataSnapshotCache,
    _execute_read_with_retry,
    fetch_table_parallel,
    finalize_request_cache_state,
    init_request_cache_state,
    invalidate_financial_caches,
    perf_cache,
)


class TestR5PerfCacheAndSafety(unittest.TestCase):
    def test_cache_hit_invalidation_and_ttl(self):
        cache = DataSnapshotCache(ttl_seconds=0.15)
        calls = {"n": 0}

        def loader():
            calls["n"] += 1
            return {"version": calls["n"]}

        self.assertEqual(cache.get_or_load("k", loader)["version"], 1)
        self.assertEqual(cache.get_or_load("k", loader)["version"], 1)
        self.assertEqual(calls["n"], 1)

        # Explicit invalidation forces immediate reload
        cache.invalidate(None)
        self.assertEqual(cache.get_or_load("k", loader)["version"], 2)
        self.assertEqual(calls["n"], 2)

        # TTL expiry forces reload automatically
        time.sleep(0.18)
        self.assertEqual(cache.get_or_load("k", loader)["version"], 3)
        self.assertEqual(calls["n"], 3)

    def test_inflight_stale_read_cannot_overwrite_after_invalidation(self):
        cache = DataSnapshotCache(ttl_seconds=60.0)
        started = threading.Event()
        release = threading.Event()
        result_holder = {}

        def slow_old_loader():
            started.set()
            release.wait(timeout=2.0)
            return [{"id": 1, "amount": 100}]

        t = threading.Thread(target=lambda: result_holder.setdefault("old", cache.get_or_load("tx", slow_old_loader)))
        t.start()
        self.assertTrue(started.wait(timeout=1.0))

        # A mutation occurs WHILE the old snapshot is still in flight
        cache.invalidate(None)
        release.set()
        t.join(timeout=2.0)

        # Next read MUST fetch fresh data, NOT reuse the stale pre-mutation snapshot!
        fresh = cache.get_or_load("tx", lambda: [{"id": 1, "amount": 100}, {"id": 2, "amount": 200}])
        self.assertEqual(len(fresh), 2)

    def test_single_flight_dedupes_concurrent_loads(self):
        cache = DataSnapshotCache(ttl_seconds=60.0)
        calls = {"n": 0}
        lock = threading.Lock()

        def loader():
            time.sleep(0.05)
            with lock:
                calls["n"] += 1
            return [{"ok": True}]

        threads = [threading.Thread(target=lambda: cache.get_or_load("cb", loader)) for _ in range(5)]
        for th in threads:
            th.start()
        for th in threads:
            th.join(timeout=2.0)

        self.assertEqual(calls["n"], 1)

    def test_parallel_pagination_fetches_all_pages_in_order(self):
        total_rows = 2450
        all_data = [{"id": i} for i in range(1, total_rows + 1)]

        class _FakeQuery:
            def __init__(self):
                self._count = None

            def select(self, cols, count=None):
                self._count = count
                return self

            def order(self, col, desc=False):
                return self

            def range(self, start, end):
                self._slice = all_data[start : end + 1]
                return self

            def execute(self):
                r = MagicMock()
                r.data = self._slice
                r.count = total_rows if self._count == "exact" else None
                return r

        fake_sb = MagicMock()
        fake_sb.table.side_effect = lambda _name: _FakeQuery()

        rows = fetch_table_parallel(fake_sb, "transactions", "id", order_col="id")
        self.assertEqual(len(rows), total_rows)
        self.assertEqual(rows[0]["id"], 1)
        self.assertEqual(rows[-1]["id"], total_rows)

    def test_auth_http_client_reuses_connection_without_closing(self):
        with auth_svc._http_client() as c1:
            pass
        with auth_svc._http_client() as c2:
            pass
        self.assertIs(c1, c2)
        self.assertFalse(c1.is_closed)

    def test_no_store_header_on_api_responses(self):
        client = TestClient(dl_main.app)
        resp = client.get("/customers/")
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(resp.headers.get("cache-control"), "no-store")
        # Health endpoint stays cache-exempt
        health = client.get("/health")
        self.assertEqual(health.status_code, 200)

    def test_ist_date_rollover_invalidates_snapshot_automatically(self):
        fake_day = {"d": "2026-12-29"}
        cache = DataSnapshotCache(ttl_seconds=3600.0, ist_date_fn=lambda: fake_day["d"])
        calls = {"n": 0}

        def loader():
            calls["n"] += 1
            return {"date": fake_day["d"], "seq": calls["n"]}

        r1 = cache.get_or_load("daily", loader)
        r2 = cache.get_or_load("daily", loader)
        self.assertEqual((r1["seq"], r2["seq"], calls["n"]), (1, 1, 1))

        # Midnight IST rollover: cache MUST miss automatically even within TTL
        fake_day["d"] = "2026-12-30"
        r3 = cache.get_or_load("daily", loader)
        self.assertEqual((r3["date"], r3["seq"], calls["n"]), ("2026-12-30", 2, 2))

    def test_two_sessions_mutation_and_force_refresh_end_to_end(self):
        # Synthetic live DB state representing customer remaining balance
        db = {"balance": 1000}
        invalidate_financial_caches()

        # Session A reads (MISS)
        t_a1 = init_request_cache_state(force_fresh=False)
        bal_a1 = perf_cache.get_or_load("synth_bal", lambda: {"balance": db["balance"]})
        meta_a1 = finalize_request_cache_state(t_a1)
        self.assertEqual(bal_a1["balance"], 1000)
        self.assertEqual(meta_a1["cache_status"], "MISS")

        # Session B reads while cache warm (HIT with same verified_at)
        t_b1 = init_request_cache_state(force_fresh=False)
        bal_b1 = perf_cache.get_or_load("synth_bal", lambda: {"balance": db["balance"]})
        meta_b1 = finalize_request_cache_state(t_b1)
        self.assertEqual(bal_b1["balance"], 1000)
        self.assertEqual(meta_b1["cache_status"], "HIT")
        self.assertEqual(meta_b1["verified_at"], meta_a1["verified_at"])

        # Session B records a payment -> DB updates & backend invalidates cache
        db["balance"] = 900
        invalidate_financial_caches()

        # Session A reads again -> MUST see updated balance immediately (MISS)
        t_a2 = init_request_cache_state(force_fresh=False)
        bal_a2 = perf_cache.get_or_load("synth_bal", lambda: {"balance": db["balance"]})
        meta_a2 = finalize_request_cache_state(t_a2)
        self.assertEqual(bal_a2["balance"], 900)
        self.assertEqual(meta_a2["cache_status"], "MISS")

        # Simulate external DB edit (second instance / Supabase edit) without local invalidation
        db["balance"] = 700
        # Normal read still returns cached snapshot (labeled HIT with old verified_at)
        t_stale = init_request_cache_state(force_fresh=False)
        bal_stale = perf_cache.get_or_load("synth_bal", lambda: {"balance": db["balance"]})
        meta_stale = finalize_request_cache_state(t_stale)
        self.assertEqual(bal_stale["balance"], 900)
        self.assertEqual(meta_stale["cache_status"], "HIT")
        self.assertEqual(meta_stale["verified_at"], meta_a2["verified_at"])

        # Explicit refresh / inactivity return sends X-Force-Refresh: 1 -> BYPASS hits live DB
        time.sleep(0.01)
        t_force = init_request_cache_state(force_fresh=True)
        bal_force = perf_cache.get_or_load("synth_bal", lambda: {"balance": db["balance"]})
        meta_force = finalize_request_cache_state(t_force)
        self.assertEqual(bal_force["balance"], 700)
        self.assertEqual(meta_force["cache_status"], "BYPASS")
        self.assertGreater(meta_force["verified_at"], meta_a2["verified_at"])
        invalidate_financial_caches()

    def test_cors_exposes_freshness_headers_and_middleware_bypass(self):
        from unittest.mock import patch
        from backend.routes import customers as cust_routes

        invalidate_financial_caches()
        client = TestClient(dl_main.app)
        pre = client.options(
            "/customers/",
            headers={
                "Origin": "http://127.0.0.1:5173",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization, X-Force-Refresh",
            },
        )
        self.assertEqual(pre.status_code, 200)

        fake_user = {"id": "u-1", "email": "me@family.test"}
        db_custs = [{"customer_id": 1, "name": "Ravi", "address": "", "loan_given": True, "loan_date": "2026-12-01", "ready_to_close": False, "loan_amount": 1000, "type": "DL", "place_id": 1, "places": {"name": "P", "priority": 1}}]
        with (
            patch.object(dl_main, "app", dl_main.app),
            patch("backend.services.auth.verify_access_token_live", return_value=fake_user),
            patch.object(cust_routes, "get_cached_customers", side_effect=lambda sb: perf_cache.get_or_load("customers", lambda: list(db_custs))),
            patch.object(cust_routes, "get_cached_transactions", side_effect=lambda sb: perf_cache.get_or_load("transactions", lambda: [])),
            patch.object(cust_routes, "get_closed_customer_ids", return_value=set()),
        ):
            dl_main.app.dependency_overrides[dl_main.require_approved_user] = lambda: fake_user
            try:
                r1 = client.get("/customers/", headers={"Origin": "http://127.0.0.1:5173"})
                self.assertEqual(r1.status_code, 200)
                self.assertEqual(r1.headers.get("x-data-cache"), "MISS")
                self.assertTrue(r1.headers.get("x-data-verified-at"))
                self.assertIn("X-Data-Verified-At", r1.headers.get("access-control-expose-headers", ""))

                r2 = client.get("/customers/", headers={"Origin": "http://127.0.0.1:5173"})
                self.assertEqual(r2.headers.get("x-data-cache"), "HIT")

                # Explicit X-Force-Refresh: 1 bypasses backend cache end-to-end
                r3 = client.get("/customers/", headers={"Origin": "http://127.0.0.1:5173", "X-Force-Refresh": "1"})
                self.assertEqual(r3.headers.get("x-data-cache"), "BYPASS")
            finally:
                dl_main.app.dependency_overrides.clear()
                invalidate_financial_caches()

    def test_all_mutation_routes_invalidate_backend_cache(self):
        route_files = [
            Path(ROOT_DIR) / "backend" / "routes" / "transactions.py",
            Path(ROOT_DIR) / "backend" / "routes" / "customers.py",
            Path(ROOT_DIR) / "backend" / "routes" / "expenses.py",
            Path(ROOT_DIR) / "backend" / "routes" / "places.py",
        ]
        total_inval = 0
        for p in route_files:
            txt = p.read_text(encoding="utf-8")
            count = txt.count("invalidate_financial_caches()")
            self.assertGreaterEqual(count, 1, f"Missing invalidation in {p.name}")
            total_inval += count
        self.assertGreaterEqual(total_inval, 15)

    def test_supabase_client_disables_http2_and_bounds_keepalive(self):
        from backend.db import supabase as dl_sb

        pool = dl_sb.postgrest.session._transport._pool
        self.assertFalse(getattr(pool, "_http2", True))
        self.assertLessEqual(getattr(pool, "_keepalive_expiry", 999), 20.0)

    def test_fetch_table_parallel_retries_transient_server_disconnect(self):
        import httpx

        total_rows = 2500
        all_rows = [{"id": i} for i in range(1, total_rows + 1)]
        attempts_by_start = {}
        lock = threading.Lock()

        class FlakyQuery:
            def __init__(self, count_mode=None):
                self.count_mode = count_mode
                self._start = 0
                self._end = 999

            def order(self, col, desc=False):
                return self

            def range(self, start, end):
                self._start = start
                self._end = end
                return self

            def execute(self):
                with lock:
                    n = attempts_by_start.get(self._start, 0) + 1
                    attempts_by_start[self._start] = n
                # Simulate Cloudflare/HTTP disconnect on first attempt for page 2
                if self._start == 1000 and n == 1:
                    raise httpx.RemoteProtocolError("Server disconnected")
                resp = MagicMock()
                resp.data = all_rows[self._start : self._end + 1]
                resp.count = total_rows if self.count_mode == "exact" else None
                return resp

        class FlakyTable:
            def select(self, cols, count=None):
                return FlakyQuery(count_mode=count)

        fake_sb = MagicMock()
        fake_sb.table.return_value = FlakyTable()

        rows = fetch_table_parallel(fake_sb, "transactions", "id", order_col="id")
        self.assertEqual(len(rows), total_rows)
        self.assertEqual(attempts_by_start.get(1000), 2)

    def test_execute_read_with_retry_does_not_retry_non_transient_errors(self):
        calls = {"n": 0}

        def fail_logical():
            calls["n"] += 1
            raise ValueError("bad query")

        with self.assertRaises(ValueError):
            _execute_read_with_retry(fail_logical, attempts=3, sleep_fn=lambda _: None)
        self.assertEqual(calls["n"], 1)

    def test_get_customers_returns_503_when_upstream_disconnect_persists(self):
        import httpx
        from unittest.mock import patch
        from backend.routes import customers as cust_routes

        invalidate_financial_caches()
        client = TestClient(dl_main.app)
        fake_user = {"id": "u-1", "email": "me@family.test"}
        dl_main.app.dependency_overrides[dl_main.require_approved_user] = lambda: fake_user
        try:
            with (
                patch.object(cust_routes, "get_cached_customers", side_effect=httpx.RemoteProtocolError("Server disconnected")),
            ):
                resp = client.get("/customers/")
                self.assertEqual(resp.status_code, 503)
                self.assertIn("interrupted", resp.json()["detail"].lower())
        finally:
            dl_main.app.dependency_overrides.clear()
            invalidate_financial_caches()


if __name__ == "__main__":
    unittest.main()
