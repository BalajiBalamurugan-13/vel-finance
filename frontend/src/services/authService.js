import axios from "axios";

const API_BASE = import.meta.env.VITE_API_URL;
const AUTH_TIMEOUT_MS = 65000; // Tolerates Render free-tier cold start (~30-60s)

const authClient = axios.create({
  baseURL: API_BASE,
  timeout: AUTH_TIMEOUT_MS,
});

export async function loginWithPassword(email, password) {
  const response = await authClient.post("/auth/login", {
    email: email.trim(),
    password,
  });
  return response.data;
}

export async function refreshSession(refreshToken) {
  const response = await authClient.post("/auth/refresh", {
    refresh_token: refreshToken,
  });
  return response.data;
}

export async function fetchCurrentUser(accessToken) {
  const response = await authClient.get("/auth/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return response.data;
}

export async function logoutSession(accessToken) {
  try {
    await axios.post(
      `${API_BASE}/auth/logout`,
      null,
      {
        timeout: 8000,
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
      }
    );
  } catch {
    // Best-effort remote revocation; local session & private cache are always cleared.
  }
}

export async function pingBackendHealth() {
  const response = await axios.get(`${API_BASE}/health`, { timeout: AUTH_TIMEOUT_MS });
  return response.data;
}
