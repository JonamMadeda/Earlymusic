"use client";

import { useEffect } from "react";
import { getPlaybackSnapshot, subscribePlayback } from "@/app/context/playbackStatus";

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export default function SWRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;

    if (!("serviceWorker" in navigator)) return;

    // Retiring old caches is the worker's job alone — its activate handler
    // already deletes every name it does not recognise. Copying that here meant
    // hand-maintaining a second list of cache names: bump the version in sw.js,
    // forget this one, and each mount deleted the new worker's caches including
    // the offline downloads, while the download list in localStorage survived.

    // A first install claims this page without replacing a previous worker.
    // Reloading then is a pointless flash; only an upgrade has to move the page
    // onto the new build.
    let controllerSeen = !!navigator.serviceWorker.controller;
    let regRef = null;
    let intervalId = null;
    let pendingWorker = null;
    let reloadPending = false;
    let reloading = false;

    const isPlaying = () => {
      const state = getPlaybackSnapshot();
      // A machine that sleeps pauses the element without the listener asking.
      // Intent still counts as "in a song", so an update must not reload the
      // page and leave the session restored silent.
      return state.isPlaying === true || state.wantsPlayback === true;
    };

    // A deploy must never cut a song off. Promoting the waiting worker also
    // retires the old caches, so it only happens while the app is in the
    // background and nothing is playing. The reload then happens out of sight;
    // if the listener never backgrounds the app, the update waits for the next
    // launch, which is the browser's normal behaviour for a waiting worker.
    const activateIfIdle = () => {
      if (!pendingWorker || isPlaying()) return;
      if (document.visibilityState !== "hidden") return;
      const worker = pendingWorker;
      pendingWorker = null;
      worker.postMessage("SKIP_WAITING");
    };

    // A controller change can also be triggered by another tab promoting the
    // update. Never reload a visible page or one that is still playing; wait
    // until the app is in the background and the audio has stopped.
    const reloadIfSafe = () => {
      if (!reloadPending || reloading) return;
      if (!navigator.onLine) return;
      if (isPlaying() || document.visibilityState !== "hidden") return;
      reloading = true;
      window.location.reload();
    };

    const noteWaitingWorker = (registration) => {
      if (!registration?.waiting || !navigator.serviceWorker.controller) return;
      pendingWorker = registration.waiting;
      activateIfIdle();
    };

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

    // Once the new worker takes control, move to the new build — but only away
    // from a song and out of sight. The first claim is not an upgrade.
    const onControllerChange = () => {
      if (!controllerSeen) {
        controllerSeen = true;
        return;
      }
      reloadPending = true;
      reloadIfSafe();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    const unsubscribePlayback = subscribePlayback(() => {
      activateIfIdle();
      reloadIfSafe();
    });

    const checkForUpdates = () => {
      if (regRef) regRef.update().catch(() => {});
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") checkForUpdates();
      else {
        // Backgrounding is the safe moment to promote an update. When audio is
        // still playing, this waits for the pause instead.
        activateIfIdle();
        reloadIfSafe();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // An offline pause can leave the reload waiting; retry when the connection
    // returns so the update does not stay pending for the rest of the session.
    const onOnline = () => reloadIfSafe();
    window.addEventListener("online", onOnline);

    navigator.serviceWorker.register("/sw.js").then((reg) => {
      regRef = reg;

      // An update finished downloading while the app was closed — note it now
      // and promote it at the next idle, hidden moment.
      noteWaitingWorker(reg);

      reg.addEventListener("updatefound", () => {
        const newWorker = reg.installing;
        if (!newWorker) return;

        newWorker.addEventListener("statechange", () => {
          if (newWorker.state === "installed") noteWaitingWorker(reg);
        });
      });

      // Discover updates during long-lived sessions.
      intervalId = setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL_MS);
    }).catch((error) => console.error("Unable to prepare offline mode:", error));

    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("click", onOfflineLinkClick, true);
      window.removeEventListener("online", onOnline);
      unsubscribePlayback();
      if (intervalId) clearInterval(intervalId);
    };
  }, []);

  return null;
}
