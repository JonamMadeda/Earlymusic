import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const origin = "https://app.test";
const offlineUrl = `${origin}/library?tab=downloads`;
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const absolute = (request: any) => new URL(typeof request === "string" ? request : request.url, origin).href;

function worker(options: { setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout; registration?: unknown } = {}) {
  const buckets = new Map<string, Map<string, Response>>();
  const caches = {
    keys: async () => [...buckets.keys()],
    delete: vi.fn(async (name: string) => buckets.delete(name)),
    open: async (name: string) => {
      if (!buckets.has(name)) buckets.set(name, new Map());
      const entries = buckets.get(name)!;
      return {
        keys: async () => [...entries.keys()].map(url => new Request(url)),
        match: async (request: any) => entries.get(absolute(request))?.clone(),
        put: async (request: any, response: Response) => { entries.set(absolute(request), response.clone()); },
        delete: async (request: any) => entries.delete(absolute(request)),
      };
    },
  };
  const fetch = vi.fn(async (request: any, _init?: any) => {
    const url = absolute(request);
    if (url === offlineUrl) return new Response('<link rel="stylesheet" href="/_next/static/site.css"><script src="/_next/static/app.js"></script><a href="/api/auth/me">not an asset</a>', { headers: { "Content-Type": "text/html" } });
    if (url.endsWith("site.css")) return new Response('@font-face{src:url("./media/font.woff2")}', { headers: { "Content-Type": "text/css" } });
    return new Response("asset");
  });
  const handlers = new Map<string, (event: any) => void>();
  const self = {
    location: { origin },
    navigator: { onLine: true },
    registration: options.registration,
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
    addEventListener: (name: string, callback: any) => handlers.set(name, callback),
  };
  runInNewContext(source, {
    self,
    caches,
    fetch,
    URL,
    Response,
    Set,
    AbortController,
    setTimeout: options.setTimeout ?? setTimeout,
    clearTimeout: options.clearTimeout ?? clearTimeout,
  });
  const lifecycle = async (name: string, data?: string) => {
    let work: Promise<any> | undefined;
    handlers.get(name)!({ data, waitUntil: (promise: Promise<any>) => { work = promise; } });
    await work;
  };
  const request = async (path: string, headers = {}, mode = "cors") => {
    let response: Promise<Response> | undefined;
    handlers.get("fetch")!({
      request: { url: new URL(path, origin).href, method: "GET", headers: new Headers(headers), mode },
      respondWith: (promise: Promise<Response>) => { response = promise; },
    });
    return response ? await response : undefined;
  };
  const offline = () => fetch.mockRejectedValue(new TypeError("Network unavailable"));
  return { caches, buckets, fetch, self, lifecycle, request, offline };
}

