const CACHE_NAME = "lumbo-app-v12";
const SHELL_CACHE = `${CACHE_NAME}-offline`;
const OFFLINE_URL = "/library?tab=downloads";
const AUDIO_CACHE = "lumbo-audio-cache-v1";
const MAX_AUDIO_ENTRIES = 30;
const MAX_APP_ENTRIES = 120;
const OFFLINE_HEADER = "x-luumbo-download";
// A navigation that is neither answered nor rejected (WiFi connected, no
// internet) used to hold the launch behind Chrome's progress bar until the
// browser's own TCP timeout. Cap the wait and paint the prepared shell.
const NAVIGATION_TIMEOUT_MS = 12_000;
let offlineUntil = 0;

self.addEventListener("install", (event) => {
  event.waitUntil(
    prepareOfflineShell().then(() => {
      // A first install has no previous worker, so taking over immediately only
      // means the current page gets offline support. During an update, wait for
      // the app to send SKIP_WAITING while it is hidden and not playing, so a
      // deploy can never cut a song off mid-listen.
      if (!self.registration?.active) self.skipWaiting();
    })
  );
});

// `src`/`href` attributes and CSS `url(...)` values are scanned from the
// document. Only same-origin paths under /_next/static/ are shell assets.
//
// The leading-path check matters: a CSS data URI can embed its own url()
// token (the player noise texture ends with filter='url(%23n)'). Resolving
// "%23n" against the stylesheet produced /_next/static/css/%23n, whose 404
// used to abort every install and leave an older worker serving an older
// Downloads page.
const addShellAsset = (value, base, target) => {
  const raw = String(value).trim();
  if (!raw.startsWith("/") && !raw.startsWith("./") && !raw.startsWith("../")) return;
  let url;
  try {
    url = new URL(raw.replaceAll("&amp;", "&"), base);
  } catch {
    return;
  }
  if (url.origin === self.location.origin && url.pathname.startsWith("/_next/static/")) {
    target.add(url.href);
  }
};

const prepareOfflineShell = async () => {
  const cache = await caches.open(SHELL_CACHE);
  const page = await fetch(OFFLINE_URL, { cache: "reload" });
  if (!page.ok || !page.headers.get("content-type")?.includes("text/html")) {
    throw new Error("Unable to prepare offline downloads");
  }
  const html = await page.text();

  // Scripts and stylesheets referenced by the document are required: without
  // them the cached page cannot hydrate. Fonts and other CSS resources are
  // best-effort so one missing file cannot disable offline mode entirely.
  const required = new Set();
  const optional = new Set();
  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    addShellAsset(match[1], self.location.origin, required);
  }

  // The shell must retain its own build's chunks even when the browsing cache is trimmed.
  for (const url of required) {
    const response = await fetch(url, { cache: "reload" });
    if (!response.ok) throw new Error("Unable to prepare offline assets");
    if (response.headers.get("content-type")?.includes("text/css")) {
      const css = await response.clone().text();
      for (const match of css.matchAll(/url\(["']?([^"'()]+)["']?\)/g)) {
        addShellAsset(match[1], url, optional);
      }
    }
    await cache.put(url, response);
  }

  for (const url of optional) {
    if (required.has(url)) continue;
    try {
      const response = await fetch(url, { cache: "reload" });
      if (response.ok) await cache.put(url, response);
    } catch {}
  }

  // Store the HTML we already read. Keeping the original response body alive
  // across every asset fetch risked it being closed before Cache.put read it.
  await cache.put(
    OFFLINE_URL,
    new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } })
  );
};

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== AUDIO_CACHE && key !== SHELL_CACHE)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") {
    self.skipWaiting();
  }
  if (event.data === "CLEAR_PRIVATE_CACHES") {
    event.waitUntil(clearPrivateCaches());
  }
});

