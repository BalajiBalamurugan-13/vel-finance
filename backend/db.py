from pathlib import Path
from dotenv import load_dotenv
import os
import httpx
from supabase import create_client, ClientOptions

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

SUPABASE_URL = (os.getenv("DL_SUPABASE_URL") or os.getenv("SUPABASE_URL") or "").strip()
SUPABASE_KEY = (
    os.getenv("DL_SUPABASE_SECRET_KEY")
    or os.getenv("SUPABASE_SECRET_KEY")
    or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_KEY")
    or ""
).strip()

if not SUPABASE_URL or not SUPABASE_KEY:
    raise Exception("Missing DL Supabase environment variables (DL_SUPABASE_URL / DL_SUPABASE_SECRET_KEY)")

# Disable sync HTTP/2 stream multiplexing: httpcore's sync HTTP/2 connection
# pool drops concurrent ThreadPoolExecutor reads and idle Cloudflare sockets
# with RemoteProtocolError ("Server disconnected") / WinError 10054.
# HTTP/1.1 gives each concurrent read its own pooled socket with a 20s
# keepalive expiry (shorter than upstream idle close timeouts).
_supabase_http_client = httpx.Client(
    http2=False,
    timeout=httpx.Timeout(30.0, connect=10.0),
    limits=httpx.Limits(
        max_connections=20,
        max_keepalive_connections=10,
        keepalive_expiry=20.0,
    ),
)

supabase = create_client(
    SUPABASE_URL,
    SUPABASE_KEY,
    options=ClientOptions(
        httpx_client=_supabase_http_client,
        postgrest_client_timeout=30,
    ),
)
