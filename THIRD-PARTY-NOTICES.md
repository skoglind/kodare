# Third-party notices

Kodare bundles the following third-party material. Libraries installed through npm and Cargo carry their own licence
files in their packages; this file lists material copied into this repository. The frontend build also writes
`third-party-licenses.txt` next to `index.html` (_About Kodare_ shows it): every npm package in the bundle and every Rust
crate in the programs, with its licence, where its source is, and its licence text where the package has one.

The AppImage also carries the system libraries that Kodare needs from Ubuntu 22.04, unchanged: among them WebKitGTK, GTK and
GLib, under the GNU Lesser General Public License. Their source is in Ubuntu's archive (<https://packages.ubuntu.com/jammy/>).

## Material Icon Theme — file-type icons

- Source: `material-icon-theme` 5.40.0 (https://github.com/material-extensions/vscode-material-icon-theme)
- Files: a subset of its SVG icons in `src/assets/file-icons/`; the `*_light.svg` files are Kodare's
  recolourings of six of them for the light theme
- Licence: MIT — full text in `src/assets/file-icons/LICENSE`

> The MIT License (MIT) — Copyright (c) 2025 Material Extensions
