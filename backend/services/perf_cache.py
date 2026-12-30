"""
Thread-safe, invalidation-aware in-memory snapshot cache & parallel Supabase
paginator for VEL Finance DL (Requirement 5 — Multi-Device Freshness Hardened).

Safety guarantees:
- Zero fabricated totals: caches raw live rows from DL's Supabase only.
- 30s TTL bounds worst-case cross-device drift without polling free-tier DB.
- Automatic invalidation on IST date rollover (midnight Asia/Kolkata).
- Instant invalidation via generation counter on EVERY write route.
- Race-safe: an in-flight read started BEFORE a mutation never repopulates
  the cache after invalidation (`self._generation == gen` check).
- Single-flight per dataset prevents thundering-herd duplicate Supabase reads.
- End-to-end revalidation: `X-Force-Refresh: 1` bypasses this cache completely
  and refreshes directly from live Supabase.
- Exposes honest `X-Data-Cache` (`HIT`/`MISS`/`BYPASS`) and
  `X-Data-Verified-At` (oldest dataset timestamp used in the response).
"""
from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

import httpx
import httpcore

PAGE_SIZE = 1000
MAX_PARALLEL_PAGES = 6
DEFAULT_TTL_SECONDS = 30.0
READ_RETRY_ATTEMPTS = 3
READ_RETRY_BACKOFFS = (0.15, 0.35)
_IST = timezone(timedelta(hours=5, minutes=30))

_TRANSIENT_READ_ERRORS = (
    httpx.RemoteProtocolError,
    httpx.ReadError,
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.ReadTimeout,
    httpx.PoolTimeout,
    httpx.WriteError,
    httpcore.RemoteProtocolError,
    httpcore.ReadError,
    httpcore.ConnectError,
    ConnectionResetError,
    TimeoutError,
)


