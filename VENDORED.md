# Upstream and local changes

Laser Engraver Studio started as a copy of the hosted, 100% client-side edition
published by Nic Burkinshaw, and has since been modified. It is a fork, not a
verbatim vendoring: `index.html`, `studio.js` and `studio.css` all differ from
upstream now.

- **Upstream:** https://nicthegeek.com/laser-studio/
- **Author:** Nic Burkinshaw (https://github.com/nicbkw)
- **Copied on:** 2026-12-08, at commit `b5bd71f` in this repository
- **License:** MIT — see `LICENSE` (Copyright (c) 2026 Nic Burkinshaw; modifications Copyright (c) 2026 0xF1o)
- **Fonts:** Space Grotesk, JetBrains Mono, Bevan, Alfa Slab One — SIL Open Font License 1.1

The upstream source repository for this edition is private, so there is no
commit to diff against. Re-syncing means downloading the hosted files and
comparing them by hand; the table below says what to expect.

## Changes since the copy

Everything after `b5bd71f` is in the git history. In summary:

| Area | Change |
| --- | --- |
| `index.html` | SRI `integrity`/`crossorigin` attributes dropped (they block local edits); upstream-only links repointed; header branding block removed; icon buttons for horizontal/vertical/both centring and fill-bed; threshold slider beside its number box; brightness, contrast, gamma and blur sliders with a Reset button; title and footer rewritten |
| `studio.js` | bug fixes (finite-`minY` guard in `analyzeGcode`, `streamActive` cleared after the final `M5`, `matCount` derived from `MATERIALS`, NaN guard in `clampBox`, `setThreshold` clamping); new `placeLayer` helpers, fill-bed, the image adjustments `blurGray`/`adjustGray` pipeline, a single `commit()` render pipeline, debounced sliders, `notify()` instead of `alert()`, an M3/M4 laser mode selector and a `$32`/`$30`/feed preflight |
| `studio.css` | `minmax(0, 1fr)` grids so long preset names no longer force scrollbars; preset list no longer height-capped; two-column Machine & Jog card; `.safety-box.low`; rules for the new controls |
| `config.html`, `config.js`, `config.css` | new: standalone firmware config tool for the controller's `[ESP400]`/`[ESP401]` settings API and the `[ESP115]` radio switch |
| `test/` | new: `node --test` suite plus a DOM stub harness, including protocol conformance checks against the T1 firmware dialect, and `test/fake-device.html` for exercising the config tool without hardware |
| Repository | Python server edition, CLI tools and the original site folder removed — this repo is only the static site |
