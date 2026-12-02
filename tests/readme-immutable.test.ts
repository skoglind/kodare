// @vitest-environment node
// T-INV-82 (PLAT-09) — the README's instructions for Fedora's image-based desktops (Silverblue, Kinoite, Bazzite) and
// the AppImage integration tools.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");
const start = readme.indexOf("\n### Silverblue, Kinoite and Bazzite\n");
const section = readme.slice(start, readme.indexOf("\n### ", start + 1));

describe("README: Silverblue, Kinoite and Bazzite", () => {
  it("is a section of Install, before Updates", () => {
    expect(start).toBeGreaterThan(readme.indexOf("\n## Install\n"));
    expect(start).toBeLessThan(readme.indexOf("\n### Updates\n"));
  });

  it("recommends the AppImage, with Gear Lever or AppImageLauncher for the menu entry", () => {
    expect(section).toMatch(/\*\*The AppImage\*\* \(recommended\)/);
    expect(section).toContain("[Gear Lever](https://flathub.org/apps/it.mijorus.gearlever)");
    expect(section).toContain(
      "[AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher)",
    );
    // Kodare's own update notice, and the update information (T-PUB-10) for AppImageUpdate.
    expect(section).toContain("**Settings › General › Updates**");
    expect(section).toContain(
      "[AppImageUpdate](https://github.com/AppImageCommunity/AppImageUpdate)",
    );
  });

  it("layers the RPM from the dnf repository with rpm-ostree, the fingerprint checked first", () => {
    const commands = section.slice(section.indexOf("```bash"), section.lastIndexOf("```"));
    const lines = commands.split("\n").filter((l) => l && !l.startsWith("```"));
    expect(lines[0]).toMatch(
      /^wget -qO- https:\/\/kodare\.app\/rpm\/kodare\.gpg \| gpg --show-keys/,
    );
    expect(lines[1]).toMatch(
      /^sudo wget -qO \/etc\/yum\.repos\.d\/kodare\.repo https:\/\/kodare\.app\/rpm\/kodare\.repo/,
    );
    expect(lines[2]).toMatch(/^rpm-ostree install kodare\b/);
    expect(section).toContain("`rpm-ostree uninstall kodare`");
  });
});
