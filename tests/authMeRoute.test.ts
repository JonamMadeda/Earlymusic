import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { loadAuthModule } from "./authRegressionHarness";

const SESSION_STATUS = { MISSING: "missing", UNKNOWN: "unknown", OK: "ok" };
const getSessionState = vi.fn();
const getSessionValue = vi.fn();
const setSessionCookie = vi.fn((response: any, value: string, expiresAt?: string) => {
  response.cookies.set("lumbo_session", value, {
    httpOnly: true,
    path: "/",
    maxAge: 60,
    ...(expiresAt ? { expires: new Date(expiresAt) } : {}),
  });
});
const auth = { SESSION_STATUS, getSessionState, getSessionValue, setSessionCookie };

const { GET } = loadAuthModule(new URL("../app/api/auth/me/route.ts", import.meta.url), {
  "next/server": { NextRequest, NextResponse },
  "@/lib/auth": auth,
});

const request = () => new NextRequest("http://localhost/api/auth/me");
const user = {
  id: "user-1",
  email: "a@example.test",
  name: "A",
  expires_at: "2026-12-12T00:00:00.000Z",
};

beforeEach(() => {
  getSessionState.mockReset();
  getSessionValue.mockReset().mockReturnValue("test.signature");
  setSessionCookie.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("GET /api/auth/me", () => {
  it("marks a cookie-less request as final", async () => {
    getSessionState.mockResolvedValue({
      user: null,
      status: SESSION_STATUS.MISSING,
      renewed: false,
    });
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "Not authenticated.",
      reason: "no_session",
    });
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it("marks a vanished session as retryable", async () => {
    getSessionState.mockResolvedValue({
      user: null,
      status: SESSION_STATUS.UNKNOWN,
      renewed: false,
    });
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "Not authenticated.",
      reason: "session_not_found",
    });
    expect(setSessionCookie).not.toHaveBeenCalled();
  });

  it("does not rewrite the cookie on an ordinary check", async () => {
    getSessionState.mockResolvedValue({
      user,
      status: SESSION_STATUS.OK,
      renewed: false,
    });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect((await response.json()).user.id).toBe("user-1");
    expect(setSessionCookie).not.toHaveBeenCalled();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refreshes the cookie only when the session slid forward", async () => {
    getSessionState.mockResolvedValue({
      user,
      status: SESSION_STATUS.OK,
      renewed: true,
    });
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(setSessionCookie).toHaveBeenCalledWith(response, "test.signature", user.expires_at);
    expect(response.headers.get("set-cookie")).toContain("lumbo_session=test.signature");
  });

  it("reports an unreadable lookup as a retryable 503", async () => {
    getSessionState.mockRejectedValue(new Error("database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toEqual({
      error: "Unable to verify session.",
      retryable: true,
    });
  });
});
