# Laser Engraver Studio

Browser-only control studio for the **Hanboost T1 Pro (1.6 W, 450 nm blue diode)** and compatible GRBL 1.1h USB laser engravers. The whole app is static — HTML, CSS and JS — and talks to the engraver over the **Web Serial API**. No backend, no build step, no install.

Open `index.html` over HTTPS (or `localhost`) in **Chrome, Edge, Brave or ChromeOS**, click **Connect USB**, pick the CH340 port, and you are ready: layers, material presets, G-code generation and streaming all run client-side. Images never leave your browser.

Web Serial does not exist in Firefox or Safari — there you can still design and **Download .gcode**.

## Features

- **Multi-layer 55 × 55 mm bed canvas** — combine images and text on the same bed, click to select, drag to move, corner-drag to resize (aspect-locked, `Shift` for free), optional 0.5 mm snap, one-click centring, live red crosshair on the real laser head position.
- **Images** — PNG, JPG, BMP, WebP with threshold, invert and true Floyd–Steinberg dithering.
- **Text** — multi-line, 6 self-hosted fonts, alignment, letter spacing, and frame styles (`None`, `Single Rounded Box`, `Double Frame`, `Western Stitched Plaque`).
- **Raw G-code** — upload `.gcode` / `.nc`, bounds- and power-checked, firmware `$` writes blocked.
- **Run from the SD card** — list the card and start a file with `[ESP220]`. The controller streams
  it itself, so the studio only watches: live state, position and elapsed time, with **STOP**
  (`!` + reset) aborting the job and turning the laser off — `mc_reset()` closes the open file.
  There is no line count from the firmware, so there is no percentage or ETA for these.
- **Import SD files as layers** — `Add` reads a file back over serial (`[ESP221]`, laser off) and
  adds its toolpath as a normal `[NC]` layer **at the file's own coordinates**, so the drawing
  lands where it was placed when the file was written. It is scaled down only if it cannot fit
  the bed, and moved only if it starts outside the usable area — both with a warning. From there
  it can be dragged, resized, combined with images and text, and re-engraved like any other layer. Cost is
  the transfer: ~188 KB takes about 17 s at 115200, so imports are capped at 512 KB and the
  dialog states the estimate.
  **A line longer than 255 characters stops the read** (`readFileLine()` returns false, which
  ends the loop), so everything after it is lost. The import compares what came back against
  the size the card reported and says so loudly; re-export with one move per line to fix it.
- **Always-visible estimate** — the start button carries the whole-drawing time as `hh:mm:ss`,
  so it is readable without reading the summary line.
- **10 material presets** calibrated for the 1.6 W head, with editable feed, power, resolution, pass count and laser mode.
- **M3 / M4 laser mode** — `M4` (default) scales power with feed, which is what you want for raster engraving; `M3` holds constant power, which is what you want for cuts and for firmware running with `$32=0`.
- **Firmware preflight** — before a job starts it checks `$32` (M4 is rejected by the firmware unless laser mode is on), `$30` (the S-value scale the presets assume) and `$110`/`$111` (feed limits), and refuses or warns accordingly.
- **Radio off on connect** (default, remembered) — sends `[ESP115]OFF` after connecting so the ESP32 WiFi stops spamming the console and stops perturbing the step timing. Over USB you do not need it; untick the box if you use the web UI or the app over WiFi.
- **GRBL 1.1h safety** — character-counting streamer (120-byte window, LF-only framing for the THMG ESP32 firmware), `Door`/`Alarm` interlocks before firing, Frame Preview at `S15`, power calibration swatch, pause `!` / resume `~`, resume from `Y` mm, jog pad, live console, and an always-visible **STOP / LASER OFF** (`!` + reset + `M5`).
- **Keepalive** — USB `?` heartbeat plus the Screen Wake Lock API so a long job survives an idle laptop.

## Firmware config tool

`config.html` is a second, separate page for the controller's own settings — WiFi,
access point, station mode and the HTTP/Telnet services. Connect over USB and it
reads `[ESP400]`, renders the settings the firmware actually reports, and writes
them back with `[ESP401]P=<name> T=<type> V=<value>`. Values are stored in the
ESP32's NVS, so they survive a power cycle; **Restart controller** (`[ESP444]RESTART`)
applies them.

There are also file panels: the **SD card** can be listed, run (`[ESP220]`) and deleted
(`[ESP215]`), and the **internal SPIFFS** partition can be sized (`[ESP720]`), shown
(`[ESP701]`), run (`[ESP700]`) and formatted (`[ESP710]`, behind a type-FORMAT
confirmation). SPIFFS cannot be listed over serial — the firmware only exposes its
listing as an HTTP endpoint — so files there are addressed by name.

It also exposes the radio switch directly: `[ESP115]` queries the state and
`[ESP115]ON` / `[ESP115]OFF` toggles it at runtime. Note the value goes *after*
the closing bracket — `[ESP115=OFF]` is rejected with `error:3`, because the `=`
form belongs to `$settings`.

`test/fake-device.html` is a stand-in controller that answers the same commands
with canned JSON, so the page can be exercised without hardware.

### Compatibility

