import os
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from backend.routes import auth, customers, transactions, expenses, places
from backend.services.auth import is_production_env, require_approved_user
from backend.services.perf_cache import (
    finalize_request_cache_state,
    init_request_cache_state,
)

_is_prod = is_production_env()
backend = FastAPI(
    docs_url=None if _is_prod else "/docs",
    redoc_url=None if _is_prod else "/redoc",
    openapi_url=None if _is_prod else "/openapi.json",
)
app = backend

# Compress large JSON payloads (Cashbook ~2.1MB, Loan Risk ~305KB, Profit Audit ~323KB)
backend.add_middleware(GZipMiddleware, minimum_size=1024)


@backend.middleware("http")
async def add_no_store_and_freshness_headers(request: Request, call_next):
    force_header = (request.headers.get("x-force-refresh") or "").strip().lower()
    force_query = (request.query_params.get("refresh") or "").strip().lower()
    force_fresh = force_header in ("1", "true", "yes") or force_query in ("1", "true", "yes")

    tokens = init_request_cache_state(force_fresh=force_fresh)
    try:
        response = await call_next(request)
    finally:
        meta = finalize_request_cache_state(tokens)

    # Prevent browser/proxy disk caching of private family financial responses
    if request.url.path != "/health":
        response.headers.setdefault("Cache-Control", "no-store")
    if meta:
        response.headers["X-Data-Cache"] = meta["cache_status"]
        response.headers["X-Data-Verified-At"] = meta["verified_at"]
    return response

_default_origins = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:5174",
    "http://127.0.0.1:5175",
    "https://velfinace.netlify.app",
]
_extra_origins = [
    o.strip().rstrip("/")
    for o in (os.getenv("DL_CORS_ORIGINS") or "").split(",")
    if o.strip()
]

backend.add_middleware(
    CORSMiddleware,
    allow_origins=list(dict.fromkeys(_default_origins + _extra_origins)),
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Data-Cache", "X-Data-Verified-At"],
)

# Public / auth lifecycle routes (/auth/me itself requires an approved session)
backend.include_router(auth.router)

# Every financial, customer, report, and configuration route requires an approved family account
_auth_deps = [Depends(require_approved_user)]
backend.include_router(customers.router, dependencies=_auth_deps)
backend.include_router(transactions.router, dependencies=_auth_deps)
backend.include_router(expenses.router, dependencies=_auth_deps)
backend.include_router(places.router, dependencies=_auth_deps)


@backend.get("/")
def root():
    return {"message": "VEL Finance Running"}


@backend.get("/health")
@backend.head("/health")
def health():
    return {"status": "ok"}
