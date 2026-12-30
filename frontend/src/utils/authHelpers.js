export const AUTH_STORAGE_KEY = "vel_dl_auth_session";

export function readStoredSession() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.access_token || !parsed?.refresh_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeStoredSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } else {
      localStorage.setItem(
        AUTH_STORAGE_KEY,
        JSON.stringify({
          access_token: session.access_token,
          refresh_token: session.refresh_token,
          expires_at: session.expires_at,
          user: session.user,
        })
      );
    }
  } catch {
    // Ignore storage quota / privacy mode failures
  }
}

export async function clearPrivateClientCache() {
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    sessionStorage.clear();
  } catch {
    // ignore
  }
  try {
    if (
      typeof window !== "undefined" &&
      "caches" in window &&
      typeof window.caches.keys === "function"
    ) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }
  } catch {
    // ignore
  }
}

export function isColdStartOrNetworkError(error) {
  if (!error) return false;
  const status = error?.response?.status;
  if (!error.response) return true; // network timeout / server asleep / unreachable
  return status === 502 || status === 504;
}
