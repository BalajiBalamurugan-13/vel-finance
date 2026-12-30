/**
 * Lightweight, in-memory-only client read cache for VEL Finance DL (R5 — Multi-Device Hardened).
 *
 * Safety guarantees:
 * - Stored strictly in JS memory (never written to localStorage/disk).
 * - Short TTL (30s) bounds intra-session drift without polling free-tier DB.
 * - Automatic miss on IST date rollover (Asia/Kolkata).
 * - End-to-end revalidation: `forceRefresh: true` sends `X-Force-Refresh: 1`
 *   so BOTH this cache AND the backend `perf_cache` revalidate against live Supabase.
 * - Tracks honest `verifiedAt` (backend `X-Data-Verified-At` timestamp) and `cacheStatus`.
 * - Generation counter prevents in-flight requests started BEFORE a mutation
 *   or logout from repopulating stale private data.
 * - Cleared immediately on EVERY mutation and on logout/session expiry.
 */
const DEFAULT_TTL_MS = 30000;

let generation = 0;
const entries = new Map(); // key -> { data, ts, istDate, verifiedAt, cacheStatus, gen }
const inflight = new Map(); // key -> { promise, gen }

export function currentIstDateStr(now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
    return new Date(istMs).toISOString().slice(0, 10);
  }
}

export function forceRefreshHeaders(forceRefresh) {
  return forceRefresh ? { "X-Force-Refresh": "1" } : undefined;
}

export function extractResponseMeta(response) {
  const headers = response?.headers;
  const verifiedAt =
    (typeof headers?.get === "function" ? headers.get("x-data-verified-at") : headers?.["x-data-verified-at"]) ||
    null;
  const cacheStatus =
    (typeof headers?.get === "function" ? headers.get("x-data-cache") : headers?.["x-data-cache"]) ||
    null;
  return {
    verifiedAt: verifiedAt || new Date().toISOString(),
    cacheStatus: cacheStatus || null,
  };
}

export function getCacheMeta(key) {
  const hit = entries.get(key);
  if (!hit || hit.gen !== generation) return null;
  return {
    verifiedAt: hit.verifiedAt,
    cacheStatus: hit.cacheStatus,
    istDate: hit.istDate,
    isCached: Date.now() - hit.ts > 500,
  };
}

export function formatVerifiedTimeIst(isoStr) {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return d.toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
  } catch {
    return d.toISOString().slice(11, 19);
  }
}

/**
 * Fetch through cache or force end-to-end DB revalidation.
 * `fetcher(reqConfig)` may return either raw `data` OR `{ data, meta }` (from axios response).
 */
export async function cachedGet(
  key,
  fetcher,
  { ttlMs = DEFAULT_TTL_MS, forceRefresh = false, istDate = null } = {}
) {
  const now = Date.now();
  const activeIstDate = istDate || currentIstDateStr();

  if (!forceRefresh) {
    const hit = entries.get(key);
    if (
      hit &&
      hit.gen === generation &&
      hit.istDate === activeIstDate &&
      now - hit.ts < ttlMs
    ) {
      return hit.data;
    }
    const existing = inflight.get(key);
    if (existing && existing.gen === generation && existing.istDate === activeIstDate) {
      return existing.promise;
    }
  }

  const reqGen = generation;
  const reqConfig = forceRefresh ? { headers: forceRefreshHeaders(true) } : undefined;
  let promise;
  try {
    promise = Promise.resolve(fetcher(reqConfig));
  } catch (err) {
    promise = Promise.reject(err);
  }

  promise = promise
    .then((result) => {
      const isEnvelope =
        result &&
        typeof result === "object" &&
        "__cacheEnvelope" in result;
      const data = isEnvelope ? result.data : result;
      const meta = isEnvelope ? result.meta : null;

      if (generation === reqGen && data && !data.error) {
        entries.set(key, {
          data,
          ts: Date.now(),
          istDate: activeIstDate,
          verifiedAt: meta?.verifiedAt || new Date().toISOString(),
          cacheStatus: meta?.cacheStatus || (forceRefresh ? "BYPASS" : "MISS"),
          gen: reqGen,
        });
      }
      return data;
    })
    .finally(() => {
      const current = inflight.get(key);
      if (current && current.promise === promise) {
        inflight.delete(key);
      }
    });

  inflight.set(key, { promise, gen: reqGen, istDate: activeIstDate });
  return promise;
}

export function wrapResponse(response) {
  return {
    __cacheEnvelope: true,
    data: response.data,
    meta: extractResponseMeta(response),
  };
}

export function invalidateClientCache(prefix = null) {
  generation += 1;
  if (!prefix) {
    entries.clear();
    inflight.clear();
    return;
  }
  for (const key of entries.keys()) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
  for (const key of inflight.keys()) {
    if (key.startsWith(prefix)) inflight.delete(key);
  }
}
