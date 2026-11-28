// Converts the kodare.se logo ("k_" set in a generic monospace <text>) into a path-only SVG so it
// renders identically everywhere (AC-M0-04). One-off brand tool; not part of the app build.
//
// Usage (opentype.js is intentionally not a project dependency — install it in a scratch directory):
//   mkdir /tmp/logo && cd /tmp/logo && npm init -y && npm install opentype.js@1
//   cp <repo>/assets/brand/logo-to-paths.mjs /tmp/logo/   # ESM resolves imports next to the script
//   node /tmp/logo/logo-to-paths.mjs /usr/share/fonts/google-noto/NotoSansMono-Bold.ttf \
//     <repo>/assets/brand/kodare-paths.svg
//   npx tauri icon assets/brand/kodare-paths.svg -o src-tauri/icons
//   cp assets/brand/kodare-paths.svg src-tauri/icons/icon.svg
//   # then delete the non-Linux outputs (android/, ios/, Square*.png, StoreLogo.png, icon.icns, icon.ico)
//
// Font: Noto Sans Mono Bold (SIL OFL 1.1), the heaviest weight of Fedora's default monospace font.
import opentype from "opentype.js";
import { writeFileSync } from "node:fs";
const [fontFile, out] = process.argv.slice(2);
const font = opentype.loadSync(fontFile);
const size = 140,
  text = "k_";
const scale = size / font.unitsPerEm;
const width = font.getAdvanceWidth(text, size);
const xHeight = (font.tables.os2.sxHeight || 0.536 * font.unitsPerEm) * scale;
// Original SVG: x=50% text-anchor=middle; y=55% dominant-baseline=middle (= half x-height above baseline).
const x = 128 - width / 2;
const baseline = 0.55 * 256 + xHeight / 2;
const d = font.getPath(text, x, baseline, size).toPathData(2);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect width="256" height="256" rx="50" fill="#1E293B"/>
  <path fill="#38BDF8" d="${d}"/>
</svg>
`;
writeFileSync(out, svg);
console.log({ width, xHeight, baseline, family: font.names.fontFamily.en });
