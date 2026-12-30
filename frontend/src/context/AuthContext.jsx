import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { configureApiAuth } from "../services/api";
import {
  fetchCurrentUser,
  loginWithPassword,
  logoutSession,
  refreshSession,
} from "../services/authService";
import {
  clearPrivateClientCache,
  isColdStartOrNetworkError,
  readStoredSession,
  writeStoredSession,
} from "../utils/authHelpers";
import { invalidateClientCache } from "../utils/clientCache";

const AuthContext = createContext(null);

const COLD_START_HINT_MS = 3500;
const REFRESH_BUFFER_SEC = 90;

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [serverWaking, setServerWaking] = useState(false);
  const [startupError, setStartupError] = useState(null);
  const [sessionEpoch, setSessionEpoch] = useState(0);

  const sessionRef = useRef(null);
  const refreshTimerRef = useRef(null);
  const scheduleRef = useRef(null);
  const mountedRef = useRef(true);

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  const commitSession = useCallback((nextSession) => {
    sessionRef.current = nextSession;
    setSession(nextSession);
    writeStoredSession(nextSession);
  }, []);

  const clearLocalSession = useCallback(async () => {
    clearRefreshTimer();
    sessionRef.current = null;
    setSession(null);
    setStartupError(null);
    setSessionEpoch((e) => e + 1);
    invalidateClientCache();
    await clearPrivateClientCache();
  }, [clearRefreshTimer]);

  const performRefresh = useCallback(async () => {
    const current = sessionRef.current;
    if (!current?.refresh_token) return null;
    const next = await refreshSession(current.refresh_token);
    if (!next?.access_token) return null;
    commitSession(next);
    return next.access_token;
  }, [commitSession]);

  const scheduleProactiveRefresh = useCallback(
    (sess) => {
      clearRefreshTimer();
      if (!sess?.expires_at || !sess?.refresh_token) return;
      const nowSec = Math.floor(Date.now() / 1000);
      const delayMs = Math.max((sess.expires_at - nowSec - REFRESH_BUFFER_SEC) * 1000, 15000);
      refreshTimerRef.current = setTimeout(async () => {
        try {
          const nextToken = await performRefresh();
          if (nextToken && mountedRef.current && sessionRef.current && scheduleRef.current) {
            scheduleRef.current(sessionRef.current);
          }
        } catch (err) {
          const status = err?.response?.status;
          if (status === 401 || status === 403) {
            await clearLocalSession();
          }
        }
      }, delayMs);
    },
    [clearRefreshTimer, performRefresh, clearLocalSession]
  );

  useEffect(() => {
    scheduleRef.current = scheduleProactiveRefresh;
  }, [scheduleProactiveRefresh]);

  // Wire axios interceptor hooks
  useEffect(() => {
    configureApiAuth({
      getAccessToken: () => sessionRef.current?.access_token || null,
      refreshAccessToken: async () => {
        const nextToken = await performRefresh();
        if (nextToken && sessionRef.current && scheduleRef.current) {
          scheduleRef.current(sessionRef.current);
        }
        return nextToken;
      },
      onAuthFailure: () => {
        clearLocalSession();
      },
    });
  }, [performRefresh, clearLocalSession]);

  const runSessionCheck = useCallback(async () => {
    const stored = readStoredSession();
    if (!stored) {
      if (mountedRef.current) {
        setInitializing(false);
        setServerWaking(false);
        setStartupError(null);
      }
      return;
    }

    sessionRef.current = stored;
    const wakeTimer = setTimeout(() => {
      if (mountedRef.current) setServerWaking(true);
    }, COLD_START_HINT_MS);

    try {
      const nowSec = Math.floor(Date.now() / 1000);
      if (!stored.expires_at || stored.expires_at - nowSec <= REFRESH_BUFFER_SEC) {
        const refreshed = await refreshSession(stored.refresh_token);
        if (!mountedRef.current) return;
        commitSession(refreshed);
        scheduleProactiveRefresh(refreshed);
      } else {
        const me = await fetchCurrentUser(stored.access_token);
        if (!mountedRef.current) return;
        const verified = { ...stored, user: me?.user || stored.user };
        commitSession(verified);
        scheduleProactiveRefresh(verified);
      }
      if (mountedRef.current) setStartupError(null);
    } catch (err) {
      if (!mountedRef.current) return;
      const status = err?.response?.status;
      if (status === 401 || status === 403) {
        await clearLocalSession();
      } else if (isColdStartOrNetworkError(err) || status === 503) {
        // Do NOT falsely log the user out or claim bad credentials during Render cold starts
        setStartupError(
          err?.response?.data?.detail || "Server is waking up or unreachable. Please retry."
        );
      } else {
        await clearLocalSession();
      }
    } finally {
      clearTimeout(wakeTimer);
      if (mountedRef.current) {
        setServerWaking(false);
        setInitializing(false);
      }
    }
  }, [commitSession, scheduleProactiveRefresh, clearLocalSession]);

  const retryBootstrap = useCallback(() => {
    setInitializing(true);
    setStartupError(null);
    runSessionCheck();
  }, [runSessionCheck]);

  useEffect(() => {
    mountedRef.current = true;
    const timer = setTimeout(() => {
      runSessionCheck();
    }, 0);
    return () => {
      clearTimeout(timer);
      mountedRef.current = false;
      clearRefreshTimer();
    };
  }, [runSessionCheck, clearRefreshTimer]);

  const login = useCallback(
    async (email, password) => {
      const data = await loginWithPassword(email, password);
      commitSession(data);
      scheduleProactiveRefresh(data);
      setStartupError(null);
      setSessionEpoch((e) => e + 1);
      return data;
    },
    [commitSession, scheduleProactiveRefresh]
  );

  const logout = useCallback(async () => {
    const token = sessionRef.current?.access_token || null;
    await clearLocalSession();
    await logoutSession(token);
  }, [clearLocalSession]);

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user || null,
        isAuthenticated: Boolean(session?.access_token && session?.user),
        initializing,
        serverWaking,
        startupError,
        sessionEpoch,
        login,
        logout,
        retryBootstrap,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