This config UI is for firmware based on **Grbl_Esp32**, the ESP32 port of Grbl by
Bart Dring ([bdring/Grbl_Esp32](https://github.com/bdring/Grbl_Esp32), GPL-3.0).

See Hanboost's developer documentation for the machines themselves, in particular
the [G-code reference](https://github.com/Hanboost/T1-Developer-Resources/blob/main/docs/gcode-reference.md)
and the [firmware resource notes](https://github.com/Hanboost/T1-Developer-Resources/blob/main/firmware/README.md).

This is an independent tool: not affiliated with, endorsed by or supported by
Hanboost, and it does not flash or modify firmware.

**Experimental — use at your own risk.** The config tool writes the controller's
raw firmware settings straight to its NVS. A wrong value can leave the engraver
unreachable over WiFi or unable to bring up its network stack, and there is no
undo — recovery may need a USB reflash. No warranty is given. Keep the machine on
USB while experimenting and change one setting at a time.

## Deploy

The repository root is the site. On Netlify or Cloudflare Pages: no build command, publish directory `/` (the default).

`_headers` carries the strict Content-Security-Policy and `Permissions-Policy: serial=(self), screen-wake-lock=(self)` the studio expects.

Web Serial requires a secure context: any `https://` host works, and so does `localhost`, but plain `http://` on a LAN IP does not.

### Local test

```bash
python3 -m http.server 8765
```

## Tests

The G-code maths, the image pipeline and the GRBL streaming loop are covered by
`node --test`, with a small DOM stub in `test/harness.js` so `studio.js` can be
loaded outside a browser. No dependencies, no build step.

`test/protocol.test.js` checks the generated G-code against the firmware's own
dialect: every command word must be one the controller accepts, framing is
LF-only, and M4 is only used when `$32=1`.

```bash
node --test test/*.test.js
```

## SD card file manager

`tools/laserfs.py` is a small interactive/scriptable file manager for the card.
The card can only be written over HTTP (no serial command exists), so this talks
to the controller's `/upload` endpoint. Standard library only, no dependencies.

```sh
./tools/laserfs.py                  # interactive, defaults to 192.168.4.1:80
./tools/laserfs.py 10.0.0.5:8080    # host[:port], also accepts http://...
```

```
/:> ls
      47.93 KB  DLC32001.nc
       <DIR>    jobs

/:> cd jobs
/jobs/> put ~/badge.nc
uploaded /jobs/badge.nc (18409 bytes)
```

Commands: `ls [path]`, `cd <path>`, `pwd`, `put <file> [name]`, `rm <name>`,
`mkdir <name>`, `rmdir <name>`, `help`, `quit`.

When run from a terminal it has **tab completion** (via `readline`): command
names first, then the names actually on the card for `ls`/`cd`/`rm`/`rmdir`, and
local paths for `put`. Directories complete with a trailing slash. Up-arrow
history comes along for free.

Commands are read from stdin, so it pipes:

```sh
printf 'ls\nput job.nc\nls\n' | ./tools/laserfs.py
echo 'rm old.nc' | ./tools/laserfs.py 127.0.0.1:9790
```

A scripted run exits non-zero if any command failed, which makes it usable in
CI or a Makefile. Directories work: `mkdir`, `cd`, `ls <path>`, uploading into a
subdirectory, and `rmdir` — which the firmware applies recursively, so it deletes
a directory's contents too. The firmware understands no relative paths, so `..`
and `.` are resolved locally before anything is sent.

There is **no download** — the firmware has no route that returns file contents;
use `[ESP221]<path>` over serial for that.

Tests: `python3 test/laserfs.test.py` (stub server, no hardware needed).

## Files

```text
├── index.html          # UI
├── studio.js           # Web Serial GRBL driver, canvas layers, G-code generator
├── studio.css
├── fonts/              # Space Grotesk, JetBrains Mono, Bevan, Alfa Slab One (OFL 1.1)
├── favicon.svg
├── _headers            # CSP + Permissions-Policy for Netlify / Cloudflare Pages
├── config.html         # Firmware config tool (WiFi, AP, station, services)
├── config.js
├── config.css
├── tools/laserfs.py    # SD card file manager (interactive + pipeable)
├── test/               # node --test suite, DOM stub harness, fake device page,
│                       # and test/laserfs.test.py for the file manager
└── VENDORED.md         # Upstream source and local changes
```

## Laser safety

- Keep the safety enclosure closed (and/or wear appropriate 450 nm goggles) whenever the laser is active.
- **Never laser PVC, vinyl or polycarbonate** — PVC releases toxic chlorine gas and corrodes optics and electronics.
- Ventilate, and never leave the engraver unattended, especially during multi-pass cutting without air assist.
- A 450 nm blue diode cannot cut or engrave clear, white or light-blue acrylic.

## License

[MIT](LICENSE), provided **"AS IS"** without warranty of any kind. You are responsible for operating your laser engraver safely.

Based on the hosted edition by Nic Burkinshaw (MIT, Copyright (c) 2026) and modified by 0xF1o — see `VENDORED.md` for the list of changes. Bundled fonts are under the SIL Open Font License 1.1.
