# Vendored: static Web Serial studio

This repository is a verbatim copy of the hosted, 100% client-side edition of
Laser Engraver Studio, with a handful of bug fixes. Treat it as vendored
third-party code.

- **Source:** https://nicthegeek.com/laser-studio/ (files `index.html`, `studio.js`, `studio.css`, `fonts/*`, `favicon.svg`)
- **Author:** Nic Burkinshaw (https://github.com/nicbkw)
- **Upstream build fingerprint:** `sha256:8aee2385f828` (shown in the hosted page footer)
- **Vendored on:** 2026-12-08
- **License:** MIT — see `LICENSE` (Copyright (c) 2026 Nic Burkinshaw)
- **Fonts:** Space Grotesk, JetBrains Mono, Bevan, Alfa Slab One — SIL Open Font License 1.1

The upstream source repository for this edition is private, so there is no
commit to diff against. When re-syncing, compare file sizes and the fingerprint
rather than assuming it is unchanged.

## Local modifications

Upstream is kept byte-identical until a change is genuinely needed. Every
divergence is recorded here.

| File | Change | Why |
| --- | --- | --- |
| `index.html` | `integrity` / `crossorigin` attributes removed from the CSS and JS tags | SRI hashes block any local edit; the app is served from our own origin |
| `index.html` | `../projects/laser-engraver-studio/` links point at absolute upstream URLs | the original targets a sibling site that does not exist here |
| `studio.js` | bug fixes: finite-`minY` guard in `analyzeGcode`, `streamActive` cleared after the final `M5`, `matCount` derived from `MATERIALS`, NaN guard in `clampBox` | see commit messages |
| `studio.css` | added `.safety-box.low` | low-caution presets had no styling |
| `README.md` | rewritten for the static-only repository | the Python server edition was removed |
