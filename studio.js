"use strict";

/* ============================================================================
 * Hanboost T1 Pro (1.6 W, 450 nm, 55x55 mm) Web Serial Control Studio
 * 100% client-side, zero external dependencies, strict CSP compatible.
 * ========================================================================== */

const BED_MM = 55.0;
const BED_MARGIN_MM = 1.0;
const MIN_LAYER_MM = 5.0;
const MAX_LAYER_MM = 52.0; // BED_MM minus a 1 mm margin either side
const MAX_FEED = 1000;
const S_MAX = 1000;
const GRBL_RX_BUFFER = 120; // Safe character-counting window (fits standard 128B & 512B GRBL RX buffers)
const HANDLE_RADIUS_PX = 9;
const SWATCH_POWERS = [300, 500, 700, 900]; // one bar each, so a new material can be judged in one burn
const RADIO_PREF_KEY = "laserStudio.radioOffOnConnect";

// 10 presets calibrated for the 1.6 W Hanboost T1 Pro (not 500 mW)
const MATERIALS = [
  {
    id: "cardboard",
    name: "Brown Cardboard / Kraft",
    category: "Engrave",
    feed: 950,
    power_s: 550,
    px_per_mm: 7.0,
    passes: 1,
    overscan_mm: 1.2,
    description: "Fast, crisp dark scorch on standard corrugated brown cardboard.",
    safety_note: "Watch closely on very thin cardstock; keep speed >= 800 mm/min to prevent charring.",
    caution: "low",
  },
  {
    id: "silicone_tpu",
    name: "Matte Dark Silicone / TPU",
    category: "Engrave",
    feed: 900,
    power_s: 700,
    px_per_mm: 8.0,
    passes: 1,
    overscan_mm: 1.2,
    description: "High-contrast frosted ash etch on matte black or dark silicone/TPU phone cases.",
    safety_note: "Verify NOT PVC/vinyl (toxic chlorine gas). Ventilate well. Clear/white silicone will not mark.",
    caution: "medium",
  },
  {
    id: "leather",
    name: "Leather / PU Leather",
    category: "Engrave",
    feed: 900,
    power_s: 550,
    px_per_mm: 8.5,
    passes: 1,
    overscan_mm: 1.2,
    description: "Deep vintage contrast ideal for wallets, patches, and keychains.",
    safety_note: "Strong odour/fumes — use good ventilation. Avoid chrome-tanned or PVC-backed faux leather.",
    caution: "medium",
  },
  {
    id: "wood_engrave",
    name: "Wood / Bamboo / Plywood",
    category: "Engrave",
    feed: 850,
    power_s: 650,
    px_per_mm: 9.0,
    passes: 1,
    overscan_mm: 1.2,
    description: "Rich detailed burn on basswood, birch, bamboo, or pine.",
    safety_note: "Natural grain varies; run a quick test swatch on scrap if matching a specific darkness.",
    caution: "low",
  },
  {
    id: "cork",
    name: "Cork Coaster / Sheet",
    category: "Engrave",
    feed: 950,
    power_s: 450,
    px_per_mm: 7.5,
    passes: 1,
    overscan_mm: 1.2,
    description: "Clean high-contrast dark engraving at moderate power without crumbling.",
    safety_note: "Cork ignites easily if overpowered — avoid going above 60% power at slow speeds.",
    caution: "low",
  },
  {
    id: "dark_acrylic_engrave",
    name: "Dark Opaque Acrylic",
    category: "Engrave",
    feed: 850,
    power_s: 700,
    px_per_mm: 8.5,
    passes: 1,
    overscan_mm: 1.2,
    description: "Crisp matte etching on black, dark red, dark orange, or dark green acrylic.",
    safety_note: "450 nm blue laser CANNOT engrave clear, white, or blue acrylic. Ventilate acrylic fumes.",
    caution: "medium",
  },
  {
    id: "anodized_metal",
    name: "Anodized / Painted Metal",
    category: "Engrave",
    feed: 600,
    power_s: 950,
    px_per_mm: 9.0,
    passes: 1,
    overscan_mm: 1.2,
    description: "Strips dark anodizing or paint cleanly to reveal bright aluminium underneath.",
    safety_note: "Removes surface coating only — 1.6 W blue diode cannot etch bare/uncoated metal.",
    caution: "low",
  },
  {
    id: "cardboard_cut",
    name: "Cardboard / Cardstock (Cut)",
    category: "Cut (Thin)",
    feed: 250,
    power_s: 1000,
    px_per_mm: 6.0,
    passes: 2,
    overscan_mm: 1.0,
    description: "Slow full-power multi-pass setting for cutting cardstock or thin kraft board.",
    safety_note: "Supervise continuously — no air assist means higher flame risk on slow passes.",
    caution: "high",
  },
  {
    id: "thin_wood_cut",
    name: "Thin Balsa / Basswood 1–2 mm (Cut)",
    category: "Cut (Thin)",
    feed: 160,
    power_s: 1000,
    px_per_mm: 6.0,
    passes: 4,
    overscan_mm: 1.0,
    description: "Multi-pass full-power cut for 1–2 mm soft basswood, balsa, or thin veneer.",
    safety_note: "Supervise continuously (fire risk without air assist). 3 mm plywood is borderline for 1.6 W.",
    caution: "high",
  },
  {
    id: "dark_acrylic_cut",
    name: "Dark Opaque Acrylic 1–2 mm (Cut)",
    category: "Cut (Thin)",
    feed: 140,
    power_s: 1000,
    px_per_mm: 6.0,
    passes: 6,
    overscan_mm: 1.0,
    description: "Slow multi-pass full-power cut for 1–2 mm black/dark opaque cast acrylic.",
    safety_note: "Dark opaque acrylic ONLY (never clear/white/PVC). Strong fumes — ventilate aggressively.",
    caution: "high",
  },
];

const FONTS = [
  { id: "space_grotesk", name: "Space Grotesk Bold (Self-hosted)", css: '700 {S}px "Space Grotesk", sans-serif' },
  { id: "bevan", name: "Bevan (Bold Slab Serif)", css: '400 {S}px "Bevan", serif' },
  { id: "alfa", name: "Alfa Slab One (Chunky Slab)", css: '400 {S}px "Alfa Slab One", serif' },
  { id: "jetbrains_mono", name: "JetBrains Mono Bold", css: '700 {S}px "JetBrains Mono", monospace' },
  { id: "system_sans", name: "System Bold Sans", css: "900 {S}px system-ui, sans-serif" },
  { id: "system_serif", name: "System Bold Serif", css: "700 {S}px Georgia, serif" },
];

// ============================================================================
// App State
// ============================================================================

const appState = {
  materialId: "cardboard",
  feed: 950,
  powerS: 550,
  pxPerMm: 7.0,
  passes: 1,
  overscanMm: 1.2,
  laserMode: "M4", // M4 = dynamic power scaled by feed (raster), M3 = constant power (cuts)
  mode: "empty", // "empty" | "layers" | "gcode"
  layers: [],
  selectedLayerId: null,
  rawGcodeTitle: "",
  engraveGcode: "",
  frameGcode: "",
  swatchGcode: "",
  bounds: null,
  estMinutes: 0,
  logs: [],
  keepaliveEnabled: true,
  keepalivePings: 0,
  wakeLock: null,
  sd: { files: [], job: null }, // card listing, and a job running from the card
  job: {
    active: false,
    phase: "idle",
    acked: 0,
    total: 0,
    percent: 0,
    elapsedS: 0,
    etaS: 0,
    message: "",
  },
};

function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el;
}

function addLog(msg, level = "info") {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8);
  appState.logs.push({ ts, level, msg: String(msg) });
  if (appState.logs.length > 140) appState.logs.shift();
  renderConsole();
}

let noticeTimer = null;

// Non-blocking replacement for alert(): shows a toast and keeps the message in
// the GRBL console, so a running job is never interrupted by a modal.
function notify(msg, level = "error") {
  addLog(msg, level);
  const el = $("notice");
  el.textContent = msg;
  el.className = "notice " + level;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => el.classList.add("hidden"), 6000);
}

// Every action that fires the laser starts with an explicit confirmation.
function confirmFire(title, details) {
  return confirm(`${title}\n\n${details.join("\n")}\n\nConfirm the safety lid is closed, the area is ventilated, and keep this browser tab visible.`);
}

