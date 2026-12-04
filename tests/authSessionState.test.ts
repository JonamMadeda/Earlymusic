import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { loadAuthModule } from "./authRegressionHarness";

const query = vi.fn();
const auth = loadAuthModule(new URL("../lib/auth.js", import.meta.url), {
  "./neon": { db: { query } },
});

const request = (cookie?: string) =>
  new NextRequest("http://localhost/api/auth/me", {
    headers: cookie ? { cookie } : {},
  });

const row = {
  id: "user-1",
  email: "a@example.test",
  name: "A",
  role: "user",
  created_at: "2026-01-01T00:00:00.000Z",
  session_id: "session-1",
  token: "token-1",
  expires_at: "2026-12-12T00:00:00.000Z",
  session_updated_at: new Date().toISOString(),
  ip: null,
  user_agent: null,
};

const stale = () => ({
  ...row,
  session_updated_at: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
});

beforeEach(() => {
  query.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("getSessionState", () => {
  it("reports a missing cookie without touching the database", async () => {
    const state = await auth.getSessionState(request());
    expect(state).toEqual({ user: null, status: "missing", renewed: false });
    expect(query).not.toHaveBeenCalled();
  });

  it("distinguishes a cookie whose row is gone", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const state = await auth.getSessionState(request("lumbo_session=token-1.signature"));
    expect(state).toEqual({ user: null, status: "unknown", renewed: false });
  });

  it("returns the user without renewing a fresh session", async () => {
    query.mockResolvedValueOnce({ rows: [row] });
    const state = await auth.getSessionState(request("lumbo_session=token-1.signature"));
    expect(state.status).toBe("ok");
    expect(state.renewed).toBe(false);
    expect(state.user).toMatchObject({ id: "user-1", session_id: "session-1" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("renews an idle session and says so", async () => {
    query.mockResolvedValueOnce({ rows: [stale()] }).mockResolvedValueOnce({ rows: [] });
    const state = await auth.getSessionState(request("lumbo_session=token-1.signature"));
    expect(state.renewed).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("leaves the cookie alone when renewal fails", async () => {
    query.mockResolvedValueOnce({ rows: [stale()] }).mockRejectedValueOnce(new Error("write failed"));
    const state = await auth.getSessionState(request("lumbo_session=token-1.signature"));
    expect(state.renewed).toBe(false);
    expect(state.user.expires_at).toBe(row.expires_at);
  });
});
