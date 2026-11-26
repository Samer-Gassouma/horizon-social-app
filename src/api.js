// Thin client for the Horizon backend (see server/README.md).
const KEY = "hz-token";

let token = null;
try { token = localStorage.getItem(KEY); } catch {}

export const getToken = () => token;
export function setToken(t) {
  token = t || null;
  try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch {}
}

let onAuthLost = () => {};
export const setAuthLostHandler = (fn) => { onAuthLost = fn; };

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch("/api" + path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Cannot reach the server. Check your connection.");
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch {} }
  if (!res.ok) {
    if (res.status === 401 && token && !path.startsWith("/auth/signin")) onAuthLost();
    throw new ApiError(res.status, (data && data.error) || "Something went wrong (" + res.status + ").");
  }
  return data;
}

export const get = (p) => api(p);
export const post = (p, body) => api(p, { method: "POST", body: body === undefined ? {} : body });
export const patch = (p, body) => api(p, { method: "PATCH", body });
export const del = (p, body) => api(p, { method: "DELETE", body });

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