function renderConsole() {
  const box = $("consoleBox");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.textContent = "";
  for (const entry of appState.logs.slice(-70)) {
    const line = document.createElement("div");
    line.className = "log-" + entry.level;
    line.textContent = `[${entry.ts}] ${entry.msg}`;
    box.appendChild(line);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ============================================================================
// Web Serial GRBL 1.1h Driver
// ============================================================================

const STATUS_RE = /<([^|>]+)\|(?:WPos|MPos):([0-9.+-]+),([0-9.+-]+),([0-9.+-]+)(?:\|FS:([0-9.+-]+),([0-9.+-]+))?/;

class GrblWebSerial {
  constructor() {
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.connected = false;
    this.state = "Disconnected";
    this.pos = { x: 0, y: 0, z: 0 };
    this.settings = {};
    this.readLoopDone = null;
    this.pendingSingle = null;
    this.streamActive = false;
    this.streamQueue = [];
    this.streamResolver = null;
    this.stopRequested = false;
    this.encoder = new TextEncoder();
    this.decoder = new TextDecoder("latin1");
  }

  async connect(allPorts = false) {
    if (!("serial" in navigator)) {
      throw new Error("Web Serial API is not supported in this browser.");
    }
    const opts = allPorts ? {} : { filters: [{ usbVendorId: 0x1a86 }] };
    const port = await navigator.serial.requestPort(opts);
    await port.open({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none" });

    this.port = port;
    this.writer = port.writable.getWriter();
    this.reader = port.readable.getReader();
    this.connected = true;
    this.state = "Connecting";
    this.settings = {};
    addLog("USB serial connected @ 115200 baud", "ok");

    this.readLoopDone = this._readLoop();
    await sleep(300);

    // Query initial status and auto-clear Door:0 (lid closed, awaiting resume)
    await this.writeRaw("?");
    await sleep(250);
    if (this.state === "Door:0") {
      addLog("Clearing Door:0 hold (~)...", "info");
      await this.writeRaw("~");
      await sleep(350);
      await this.writeRaw("?");
      await sleep(250);
    }
    if (!this.state.startsWith("Door")) {
      try {
        await this.sendCommand("$I", 1200);
        await this.sendCommand("$$", 1800);
      } catch (_) {}
    }
    // The ESP32 radio is not needed over USB and its interrupts can disturb the
    // step timing. [ESP115] takes the value after the bracket, not after an '='.
    if ($("chkRadioOff").checked) {
      try {
        await this.sendCommand("[ESP115]OFF", 2000);
        addLog("WiFi radio switched off", "ok");
      } catch (err) {
        addLog("Could not switch the radio off: " + err.message, "warn");
      }
    }
    updateHeaderUI();
  }

  async disconnect() {
    if (appState.job.active) {
      await this.emergencyStop();
    }
    this.connected = false;
    this.state = "Disconnected";
    try {
      if (this.reader) await this.reader.cancel();
    } catch (_) {}
    try {
      if (this.readLoopDone) await this.readLoopDone;
    } catch (_) {}
    try {
      if (this.reader) this.reader.releaseLock();
    } catch (_) {}
    try {
      if (this.writer) this.writer.releaseLock();
    } catch (_) {}
    try {
      if (this.port) await this.port.close();
    } catch (_) {}
    this.reader = null;
    this.writer = null;
    this.port = null;
    addLog("USB serial disconnected", "warn");
    updateHeaderUI();
  }

  async writeRaw(str) {
    if (!this.writer || !this.connected) throw new Error("USB not connected");
    await this.writer.write(this.encoder.encode(str));
  }

  async _readLoop() {
    let buffer = "";
    try {
      while (this.connected && this.reader) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (!value) continue;
        buffer += this.decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r\n|\n|\r/);
        buffer = parts.pop() || "";
        for (const rawLine of parts) {
          const line = rawLine.trim();
          if (line) this._handleLine(line);
        }
      }
    } catch (err) {
      if (this.connected) {
        addLog("USB read ended: " + err.message, "error");
        this.connected = false;
        this.state = "Disconnected";
        updateHeaderUI();
      }
    }
  }

  _handleLine(line) {
    if (line.startsWith("<")) {
      const m = STATUS_RE.exec(line);
      if (m) {
        this.state = m[1];
        this.pos = { x: parseFloat(m[2]), y: parseFloat(m[3]), z: parseFloat(m[4]) };
        updateHeaderUI();
        drawBed();
      }
      return;
    }

    const sm = /^\$(\d+)=([0-9.+-]+)/.exec(line);
    if (sm) {
      this.settings[parseInt(sm[1], 10)] = parseFloat(sm[2]);
    }

    // Active streamer response — queue any ok/error/ALARM/Door arriving between awaits!
    if (this.streamActive) {
      if (line === "ok" || line.startsWith("error:") || line.includes("ALARM") || line.includes("Door")) {
        if (this.streamResolver) {
          const fn = this.streamResolver;
          this.streamResolver = null;
          fn(line);
        } else {
          this.streamQueue.push(line);
        }
        return;
      }
    }

    // Pending single command response
    if (this.pendingSingle) {
      this.pendingSingle.lines.push(line);
      if (line === "ok" || line.startsWith("error:") || line.includes("ALARM")) {
        const p = this.pendingSingle;
        this.pendingSingle = null;
        clearTimeout(p.timer);
        p.resolve(p.lines);
      }
      return;
    }

    // Unsolicited messages (boot banner, [MSG:...], ALARM)
    const lvl = line.startsWith("error:") || line.includes("ALARM") ? "error" : "info";
    addLog("<< " + line, lvl);
  }

  async sendCommand(cmd, timeoutMs = 4000, quiet = false) {
    if (!this.connected) throw new Error("Engraver is not connected");
    if (appState.job.active) throw new Error("Cannot send manual command during active job");

    if (this.state === "Door:0") {
      await this.writeRaw("~");
      await sleep(300);
      await this.writeRaw("?");
      await sleep(200);
    }

    const clean = cmd.trim();
    addLog(">> " + clean, "info");

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingSingle) {
          const lines = this.pendingSingle.lines;
          this.pendingSingle = null;
          resolve(lines);
        }
      }, timeoutMs);

      this.pendingSingle = { lines: [], resolve, reject, timer };
      // LF-only (\n): THMG ESP32 GRBL emits double 'ok' on \r\n
      this.writeRaw(clean + "\n").catch((err) => {
        clearTimeout(timer);
        this.pendingSingle = null;
        reject(err);
      });
    }).then((lines) => {
      if (!quiet) {
        for (const ln of lines) {
          addLog("<< " + ln, ln.startsWith("error:") ? "error" : "info");
        }
      }
      this.writeRaw("?").catch(() => {});
      return lines;
    });
  }

  async pause() {
    if (!this.connected) return;
    await this.writeRaw("!");
    if (appState.job.active) appState.job.phase = "paused";
    addLog("Feed hold (!) sent — paused", "warn");
    updateJobUI();
  }

  async resume() {
    if (!this.connected) return;
    await this.writeRaw("~");
    if (appState.job.active) appState.job.phase = "running";
    addLog("Cycle start (~) sent — resumed", "ok");
    updateJobUI();
  }

  async emergencyStop() {
    this.stopRequested = true;
    this.streamActive = false;
    this.streamQueue = [];
    if (this.streamResolver) {
      const fn = this.streamResolver;
      this.streamResolver = null;
      fn("ABORT");
    }
    addLog("EMERGENCY STOP triggered (! + Reset + M5)", "error");
    if (this.connected) {
      try {
        await this.writeRaw("!");
        await sleep(50);
        await this.writeRaw("\x18");
        await sleep(300);
        await this.writeRaw("M5\n");
        await sleep(150);
        await this.writeRaw("?");
      } catch (_) {}
    }
    appState.job.active = false;
    appState.job.phase = "aborted";
    appState.job.message = "Stopped by user — laser OFF";
    // 0x18 makes the firmware close any SD file it was streaming.
    if (appState.sd.job) finishSdJob("aborted");
    updateJobUI();
    updateHeaderUI();
  }

  _waitStreamLine(timeoutMs = 15000) {
    if (this.streamQueue.length > 0) {
      return Promise.resolve(this.streamQueue.shift());
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.streamResolver) {
          this.streamResolver = null;
          resolve("TIMEOUT");
        }
      }, timeoutMs);
      this.streamResolver = (line) => {
        clearTimeout(timer);
        resolve(line);
      };
    });
  }

  // Grbl_Esp32 rejects M4 unless $32=1 ("M4 requires laser mode or a reversable
  // spindle"), which would otherwise fail mid-job. Warnings are only raised when
  // $$ has actually been read, so an unknown board is not second-guessed.
  checkFirmware(commands) {
    const known = this.settings[32] !== undefined;
    if (known && this.settings[32] !== 1 && commands.some((l) => /^M4\b/.test(l))) {
      throw new Error("Laser mode is off ($32=0), so the firmware will reject M4. Send $32=1 first, or switch Laser mode to M3.");
    }
    if (known && this.settings[30] !== 1000) {
      addLog(`Warning: $30=${this.settings[30]} (max spindle). S values are scaled by it, so presets assume $30=1000.`, "warn");
    }
    const maxFeed = Math.min(this.settings[110] || MAX_FEED, this.settings[111] || MAX_FEED);
    if (appState.feed > maxFeed) {
      addLog(`Warning: feed F${appState.feed} exceeds the machine limit of ${maxFeed} mm/min.`, "warn");
    }
  }

  async streamGcode(name, gcodeText, { homeFirst = true, startY = null } = {}) {
    if (!this.connected) throw new Error("Engraver is not connected on USB");
    if (appState.job.active) throw new Error("A job is already running");

    // Check machine state
    await this.writeRaw("?");
    await sleep(200);
    if (this.state === "Door:0") {
      await this.writeRaw("~");
      await sleep(350);
      await this.writeRaw("?");
      await sleep(200);
    }
    if (this.state.startsWith("Door")) {
      throw new Error(`Safety lid is open (${this.state}). Close the lid before starting.`);
    }
    if (this.state.startsWith("Alarm")) {
      throw new Error(`Machine is in ${this.state}. Run Home ($H) or Unlock ($X) first.`);
    }

    // Build executable command list (optionally resuming from startY)
    const commands = [];
    const setupPrefix = [];
    let skipping = startY !== null && startY > 0;
    for (const raw of gcodeText.split(/\r?\n/)) {
      const line = raw.split(";", 1)[0].trim();
      if (!line) continue;
      if (skipping) {
        if (/^(G21|G90|M5|M4|M3|G0 F)/.test(line)) {
          setupPrefix.push(line);
          continue;
        }
        const my = /Y([0-9.+-]+)/.exec(line);
        if (my && parseFloat(my[1]) >= startY) {
          skipping = false;
          commands.push(...setupPrefix, line);
        }
        continue;
      }
      commands.push(line);
    }
    if (!commands.length) throw new Error("No G-code commands to stream.");

    // Safety bounds validation before firing
    const b = analyzeGcode(gcodeText);
    const maxXLim = this.settings[130] || BED_MM;
    const maxYLim = this.settings[131] || BED_MM;
    if (b.maxX > maxXLim + 0.5 || b.maxY > maxYLim + 0.5 || b.minX < -0.1 || b.minY < -0.1) {
      throw new Error(`G-code bounds X[${b.minX}..${b.maxX}] Y[${b.minY}..${b.maxY}] exceed bed limits.`);
    }
    this.checkFirmware(commands);

    this.stopRequested = false;
    this.streamQueue = [];
    this.streamActive = true;
    appState.job = {
      active: true,
      phase: homeFirst ? "homing" : "running",
      acked: 0,
      total: commands.length,
      percent: 0,
      elapsedS: 0,
      etaS: 0,
      message: homeFirst ? "Homing ($H)..." : `Streaming ${name}...`,
    };
    updateJobUI();
    updateHeaderUI();
    if (appState.keepaliveEnabled) requestWakeLock();

    try {
      if (homeFirst) {
        addLog("Homing ($H) before job...", "info");
        this.streamQueue = [];
        await this.writeRaw("$H\n");
        const hResp = await this._waitStreamLine(30000);
        if (hResp !== "ok") {
          throw new Error(`Homing failed (${hResp})`);
        }
        await this.writeRaw("?");
        await sleep(200);
      }

      this.streamQueue = [];
      appState.job.phase = "running";
      appState.job.message = `Engraving ${name}...`;
      updateJobUI();
      addLog(`Streaming '${name}' (${commands.length} commands)`, "ok");

      const inFlight = [];
      let bytesInFlight = 0;
      let idx = 0;
      let acked = 0;
      const total = commands.length;
      const startT = performance.now();
      let lastPollT = startT;

      while (idx < total || inFlight.length > 0) {
        if (this.stopRequested) return;

        let batch = "";
        while (idx < total) {
          const payload = commands[idx] + "\n";
          if (bytesInFlight + payload.length > GRBL_RX_BUFFER && inFlight.length > 0) break;
          batch += payload;
          inFlight.push(payload.length);
          bytesInFlight += payload.length;
          idx++;
        }
        if (batch.length > 0) {
          await this.writeRaw(batch);
        }

        const now = performance.now();
        if (now - lastPollT >= 1500) {
          lastPollT = now;
          await this.writeRaw("?");
          if (appState.keepaliveEnabled) {
            appState.keepalivePings++;
            updateKeepaliveUI();
          }
        }

        const resp = await this._waitStreamLine(20000);
        if (this.stopRequested || resp === "ABORT") return;
        if (resp === "ok") {
          if (inFlight.length) bytesInFlight -= inFlight.shift();
          acked++;
          const elapsedS = (performance.now() - startT) / 1000;
          const etaS = acked > 0 ? (elapsedS / acked) * (total - acked) : 0;
          appState.job.acked = acked;
          appState.job.percent = Math.round((1000 * acked) / total) / 10;
          appState.job.elapsedS = elapsedS;
          appState.job.etaS = etaS;
          if (acked % 20 === 0 || acked === total) updateJobUI();
        } else if (resp === "TIMEOUT") {
          // Probe status; if still running/paused, keep waiting cleanly
          await this.writeRaw("?");
        } else {
          throw new Error(`GRBL interrupted job: ${resp}`);
        }
      }

      // Wait for motion buffer to finish
      appState.job.message = "Finishing motion buffer...";
      updateJobUI();
      for (let i = 0; i < 80; i++) {
        if (this.stopRequested) return;
        await this.writeRaw("?");
        await sleep(250);
        if (this.state === "Idle" || this.state.startsWith("Door") || this.state.startsWith("Alarm")) {
          break;
        }
      }
      await this.writeRaw("M5\n");
      await sleep(150);
      await this.writeRaw("?");
      // Clear only now: an earlier clear let the final M5 ack be logged as unsolicited
      this.streamActive = false;

      appState.job.active = false;
      appState.job.phase = "finished";
      appState.job.percent = 100;
      appState.job.etaS = 0;
      appState.job.message = `Completed '${name}' — laser OFF`;
      addLog(`Finished '${name}' cleanly — laser OFF`, "ok");
    } catch (err) {
      addLog("Job error: " + err.message, "error");
      try {
        await this.writeRaw("!\x18M5\n");
      } catch (_) {}
      appState.job.active = false;
      appState.job.phase = "error";
      appState.job.message = err.message;
    } finally {
      this.streamActive = false;
      this.streamQueue = [];
      updateJobUI();
      updateHeaderUI();
    }
  }
}

const grbl = new GrblWebSerial();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Persisted UI preferences. localStorage is same-origin and needs no network,
// so it works under the studio's connect-src 'none' policy.
function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : JSON.parse(v);
  } catch (_) {
    return fallback;
  }
}

function savePref(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
}

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ============================================================================
// Screen Wake Lock & USB Keepalive Loop
// ============================================================================

async function requestWakeLock() {
  const el = $("kaWakeLock");
  if (!("wakeLock" in navigator)) {
    el.textContent = "Unsupported";
    el.className = "ka-off";
    return;
  }
  try {
    if (appState.wakeLock) return;
    appState.wakeLock = await navigator.wakeLock.request("screen");
    el.textContent = "Active";
    el.className = "ka-ok";
    appState.wakeLock.addEventListener("release", () => {
      appState.wakeLock = null;
      el.textContent = "Released";
      el.className = "ka-off";
    });
  } catch (_) {
    el.textContent = "Click page";
    el.className = "ka-warn";
  }
}

async function releaseWakeLock() {
  if (appState.wakeLock) {
    try { await appState.wakeLock.release(); } catch (_) {}
    appState.wakeLock = null;
  }
  const el = $("kaWakeLock");
  el.textContent = "Off";
  el.className = "ka-off";
}

function updateKeepaliveUI() {
  $("kaPings").textContent = String(appState.keepalivePings);
  $("kaDot").className = "dot " + (appState.keepaliveEnabled ? "ok" : "warn");
  $("kaHeaderText").textContent = appState.keepaliveEnabled
    ? `Keepalive ON (${appState.keepalivePings})`
    : "Keepalive OFF";
}

