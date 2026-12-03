// Thin authenticated fetch wrapper. Auth rides on an HttpOnly cookie, so
// there is no token to attach here — same-origin requests just work.

// A stalled request used to leave the caller waiting forever: the home feed
// kept its skeleton and the retry button never appeared because the promise
// never settled. Abort the request instead so the UI can show its own error
// state and try again.
const DEFAULT_TIMEOUT_MS = 15_000;

export async function apiFetch(path, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: callerSignal, ...rest } = options;
  const headers = { ...rest.headers };

  if (rest.body && !(rest.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
  const timer = hasTimeout ? setTimeout(abort, timeoutMs) : null;

  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", abort, { once: true });
  }

  try {
    const res = await fetch(path, {
      ...rest,
      headers,
      credentials: "same-origin",
      signal: controller.signal,
    });

    if (!res.ok) {
      const error = await res.json().catch(() => ({ error: "Request failed" }));
      const isAuthAttempt =
        path.startsWith("/api/auth/login") ||
        path.startsWith("/api/auth/register") ||
        path.startsWith("/api/auth/me");

      // Token expired/revoked: let the AuthProvider sign out globally so
      // the app never sits half-logged-in with failing requests.
      if (!isAuthAttempt && res.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("auth:unauthorized"));
      }
      const err = new Error(error.error || `HTTP ${res.status}`);
      err.status = res.status;
      if (res.headers.has("Retry-After")) {
        err.retryAfter = parseInt(res.headers.get("Retry-After") || "0", 10);
      }
      throw err;
    }
    return await res.json();
  } catch (error) {
    if (controller.signal.aborted && !callerSignal?.aborted) {
      const err = new Error("The request took too long. Check your connection and try again.");
      err.timeout = true;
      throw err;
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    callerSignal?.removeEventListener("abort", abort);
  }
}
