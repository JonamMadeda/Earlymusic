import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The offline indicator used to be a pill inside the header's control cluster,
// where it cost ~101px and shoved the Sign in button leftward on a 411px screen,
// then a full-width strip that covered the top of every page. It is now a small
// tag inside the bar itself. These guards keep it there.
const header = readFileSync(new URL("../app/components/Header.jsx", import.meta.url), "utf8");

describe("offline indicator", () => {
  it("renders one small tag, shared by both bar layouts", () => {
    expect(header.match(/CloudOff/g)).toHaveLength(2); // import + the one glyph
    expect(header).toMatch(/role="status"/);
    expect(header).toContain("const offlineTag =");
    expect(header.match(/\{offlineTag\}/g)).toHaveLength(2);
  });

  it("does not take over the top of the page", () => {
    // The old state was a full-width strip under the bar.
    expect(header).not.toContain("downloaded songs are available");
    expect(header).not.toMatch(/border-t border-amber-200/);
    expect(header).toMatch(/rounded-full border border-amber-200 bg-amber-50/);
  });

  it("keeps the state out of the control cluster", () => {
    const start = header.indexOf("{showSignIn &&");
    const end = header.indexOf("</nav>", start);
    const cluster = header.slice(start, end);
    expect(cluster.length, "cluster slice not found").toBeGreaterThan(0);
    expect(cluster).not.toMatch(/isOnline/);
    expect(cluster).not.toMatch(/CloudOff/);
    expect(cluster).not.toMatch(/offlineTag/);
  });

  it("stays still, because a permanent warning should not animate forever", () => {
    expect(header).not.toMatch(/animate-pulse/);
    expect(header).not.toMatch(/uppercase tracking-wider/);
  });

  it("never claims playback is active, and keeps sign-in online-only", () => {
    expect(header).not.toContain("playing from");
    expect(header).toMatch(/showSignIn = isOnline &&/);
  });
});

describe("header controls and search", () => {
  it("keeps the wordmark and compact controls from growing on touch", () => {
    expect(header).toMatch(/className="tap-sm inline-flex h-8.5 shrink-0/);
    expect(header).toContain('aria-label="Quick access"');
    expect(header.match(/aria-haspopup="dialog"/g)).toHaveLength(2);
    expect(header).toContain('const shortcut = isApple ? "⌘ K" : "Ctrl K"');
  });

  it("keeps search focus inside and restores the trigger on close", () => {
    const search = readFileSync(new URL("../app/components/GlobalSearchModal.jsx", import.meta.url), "utf8");
    expect(search).toContain('document.addEventListener("keydown", trapFocus)');
    expect(search).toContain('document.removeEventListener("keydown", trapFocus)');
    expect(search).toContain("trigger?.isConnected");
    expect(search).toContain("trigger.focus()");
    expect(search).toContain('className="min-w-0 flex-1 bg-transparent text-base');
    expect(search).toContain("max-h-[calc(100dvh-5rem)]");
  });
});

// The bar is pinned by structure, not by behaviour: layout.js puts it in the
// flex column *above* #app-scroll, so it never scrolls and needs no collapse,
// no negative margin and no `position` to hold it in place.
describe("the bar stays pinned", () => {
  it("sits outside the scroll container", () => {
    const layout = readFileSync(new URL("../app/layout.js", import.meta.url), "utf8");
    const shell = layout.slice(layout.indexOf('id="app-shell"'), layout.indexOf("</main>"));
    expect(shell.indexOf("<Header />")).toBeLessThan(shell.indexOf('id="app-scroll"'));
  });

  it("stays in normal flow, with no fixed or sticky positioning", () => {
    // `sticky top-0` / `fixed` would lift it out of the column and make the
    // scroll area grow under it; in flow it simply cannot scroll.
    expect(header).not.toMatch(/sticky top-0/);
    expect(header).not.toMatch(/\bfixed\b/);
    expect(header).toMatch(/relative z-\[200\]/);
  });

  it("never moves, so it never has to hand its space back", () => {
    expect(header).not.toMatch(/marginTop: -/);
    expect(header).not.toMatch(/inert=/);
    expect(header).not.toMatch(/addEventListener\("scroll"/);
  });

  it("keeps the mobile wordmark at the size the brand is elsewhere", () => {
    expect(header).toMatch(/text-\[18px\][^>]*>\s*Luumbo/);
  });
});