// Remove every cached API response (auth state, library, playlists,
// profiles) so signing out cannot leave another account's data behind.
const clearPrivateCaches = async () => {
  // The audio cache holds the account's downloaded tracks. Drop it with the
  // API responses so a shared device cannot show the previous listener's
  // downloads after sign-out.
  try {
    await caches.delete(AUDIO_CACHE);
  } catch {}
  const names = await caches.keys();
  await Promise.all(
    names.map(async (name) => {
      const cache = await caches.open(name);
      const requests = await cache.keys();
      await Promise.all(
        requests
          .filter((request) => new URL(request.url).pathname.startsWith("/api/"))
          .map((request) => cache.delete(request))
      );
    })
  );
};

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET") return;

  // Never cache API responses. They are authenticated (cookie or bearer)
  // and Cache Storage is plaintext, origin-readable, and survives logout.
  if (url.pathname.startsWith("/api/")) return;
  if (request.headers.has("authorization")) return;

  if (url.pathname.includes("/audio/")) {
    // A Range response is only a slice of the file. Caching it under the
    // track's URL would serve that slice as the whole song on the next play,
    // so partial requests always go to the network. Matching on the path
    // rather than the bucket hostname keeps this working when audio moves
    // to a custom domain.
    if (request.headers.has("range")) return;
    event.respondWith(
      fromCache(request, AUDIO_CACHE).then((res) => res || fetch(request).catch(() => new Response("", { status: 503 })))
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(fromCache(request).then((res) => res || Response.error()));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(fromStartup(request));
    return;
  }

  // RSC and scripts must fail as requests, not receive a document they cannot parse.
  event.respondWith(fromNetwork(request).then((res) => res || Response.error()));
});

const fromCache = async (request, cacheName = CACHE_NAME) => {
  try {
    if (cacheName === CACHE_NAME) {
      const shell = await caches.open(SHELL_CACHE);
      const asset = await shell.match(request);
      if (asset) return asset;
    }
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (cached) return cached;

    const response = await fetch(request);
    if (response.ok) {
      const stored = response.clone();
      cache
        .put(request, stored)
        .then(() => (cacheName === AUDIO_CACHE ? trimAudioCache(cache) : trimAppCache(cache)))
        .catch(() => {});
    }
    return response;
  } catch {
    return null;
  }
};

// Streams share the cache with explicit downloads, so trimming has to spare
// anything the listener asked to keep. Cache keys come back in insertion
// order, so the oldest stream is the one that goes.
const trimAudioCache = async (cache) => {
  const keys = await cache.keys();
  let excess = keys.length - MAX_AUDIO_ENTRIES;
  if (excess <= 0) return;
  for (const key of keys) {
    if (excess <= 0) break;
    const stored = await cache.match(key);
    if (stored?.headers.get(OFFLINE_HEADER)) continue;
    await cache.delete(key);
    excess -= 1;
  }
};

const isBrowserOffline = () =>
  typeof self.navigator !== "undefined" && self.navigator.onLine === false;

// Navigations are network-first. Serving a cached document first meant a
// listener could be left on an older build whose chunks had already been
// trimmed, and offline could hydrate a page whose API calls all fail instead
// of reaching the Downloads tab. When the browser already knows it is offline
// we skip the network entirely and paint the prepared shell, so launch does
// not sit on a request that cannot succeed.
//
// A dead connection is not the same as a known-offline one: `navigator.onLine`
// stays true on WiFi with no internet, and fetch can hang for a minute before
// rejecting. Abort after a bounded wait, then serve the prepared shell. The
// short `offlineUntil` window stops the redirect target from starting a second
// stalled request before the worker has answered it from Cache Storage.
const fromStartup = async (request) => {
  if (isBrowserOffline()) return offlineNavigation(request);
  if (Date.now() < offlineUntil) return offlineNavigation(request);

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS)
    : null;

  try {
    const response = await fetch(request, controller ? { signal: controller.signal } : undefined);
    offlineUntil = 0;
    return response;
  } catch {
    offlineUntil = Date.now() + NAVIGATION_TIMEOUT_MS;
    return offlineNavigation(request);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const fromNetwork = async (request) => {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      // Not awaited: the response is already streaming to the page, and a
      // quota rejection must not fail the navigation. fromCache chains this
      // same put; leaving it bare logged an unhandled rejection every time.
      cache
        .put(request, response.clone())
        .then(() => trimAppCache(cache))
        .catch(() => {});
    }
    return response;
  } catch {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    return cached || null;
  }
};

// Only the audio cache had a ceiling, so this one grew until the browser
// evicted the whole origin — which also took the offline downloads with it.
// Keys come back in insertion order, so the oldest cached resource is what goes.
const trimAppCache = async (cache) => {
  const keys = await cache.keys();
  const excess = keys.length - MAX_APP_ENTRIES;
  if (excess <= 0) return;
  await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
};

const offlineNavigation = async (request) => {
  const cache = await caches.open(SHELL_CACHE);
  const page = await cache.match(OFFLINE_URL);
  if (!page) return Response.error();
  const destination = new URL(OFFLINE_URL, self.location.origin);
  if (request.url !== destination.href) return Response.redirect(destination.href, 302);
  return page;
};