setInterval(() => {
  if (appState.keepaliveEnabled && grbl.connected && !appState.job.active) {
    grbl.writeRaw("?").then(() => {
      appState.keepalivePings++;
      updateKeepaliveUI();
    }).catch(() => {});
  }
}, 5000);

// ============================================================================
// Client-Side Image / Text Layer Rendering & G-code Generation
// ============================================================================

function clampMm(v, fallback) {
  return Math.max(MIN_LAYER_MM, Math.min(MAX_LAYER_MM, Number(v) || fallback));
}

function clampBox(b) {
  // `|| fallback` keeps a NaN from an empty input field out of the box geometry
  const w = clampMm(b.width_mm, MIN_LAYER_MM);
  const h = clampMm(b.height_mm, MIN_LAYER_MM);
  const ox = Math.max(BED_MARGIN_MM, Math.min(BED_MM - BED_MARGIN_MM - w, Number(b.offset_x) || BED_MARGIN_MM));
  const oy = Math.max(BED_MARGIN_MM, Math.min(BED_MM - BED_MARGIN_MM - h, Number(b.offset_y) || BED_MARGIN_MM));
  return {
    offset_x: Math.round(ox * 100) / 100,
    offset_y: Math.round(oy * 100) / 100,
    width_mm: Math.round(w * 100) / 100,
    height_mm: Math.round(h * 100) / 100,
  };
}

function maskBitsToPreviewCanvas(bits, w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  const imgData = ctx.createImageData(w, h);
  const d = imgData.data;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) {
      const p = i * 4;
      d[p] = 232;
      d[p + 1] = 236;
      d[p + 2] = 242;
      d[p + 3] = 245;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}

function blurGray(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const d = 2 * r + 1;
  const at = (x, hi) => Math.min(hi - 1, Math.max(0, x));
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -r; x <= r; x++) sum += src[y * w + at(x, w)];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / d;
      sum += src[y * w + at(x + r + 1, w)] - src[y * w + at(x - r, w)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += tmp[at(y, h) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / d;
      sum += tmp[at(y + r + 1, h) * w + x] - tmp[at(y - r, h) * w + x];
    }
  }
  return dst;
}

// brightness/contrast in -100..100, gamma 0.4..2.5, blur radius in source px
function adjustGray(gray, adj) {
  const bright = Number(adj.brightness) || 0;
  const contrast = Number(adj.contrast) || 0;
  const gamma = Math.max(0.4, Math.min(2.5, Number(adj.gamma) || 1));
  if (!bright && !contrast && gamma === 1) return gray;
  const cf = (259 * (contrast * 2.55 + 255)) / (255 * (259 - contrast * 2.55));
  const invGamma = 1 / gamma;
  for (let i = 0; i < gray.length; i++) {
    let v = gray[i] + bright * 1.28;
    v = (v - 128) * cf + 128;
    v = v <= 0 ? 0 : v >= 255 ? 255 : 255 * Math.pow(v / 255, invGamma);
    gray[i] = v;
  }
  return gray;
}

function renderImageLayer(layer, pxPerMm) {
  const tw = Math.max(8, Math.round(layer.width_mm * pxPerMm));
  const th = Math.max(8, Math.round(layer.height_mm * pxPerMm));
  const c = document.createElement("canvas");
  c.width = tw;
  c.height = th;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, tw, th);
  ctx.drawImage(layer.sourceCanvas, 0, 0, tw, th);

  const imgData = ctx.getImageData(0, 0, tw, th).data;
  let gray = new Float32Array(tw * th);
  for (let i = 0; i < tw * th; i++) {
    const p = i * 4;
    gray[i] = 0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
  }

  const adj = layer.adjust || {};
  const blur = Math.max(0, Math.min(4, Math.round(Number(adj.blur) || 0)));
  if (blur > 0) gray = blurGray(gray, tw, th, blur);
  adjustGray(gray, adj);
  if (!layer.invert) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i]; // dark burns by default

  const bits = new Uint8Array(tw * th);
  if (layer.dither) {
    // True Floyd-Steinberg dithering
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const i = y * tw + x;
        const oldVal = gray[i];
        const newVal = oldVal >= 128 ? 255 : 0;
        bits[i] = newVal ? 1 : 0;
        const err = oldVal - newVal;
        if (x + 1 < tw) gray[i + 1] += err * (7 / 16);
        if (y + 1 < th) {
          if (x > 0) gray[i + tw - 1] += err * (3 / 16);
          gray[i + tw] += err * (5 / 16);
          if (x + 1 < tw) gray[i + tw + 1] += err * (1 / 16);
        }
      }
    }
  } else {
    const t = Math.max(1, Math.min(254, layer.threshold));
    for (let i = 0; i < bits.length; i++) {
      bits[i] = gray[i] >= t ? 1 : 0;
    }
  }

  finalizeMask(layer, bits, tw, th);
}

function finalizeMask(layer, bits, tw, th) {
  layer.maskW = tw;
  layer.maskH = th;
  layer.maskBits = bits;
  layer.previewCanvas = maskBitsToPreviewCanvas(bits, tw, th);
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawNotchedRectPath(ctx, x, y, w, h, r) {
  r = Math.min(r, w * 0.2, h * 0.2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w, y, r, Math.PI, Math.PI / 2, true);
  ctx.lineTo(x + w, y + h - r);
  ctx.arc(x + w, y + h, r, -Math.PI / 2, -Math.PI, true);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x, y + h, r, 0, -Math.PI / 2, true);
  ctx.lineTo(x, y + r);
  ctx.arc(x, y, r, Math.PI / 2, 0, true);
  ctx.closePath();
}

function measureTracked(ctx, text, trackingPx) {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    w += ctx.measureText(text[i]).width;
    if (i < text.length - 1) w += trackingPx;
  }
  return w;
}

function drawTrackedText(ctx, text, xLeft, xRight, cy, align, trackingPx) {
  const totalW = measureTracked(ctx, text, trackingPx);
  let x = align === "left" ? xLeft : (align === "right" ? xRight - totalW : (xLeft + xRight - totalW) / 2);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  for (let i = 0; i < text.length; i++) {
    ctx.fillText(text[i], x, cy);
    x += ctx.measureText(text[i]).width + trackingPx;
  }
}

function renderTextLayer(layer, pxPerMm) {
  const ss = 4;
  const tw = Math.max(8, Math.round(layer.width_mm * pxPerMm));
  const th = Math.max(8, Math.round(layer.height_mm * pxPerMm));
  const w = tw * ss;
  const h = th * ss;
  const mm = pxPerMm * ss;

  const hi = document.createElement("canvas");
  hi.width = w;
  hi.height = h;
  const ctx = hi.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#ffffff";

  let padX = 0.6 * mm;
  let padY = 0.6 * mm;
  if (layer.border_style === "box") {
    const m = 1.0 * mm;
    ctx.lineWidth = Math.max(2, 0.75 * mm);
    drawRoundedRectPath(ctx, m, m, w - 2 * m, h - 2 * m, 2.0 * mm);
    ctx.stroke();
    padX = 3.0 * mm;
    padY = 2.6 * mm;
  } else if (layer.border_style === "double") {
    const m1 = 0.9 * mm;
    const m2 = 2.2 * mm;
    ctx.lineWidth = Math.max(2, 0.85 * mm);
    drawRoundedRectPath(ctx, m1, m1, w - 2 * m1, h - 2 * m1, 2.2 * mm);
    ctx.stroke();
    ctx.lineWidth = Math.max(2, 0.42 * mm);
    drawRoundedRectPath(ctx, m2, m2, w - 2 * m2, h - 2 * m2, 1.5 * mm);
    ctx.stroke();
    padX = 4.2 * mm;
    padY = 3.6 * mm;
  } else if (layer.border_style === "western") {
    const mOut = 1.0 * mm;
    ctx.save();
    ctx.lineWidth = Math.max(2, 0.58 * mm);
    ctx.lineCap = "round";
    ctx.setLineDash([1.9 * mm, 1.3 * mm]);
    drawRoundedRectPath(ctx, mOut, mOut, w - 2 * mOut, h - 2 * mOut, 3.0 * mm);
    ctx.stroke();
    ctx.restore();

    const mMain = 2.6 * mm;
    const rNotch = Math.min(3.6 * mm, Math.min(w, h) * 0.14);
    ctx.lineWidth = Math.max(2, 1.05 * mm);
    drawNotchedRectPath(ctx, mMain, mMain, w - 2 * mMain, h - 2 * mMain, rNotch);
    ctx.stroke();

    const mIn = 4.0 * mm;
    ctx.lineWidth = Math.max(2, 0.42 * mm);
    drawNotchedRectPath(ctx, mIn, mIn, w - 2 * mIn, h - 2 * mIn, Math.max(1.0 * mm, rNotch - 0.8 * mm));
    ctx.stroke();
    padX = 5.6 * mm;
    padY = 5.4 * mm;
  }

  const fontDef = FONTS.find((f) => f.id === layer.font_id) || FONTS[0];
  const lines = layer.text.replace(/\r/g, "").split("\n").map((s) => s.trim()).filter(Boolean);
  if (!lines.length) lines.push("TEXT");

  const innerW = Math.max(10, w - 2 * padX);
  const innerH = Math.max(10, h - 2 * padY);
  const tracking = Math.max(0, layer.letter_spacing_mm) * mm;
  const slotH = innerH / lines.length;
  const maxLineH = slotH * (lines.length === 1 ? 0.86 : 0.78);

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    let lo = 8;
    let hiSize = Math.round(maxLineH * 1.4);
    let best = lo;
    while (lo <= hiSize) {
      const mid = (lo + hiSize) >> 1;
      ctx.font = fontDef.css.replace("{S}", String(mid));
      const twMeas = measureTracked(ctx, ln, tracking);
      const m = ctx.measureText(ln);
      const thMeas = (m.actualBoundingBoxAscent || mid * 0.72) + (m.actualBoundingBoxDescent || mid * 0.18);
      if (twMeas <= innerW * 0.96 && thMeas <= maxLineH) {
        best = mid;
        lo = mid + 1;
      } else {
        hiSize = mid - 1;
      }
    }
    ctx.font = fontDef.css.replace("{S}", String(best));
    const cy = padY + slotH * (i + 0.5);
    drawTrackedText(ctx, ln, padX, w - padX, cy, layer.align, tracking);
  }

  // Downsample 4x -> 1x and threshold cleanly
  const loCanvas = document.createElement("canvas");
  loCanvas.width = tw;
  loCanvas.height = th;
  const loCtx = loCanvas.getContext("2d", { willReadFrequently: true });
  loCtx.drawImage(hi, 0, 0, tw, th);
  const data = loCtx.getImageData(0, 0, tw, th).data;
  const bits = new Uint8Array(tw * th);
  for (let i = 0; i < bits.length; i++) {
    bits[i] = data[i * 4] >= 115 ? 1 : 0;
  }

  finalizeMask(layer, bits, tw, th);
}

function generateFrameGcode(w, h, ox, oy, framePower = 15, loops = 2) {
  const x0 = ox.toFixed(3);
  const y0 = oy.toFixed(3);
  const x1 = (ox + w).toFixed(3);
  const y1 = (oy + h).toFixed(3);
  const out = [
    `; Alignment Frame Preview (${w.toFixed(1)} x ${h.toFixed(1)} mm at ${ox.toFixed(1)}, ${oy.toFixed(1)})`,
    "G21",
    "G90",
    "M5",
    `G0 X${x0} Y${y0} F1000`,
    `M3 S${framePower}`,
  ];
  for (let i = 0; i < loops; i++) {
    out.push(`G1 X${x1} Y${y0} F950`);
    out.push(`G1 X${x1} Y${y1}`);
    out.push(`G1 X${x0} Y${y1}`);
    out.push(`G1 X${x0} Y${y0}`);
  }
  out.push("M5", `G0 X${x0} Y${y0} F1000`);
  return out.join("\n") + "\n";
}

function generateSwatchGcode(feedRate = 950) {
  const powers = SWATCH_POWERS;
  const boxW = 4.0, boxH = 5.0, gap = 1.5, step = 0.14;
  const nRows = Math.round(boxH / step);
  const out = [
    `; Power Calibration Swatch (Feed F${feedRate}, S=${powers.join("/")}, ${appState.laserMode})`,
    "G21", "G90", "M5", `${appState.laserMode} S0`,
  ];
  powers.forEach((pwr, i) => {
    const x0 = (2.0 + i * (boxW + gap)).toFixed(3);
    const x1 = (2.0 + i * (boxW + gap) + boxW).toFixed(3);
    for (let r = 0; r <= nRows; r++) {
      const y = (2.0 + r * step).toFixed(3);
      if (r % 2 === 0) {
        out.push(`G0 X${x0} Y${y} S0`, `G1 X${x1} F${feedRate} S${pwr}`);
      } else {
        out.push(`G0 X${x1} Y${y} S0`, `G1 X${x0} F${feedRate} S${pwr}`);
      }
    }
  });
  out.push("M5", "G0 X2.000 Y2.000 F1000");
  return out.join("\n") + "\n";
}

