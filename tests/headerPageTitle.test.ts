import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The full Luumbo bar (wordmark, search, notifications, sign in) belongs to the
// home page. Elsewhere the top bar is a single page title, which is why the
// account page reads the profile name back instead of repeating "Account".
const header = readFileSync(new URL("../app/components/Header.jsx", import.meta.url), "utf8");

describe("page title bar", () => {
  it("keeps the main bar on the home page only", () => {
    const homeBranch = header.slice(
      header.indexOf("{isHomePage ? ("),
      header.indexOf(") : ("),
    );
    expect(homeBranch).toContain('aria-label="Quick access"');
    expect(homeBranch).toContain("Luumbo home");

    const elsewhere = header.slice(header.indexOf(") : ("), header.indexOf("</div>", header.indexOf(") : (")));
    expect(elsewhere).not.toContain('aria-label="Quick access"');
    expect(elsewhere).toContain("{pageTitle}");
  });

  it("shows the account holder's name at the top of the account page", () => {
    expect(header).toContain("const isAccountPage =");
    expect(header).toContain("const accountName = [profile?.first_name, profile?.last_name]");
    expect(header).toContain('const pageTitle = isAccountPage ? accountName || "Account" : sectionName;');
  });
});
