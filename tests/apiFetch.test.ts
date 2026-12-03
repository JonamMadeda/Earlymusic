import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../lib/apiFetch";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apiFetch", () => {
  it("aborts a request that never settles so the UI can retry", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        })
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = apiFetch("/api/data/songs", { timeoutMs: 1000 });
    const assertion = expect(pending).rejects.toMatchObject({ timeout: true });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it("returns the parsed body for a successful response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ songs: [] }), { status: 200 }))
    );

    await expect(apiFetch("/api/data/songs")).resolves.toEqual({ songs: [] });
  });

  it("keeps a caller abort distinct from a timeout", async () => {
    const caller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            });
          })
      )
    );

    const pending = apiFetch("/api/data/songs", { signal: caller.signal });
    caller.abort();
    await expect(pending).rejects.not.toMatchObject({ timeout: true });
  });
});
