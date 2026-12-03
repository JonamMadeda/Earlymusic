"use client";

import { useEffect } from "react";

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

const activateWaiting = (reg) => {
  reg.waiting?.postMessage("SKIP_WAITING");
};

export default function SWRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;

    if (!("serviceWorker" in navigator)) return;

    // Retiring old caches is the worker's job alone — its activate handler
    // already deletes every name it does not recognise. Copying that here meant
    // hand-maintaining a second list of cache names: bump the version in sw.js,
    // forget this one, and each mount deleted the new worker's caches including
    // the offline downloads, while the download list in localStorage survived.

    let refreshing = false;
    let regRef = null;
    let intervalId = null;

    // Next's client-side navigations need an RSC response, which cannot be
    // fetched offline. Without this, tapping a normal <Link> such as Account →
    // Manage downloads leaves the app on a loading screen. A real navigation
    // lets the worker answer with its prepared Downloads shell instead.
    const onOfflineLinkClick = (event) => {
      if (navigator.onLine) return;
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }

      const target = event.target;
      const anchor = target instanceof Element ? target.closest("a[href]") : null;
      if (!anchor || anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;

      let url;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (url.protocol !== "http:" && url.protocol !== "https:") return;

      const sameDocument =
        url.pathname === window.location.pathname && url.search === window.location.search;
      if (sameDocument) {
        // In-page section links still work; a link to the current page would
        // otherwise start an RSC request that can only fail.
        if (url.hash && url.hash !== window.location.hash) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      window.location.assign(url.href);
    };
    document.addEventListener("click", onOfflineLinkClick, true);

    // Once the new worker takes control, reload once into the new version.
    const onControllerChange = () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    const checkForUpdates = () => {
      if (regRef) regRef.update().catch(() => {});
    };
    const checkOnVisible = () => {
      if (document.visibilityState === "visible") checkForUpdates();
    };
    document.addEventListener("visibilitychange", checkOnVisible);

    navigator.serviceWorker.register("/sw.js").then((reg) => {
      regRef = reg;

      // An update finished downloading while the app was closed — activate now.
      if (reg.waiting && navigator.serviceWorker.controller) {
        activateWaiting(reg);
      }

      reg.addEventListener("updatefound", () => {
        const newWorker = reg.installing;
        if (!newWorker) return;

        newWorker.addEventListener("statechange", () => {
          // New version downloaded — activate immediately (auto-update).
          if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
            activateWaiting(reg);
          }
        });
      });

      // Discover updates during long-lived sessions.
      intervalId = setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS);
    }).catch((error) => console.error("Unable to prepare offline mode:", error));

    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", checkOnVisible);
      document.removeEventListener("click", onOfflineLinkClick, true);
      if (intervalId) clearInterval(intervalId);
    };
  }, []);

  return null;
}