function analyzeGcode(text) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, maxS = 0, maxF = 0, commands = 0;
  let hasUnsafeDollar = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(";", 1)[0].trim();
    if (!line) continue;
    commands++;
    if (/^\$(?:\d+=|RST)/i.test(line)) hasUnsafeDollar = true;
    const mx = /X([0-9.+-]+)/i.exec(line);
    const my = /Y([0-9.+-]+)/i.exec(line);
    const ms = /S([0-9.+-]+)/i.exec(line);
    const mf = /F([0-9.+-]+)/i.exec(line);
    if (mx) { const v = parseFloat(mx[1]); minX = Math.min(minX, v); maxX = Math.max(maxX, v); }
    if (my) { const v = parseFloat(my[1]); minY = Math.min(minY, v); maxY = Math.max(maxY, v); }
    if (ms) maxS = Math.max(maxS, parseFloat(ms[1]));
    if (mf) maxF = Math.max(maxF, parseFloat(mf[1]));
  }
  if (!Number.isFinite(minX)) minX = maxX = 0;
  if (!Number.isFinite(minY)) minY = maxY = 0;
  return {
    minX: Math.round(minX * 1000) / 1000,
    maxX: Math.round(maxX * 1000) / 1000,
    minY: Math.round(minY * 1000) / 1000,
    maxY: Math.round(maxY * 1000) / 1000,
    maxS,
    maxF,
    commands,
    hasUnsafeDollar,
  };
}

// State -> G-code only. No DOM: commit() below is the single place that draws.
function rebuildCompositeGcode() {
  const res = appState.pxPerMm;
  const feed = appState.feed;
  const powerS = appState.powerS;
  const passes = appState.passes;
  const overscan = appState.overscanMm;
  appState.swatchGcode = generateSwatchGcode(feed);

  if (appState.mode === "gcode") return;

  if (!appState.layers.length) {
    appState.mode = "empty";
    appState.engraveGcode = "";
    appState.frameGcode = "";
    appState.bounds = null;
    appState.estMinutes = 0;
    return;
  }

  appState.mode = "layers";
  const bedPx = Math.round(BED_MM * res);
  const bedBits = new Uint8Array(bedPx * bedPx);

  let minXmm = BED_MM, minYmm = BED_MM, maxXmm = 0, maxYmm = 0;
  for (const layer of appState.layers) {
    if (!layer.maskBits) renderLayer(layer);
    minXmm = Math.min(minXmm, layer.offset_x);
    minYmm = Math.min(minYmm, layer.offset_y);
    maxXmm = Math.max(maxXmm, layer.offset_x + layer.width_mm);
    maxYmm = Math.max(maxYmm, layer.offset_y + layer.height_mm);

    const mw = layer.maskW;
    const mh = layer.maskH;
    const x0 = Math.round(layer.offset_x * res);
    const y1 = bedPx - Math.round(layer.offset_y * res);
    const y0 = y1 - mh;

    const sx0 = Math.max(0, -x0);
    const sy0 = Math.max(0, -y0);
    const dx0 = Math.max(0, x0);
    const dy0 = Math.max(0, y0);
    const cw = Math.min(mw - sx0, bedPx - dx0);
    const ch = Math.min(mh - sy0, bedPx - dy0);
    for (let r = 0; r < ch; r++) {
      const srcRow = (sy0 + r) * mw + sx0;
      const dstRow = (dy0 + r) * bedPx + dx0;
      for (let c = 0; c < cw; c++) {
        if (layer.maskBits[srcRow + c]) bedBits[dstRow + c] = 1;
      }
    }
  }

  const cropX0 = Math.max(0, Math.round(minXmm * res));
  const cropX1 = Math.min(bedPx, Math.round(maxXmm * res));
  const cropY1 = Math.min(bedPx, bedPx - Math.round(minYmm * res));
  const cropY0 = Math.max(0, bedPx - Math.round(maxYmm * res));
  const cw = cropX1 - cropX0;
  const ch = cropY1 - cropY0;
  if (cw <= 0 || ch <= 0) return;

  const dx = 1 / res;
  const dy = 1 / res;
  const compOx = cropX0 / res;
  const compOy = (bedPx - cropY1) / res;
  const compW = cw / res;
  const compH = ch / res;

  const header = [
    "; Hanboost T1 Pro (1.6W) Multi-Layer Composite G-code",
    `; Layers: ${appState.layers.length} | Feed: F${feed} | Power: S${powerS} | Res: ${res} l/mm | Passes: ${passes} | ${appState.laserMode}`,
    "G21",
    "G90",
    "M5",
    "G0 F1000",
    `${appState.laserMode} S0`,
  ];

  const body = [];
  let burnRows = 0;
  let dir = 1;
  for (let row = ch - 1; row >= 0; row--) {
    const bedRow = (cropY0 + row) * bedPx + cropX0;
    const runs = [];
    let inRun = false;
    let runStart = 0;
    for (let col = 0; col < cw; col++) {
      const on = bedBits[bedRow + col] === 1;
      if (on && !inRun) {
        inRun = true;
        runStart = col;
      } else if (!on && inRun) {
        inRun = false;
        runs.push([runStart, col]);
      }
    }
    if (inRun) runs.push([runStart, cw]);
    if (!runs.length) continue;

    burnRows++;
    const yMm = (compOy + (ch - 1 - row) * dy).toFixed(3);
    if (dir === 1) {
      const xFirst = Math.max(0.5, compOx + runs[0][0] * dx - overscan);
      const xLast = Math.min(BED_MM - 0.5, compOx + runs[runs.length - 1][1] * dx + overscan);
      body.push(`G0 X${xFirst.toFixed(3)} Y${yMm} S0`);
      const leadX = compOx + runs[0][0] * dx;
      if (leadX > xFirst + 0.001) body.push(`G1 X${leadX.toFixed(3)} F${feed} S0`);
      for (let i = 0; i < runs.length; i++) {
        const x0 = compOx + runs[i][0] * dx;
        const x1 = compOx + runs[i][1] * dx;
        if (i > 0) body.push(`G1 X${x0.toFixed(3)} S0`);
        body.push(`G1 X${x1.toFixed(3)} F${feed} S${powerS}`);
      }
      if (xLast > compOx + runs[runs.length - 1][1] * dx + 0.001) {
        body.push(`G1 X${xLast.toFixed(3)} S0`);
      }
    } else {
      const rev = runs.slice().reverse();
      const xFirst = Math.min(BED_MM - 0.5, compOx + rev[0][1] * dx + overscan);
      const xLast = Math.max(0.5, compOx + rev[rev.length - 1][0] * dx - overscan);
      body.push(`G0 X${xFirst.toFixed(3)} Y${yMm} S0`);
      const leadX = compOx + rev[0][1] * dx;
      if (leadX < xFirst - 0.001) body.push(`G1 X${leadX.toFixed(3)} F${feed} S0`);
      for (let i = 0; i < rev.length; i++) {
        const xHi = compOx + rev[i][1] * dx;
        const xLo = compOx + rev[i][0] * dx;
        if (i > 0) body.push(`G1 X${xHi.toFixed(3)} S0`);
        body.push(`G1 X${xLo.toFixed(3)} F${feed} S${powerS}`);
      }
      if (xLast < compOx + rev[rev.length - 1][0] * dx - 0.001) {
        body.push(`G1 X${xLast.toFixed(3)} S0`);
      }
    }
    dir *= -1;
  }

  const full = [...header];
  for (let p = 1; p <= passes; p++) {
    if (passes > 1) full.push(`; --- Pass ${p}/${passes} ---`);
    full.push(...body);
  }
  full.push("M5", `G0 X${Math.max(1.0, compOx).toFixed(3)} Y${Math.max(1.0, compOy).toFixed(3)} F1000`);

  appState.engraveGcode = full.join("\n") + "\n";
  appState.frameGcode = generateFrameGcode(compW, compH, compOx, compOy, 15, 2);
  appState.bounds = analyzeGcode(appState.engraveGcode);
  const estDist = burnRows * passes * (compW + 2 * overscan);
  appState.estMinutes = Math.round(((estDist / feed) * 1.18) * 10) / 10;
}

// A G-code layer holds polylines in the file's own mm coordinates plus the
// bounds they came from; drawing them at 4x and thresholding gives the same
// crisp mask the text renderer produces.
function renderGcodeLayer(layer, pxPerMm) {
  const ss = 4;
  const tw = Math.max(8, Math.round(layer.width_mm * pxPerMm));
  const th = Math.max(8, Math.round(layer.height_mm * pxPerMm));
  const src = layer.source;
  const spanX = Math.max(0.01, src.bounds.maxX - src.bounds.minX);
  const spanY = Math.max(0.01, src.bounds.maxY - src.bounds.minY);

  const hi = document.createElement("canvas");
  hi.width = tw * ss;
  hi.height = th * ss;
  const ctx = hi.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, hi.width, hi.height);
  ctx.strokeStyle = "#ffffff";
  // A hairline at 1x would average away in the downsample; keep it at least
  // ~1.5 device pixels so the thresholded mask still has a solid line.
  ctx.lineWidth = Math.max(6, 0.18 * pxPerMm * ss);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (const seg of src.segments) {
    for (let i = 0; i < seg.length; i++) {
      const cx = ((seg[i][0] - src.bounds.minX) / spanX) * hi.width;
      const cy = hi.height - ((seg[i][1] - src.bounds.minY) / spanY) * hi.height;
      if (i === 0) ctx.moveTo(cx, cy); else ctx.lineTo(cx, cy);
    }
  }
  ctx.stroke();

  const lo = document.createElement("canvas");
  lo.width = tw;
  lo.height = th;
  const loCtx = lo.getContext("2d", { willReadFrequently: true });
  loCtx.drawImage(hi, 0, 0, tw, th);
  const data = loCtx.getImageData(0, 0, tw, th).data;
  const bits = new Uint8Array(tw * th);
  // lower threshold than text: an antialiased thin line is never near-white
  for (let i = 0; i < bits.length; i++) bits[i] = data[i * 4] >= 60 ? 1 : 0;
  finalizeMask(layer, bits, tw, th);
}

function renderLayer(layer) {
  if (layer.kind === "gcode") renderGcodeLayer(layer, appState.pxPerMm);
  else if (layer.kind === "image") renderImageLayer(layer, appState.pxPerMm);
  else renderTextLayer(layer, appState.pxPerMm);
}

// The single entry point after any change to appState or a layer. Pass the
// layer you touched with rerender when its geometry or look changed, or
// `all` when the resolution changed and every mask is stale.
function commit({ layer = null, rerender = false, all = false } = {}) {
  if (all) appState.layers.forEach(renderLayer);
  else if (layer && rerender) renderLayer(layer);
  rebuildCompositeGcode();
  renderLayersBar();
  updateDesignSummaryUI();
  drawBed();
  syncPlacementInputs(layer || getSelectedLayer());
}

// ============================================================================
// UI Rendering & Interaction
// ============================================================================

function getSelectedLayer() {
  if (!appState.layers.length) return null;
  return appState.layers.find((l) => l.id === appState.selectedLayerId) || appState.layers[appState.layers.length - 1];
}

function selectLayer(id, syncControls = true) {
  appState.selectedLayerId = id;
  const layer = getSelectedLayer();
  if (layer) {
    appState.selectedLayerId = layer.id;
    syncPlacementInputs(layer);
    if (syncControls) {
      const btnUpd = $("btnUpdateText");
      if (layer.kind === "text") {
        $("txtInput").value = layer.text;
        $("txtFont").value = layer.font_id;
        $("txtAlign").value = layer.align;
        $("txtBorder").value = layer.border_style;
        $("txtSpacing").value = String(layer.letter_spacing_mm);
        $("txtWidth").value = String(layer.width_mm);
        $("txtHeight").value = String(layer.height_mm);
        btnUpd.classList.remove("hidden");
      } else {
        btnUpd.classList.add("hidden");
        $("imgThresh").value = String(layer.threshold);
        $("imgThreshRange").value = String(layer.threshold);
        syncAdjustUI(layer.adjust);
        $("imgInvert").checked = layer.invert;
        $("imgDither").checked = layer.dither;
      }
    }
  } else {
    $("btnUpdateText").classList.add("hidden");
    syncPlacementInputs(null);
  }
  renderLayersBar();
  drawBed();
}

