# Contributing to Kodare

Thank you for your interest in Kodare.

## Issues

Bug reports and feature requests are welcome in the [issue tracker](https://github.com/skoglind/kodare/issues). For a
bug, please include:

- the Kodare version — shown at the far right of the statusbar and in About Kodare;
- your distribution and desktop (for example Fedora 44, KDE Plasma on Wayland) and how you installed Kodare (RPM,
  .deb, AppImage, built from source);
- the steps that show the problem, what you expected and what happened;
- if it helps, the text from About Kodare › _Copy diagnostics…_ (you see exactly what it contains before you copy
  it).

Security problems: please do not open an issue — see [SECURITY.md](SECURITY.md).

## Pull requests

Pull requests are welcome, but please open an issue first for anything larger than a small fix, so that we can agree
on the approach before you spend time on it.

Build and test as described in the README's [Build](README.md#build) section. Before you open a pull request, run
the same checks as CI:

```bash
npm run typecheck && npm run lint && npm run format:check && npm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

Add or update tests for what you change, and keep each pull request focused on one thing.

## Licence of contributions

Kodare is licensed under MIT with the Commons Clause ([`LICENSE`](LICENSE)). By submitting a contribution you agree
that it is licensed under the same terms, and that you have the right to submit it.
