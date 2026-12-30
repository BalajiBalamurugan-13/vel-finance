import axios from "axios";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  timeout: 65000, // Tolerate Render cold starts cleanly
});

// In-memory auth hooks registered by AuthContext (avoids circular imports & keeps secrets minimal)
let authHooks = {
  getAccessToken: () => null,
  refreshAccessToken: async () => null,
  onAuthFailure: () => {},
};

let pendingRefreshPromise = null;

export function configureApiAuth(hooks) {
  authHooks = { ...authHooks, ...hooks };
}

function isPublicAuthPath(url = "") {
  return (
    url.includes("/auth/login") ||
    url.includes("/auth/refresh") ||
    url.includes("/auth/logout") ||
    url === "/health" ||
    url.endsWith("/health")
  );
}

api.interceptors.request.use((config) => {
  if (!isPublicAuthPath(config.url || "")) {
    const token = authHooks.getAccessToken();
    if (token) {
      config.headers = config.headers || {};
      config.headers.Authorization = `Bearer ${token}`;
    }
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error?.config;
    const status = error?.response?.status;
    const url = originalRequest?.url || "";

    if (
      status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !isPublicAuthPath(url)
    ) {
      originalRequest._retry = true;
      try {
        // Single-flight refresh so parallel dashboard requests share one /auth/refresh call
        if (!pendingRefreshPromise) {
          pendingRefreshPromise = authHooks.refreshAccessToken().finally(() => {
            pendingRefreshPromise = null;
          });
        }
        const nextToken = await pendingRefreshPromise;
        if (nextToken) {
          originalRequest.headers = originalRequest.headers || {};
          originalRequest.headers.Authorization = `Bearer ${nextToken}`;
          return api(originalRequest);
        }
      } catch {
        // Refresh rejected below
      }
      authHooks.onAuthFailure();
    }

    if (status === 403 && !isPublicAuthPath(url)) {
      const detail = String(error?.response?.data?.detail || "").toLowerCase();
      if (detail.includes("not authorized") || detail.includes("disabled") || detail.includes("not verified")) {
        authHooks.onAuthFailure();
      }
    }

    return Promise.reject(error);
  }
);

export default api;