def _execute_read_with_retry(
    fn: Callable[[], Any],
    attempts: int = READ_RETRY_ATTEMPTS,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> Any:
    """
    Retry idempotent read-only Supabase SELECT calls on transient upstream
    disconnects (e.g., RemoteProtocolError / WinError 10054 / idle close).
    Never catches API/HTTP status errors or mutating calls.
    """
    last_exc: Optional[BaseException] = None
    for idx in range(max(1, attempts)):
        try:
            return fn()
        except _TRANSIENT_READ_ERRORS as exc:
            last_exc = exc
            if idx + 1 >= attempts:
                raise
            delay = READ_RETRY_BACKOFFS[min(idx, len(READ_RETRY_BACKOFFS) - 1)]
            sleep_fn(delay)
    raise last_exc  # pragma: no cover

# Per-request context tracking force-refresh and cache telemetry
force_fresh_var: ContextVar[bool] = ContextVar("r5_force_fresh", default=False)
req_cache_state_var: ContextVar[Optional[dict]] = ContextVar("r5_req_cache_state", default=None)


def _current_ist_date_str() -> str:
    return datetime.now(_IST).strftime("%Y-%m-%d")


def _utc_iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def init_request_cache_state(force_fresh: bool = False) -> tuple:
    t1 = force_fresh_var.set(force_fresh)
    t2 = req_cache_state_var.set({
        "used": False,
        "statuses": set(),
        "oldest_verified_at": None,
    })
    return (t1, t2)


def finalize_request_cache_state(tokens: tuple) -> Optional[dict]:
    state = req_cache_state_var.get()
    force_fresh_var.reset(tokens[0])
    req_cache_state_var.reset(tokens[1])
    if not state or not state.get("used"):
        return None
    statuses = state["statuses"]
    if "BYPASS" in statuses:
        cache_header = "BYPASS"
    elif "MISS" in statuses:
        cache_header = "MISS"
    else:
        cache_header = "HIT"
    return {
        "cache_status": cache_header,
        "verified_at": state.get("oldest_verified_at") or _utc_iso_now(),
    }


def _record_cache_use(status: str, verified_at: str) -> None:
    state = req_cache_state_var.get()
    if state is None:
        return
    state["used"] = True
    state["statuses"].add(status)
    prev = state.get("oldest_verified_at")
    if prev is None or verified_at < prev:
        state["oldest_verified_at"] = verified_at


class _DatasetEntry:
    __slots__ = ("data", "fetched_at", "verified_at", "ist_date", "generation", "lock")

    def __init__(self) -> None:
        self.data: Any = None
        self.fetched_at: float = 0.0
        self.verified_at: str = ""
        self.ist_date: str = ""
        self.generation: int = -1
        self.lock = threading.Lock()


class DataSnapshotCache:
    def __init__(
        self,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        ist_date_fn: Callable[[], str] = _current_ist_date_str,
    ) -> None:
        self.ttl_seconds = ttl_seconds
        self._ist_date_fn = ist_date_fn
        self._meta_lock = threading.Lock()
        self._generation = 0
        self._entries: dict[str, _DatasetEntry] = {}

    def _get_entry(self, key: str) -> _DatasetEntry:
        with self._meta_lock:
            entry = self._entries.get(key)
            if entry is None:
                entry = _DatasetEntry()
                self._entries[key] = entry
            return entry

    def get_or_load(
        self,
        key: str,
        loader: Callable[[], Any],
        force_refresh: Optional[bool] = None,
    ) -> Any:
        bypass = force_fresh_var.get() if force_refresh is None else force_refresh
        entry = self._get_entry(key)
        today_ist = self._ist_date_fn()

        if not bypass:
            now = time.monotonic()
            gen = self._generation
            if (
                entry.data is not None
                and entry.generation == gen
                and entry.ist_date == today_ist
                and (now - entry.fetched_at) < self.ttl_seconds
            ):
                _record_cache_use("HIT", entry.verified_at)
                return entry.data

        with entry.lock:
            today_ist = self._ist_date_fn()
            if not bypass:
                now = time.monotonic()
                gen = self._generation
                if (
                    entry.data is not None
                    and entry.generation == gen
                    and entry.ist_date == today_ist
                    and (now - entry.fetched_at) < self.ttl_seconds
                ):
                    _record_cache_use("HIT", entry.verified_at)
                    return entry.data

            gen = self._generation
            fresh = loader()
            verified_at = _utc_iso_now()
            # Only cache if no write invalidated the snapshot while loading
            with self._meta_lock:
                if self._generation == gen:
                    entry.data = fresh
                    entry.fetched_at = time.monotonic()
                    entry.verified_at = verified_at
                    entry.ist_date = today_ist
                    entry.generation = gen
            _record_cache_use("BYPASS" if bypass else "MISS", verified_at)
            return fresh

    def invalidate(self, keys: Optional[list[str]] = None) -> None:
        with self._meta_lock:
            self._generation += 1
            if keys is None:
                for entry in self._entries.values():
                    entry.data = None
                    entry.fetched_at = 0.0
                    entry.verified_at = ""
                    entry.ist_date = ""
                    entry.generation = -1
            else:
                for k in keys:
                    entry = self._entries.get(k)
                    if entry is not None:
                        entry.data = None
                        entry.fetched_at = 0.0
                        entry.verified_at = ""
                        entry.ist_date = ""
                        entry.generation = -1


perf_cache = DataSnapshotCache(ttl_seconds=DEFAULT_TTL_SECONDS)


def fetch_table_parallel(
    supabase_client,
    table_name: str,
    select_cols: str,
    order_col: Optional[str] = "id",
) -> list[dict]:
    """
    Fetch all rows of a Supabase table using exact count + parallel range pages.
    Falls back cleanly to sequential pagination if count is unavailable.
    """
    def _fetch_first():
        q = supabase_client.table(table_name).select(select_cols, count="exact")
        if order_col:
            q = q.order(order_col, desc=False)
        return q.range(0, PAGE_SIZE - 1).execute()

    first_res = _execute_read_with_retry(_fetch_first)
    rows = list(first_res.data or [])
    total = first_res.count

    if len(rows) < PAGE_SIZE:
        return rows

    if total is None or total <= PAGE_SIZE:
        page = 1
        while True:
            def _fetch_seq(p: int = page):
                fq = supabase_client.table(table_name).select(select_cols)
                if order_col:
                    fq = fq.order(order_col, desc=False)
                return fq.range(p * PAGE_SIZE, (p + 1) * PAGE_SIZE - 1).execute()

            batch = _execute_read_with_retry(_fetch_seq).data or []
            rows.extend(batch)
            if len(batch) < PAGE_SIZE:
                break
            page += 1
        return rows

    offsets = list(range(PAGE_SIZE, total, PAGE_SIZE))

    def _fetch_page(start: int) -> list[dict]:
        def _do_page():
            pq = supabase_client.table(table_name).select(select_cols)
            if order_col:
                pq = pq.order(order_col, desc=False)
            return list(pq.range(start, start + PAGE_SIZE - 1).execute().data or [])

        return _execute_read_with_retry(_do_page)

    workers = min(MAX_PARALLEL_PAGES, len(offsets))
    if workers <= 1:
        for off in offsets:
            rows.extend(_fetch_page(off))
        return rows

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for batch in pool.map(_fetch_page, offsets):
            rows.extend(batch)
    return rows


def get_cached_customers(supabase_client) -> list[dict]:
    return perf_cache.get_or_load(
        "customers",
        lambda: fetch_table_parallel(
            supabase_client,
            "customers",
            "customer_id,name,phone,address,type,loan_amount,selling_price,advance_amount,interest,net_given,loan_date,due_date,loan_given,ready_to_close,place_id,places(id,name,priority)",
            order_col="customer_id",
        ),
    )


def get_cached_transactions(supabase_client) -> list[dict]:
    return perf_cache.get_or_load(
        "transactions",
        lambda: fetch_table_parallel(
            supabase_client,
            "transactions",
            "id,customer_id,amount_paid,payment_date,created_at",
            order_col="id",
        ),
    )


def get_cached_cashbook(supabase_client) -> list[dict]:
    return perf_cache.get_or_load(
        "cashbook",
        lambda: fetch_table_parallel(
            supabase_client,
            "cashbook",
            "id,amount,type,source,reference_id,date",
            order_col="id",
        ),
    )


def get_cached_expenses(supabase_client) -> list[dict]:
    return perf_cache.get_or_load(
        "expenses",
        lambda: fetch_table_parallel(
            supabase_client,
            "expenses",
            "id,amount,note,date,created_at",
            order_col="id",
        ),
    )


def get_cached_places(supabase_client) -> list[dict]:
    return perf_cache.get_or_load(
        "places",
        lambda: list(
            _execute_read_with_retry(
                lambda: supabase_client.table("places")
                .select("id,name,priority")
                .order("priority", desc=False)
                .execute()
            ).data or []
        ),
    )


def get_cached_app_settings(supabase_client) -> list[dict]:
    return perf_cache.get_or_load(
        "app_settings",
        lambda: list(
            _execute_read_with_retry(
                lambda: supabase_client.table("app_settings")
                .select("key,value")
                .execute()
            ).data or []
        ),
    )


def invalidate_financial_caches() -> None:
    """Invalidate all cached datasets immediately after any financial/data mutation."""
    perf_cache.invalidate(None)