function renderMaterialList() {
  const list = $("matList");
  list.textContent = "";
  $("matCount").textContent = `${MATERIALS.length} presets`;
  for (const m of MATERIALS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mat-item" + (m.id === appState.materialId ? " active" : "");
    btn.addEventListener("click", () => selectMaterial(m.id, true));

    const sw = document.createElement("div");
    sw.className = "mat-swatch mat-swatch-" + m.id;

    const info = document.createElement("div");
    info.className = "mat-info";
    const nm = document.createElement("div");
    nm.className = "mat-name";
    nm.textContent = m.name;
    const meta = document.createElement("div");
    meta.className = "mat-meta";
    const pct = Math.round(m.power_s / 10);
    meta.textContent = `F${m.feed} · ${pct}% (S${m.power_s}) · ${m.passes > 1 ? m.passes + " passes" : m.px_per_mm + " l/mm"}`;
    info.appendChild(nm);
    info.appendChild(meta);

    const cat = document.createElement("span");
    cat.className = "mat-cat" + (m.category.toLowerCase().includes("cut") ? " cut" : "");
    cat.textContent = m.category;

    btn.appendChild(sw);
    btn.appendChild(info);
    btn.appendChild(cat);
    list.appendChild(btn);
  }
}

function selectMaterial(id, rebuild = true) {
  const mat = MATERIALS.find((m) => m.id === id);
  if (!mat) return;
  appState.materialId = id;
  appState.feed = mat.feed;
  appState.powerS = mat.power_s;
  const resChanged = Math.abs(appState.pxPerMm - mat.px_per_mm) > 1e-3;
  appState.pxPerMm = mat.px_per_mm;
  appState.passes = mat.passes;
  appState.overscanMm = mat.overscan_mm;

  $("inpPower").value = String(mat.power_s);
  $("inpFeed").value = String(mat.feed);
  $("inpRes").value = String(mat.px_per_mm);
  $("inpPasses").value = String(mat.passes);
  $("inpLaserMode").value = appState.laserMode;
  syncParamLabels();
  renderMaterialList();

  const sb = $("safetyBox");
  sb.className = "safety-box " + mat.caution;
  sb.textContent = "";
  const strong = document.createElement("strong");
  strong.textContent = mat.name + ": ";
  sb.appendChild(strong);
  sb.appendChild(document.createTextNode(mat.description));
  sb.appendChild(document.createElement("br"));
  sb.appendChild(document.createTextNode("Warning: " + mat.safety_note));

  if (rebuild) commit({ all: resChanged });
}

function syncParamLabels() {
  const s = parseInt($("inpPower").value, 10);
  const f = parseInt($("inpFeed").value, 10);
  $("lblPowerPct").textContent = Math.round(s / 10) + "%";
  $("lblPowerS").textContent = "S" + s;
  $("lblFeed").textContent = String(f);
}

function applyManualParams() {
  appState.powerS = parseInt($("inpPower").value, 10);
  appState.feed = parseInt($("inpFeed").value, 10);
  const newRes = Math.max(3, Math.min(14, parseFloat($("inpRes").value) || 7.0));
  const resChanged = Math.abs(newRes - appState.pxPerMm) > 1e-3;
  appState.pxPerMm = newRes;
  appState.passes = Math.max(1, Math.min(12, parseInt($("inpPasses").value, 10) || 1));
  appState.laserMode = $("inpLaserMode").value === "M3" ? "M3" : "M4";
  syncParamLabels();
  commit({ all: resChanged });
}

function renderLayersBar() {
  const bar = $("layersBar");
  bar.textContent = "";
  if (!appState.layers.length) {
    const empty = document.createElement("span");
    empty.className = "muted-sm";
    empty.textContent = "No layers yet — add an image and/or text below.";
    bar.appendChild(empty);
    return;
  }
  for (const l of appState.layers) {
    const chip = document.createElement("div");
    chip.className = "layer-chip" + (l.id === appState.selectedLayerId ? " active" : "");
    chip.addEventListener("click", () => selectLayer(l.id, true));

    const label = document.createElement("span");
    const prefix = l.kind === "image" ? "[IMG]" : l.kind === "gcode" ? "[NC]" : "[T]";
    label.textContent = `${prefix} ${l.title} (${l.width_mm.toFixed(0)}×${l.height_mm.toFixed(0)})`;

    const del = document.createElement("button");
    del.type = "button";
    del.className = "del-x";
    del.textContent = "×";
    del.title = "Remove layer";
    del.addEventListener("click", (ev) => {
      ev.stopPropagation();
      appState.layers = appState.layers.filter((item) => item.id !== l.id);
      if (appState.selectedLayerId === l.id) appState.selectedLayerId = null;
      selectLayer(appState.layers.length ? appState.layers[appState.layers.length - 1].id : null, true);
      commit();
    });

    chip.appendChild(label);
    chip.appendChild(del);
    bar.appendChild(chip);
  }
}

function syncPlacementInputs(box) {
  const active = document.activeElement;
  if (!box) {
    for (const id of ["plX", "plY", "plW", "plH"]) {
      if (active && active.id === id) continue;
      $(id).value = "";
    }
    return;
  }
  if (!active || active.id !== "plX") $("plX").value = box.offset_x.toFixed(1);
  if (!active || active.id !== "plY") $("plY").value = box.offset_y.toFixed(1);
  if (!active || active.id !== "plW") $("plW").value = box.width_mm.toFixed(1);
  if (!active || active.id !== "plH") $("plH").value = box.height_mm.toFixed(1);
}

function updateDesignSummaryUI() {
  const hasDesign = appState.mode !== "empty" && Boolean(appState.engraveGcode);
  if (hasDesign) {
    $("designSummary").textContent =
      appState.mode === "gcode"
        ? appState.rawGcodeTitle
        : `${appState.layers.length} layer${appState.layers.length === 1 ? "" : "s"}`;
    const cmds = appState.bounds ? appState.bounds.commands : 0;
    $("estSummary").textContent =
      appState.mode === "gcode"
        ? `${cmds} G-code lines (uploaded)`
        : `Est. time: ~${appState.estMinutes} min · ${cmds} lines · ${appState.passes} pass(es)`;
    if (appState.bounds && appState.bounds.commands) {
      $("boundsText").textContent =
        `X [${appState.bounds.minX}..${appState.bounds.maxX}] Y [${appState.bounds.minY}..${appState.bounds.maxY}]`;
    }
  } else {
    $("designSummary").textContent = "Empty bed";
    $("estSummary").textContent = "No layers on bed";
    $("boundsText").textContent = "Bounds: —";
  }
  $("btnDownloadGcode").disabled = !hasDesign;
  updateJobUI();
}

function updateHeaderUI() {
  const conn = grbl.connected;
  $("connDot").className = "dot " + (conn ? "ok" : "err");
  $("connText").textContent = conn ? "USB Connected" : "USB Disconnected";
  $("btnConn").textContent = conn ? "Disconnect" : "Connect USB";

  $("stateText").textContent = grbl.state;
  const sd = $("stateDot");
  if (grbl.state === "Idle") sd.className = "dot ok";
  else if (grbl.state.startsWith("Run")) sd.className = "dot run";
  else if (grbl.state.startsWith("Hold") || grbl.state.startsWith("Door")) sd.className = "dot warn";
  else sd.className = "dot err";

  $("posText").textContent = `X ${grbl.pos.x.toFixed(2)} · Y ${grbl.pos.y.toFixed(2)} mm`;
  updateJobUI();
}

