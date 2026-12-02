// @vitest-environment node
// T-INV-81 (SEC-11, D-199) — the security policy: private reporting, a response target, advisories, the limits of
// what Kodare protects, and the supported versions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const policy = read("SECURITY.md");
const reportUrl = "https://github.com/skoglind/kodare/security/advisories/new";

describe("SECURITY.md", () => {
  it("names GitHub's private vulnerability reporting and the e-mail address", () => {
    expect(policy).toContain(`[Report a vulnerability](${reportUrl})`);
    expect(policy).toContain("<info@kodare.app>");
    expect(policy).toMatch(/\*\*not\*\* in a public issue/);
  });

  it("promises an acknowledgement within 7 days and announces fixes as GitHub security advisories", () => {
    expect(policy).toMatch(/acknowledgement within \*\*7 days\*\*/);
    expect(policy).toContain(
      "[GitHub security advisory](https://github.com/skoglind/kodare/security/advisories)",
    );
    expect(policy).toMatch(/credited in the advisory/);
  });

  it("says what Kodare does not protect against", () => {
    const from = policy.indexOf("**What Kodare does not protect against.**");
    expect(from).toBeGreaterThan(-1);
    const limits = policy.slice(from, policy.indexOf("\n## ", from));
    for (const item of [
      "**Other programs running as you.**",
      "**What a trusted folder runs.**",
      "**Claude Code and the programs in the terminals.**",
      "**A system that is already compromised**",
    ])
      expect(limits).toContain(item);
  });

  it("states the supported versions: the latest release only", () => {
    const section = policy.slice(policy.indexOf("\n## Supported versions\n"));
    expect(section).toMatch(/only the \*\*latest release\*\* is supported/);
    expect(section).toMatch(/\| Older releases +\| no +\|/);
  });
});

describe("the issue forms send security reports to the private channel", () => {
  it("the contact link opens a private report", () => {
    const config = parse(read(".github/ISSUE_TEMPLATE/config.yml")) as {
      blank_issues_enabled: boolean;
      contact_links: { name: string; url: string }[];
    };
    expect(config.blank_issues_enabled).toBe(false);
    expect(config.contact_links.find((l) => l.name === "Security problem")?.url).toBe(reportUrl);
    expect(read(".github/ISSUE_TEMPLATE/bug_report.yml")).toContain("see SECURITY.md");
    expect(read("CONTRIBUTING.md")).toContain("[SECURITY.md](SECURITY.md)");
  });
});
