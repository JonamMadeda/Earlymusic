import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A service-worker update used to reload the page as soon as the new worker
// took control. On a music app that cuts the current song off, and the first
// install did it too. These guards keep the promotion and reload tied to an
// idle, hidden page instead of an arbitrary controllerchange.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const registrar = read("../app/components/SWRegister.js");
const worker = read("../public/sw.js");

describe("service worker updates", () => {
  it("never activates a waiting worker while audio is playing", () => {
    const activate = registrar.slice(
      registrar.indexOf("const activateIfIdle"),
      registrar.indexOf("const reloadIfSafe")
    );
    expect(activate).toContain("if (!pendingWorker || isPlaying()) return;");
    expect(activate).toContain('if (document.visibilityState !== "hidden") return;');
    expect(activate).toContain('worker.postMessage("SKIP_WAITING")');
  });

  it("never reloads a visible page, an offline page, or a song in progress", () => {
    const reload = registrar.slice(
      registrar.indexOf("const reloadIfSafe"),
      registrar.indexOf("const noteWaitingWorker")
    );
    expect(reload).toContain("if (!reloadPending || reloading) return;");
    expect(reload).toContain("if (!navigator.onLine) return;");
    expect(reload).toContain('if (isPlaying() || document.visibilityState !== "hidden") return;');
    expect(reload).toContain("window.location.reload()");
  });

  it("does not reload on the first install's claim", () => {
    expect(registrar).toContain("let controllerSeen = !!navigator.serviceWorker.controller;");
    expect(registrar).toContain("if (!controllerSeen) {");
  });

  it("treats a system-paused song as still in progress", () => {
    // The OS can pause the element while a machine sleeps; the listener never
    // stopped the session, so an update must not reload it into a silent state.
    expect(registrar).toContain("state.isPlaying === true || state.wantsPlayback === true");
  });

  it("leaves updates waiting for the app instead of taking over on install", () => {
    expect(worker).toContain("if (!self.registration?.active) self.skipWaiting();");
  });
});
