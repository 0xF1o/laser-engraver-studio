# Laser Engraver Studio

Control UI for the **Hanboost T1 Pro (1.6 W, 450 nm blue diode)** and compatible GRBL 1.1h USB laser engravers. Two editions:

| Edition | Directory | Talks to the laser via | Needs a server? |
| --- | --- | --- | --- |
| **Web Serial studio** | `site/` | Web Serial API in your browser | No — 100% static |
| **Python server** | `web/` | `pyserial` on `/dev/ttyUSB0` | Yes — FastAPI on `:8765` |

## Web Serial studio (static)

Open `site/index.html` over HTTPS (or `localhost`) in **Chrome, Edge, Brave or ChromeOS**, click **Connect USB**, pick the CH340 port, and the whole studio runs client-side: layers, material presets, G-code generation and streaming. Nothing is uploaded anywhere — images never leave the browser.

Browser support is the only catch: Web Serial does not exist in Firefox or Safari. Design and **Download .gcode** still work there.

### Deploying to Netlify

```bash
# from the repository root
netlify deploy --prod        # netlify.toml publishes site/
```

`site/_headers` ships the strict CSP and `Permissions-Policy: serial=(self)` the studio expects. Cloudflare Pages works the same way: build command empty, output directory `site`.

Web Serial requires a **secure context**, so any `https://` host is fine, but plain `http://` on a LAN IP is not — use `localhost` or a tunnel.

See `site/VENDORED.md` for the upstream source, build fingerprint and every local change.

### Local test

```bash
python3 -m http.server 8765 --directory site
```

## Python server edition

## Features

- **Multi-Layer Interactive 55 × 55 mm Bed Canvas**
  - Combine **multiple images and text layers** on the bed at the same time (transparent previews allow overlapping or stacked layouts).
  - Click any layer to select, **drag to position**, and **drag corner handles to resize** (aspect-locked by default; hold `Shift` for free aspect), with optional `0.5 mm` grid snap and one-click centering.
  - Real-time red crosshair tracking the live GRBL laser head position (`WPos`).
- **Built-In Text & Image Tools**
  - **Add Image:** PNG, JPG, BMP, WebP with threshold, invert, and Floyd-Steinberg dithering for photos.
  - **Add Text:** Multi-line text with 6 self-hosted webfonts (Python edition: 8 system fonts), alignment, letter spacing, and optional frame styles (`None`, `Single Rounded Box`, `Double Frame`, `Western Stitched Plaque`).
  - **Upload G-code:** Load raw `.gcode` / `.nc` files with automatic bed-bounds validation.
- **1.6 W Material Presets (Hanboost T1 Pro)**
  - Pre-calibrated for **1.6 W optical output** (`$30=1000`, `$32=1`, max feed `1000 mm/min`), covering engraving (cardboard, matte dark silicone/TPU, leather, wood/bamboo, cork, dark opaque acrylic, anodized/painted metal) and thin multi-pass cutting (cardboard, 1–2 mm soft wood, 1–2 mm dark opaque acrylic), with safety advisories and manual tuning sliders.
- **Dual-Layer Keepalive & Anti-Sleep**
  - **USB Heartbeat:** Periodic GRBL `?` status polling keeps the serial session alive and detects disconnects/reconnects automatically.
  - **Anti-Sleep:** Uses the browser **Screen Wake Lock API** (keeps ChromeOS / laptops awake during long jobs) plus Linux `systemd-inhibit` where available.
- **GRBL 1.1h Safety & Job Control**
  - Smooth character-counting streaming (`120`-byte window in the Web Serial edition, `256` in the Python one; LF-only `\n` framing for THMG ESP32 GRBL firmware), live progress + ETA, **Frame Preview (`S15`)**, **Power Calibration Test Swatch**, **Pause (`!`) / Resume (`~`)**, **Resume from `Y` mm**, manual **Jog pad**, live **GRBL Console**, and an always-visible **STOP / LASER OFF** (`! + Reset + M5`) button.

## Hardware Target

- **Model:** Hanboost T1 Pro (`THMG L1 MINI V1.3`)
- **Laser:** 1.6 W optical output, 450 nm blue diode
- **Work Area:** 55 × 55 mm (`$130=55`, `$131=55`)
- **Max Speed:** 1000 mm/min (`$110=1000`, `$111=1000`)
- **Interface:** CH340 USB-Serial (`/dev/ttyUSB0`, `115200` baud 8N1)

## Quick Start

```bash
git clone https://github.com/nicbkw/laser-engraver-studio.git
cd laser-engraver-studio
./start_server.sh
```

Then open **`http://localhost:8765`** in your browser.

`start_server.sh` automatically creates a `.venv` and installs dependencies from `requirements.txt` on first run.

## Project Structure

```text
├── site/                    # Static Web Serial studio (deploy target)
│   ├── index.html
│   ├── studio.js            # Web Serial GRBL driver, canvas layers, G-code generator
│   ├── studio.css
│   ├── fonts/               # Space Grotesk, JetBrains Mono, Bevan, Alfa Slab One (OFL)
│   ├── _headers             # CSP + Permissions-Policy for Netlify / CF Pages
│   └── VENDORED.md          # Upstream source, build fingerprint, local changes
├── netlify.toml             # publish = site
├── start_server.sh          # One-command launcher for the Python edition (:8765)
├── requirements.txt         # Python dependencies
├── web/                     # Python edition
│   ├── server.py            # FastAPI backend & multi-layer bed G-code compositor
│   ├── grbl_manager.py      # Thread-safe GRBL USB controller, streamer & keepalive
│   ├── materials.py         # Hanboost T1 Pro 1.6 W material presets & specs
│   ├── index.html           # Studio web UI
│   └── app.js               # Interactive multi-layer bed canvas & controls
├── generate_design.py       # CLI raster G-code & badge generator
├── send_gcode.py            # Standalone CLI GRBL USB streamer
├── Bevan-Regular.ttf        # Bundled OFL slab-serif font
└── AlfaSlabOne-Regular.ttf  # Bundled OFL slab-serif font
```

## CLI Usage (Optional)

You can also inspect status or stream G-code directly from the command line:

```bash
.venv/bin/python send_gcode.py --status
.venv/bin/python send_gcode.py --home
.venv/bin/python send_gcode.py --frame
.venv/bin/python send_gcode.py --engrave
```

## Laser Safety Notes

- Keep the safety enclosure closed (and/or wear appropriate 450 nm laser safety goggles) whenever the laser is active.
- **Never laser PVC, vinyl, or polycarbonate** — lasering PVC releases toxic chlorine gas and corrodes optics/electronics.
- Always engrave/cut with **good ventilation** and never leave the engraver unattended, especially during multi-pass cutting without air assist.
- A 450 nm blue diode cannot cut or engrave clear, white, or light-blue acrylic.

## License

This project is released under the [MIT License](LICENSE) — provided **"AS IS"**, without warranty of any kind. You are responsible for operating your laser engraver safely.

The vendored Web Serial studio in `site/` is MIT licensed, Copyright (c) 2026 Nic Burkinshaw.

Bundled fonts (`Bevan-Regular.ttf`, `AlfaSlabOne-Regular.ttf`, Space Grotesk, JetBrains Mono) are distributed under the SIL Open Font License 1.1.
