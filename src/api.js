// Thin client for the Horizon backend.
// Access token: kept in memory only (15 min). Refresh token: httpOnly cookie the page cannot read.
// On a 401 the client silently asks /auth/refresh for a new access token and retries once.
let token = null;

export const getToken = () => token;
export function setToken(t) { token = t || null; }

let onAuthLost = () => {};
export const setAuthLostHandler = (fn) => { onAuthLost = fn; };

export class ApiError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// One refresh at a time, shared by every request that hit a 401 together.
let refreshing = null;
export function refreshSession() {
  if (!refreshing) {
    refreshing = fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) { token = null; return null; }
        const data = await res.json();
        token = data.token;
        return data; // { token, user }
      })
      .catch(() => null)
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function raw(path, method, body) {
  return fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await raw(path, method, body);
    // access token expired: refresh silently, then retry once
    if (res.status === 401 && token && !path.startsWith("/auth/")) {
      if (await refreshSession()) res = await raw(path, method, body);
    }
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check your connection.");
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch {} }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/signin") && !path.startsWith("/auth/signup")) { token = null; onAuthLost(); }
    throw new ApiError(res.status, (data && data.error) || "Something went wrong (" + res.status + ").", data && data.code);
  }
  return data;
}

export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: "POST", body: body === undefined ? {} : body });
export const patch = (p, body) => api(p, { method: "PATCH", body });
export const del = (p, body) => api(p, { method: "DELETE", body });

/** Sign out on the server (revokes the refresh cookie) and forget the access token. */
export async function logout() {
  try { await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }); } catch {}
  token = null;
}

/**
 * Real-time stream (Server-Sent Events). Needs a one-time ticket because EventSource
 * cannot send an Authorization header. Reconnects with a fresh ticket if the link drops.
 * Returns a function that stops it.
 */
export function openEvents(handlers) {
  let es = null, timer = null, stopped = false;
  const NAMES = ["message", "messages:read", "invite", "invite:accepted", "invite:cancelled", "connection:removed", "group:added"];
  const connect = async () => {
    if (stopped) return;
    try {
      const { ticket } = await post("/events/ticket");
      if (stopped) return;
      es = new EventSource("/api/events?ticket=" + encodeURIComponent(ticket));
      NAMES.forEach((n) => es.addEventListener(n, (e) => {
        let d = null; try { d = JSON.parse(e.data); } catch {}
        handlers[n] && handlers[n](d);
      }));
      es.onopen = () => handlers.open && handlers.open();
      es.onerror = () => { es.close(); es = null; if (!stopped) timer = setTimeout(connect, 3000); };
    } catch {
      if (!stopped) timer = setTimeout(connect, 5000);
    }
  };
  connect();
  return () => { stopped = true; clearTimeout(timer); es && es.close(); };
}