describe("offline application shell", () => {
  it("installs the downloads document, JS, CSS and font before activating", async () => {
    const w = worker();
    await w.lifecycle("install");
    expect(w.self.skipWaiting).toHaveBeenCalledOnce();
    expect(w.fetch.mock.calls.map(([request]) => absolute(request))).toEqual([
      offlineUrl, `${origin}/_next/static/site.css`, `${origin}/_next/static/app.js`, `${origin}/_next/static/media/font.woff2`,
    ]);
    w.offline();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
    expect(await (await w.request("/_next/static/app.js"))?.text()).toBe("asset");
  });

  it("waits for the app before replacing a running worker", async () => {
    // A deploy must not take over while a song is playing. The page promotes
    // this worker only when it is hidden and idle.
    const w = worker({ registration: { active: { state: "activated" } } });
    await w.lifecycle("install");
    expect(w.self.skipWaiting).not.toHaveBeenCalled();
    w.offline();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
  });

  it("ignores url() tokens inside CSS data URIs", async () => {
    // The player noise texture ends with filter='url(%23n)'. Treating that as
    // a stylesheet-relative asset requested /_next/static/css/%23n, whose 404
    // aborted the install and left an older worker serving an older shell.
    const w = worker();
    const html = '<link rel="stylesheet" href="/_next/static/noise.css"><script src="/_next/static/app.js"></script>';
    w.fetch.mockImplementation(async (request: any) => {
      const url = absolute(request);
      if (url === offlineUrl) return new Response(html, { headers: { "Content-Type": "text/html" } });
      if (url.endsWith("noise.css")) {
        return new Response(
          `.x{background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Crect filter='url(%23n)'/%3E%3C/svg%3E")}`,
          { headers: { "Content-Type": "text/css" } }
        );
      }
      return new Response("asset");
    });

    await w.lifecycle("install");
    expect(w.self.skipWaiting).toHaveBeenCalledOnce();
    expect(w.fetch.mock.calls.map(([request]) => absolute(request))).toEqual([
      offlineUrl, `${origin}/_next/static/noise.css`, `${origin}/_next/static/app.js`,
    ]);

    w.offline();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
  });

  it("keeps installing when an optional CSS resource is missing", async () => {
    const w = worker();
    const html = '<link rel="stylesheet" href="/_next/static/site.css"><script src="/_next/static/app.js"></script>';
    w.fetch.mockImplementation(async (request: any) => {
      const url = absolute(request);
      if (url === offlineUrl) return new Response(html, { headers: { "Content-Type": "text/html" } });
      if (url.endsWith("site.css")) {
        return new Response('@font-face{src:url("/_next/static/media/missing.woff2")}', { headers: { "Content-Type": "text/css" } });
      }
      if (url.endsWith("missing.woff2")) return new Response("missing", { status: 404 });
      return new Response("asset");
    });

    await w.lifecycle("install");
    expect(w.self.skipWaiting).toHaveBeenCalledOnce();
    w.offline();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
    expect(await (await w.request("/_next/static/app.js"))?.text()).toBe("asset");
  });

  it("does not replace a working installation if shell preparation fails", async () => {
    const w = worker();
    w.fetch.mockRejectedValueOnce(new TypeError("offline"));
    await expect(w.lifecycle("install")).rejects.toThrow();
    expect(w.self.skipWaiting).not.toHaveBeenCalled();
  });

  it("redirects an unvisited offline page to downloads, not mismatched root HTML", async () => {
    const w = worker();
    await w.lifecycle("install");
    w.offline();
    const response = await w.request("/songs?search=anything", {}, "navigate");
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(offlineUrl);
  });

  it("never hands offline HTML to a missing script or RSC request", async () => {
    const w = worker();
    await w.lifecycle("install");
    w.offline();
    expect((await w.request("/_next/static/missing.js"))?.type).toBe("error");
    expect((await w.request("/songs?_rsc=unknown", { RSC: "1" }))?.type).toBe("error");
  });

  it("leaves APIs, bearer requests, partial audio and foreign resources uncached", async () => {
    const w = worker();
    for (const [url, headers] of [
      ["/api/auth/me", {}], ["/api/data/songs", {}], ["/private", { authorization: "Bearer test" }],
      ["/audio/song.mp3", { range: "bytes=0-" }], ["https://other.test/script.js", {}],
    ] as const) expect(await w.request(url, headers)).toBeUndefined();
    expect(w.fetch).not.toHaveBeenCalled();
  });

  it("preserves downloaded bytes and the shell on upgrade and cache trimming", async () => {
    const w = worker();
    await w.lifecycle("install");
    await (await w.caches.open("lumbo-audio-cache-v1")).put("/audio/saved", new Response("audio", { headers: { "x-luumbo-download": "1" } }));
    await w.caches.open("lumbo-app-v7");
    await w.lifecycle("activate");
    expect(w.buckets.has("lumbo-app-v7")).toBe(false);
    expect(w.buckets.has("lumbo-audio-cache-v1")).toBe(true);
    expect(w.self.clients.claim).toHaveBeenCalledOnce();
    for (let i = 0; i < 125; i++) await w.request(`/asset-${i}.png`);
    await new Promise(resolve => setImmediate(resolve));
    const runtime = [...w.buckets.entries()].find(([name]) => name.startsWith("lumbo-app-") && !name.endsWith("-offline"))![1];
    expect(runtime.size).toBeLessThanOrEqual(120);
    w.offline();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
    expect(await (await w.request("/_next/static/app.js"))?.text()).toBe("asset");
    expect(await (await w.request("/audio/saved"))?.text()).toBe("audio");
  });

  it("serves the live document instead of an older cached build", async () => {
    // A cached navigation document may belong to a build whose chunks have
    // since been trimmed. Online launches must hit the network so the page and
    // its script hrefs always match the deployed build.
    const appCache = source.match(/const CACHE_NAME = "([^"]+)"/)![1];
    const w = worker();
    const html = (body: string) => new Response(body, { headers: { "Content-Type": "text/html" } });
    await (await w.caches.open(appCache)).put(`${origin}/`, html("build 1"));
    w.fetch.mockImplementation(async () => html("build 2"));

    expect(await (await w.request("/", {}, "navigate"))?.text()).toBe("build 2");
  });

  it("falls back to the prepared shell when a live navigation stalls", async () => {
    const timers: (() => void)[] = [];
    const w = worker({
      setTimeout: ((callback: () => void) => {
        timers.push(callback);
        return timers.length;
      }) as unknown as typeof setTimeout,
      clearTimeout: (() => {}) as typeof clearTimeout,
    });
    await w.lifecycle("install");

    w.fetch.mockImplementation((_request: any, init: any) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })
    );

    const pending = w.request("/", {}, "navigate");
    await new Promise((resolve) => setImmediate(resolve));
    expect(timers.length).toBeGreaterThan(0);
    timers[0]();

    const response = await pending;
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(offlineUrl);

    // The redirect target must come from Cache Storage, not a second stall.
    w.fetch.mockClear();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
    expect(w.fetch).not.toHaveBeenCalled();
  });

  it("skips the network and opens Downloads immediately when the browser is offline", async () => {
    // An offline launch must not try to hydrate the cached home page: its API
    // calls all fail and the listener never reaches their downloaded songs.
    const w = worker();
    const html = (body: string) => new Response(body, { headers: { "Content-Type": "text/html" } });
    await w.lifecycle("install");
    await (await w.caches.open(source.match(/const CACHE_NAME = "([^"]+)"/)![1]))
      .put(`${origin}/`, html("old home"));
    w.fetch.mockClear();
    w.self.navigator.onLine = false;

    const response = await w.request("/", {}, "navigate");
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(offlineUrl);
    expect(w.fetch).not.toHaveBeenCalled();
  });

  it("clears private bytes but not the offline application on sign-out", async () => {
    const w = worker();
    await w.lifecycle("install");
    await w.caches.open("lumbo-audio-cache-v1");
    await w.lifecycle("message", "CLEAR_PRIVATE_CACHES");
    expect(w.buckets.has("lumbo-audio-cache-v1")).toBe(false);
    w.offline();
    expect((await w.request("/library?tab=downloads", {}, "navigate"))?.status).toBe(200);
  });
});