// hh:mm:ss, for the estimate on the start button
function fmtHms(sec) {
  const total = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

// Pure: [ESP210] answers with [FILE:/name|SIZE:n] lines then an [SD Free:..] line.
function parseSdList(lines) {
  const files = [];
  let summary = null;
  for (const line of lines) {
    const f = /^\[FILE:(.*?)\|SIZE:(\d+)\]$/.exec(line);
    if (f) {
      files.push({ name: f[1], size: Number(f[2]) });
      continue;
    }
    const s = /^\[SD Free:(.*?) Used:(.*?) Total:(.*?)\]$/.exec(line);
    if (s) summary = { free: s[1], used: s[2], total: s[3] };
  }
  return { files, summary };
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

async function refreshSdList() {
  try {
    const { files, summary } = parseSdList(await grbl.sendCommand("[ESP210]", 8000));
    appState.sd.files = files;
    renderSdList(summary);
    addLog(`SD card: ${files.length} file(s)`, "ok");
  } catch (err) {
    notify(err.message);
  }
}

function renderSdList(summary) {
  const host = $("sdFiles");
  host.textContent = "";
  const files = appState.sd.files;
  if (!files.length) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.textContent = summary ? "No files on the card." : "Press List to read the card.";
    host.appendChild(p);
  }
  for (const f of files) {
    const row = document.createElement("div");
    row.className = "sd-row";

    const name = document.createElement("span");
    name.className = "sd-name";
    name.textContent = f.name.replace(/^\//, "");
    name.title = f.name;
    row.appendChild(name);

    const size = document.createElement("span");
    size.className = "sd-size";
    size.textContent = humanSize(f.size);
    row.appendChild(size);

    const add = document.createElement("button");
    add.type = "button";
    add.className = "btn btn-sm";
    add.textContent = "Add";
    add.title = "Read the file back over serial and add it as a layer (laser stays off)";
    add.disabled = !grbl.connected || appState.job.active;
    add.addEventListener("click", () => importSdFile(f.name, f.size));
    row.appendChild(add);

    const run = document.createElement("button");
    run.type = "button";
    run.className = "btn btn-sm";
    run.textContent = "Run";
    run.disabled = !grbl.connected || appState.job.active;
    run.addEventListener("click", () => runSdFile(f.name));
    row.appendChild(run);
    host.appendChild(row);
  }
  $("sdSummary").textContent = summary
    ? `${files.length} file${files.length === 1 ? "" : "s"} \u00b7 ${summary.free} free of ${summary.total}`
    : "";
}

// Pure: G0/G1 moves out of a G-code file, for drawing. Anything without an X
// and a Y word is skipped, and arcs are drawn as their endpoint.
function parseToolpath(lines) {
  const segments = [];
  let x = 0, y = 0, pen = null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let moves = 0;
  for (const raw of lines) {
    const line = raw.split(";", 1)[0].trim();
    if (!line) continue;
    const mx = /X(-?\d*\.?\d+)/i.exec(line);
    const my = /Y(-?\d*\.?\d+)/i.exec(line);
    if (!mx && !my) continue;
    const nx = mx ? parseFloat(mx[1]) : x;
    const ny = my ? parseFloat(my[1]) : y;
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
    moves++;
    if (/G0\b|G00\b/i.test(line)) {
      pen = null; // rapid: lift
    } else if (/G1\b|G01\b|G2\b|G3\b/i.test(line)) {
      if (pen === null) pen = [];
      if (pen.length === 0) pen.push([x, y]);
      pen.push([nx, ny]);
    }
    if (pen && pen.length === 2 && !segments.includes(pen)) segments.push(pen);
    x = nx; y = ny;
  }
  if (!moves) return null;
  // bounds of what is actually drawn, not of the travel
  for (const seg of segments) {
    for (const [sx, sy] of seg) {
      minX = Math.min(minX, sx); maxX = Math.max(maxX, sx);
      minY = Math.min(minY, sy); maxY = Math.max(maxY, sy);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return {
    segments: segments.filter((seg) => seg.length > 1),
    bounds: { minX, maxX, minY, maxY },
    moves,
  };
}

// [ESP221] prints the whole file over serial; a big one takes tens of seconds.
// The result becomes a normal layer, so it can be moved, resized, combined with
// images and text, and re-engraved - not just looked at.
async function importSdFile(name, size) {
  if (!grbl.connected) return notify("Connect the engraver first", "warn");
  if (appState.job.active) return notify("A job is running", "warn");
  if (grbl.state !== "Idle" && !grbl.state.startsWith("Alarm")) {
    return notify(`Machine is ${grbl.state}; it must be Idle to read a file`, "warn");
  }
  if (size > 512 * 1024) {
    return notify(`${humanSize(size)} is too big to read over serial \u2014 keep imports under 512 KB`, "warn");
  }
  const seconds = Math.ceil((size * 10) / 115200);
  if (!confirm(`Read "${name}" back over serial and add it as a layer?\n\n`
    + `That is ${humanSize(size)}, about ${seconds}s at 115200 baud. The laser stays off.`)) return;

  addLog(`Reading ${name} from the SD card (${humanSize(size)})...`, "info");
  let lines;
  try {
    lines = await grbl.sendCommand(`[ESP221]${name}`, Math.max(15000, seconds * 3000), true);
  } catch (err) {
    return notify(err.message);
  }
  // readFileLine() stops at 255 characters and returns false, which ends the
  // whole read - everything after a long line is silently lost. Compare what
  // came back against the size the card reported.
  const readBytes = lines.reduce((n, l) => n + l.length + 2, 0);
  const truncated = size > 0 && readBytes < size * 0.9;
  if (truncated) {
    notify(`${name.replace(/^\//, "")}: only ${humanSize(readBytes)} of ${humanSize(size)} came back `
      + "\u2014 a line over 255 characters stops the read, so the drawing will be incomplete.", "error");
    addLog(`${name}: read stopped early (${readBytes}/${size} bytes). Re-export the file with `
      + "shorter lines, e.g. one move per line.", "error");
  }

  const path = parseToolpath(lines);
  if (!path) return notify("No G0/G1 moves found in that file", "warn");

  // Keep the file's own coordinates, so the drawing lands where it was placed
  // when the file was written. Scale down only if it cannot fit the bed.
  const spanX = Math.max(0.1, path.bounds.maxX - path.bounds.minX);
  const spanY = Math.max(0.1, path.bounds.maxY - path.bounds.minY);
  const scale = Math.min(1, MAX_LAYER_MM / spanX, MAX_LAYER_MM / spanY);
  if (scale < 1) {
    addLog(`${name.replace(/^\//, "")} is ${spanX.toFixed(1)}\u00d7${spanY.toFixed(1)} mm, larger than the bed `
      + `\u2014 scaled to ${Math.round(scale * 100)}%`, "warn");
  }
  const box = clampBox({
    offset_x: path.bounds.minX,
    offset_y: path.bounds.minY,
    width_mm: spanX * scale,
    height_mm: spanY * scale,
  });
  if (Math.abs(box.offset_x - path.bounds.minX) > 0.01 || Math.abs(box.offset_y - path.bounds.minY) > 0.01) {
    addLog(`File starts at (${path.bounds.minX.toFixed(1)}, ${path.bounds.minY.toFixed(1)}), outside the usable bed `
      + `\u2014 moved to (${box.offset_x}, ${box.offset_y})`, "warn");
  }

  if (appState.mode === "gcode") {
    appState.layers = [];
    appState.rawGcodeTitle = "";
  }
  const layer = {
    id: "nc_" + Math.random().toString(36).slice(2, 9),
    kind: "gcode",
    title: name.replace(/^\//, ""),
    ...box,
    source: path,
    maskW: 0,
    maskH: 0,
    maskBits: null,
    previewCanvas: null,
  };
  renderGcodeLayer(layer, appState.pxPerMm);
  appState.layers.push(layer);
  appState.mode = "layers";
  selectLayer(layer.id, true);
  commit();
  addLog(`${layer.title}: ${path.moves} moves added as a layer`, "ok");
}

// The firmware runs the file itself ([ESP220]) and closes it on reset, so STOP
// still kills the laser mid-job. We only watch the status stream.
async function runSdFile(name) {
  if (!grbl.connected) return notify("Connect the engraver first", "warn");
  if (appState.job.active) return notify("A job is already running", "warn");
  if (grbl.state.startsWith("Door")) return notify(`Safety lid is open (${grbl.state})`, "error");
  if (grbl.state.startsWith("Alarm")) return notify(`Machine is in ${grbl.state}. Home or unlock first.`, "error");

  const ok = confirmFire(`Run "${name}" from the SD card?`, [
    "The controller streams the file itself; progress is not reported, only position.",
    "STOP / LASER OFF still aborts it and turns the laser off.",
  ]);
  if (!ok) return;

  let lines;
  try {
    lines = await grbl.sendCommand(`[ESP220]${name}`, 8000);
  } catch (err) {
    return notify(err.message);
  }
  const refused = lines.find((l) => /^(Busy|Alarm)$/.test(l) || l.startsWith("error:"));
  if (refused) return notify(`Controller refused to start: ${refused}`);

  appState.sd.job = { name, startedAt: Date.now(), sawBusy: false };
  appState.job = {
    active: true,
    phase: "sd",
    acked: 0,
    total: 0,
    percent: 0,
    elapsedS: 0,
    etaS: 0,
    message: `Running ${name} from the SD card`,
  };
  addLog(`SD job started: ${name}`, "ok");
  if (appState.keepaliveEnabled) requestWakeLock();
  updateJobUI();
  renderSdList();
}

// Polled once a second while an SD job runs: no line count is available, so the
// clock and the live position are the only progress there is.
function pollSdJob() {
  const job = appState.sd.job;
  if (!job || !grbl.connected) return;
  job.elapsedS = (Date.now() - job.startedAt) / 1000;
  appState.job.elapsedS = job.elapsedS;

  if (grbl.state !== "Idle") job.sawBusy = true;
  if (job.sawBusy && grbl.state === "Idle") return finishSdJob("finished");
  // a file of only comments or settings never leaves Idle - don't poll forever
  if (!job.sawBusy && job.elapsedS > 5) return finishSdJob("finished");

  grbl.writeRaw("?").catch(() => {});
  updateJobUI();
}

function finishSdJob(reason) {
  const job = appState.sd.job;
  if (!job) return;
  appState.sd.job = null;
  const elapsed = (Date.now() - job.startedAt) / 1000;
  appState.job.active = false;
  appState.job.phase = reason;
  appState.job.etaS = 0;
  appState.job.message = reason === "finished"
    ? `Finished ${job.name} \u2014 laser OFF`
    : `Stopped ${job.name}`;
  addLog(appState.job.message, reason === "finished" ? "ok" : "warn");
  updateJobUI();
  renderSdList();
  updateHeaderUI();
}

setInterval(pollSdJob, 1000);

function updateJobUI() {
  const j = appState.job;
  const hasDesign = appState.mode !== "empty" && Boolean(appState.engraveGcode);
  const conn = grbl.connected;

  const sd = appState.sd.job;
  $("jobPhase").textContent = j.phase;
  $("progBar").value = sd ? 0 : j.percent || 0;
  $("stPct").textContent = sd ? "—" : `${j.percent || 0}%`;
  $("stElapsed").textContent = fmtTime(j.elapsedS);
  $("stEta").textContent = sd ? "—" : j.active ? fmtTime(j.etaS) : "—";
  $("jobMsg").textContent = j.message || "";
  $("btnSdList").disabled = !conn || j.active;

  $("btnEngrave").disabled = !conn || j.active || !hasDesign;
  const estimate = appState.mode !== "empty" && appState.engraveGcode
    ? ` \u00b7 ${fmtHms(appState.estMinutes * 60)}`
    : "";
  $("btnEngrave").textContent = `\u25b6 Start Engrave / Cut${estimate}`;
  $("btnFrame").disabled = !conn || j.active || !hasDesign;
  $("btnSwatch").disabled = !conn || j.active;
  $("btnPause").disabled = !conn || !j.active;
  $("btnResume").disabled = !conn;
}

// ============================================================================
// Interactive 55 x 55 mm Bed Canvas (Drag-to-Place + Corner Resize)
// ============================================================================

let dragState = null;

function snapMm(v) {
  if (!$("chkSnap").checked) return Math.round(v * 100) / 100;
  return Math.round(v * 2) / 2;
}

function layerBox(layer) {
  if (dragState && dragState.layerId === layer.id) return dragState.box;
  return {
    offset_x: layer.offset_x,
    offset_y: layer.offset_y,
    width_mm: layer.width_mm,
    height_mm: layer.height_mm,
  };
}

function setBedCursor(cls) {
  const c = $("bedCanvas");
  c.classList.remove("cur-grab", "cur-grabbing", "cur-nwse", "cur-nesw");
  if (cls) c.classList.add(cls);
}

function canvasEventToMm(ev) {
  const canvas = $("bedCanvas");
  const rect = canvas.getBoundingClientRect();
  const cx = ((ev.clientX - rect.left) / rect.width) * canvas.width;
  const cy = ((ev.clientY - rect.top) / rect.height) * canvas.height;
  const pxPerMm = canvas.width / BED_MM;
  return { cx, cy, xMm: cx / pxPerMm, yMm: (canvas.height - cy) / pxPerMm };
}

function hitTestLayers(ev) {
  if (!appState.layers.length) return null;
  const canvas = $("bedCanvas");
  const pxPerMm = canvas.width / BED_MM;
  const { cx, cy } = canvasEventToMm(ev);

  const sel = getSelectedLayer();
  if (sel) {
    const b = layerBox(sel);
    const rx = b.offset_x * pxPerMm;
    const ry = canvas.height - (b.offset_y + b.height_mm) * pxPerMm;
    const rw = b.width_mm * pxPerMm;
    const rh = b.height_mm * pxPerMm;
    for (const [name, hx, hy] of [["nw", rx, ry], ["ne", rx + rw, ry], ["sw", rx, ry + rh], ["se", rx + rw, ry + rh]]) {
      if (Math.hypot(cx - hx, cy - hy) <= HANDLE_RADIUS_PX + 5) return { layer: sel, mode: name };
    }
  }

  const ordered = appState.layers.slice().reverse();
  if (sel) {
    const idx = ordered.findIndex((l) => l.id === sel.id);
    if (idx > 0) {
      ordered.splice(idx, 1);
      ordered.unshift(sel);
    }
  }
  for (const layer of ordered) {
    const b = layerBox(layer);
    const rx = b.offset_x * pxPerMm;
    const ry = canvas.height - (b.offset_y + b.height_mm) * pxPerMm;
    const rw = b.width_mm * pxPerMm;
    const rh = b.height_mm * pxPerMm;
    if (cx >= rx && cx <= rx + rw && cy >= ry && cy <= ry + rh) {
      return { layer, mode: "move" };
    }
  }
  return null;
}

function drawBed() {
  const canvas = $("bedCanvas");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  const pxPerMm = W / BED_MM;

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#0b0e13";
  ctx.fillRect(0, 0, W, H);

  ctx.lineWidth = 1;
  for (let mm = 0; mm <= BED_MM; mm += 5) {
    const p = mm * pxPerMm;
    ctx.strokeStyle = mm % 10 === 0 ? "#243040" : "#161d27";
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, H - p); ctx.lineTo(W, H - p); ctx.stroke();
    if (mm > 0 && mm < BED_MM && mm % 10 === 0) {
      ctx.fillStyle = "#5c6d82";
      ctx.font = "11px monospace";
      ctx.fillText(String(mm), p + 2, H - 4);
      ctx.fillText(String(mm), 4, H - p - 3);
    }
  }

  ctx.strokeStyle = "rgba(100, 116, 139, 0.28)";
  ctx.strokeRect(
    BED_MARGIN_MM * pxPerMm,
    BED_MARGIN_MM * pxPerMm,
    (BED_MM - 2 * BED_MARGIN_MM) * pxPerMm,
    (BED_MM - 2 * BED_MARGIN_MM) * pxPerMm
  );

  if (appState.mode === "empty" || (appState.mode === "layers" && !appState.layers.length)) {
    ctx.fillStyle = "rgba(148, 163, 184, 0.55)";
    ctx.font = '600 15px "Space Grotesk", sans-serif';
    ctx.textAlign = "center";
    ctx.fillText("Bed Empty", W / 2, H / 2 - 10);
    ctx.font = '13px "Space Grotesk", sans-serif';
    ctx.fillStyle = "rgba(148, 163, 184, 0.38)";
    ctx.fillText("Add an image and/or text below, then drag to position", W / 2, H / 2 + 14);
    ctx.textAlign = "start";
  } else if (appState.mode === "gcode" && appState.bounds) {
    const b = appState.bounds;
    const rx = b.minX * pxPerMm;
    const ry = H - b.maxY * pxPerMm;
    const rw = Math.max(4, (b.maxX - b.minX) * pxPerMm);
    const rh = Math.max(4, (b.maxY - b.minY) * pxPerMm);
    ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.setLineDash([]);
  } else {
    for (const layer of appState.layers) {
      const b = layerBox(layer);
      const rx = b.offset_x * pxPerMm;
      const ry = H - (b.offset_y + b.height_mm) * pxPerMm;
      const rw = b.width_mm * pxPerMm;
      const rh = b.height_mm * pxPerMm;
      const isSel = layer.id === appState.selectedLayerId;
      const isDrag = dragState && dragState.layerId === layer.id;

      if (isSel) {
        ctx.fillStyle = isDrag ? "rgba(56, 189, 248, 0.14)" : "rgba(56, 189, 248, 0.06)";
        ctx.fillRect(rx, ry, rw, rh);
      }

      if (layer.previewCanvas) {
        ctx.save();
        ctx.globalAlpha = isDrag ? 0.85 : 0.96;
        ctx.drawImage(layer.previewCanvas, rx, ry, rw, rh);
        ctx.restore();
      }

      if (isSel) {
        ctx.strokeStyle = isDrag ? "#38bdf8" : "rgba(56, 189, 248, 0.9)";
        ctx.lineWidth = isDrag ? 2.2 : 1.5;
        ctx.setLineDash(isDrag ? [] : [5, 4]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.setLineDash([]);

        for (const [hx, hy] of [[rx, ry], [rx + rw, ry], [rx, ry + rh], [rx + rw, ry + rh]]) {
          ctx.fillStyle = "#0ea5e9";
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.rect(hx - 4.5, hy - 4.5, 9, 9);
          ctx.fill();
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.setLineDash([]);
      }
    }

    if (dragState) {
      const b = dragState.box;
      const rx = b.offset_x * pxPerMm;
      const ry = H - (b.offset_y + b.height_mm) * pxPerMm;
      const rw = b.width_mm * pxPerMm;
      const rh = b.height_mm * pxPerMm;
      const label = `X ${b.offset_x.toFixed(1)}  Y ${b.offset_y.toFixed(1)}  ·  ${b.width_mm.toFixed(1)} × ${b.height_mm.toFixed(1)} mm`;
      ctx.font = "bold 12px monospace";
      const tw = ctx.measureText(label).width + 14;
      const lx = Math.max(6, Math.min(W - tw - 6, rx + rw / 2 - tw / 2));
      const ly = ry > 28 ? ry - 26 : ry + rh + 8;
      ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1;
      ctx.fillRect(lx, ly, tw, 20);
      ctx.strokeRect(lx, ly, tw, 20);
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(label, lx + 7, ly + 14);
    }
  }

  // Live laser head crosshair
  const hx = grbl.pos.x * pxPerMm;
  const hy = H - grbl.pos.y * pxPerMm;
  ctx.strokeStyle = "rgba(239, 68, 68, 0.65)";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx, H); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, hy); ctx.lineTo(W, hy); ctx.stroke();
  ctx.fillStyle = "#ef4444";
  ctx.beginPath(); ctx.arc(hx, hy, 5.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function initBedEvents() {
  const canvas = $("bedCanvas");

  canvas.addEventListener("pointerdown", (ev) => {
    const hit = hitTestLayers(ev);
    if (!hit) return;
    selectLayer(hit.layer.id, true);
    const b = layerBox(hit.layer);
    const pt = canvasEventToMm(ev);
    dragState = {
      layerId: hit.layer.id,
      mode: hit.mode,
      startXmm: pt.xMm,
      startYmm: pt.yMm,
      orig: { ...b },
      box: { ...b },
    };
    canvas.setPointerCapture(ev.pointerId);
    setBedCursor(hit.mode === "move" ? "cur-grabbing" : (hit.mode === "nw" || hit.mode === "se" ? "cur-nwse" : "cur-nesw"));
    drawBed();
  });

  canvas.addEventListener("pointermove", (ev) => {
    if (!dragState) {
      const hit = hitTestLayers(ev);
      if (!hit) setBedCursor("");
      else if (hit.mode === "move") setBedCursor("cur-grab");
      else if (hit.mode === "nw" || hit.mode === "se") setBedCursor("cur-nwse");
      else setBedCursor("cur-nesw");
      return;
    }

    const pt = canvasEventToMm(ev);
    const dx = pt.xMm - dragState.startXmm;
    const dy = pt.yMm - dragState.startYmm;
    const o = dragState.orig;
    const aspect = o.width_mm / Math.max(0.1, o.height_mm);
    const keepAspect = !ev.shiftKey;

    let nb = { ...o };
    if (dragState.mode === "move") {
      nb.offset_x = snapMm(o.offset_x + dx);
      nb.offset_y = snapMm(o.offset_y + dy);
    } else {
      let x0 = o.offset_x, y0 = o.offset_y;
      let x1 = o.offset_x + o.width_mm, y1 = o.offset_y + o.height_mm;
      if (dragState.mode.includes("w")) x0 = Math.min(x1 - MIN_LAYER_MM, Math.max(BED_MARGIN_MM, snapMm(o.offset_x + dx)));
      if (dragState.mode.includes("e")) x1 = Math.max(x0 + MIN_LAYER_MM, Math.min(BED_MM - BED_MARGIN_MM, snapMm(o.offset_x + o.width_mm + dx)));
      if (dragState.mode.includes("s")) y0 = Math.min(y1 - MIN_LAYER_MM, Math.max(BED_MARGIN_MM, snapMm(o.offset_y + dy)));
      if (dragState.mode.includes("n")) y1 = Math.max(y0 + MIN_LAYER_MM, Math.min(BED_MM - BED_MARGIN_MM, snapMm(o.offset_y + o.height_mm + dy)));

      let nw = x1 - x0;
      let nh = y1 - y0;
      if (keepAspect) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          nh = nw / aspect;
          if (dragState.mode.includes("s")) y0 = y1 - nh;
          else y1 = y0 + nh;
        } else {
          nw = nh * aspect;
          if (dragState.mode.includes("w")) x0 = x1 - nw;
          else x1 = x0 + nw;
        }
        if (x0 < BED_MARGIN_MM || x1 > BED_MM - BED_MARGIN_MM || y0 < BED_MARGIN_MM || y1 > BED_MM - BED_MARGIN_MM) {
          const maxW = dragState.mode.includes("w") ? (o.offset_x + o.width_mm - BED_MARGIN_MM) : (BED_MM - BED_MARGIN_MM - o.offset_x);
          const maxH = dragState.mode.includes("s") ? (o.offset_y + o.height_mm - BED_MARGIN_MM) : (BED_MM - BED_MARGIN_MM - o.offset_y);
          const scale = Math.min(maxW / Math.max(1, nw), maxH / Math.max(1, nh), 1.0);
          nw *= scale;
          nh *= scale;
          x0 = dragState.mode.includes("w") ? (o.offset_x + o.width_mm - nw) : o.offset_x;
          y0 = dragState.mode.includes("s") ? (o.offset_y + o.height_mm - nh) : o.offset_y;
        }
      }
      nb = { offset_x: x0, offset_y: y0, width_mm: nw, height_mm: nh };
    }

    dragState.box = clampBox(nb);
    syncPlacementInputs(dragState.box);
    drawBed();
  });

  function finishDrag(ev) {
    if (!dragState) return;
    const { layerId, orig, box } = dragState;
    const resized = Math.abs(box.width_mm - orig.width_mm) > 0.05 || Math.abs(box.height_mm - orig.height_mm) > 0.05;
    const moved = Math.abs(box.offset_x - orig.offset_x) > 0.05 || Math.abs(box.offset_y - orig.offset_y) > 0.05;
    try { canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
    dragState = null;
    setBedCursor("cur-grab");

    const target = appState.layers.find((l) => l.id === layerId);
    if (target && (resized || moved)) {
      Object.assign(target, box);
      commit({ layer: target, rerender: resized });
    } else {
      drawBed();
    }
  }

  canvas.addEventListener("pointerup", finishDrag);
  canvas.addEventListener("pointercancel", finishDrag);
}

// ============================================================================
// Layer Creation & File Loading Actions
// ============================================================================

async function addImageFromFile() {
  const fileEl = $("imgFile");
  if (!fileEl.files || !fileEl.files.length) return notify("Select an image file first.", "warn");
  const file = fileEl.files[0];

  const bitmap = await createImageBitmap(file);
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = bitmap.width;
  srcCanvas.height = bitmap.height;
  const sctx = srcCanvas.getContext("2d");
  sctx.fillStyle = "#ffffff";
  sctx.fillRect(0, 0, bitmap.width, bitmap.height);
  sctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  let w = clampMm(parseFloat($("imgW").value), 34);
  let h = clampMm(parseFloat($("imgH").value), 34);
  const aspect = srcCanvas.width / Math.max(1, srcCanvas.height);
  if (w / h > aspect) w = h * aspect;
  else h = w / aspect;

  if (appState.mode === "gcode") {
    appState.layers = [];
    appState.rawGcodeTitle = "";
    appState.mode = "layers";
  }

  const box = clampBox({ offset_x: (BED_MM - w) / 2, offset_y: (BED_MM - h) / 2, width_mm: w, height_mm: h });
  const layer = {
    id: "img_" + Math.random().toString(36).slice(2, 9),
    kind: "image",
    title: file.name || "Image",
    ...box,
    sourceCanvas: srcCanvas,
    threshold: setThreshold($("imgThresh").value),
    adjust: readAdjust(),
    invert: $("imgInvert").checked,
    dither: $("imgDither").checked,
    maskW: 0,
    maskH: 0,
    maskBits: null,
    previewCanvas: null,
  };
  renderImageLayer(layer, appState.pxPerMm);
  appState.layers.push(layer);
  appState.mode = "layers";
  fileEl.value = "";
  selectLayer(layer.id, true);
  commit();
}

function addTextLayer() {
  const text = $("txtInput").value.trim();
  if (!text) return notify("Enter some text first.", "warn");

  if (appState.mode === "gcode") {
    appState.layers = [];
    appState.rawGcodeTitle = "";
    appState.mode = "layers";
  }

  const w = clampMm(parseFloat($("txtWidth").value), 36);
  const h = clampMm(parseFloat($("txtHeight").value), 14);
  const oy = appState.layers.length && h <= 16 ? 2.5 : (BED_MM - h) / 2;
  const box = clampBox({ offset_x: (BED_MM - w) / 2, offset_y: oy, width_mm: w, height_mm: h });
  const firstLine = text.split(/\r?\n/)[0].slice(0, 20);

  const layer = {
    id: "txt_" + Math.random().toString(36).slice(2, 9),
    kind: "text",
    title: `"${firstLine}"`,
    ...box,
    text,
    font_id: $("txtFont").value,
    align: $("txtAlign").value,
    border_style: $("txtBorder").value,
    letter_spacing_mm: Math.max(0, parseFloat($("txtSpacing").value) || 0),
    maskW: 0,
    maskH: 0,
    maskBits: null,
    previewCanvas: null,
  };
  renderTextLayer(layer, appState.pxPerMm);
  appState.layers.push(layer);
  appState.mode = "layers";
  selectLayer(layer.id, true);
  commit();
}

function updateSelectedTextLayer() {
  const layer = getSelectedLayer();
  if (!layer || layer.kind !== "text") return;
  const text = $("txtInput").value.trim();
  if (!text) return notify("Text cannot be empty.", "warn");
  const w = clampMm(parseFloat($("txtWidth").value), layer.width_mm);
  const h = clampMm(parseFloat($("txtHeight").value), layer.height_mm);
  Object.assign(layer, clampBox({ offset_x: layer.offset_x, offset_y: layer.offset_y, width_mm: w, height_mm: h }));
  layer.text = text;
  layer.title = `"${text.split(/\r?\n/)[0].slice(0, 20)}"`;
  layer.font_id = $("txtFont").value;
  layer.align = $("txtAlign").value;
  layer.border_style = $("txtBorder").value;
  layer.letter_spacing_mm = Math.max(0, parseFloat($("txtSpacing").value) || 0);
  commit({ layer, rerender: true });
}

function setThreshold(v) {
  const n = parseInt(v, 10);
  const t = Number.isFinite(n) ? Math.max(1, Math.min(254, n)) : 140;
  $("imgThresh").value = String(t);
  $("imgThreshRange").value = String(t);
  return t;
}

const ADJ_DEFAULTS = { brightness: 0, contrast: 0, gamma: 1, blur: 0 };

function readAdjust() {
  return {
    brightness: parseInt($("imgBright").value, 10) || 0,
    contrast: parseInt($("imgContrast").value, 10) || 0,
    gamma: parseFloat($("imgGamma").value) || 1,
    blur: parseInt($("imgBlur").value, 10) || 0,
  };
}

function syncAdjustLabels() {
  const b = Number($("imgBright").value);
  const c = Number($("imgContrast").value);
  $("lblBright").textContent = (b > 0 ? "+" : "") + b;
  $("lblContrast").textContent = (c > 0 ? "+" : "") + c;
  $("lblGamma").textContent = Number($("imgGamma").value).toFixed(2);
  $("lblBlur").textContent = String($("imgBlur").value);
}

function syncAdjustUI(adj) {
  const a = Object.assign({}, ADJ_DEFAULTS, adj || {});
  $("imgBright").value = String(a.brightness);
  $("imgContrast").value = String(a.contrast);
  $("imgGamma").value = String(a.gamma);
  $("imgBlur").value = String(a.blur);
  syncAdjustLabels();
}

function updateSelectedImageOpts() {
  const layer = getSelectedLayer();
  if (!layer || layer.kind !== "image") return;
  layer.threshold = setThreshold($("imgThresh").value);
  layer.adjust = readAdjust();
  layer.invert = $("imgInvert").checked;
  layer.dither = $("imgDither").checked;
  commit({ layer, rerender: true });
}

async function loadGcodeFile() {
  const fileEl = $("gcFile");
  if (!fileEl.files || !fileEl.files.length) return notify("Select a .gcode file first.", "warn");
  const file = fileEl.files[0];
  const text = await file.text();
  const b = analyzeGcode(text);
  if (b.commands === 0) return notify("No valid G-code commands found.", "warn");
  if (b.hasUnsafeDollar) {
    return notify("Blocked: uploaded G-code contains firmware-modifying $ settings commands ($0=.. / $RST).");
  }
  if (b.maxX > BED_MM + 0.5 || b.maxY > BED_MM + 0.5 || b.minX < -0.1 || b.minY < -0.1) {
    return notify(`Blocked: G-code bounds X[${b.minX}..${b.maxX}] Y[${b.minY}..${b.maxY}] exceed the 55 × 55 mm bed.`);
  }
  if (b.maxS > S_MAX) {
    return notify(`Blocked: laser power S${b.maxS} exceeds safe max S${S_MAX}.`);
  }

  appState.layers = [];
  appState.selectedLayerId = null;
  appState.mode = "gcode";
  appState.rawGcodeTitle = file.name || "Uploaded G-code";
  appState.engraveGcode = text;
  appState.frameGcode = generateFrameGcode(
    Math.max(1, b.maxX - b.minX),
    Math.max(1, b.maxY - b.minY),
    b.minX,
    b.minY,
    15,
    2
  );
  appState.bounds = b;
  appState.estMinutes = 0;
  fileEl.value = "";
  commit();
  addLog(`Loaded G-code '${appState.rawGcodeTitle}' (${b.commands} lines, bounds OK)`, "ok");
}

function downloadGcode() {
  if (!appState.engraveGcode) return;
  const blob = new Blob([appState.engraveGcode], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "hanboost_t1pro_engrave.gcode";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// Wire Up All Event Listeners (Zero Inline Handlers)
// ============================================================================

function wireEvents() {
  if (!("serial" in navigator)) {
    $("compatBanner").classList.remove("hidden");
    $("btnConn").disabled = true;
  } else {
    navigator.serial.addEventListener("disconnect", (ev) => {
      if (grbl.port && ev.target === grbl.port) {
        addLog("USB device unplugged!", "error");
        grbl.disconnect();
      }
    });
  }

  $("btnConn").addEventListener("click", async () => {
    try {
      if (grbl.connected) await grbl.disconnect();
      else {
        await grbl.connect($("chkAllPorts").checked);
        await refreshSdList();
      }
    } catch (err) {
      if (err && err.name !== "NotFoundError") {
        addLog("USB connect error: " + err.message, "error");
        notify(err.message);
      }
    }
  });

  $("btnEstop").addEventListener("click", () => grbl.emergencyStop());

  // Tabs
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("tab-" + btn.dataset.tab).classList.add("active");
    });
  });

  // Materials & Laser Params
  $("btnResetPreset").addEventListener("click", () => selectMaterial(appState.materialId, true));
  $("inpPower").addEventListener("input", syncParamLabels);
  $("inpFeed").addEventListener("input", syncParamLabels);
  $("inpPower").addEventListener("change", applyManualParams);
  $("inpFeed").addEventListener("change", applyManualParams);
  $("inpRes").addEventListener("change", applyManualParams);
  $("inpPasses").addEventListener("change", applyManualParams);
  $("inpLaserMode").addEventListener("change", applyManualParams);
  $("chkRadioOff").checked = loadPref(RADIO_PREF_KEY, true);
  $("chkRadioOff").addEventListener("change", () => savePref(RADIO_PREF_KEY, $("chkRadioOff").checked));
  $("btnDownloadGcode").addEventListener("click", downloadGcode);

  // Placement inputs
  for (const id of ["plX", "plY", "plW", "plH"]) {
    $(id).addEventListener("change", () => {
      const layer = getSelectedLayer();
      if (!layer) return;
      const ox = parseFloat($("plX").value);
      const oy = parseFloat($("plY").value);
      const w = parseFloat($("plW").value);
      const h = parseFloat($("plH").value);
      if ([ox, oy, w, h].some(Number.isNaN)) return;
      const resized = Math.abs(w - layer.width_mm) > 0.05 || Math.abs(h - layer.height_mm) > 0.05;
      Object.assign(layer, clampBox({ offset_x: ox, offset_y: oy, width_mm: w, height_mm: h }));
      commit({ layer, rerender: resized });
    });
  }

  const placeLayer = (axis) => {
    const layer = getSelectedLayer();
    if (!layer) return;
    const box = { offset_x: layer.offset_x, offset_y: layer.offset_y, width_mm: layer.width_mm, height_mm: layer.height_mm };
    if (axis !== "v") box.offset_x = (BED_MM - layer.width_mm) / 2;
    if (axis !== "h") box.offset_y = (BED_MM - layer.height_mm) / 2;
    Object.assign(layer, clampBox(box));
    commit({ layer });
  };
  $("btnCenterH").addEventListener("click", () => placeLayer("h"));
  $("btnCenterV").addEventListener("click", () => placeLayer("v"));
  $("btnCenter").addEventListener("click", () => placeLayer("both"));

  $("btnFill").addEventListener("click", () => {
    const layer = getSelectedLayer();
    if (!layer) return;
    const span = MAX_LAYER_MM;
    const aspect = layer.width_mm / Math.max(0.1, layer.height_mm);
    let w = span, h = span / aspect;
    if (h > span) { h = span; w = span * aspect; }
    Object.assign(layer, clampBox({ offset_x: (BED_MM - w) / 2, offset_y: (BED_MM - h) / 2, width_mm: w, height_mm: h }));
    commit({ layer, rerender: true });
  });

  $("btnClear").addEventListener("click", () => {
    appState.layers = [];
    appState.selectedLayerId = null;
    appState.mode = "empty";
    appState.rawGcodeTitle = "";
    appState.engraveGcode = "";
    appState.frameGcode = "";
    appState.bounds = null;
    appState.estMinutes = 0;
    $("btnUpdateText").classList.add("hidden");
    commit();
  });

  // Image / Text / G-code tabs
  $("imgFile").addEventListener("change", () => {
    if ($("imgFile").files && $("imgFile").files.length) addImageFromFile();
  });
  $("btnAddImage").addEventListener("click", addImageFromFile);
  $("imgThresh").addEventListener("change", updateSelectedImageOpts);
  // Dragging a slider fires input events continuously; each one re-renders the
  // layer and rebuilds the whole composite G-code. Labels update immediately,
  // the expensive part waits for a short pause.
  const applyImageOpts = debounce(updateSelectedImageOpts, 80);
  $("imgThreshRange").addEventListener("input", () => { setThreshold($("imgThreshRange").value); applyImageOpts(); });
  for (const id of ["imgBright", "imgContrast", "imgGamma", "imgBlur"]) {
    $(id).addEventListener("input", () => { syncAdjustLabels(); applyImageOpts(); });
  }
  $("btnResetAdjust").addEventListener("click", () => { syncAdjustUI(ADJ_DEFAULTS); updateSelectedImageOpts(); });
  $("imgInvert").addEventListener("change", updateSelectedImageOpts);
  $("imgDither").addEventListener("change", updateSelectedImageOpts);

  $("btnAddText").addEventListener("click", addTextLayer);
  $("btnUpdateText").addEventListener("click", updateSelectedTextLayer);
  $("btnLoadGcode").addEventListener("click", loadGcodeFile);

  // Keepalive
  $("kaToggle").addEventListener("change", () => {
    appState.keepaliveEnabled = $("kaToggle").checked;
    updateKeepaliveUI();
    if (appState.keepaliveEnabled) requestWakeLock();
    else releaseWakeLock();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && appState.keepaliveEnabled) requestWakeLock();
  });
  document.addEventListener("click", () => {
    if (!appState.wakeLock && appState.keepaliveEnabled) requestWakeLock();
  }, { passive: true });

  // Job Controls
  $("btnFrame").addEventListener("click", async () => {
    try {
      await grbl.streamGcode("Frame Preview", appState.frameGcode, { homeFirst: $("chkHomeFirst").checked });
    } catch (err) { notify(err.message); }
  });

  $("btnSwatch").addEventListener("click", async () => {
    const ok = confirmFire("Burn the power calibration swatch?", [
      `Four 4 × 5 mm bars at ${SWATCH_POWERS.map((p) => "S" + p).join(" / ")}`,
      `Feed: ${appState.feed} mm/min · ${appState.laserMode}`,
      "Use an offcut — this burn is scrap.",
    ]);
    if (!ok) return;
    try {
      await grbl.streamGcode("Power Calibration Swatch", appState.swatchGcode, { homeFirst: $("chkHomeFirst").checked });
    } catch (err) { notify(err.message); }
  });

  $("btnEngrave").addEventListener("click", async () => {
    const mat = MATERIALS.find((m) => m.id === appState.materialId);
    const ok = confirmFire("Start 1.6 W laser job over USB?", [
      `Material: ${mat ? mat.name : appState.materialId}`,
      `Power: ${$("lblPowerPct").textContent} (${$("lblPowerS").textContent})`,
      `Feed: ${$("lblFeed").textContent} mm/min · Passes: ${appState.passes} · ${appState.laserMode}`,
    ]);
    if (!ok) return;
    const syStr = $("inpStartY").value.trim();
    const startY = syStr ? parseFloat(syStr) : null;
    try {
      const title = appState.mode === "gcode" ? appState.rawGcodeTitle : `${appState.layers.length} layer(s)`;
      await grbl.streamGcode(title, appState.engraveGcode, {
        homeFirst: $("chkHomeFirst").checked,
        startY: Number.isFinite(startY) ? startY : null,
      });
    } catch (err) { notify(err.message); }
  });

  $("btnSdList").addEventListener("click", refreshSdList);
  $("btnPause").addEventListener("click", () => grbl.pause());
  $("btnResume").addEventListener("click", () => grbl.resume());

  // Machine & Jog
  const runCmd = async (cmd, wait = 5000) => {
    try { await grbl.sendCommand(cmd, wait); } catch (err) { notify(err.message); }
  };
  $("btnHome").addEventListener("click", () => runCmd("$H", 25000));
  $("btnJogHome").addEventListener("click", () => runCmd("$H", 25000));
  $("btnUnlock").addEventListener("click", () => runCmd("$X", 2000));
  $("btnZero").addEventListener("click", () => runCmd("G92 X0 Y0", 2000));

  const jog = async (sx, sy) => {
    const step = parseFloat($("jogStep").value) || 5;
    const tx = Math.max(0, Math.min(BED_MM, grbl.pos.x + sx * step));
    const ty = Math.max(0, Math.min(BED_MM, grbl.pos.y + sy * step));
    try {
      await grbl.sendCommand("M5", 1000);
      await grbl.sendCommand(`G90 G0 X${tx.toFixed(3)} Y${ty.toFixed(3)} F800`, 5000);
    } catch (err) { notify(err.message); }
  };
  $("btnJogUp").addEventListener("click", () => jog(0, 1));
  $("btnJogDown").addEventListener("click", () => jog(0, -1));
  $("btnJogLeft").addEventListener("click", () => jog(-1, 0));
  $("btnJogRight").addEventListener("click", () => jog(1, 0));

  const sendRaw = async () => {
    const cmd = $("rawCmd").value.trim();
    if (!cmd) return;
    if (/^\$(?:\d+=|RST)/i.test(cmd)) {
      if (!confirm(`Confirm writing GRBL firmware setting:\n\n${cmd}`)) return;
    }
    $("rawCmd").value = "";
    if (cmd === "?") {
      try { await grbl.writeRaw("?"); } catch (err) { notify(err.message); }
      return;
    }
    await runCmd(cmd, 3000);
  };
  $("btnSendRaw").addEventListener("click", sendRaw);
  $("rawCmd").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") sendRaw();
  });
}

// ============================================================================
// Bootstrap
// ============================================================================

function init() {
  const fontSel = $("txtFont");
  for (const f of FONTS) {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = f.name;
    fontSel.appendChild(opt);
  }
  selectMaterial("cardboard", false);
  initBedEvents();
  wireEvents();
  commit();
  updateHeaderUI();
  updateKeepaliveUI();
  requestWakeLock();
  addLog("Studio ready (100% client-side Web Serial). Click 'Connect USB' to pair your engraver.", "info");
}

document.addEventListener("DOMContentLoaded", init);
