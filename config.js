"use strict";

/* ============================================================================
 * Firmware config for the Hanboost T1 Pro (Grbl_Esp32 / MKS-DLC32).
 *
 * Talks the controller's own WebUI settings API over Web Serial:
 *   [ESP400]                         -> JSON list of every WEBSET setting
 *   [ESP401]P=<name> T=<type> V=<v>  -> write one setting
 *   [ESP115] / [ESP115]ON|OFF        -> radio state (value goes after the ']')
 *   [ESP444]RESTART                  -> reboot, applies stored settings
 *
 * The '=' form is for $settings only; [ESPxxx=OFF] is rejected with error:3.
 * ========================================================================== */

const BAUDRATE = 115200;

// Settings worth exposing, in display order. Everything else is left alone.
const GROUPS = [
  { title: "Radio", keys: ["Radio/Mode"] },
  { title: "Access point", keys: ["AP/SSID", "AP/Password", "AP/IP", "AP/Channel"] },
  { title: "Station (join your own network)", keys: ["Sta/SSID", "Sta/Password", "Sta/IPMode", "Sta/IP", "Sta/Gateway", "Sta/Netmask"] },
  { title: "Services", keys: ["Http/Enable", "Http/Port", "Telnet/Enable", "Telnet/Port", "System/Hostname"] },
];

const LABELS = {
  "Radio/Mode": "Radio mode",
  "AP/SSID": "AP SSID",
  "AP/Password": "AP password",
  "AP/IP": "AP static IP",
  "AP/Channel": "AP channel",
  "Sta/SSID": "Network name",
  "Sta/Password": "Network password",
  "Sta/IPMode": "IP mode",
  "Sta/IP": "Static IP",
  "Sta/Gateway": "Gateway",
  "Sta/Netmask": "Netmask",
  "Http/Enable": "Web UI",
  "Http/Port": "HTTP port",
  "Telnet/Enable": "Telnet",
  "Telnet/Port": "Telnet port",
  "System/Hostname": "Hostname",
};

// Eye glyphs, drawn as SVG so they need no icon font and survive the CSP.
const EYE_OPEN =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
const EYE_CLOSED =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

function isSecret(s) {
  return /password/i.test(s.P);
}

// GRBL's realtime bytes are pulled out of the stream before a line is ever
// assembled (Serial.cpp, clientCheckTask), so they cannot be escaped - there is
// no escape mechanism in this protocol. '!' is feed hold, '?' status, '~' cycle
// start, 0x18 reset, and *every* byte >= 0x80 is realtime, so any non-ASCII
// character is eaten too. '=' breaks the firmware's P=/T=/V= parameter splitter.
const RESERVED = {
  "!": "feed hold",
  "?": "status report",
  "~": "cycle start",
  "=": "breaks the parameter parser",
  "\u0018": "soft reset",
};

// Human-readable list of what the wire protocol cannot carry.
const RESERVED_TABLE = [
  { ch: "!", why: "feed hold (pauses the machine)" },
  { ch: "?", why: "status report request" },
  { ch: "~", why: "cycle start / resume" },
  { ch: "=", why: "separates the P=/T=/V= parameters" },
  { ch: "\\x18", why: "soft reset" },
  { ch: "non-ASCII", why: "every byte >= 0x80 is a realtime command" },
];

// What is actually fine to send, for the help text.
const ALLOWED_TEXT = "letters, digits and most punctuation - e.g. # $ % & ( ) * + , - . / : ; < > @ [ ] ^ _ { | }";

function findIllegal(value) {
  const bad = [];
  for (const ch of value) {
    const why = RESERVED[ch] || (ch.charCodeAt(0) >= 0x80 ? "non-ASCII, treated as a realtime command" : null);
    if (why && !bad.some((b) => b.ch === ch)) bad.push({ ch, why });
  }
  return bad;
}

// Console input is free text, but we can warn before it goes out mangled.
// Structural '=' characters are part of the syntax, so only the value part is
// scanned: [ESP401]P=.. T=.. V=<value>  or  $Name=<value>.
function scanConsoleCommand(line) {
  // A bare realtime byte is a deliberate command, not a corrupted value.
  if (/^[!?~]$/.test(line) || line === "\x18") return [];
  const esp401 = /^\[ESP401\][^\n]*?\bV=([\s\S]*)$/i.exec(line);
  if (esp401) return findIllegal(esp401[1]);
  const dollar = /^\$[^=]*=([\s\S]*)$/.exec(line);
  if (dollar) return findIllegal(dollar[1]);
  return findIllegal(line.replace(/^\[[^\]]*\]/, ""));
}

function checkSettingValue(s, value) {
  const bad = findIllegal(value);
  if (bad.length) {
    const list = bad.map((b) => `"${b.ch}" (${b.why})`).join(", ");
    return { ok: false, message: `${LABELS[s.P] || s.P}: cannot contain ${list} - the controller strips those bytes before the command reaches it, and there is no escape syntax.` };
  }
  if (s.T === "I" && !/^-?\d+$/.test(value)) return { ok: false, message: `${LABELS[s.P] || s.P} must be a whole number.` };
  if (s.T === "S" && s.S !== undefined && value.length > s.S) return { ok: false, message: `${LABELS[s.P] || s.P} is limited to ${s.S} characters.` };
  return { ok: true };
}

function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el;
}

// ---------- Console ----------

const logs = [];

function addLog(msg, level = "info") {
  logs.push({ ts: new Date().toTimeString().slice(0, 8), level, msg: String(msg) });
  if (logs.length > 200) logs.shift();
  const box = $("consoleBox");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.textContent = "";
  for (const e of logs.slice(-100)) {
    const line = document.createElement("div");
    line.className = "log-" + e.level;
    line.textContent = `[${e.ts}] ${e.msg}`;
    box.appendChild(line);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---------- Web Serial ----------

class EspSerial {
  constructor() {
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.connected = false;
    this.pending = null;
    this.decoder = new TextDecoder("latin1");
    this.encoder = new TextEncoder();
  }

  async connect(allPorts) {
    if (!("serial" in navigator)) throw new Error("Web Serial API is not supported in this browser.");
    const opts = allPorts ? {} : { filters: [{ usbVendorId: 0x1a86 }] };
    const port = await navigator.serial.requestPort(opts);
    await port.open({ baudRate: BAUDRATE, dataBits: 8, stopBits: 1, parity: "none" });
    this.port = port;
    this.writer = port.writable.getWriter();
    this.reader = port.readable.getReader();
    this.connected = true;
    this._readLoop();
    addLog(`Connected @ ${BAUDRATE} baud`, "ok");
  }

  async disconnect() {
    this.connected = false;
    try { if (this.reader) await this.reader.cancel(); } catch (_) {}
    try { if (this.reader) this.reader.releaseLock(); } catch (_) {}
    try { if (this.writer) this.writer.releaseLock(); } catch (_) {}
    try { if (this.port) await this.port.close(); } catch (_) {}
    this.reader = this.writer = this.port = null;
    this.pending = null;
    addLog("Disconnected", "warn");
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
        for (const raw of parts) {
          const line = raw.trim();
          if (line) this._onLine(line);
        }
      }
    } catch (err) {
      if (this.connected) {
        addLog("Read ended: " + err.message, "error");
        this.connected = false;
        this.pending = null;
        updateUI();
      }
    }
  }

  _onLine(line) {
    // [ESP400] prints its JSON with webPrint(), i.e. without a trailing newline,
    // so the terminating "ok" arrives glued to the last character: "}ok".
    // Split it back off before looking for the terminator.
    const glued = this.pending && /^(.*?)(ok|error:\d+)$/.exec(line);
    if (glued && glued[1]) {
      this.pending.lines.push(glued[1]);
      line = glued[2];
    }
    const isEnd = line === "ok" || line.startsWith("error:") || line.startsWith("ALARM") || line.startsWith("alarm");
    if (this.pending) {
      this.pending.lines.push(line);
      if (isEnd) {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        p.resolve(p.lines);
      }
      return;
    }
    const level = line.startsWith("error:") ? "error" : "info";
    addLog("<< " + line, level);
  }

  // Sends one line and collects everything up to the terminating ok/error.
  // `display` lets the caller log a redacted version (passwords).
  command(line, timeoutMs = 6000, display = line) {
    if (!this.connected) return Promise.reject(new Error("Not connected"));
    addLog(">> " + display, "info");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending) {
          const p = this.pending;
          this.pending = null;
          const partial = p.lines.filter((l) => l !== "ok").join(" ").slice(0, 80);
          reject(new Error(`no reply to "${line}" after ${Math.round(timeoutMs / 1000)}s`
            + (partial ? ` (got: ${partial})` : " - the controller may be busy or in an alarm; try Read settings")));
        }
      }, timeoutMs);
      this.pending = { lines: [], resolve, reject, timer };
      this.writer.write(this.encoder.encode(line + "\n")).catch((err) => {
        clearTimeout(timer);
        this.pending = null;
        reject(err);
      });
    }).then((lines) => {
      const err = lines.find((l) => l.startsWith("error:"));
      if (err) throw new Error(`${line} -> ${err}`);
      return lines;
    });
  }
}

const esp = new EspSerial();
let settings = [];

// ---------- Settings API ----------

// Pure: the $I banner is a pile of bracketed fields. Pull out the useful bits.
function parseFirmware(lines) {
  const text = lines.filter((l) => l !== "ok" && !l.startsWith("error:")).join(" ");
  const pick = (re) => {
    const m = re.exec(text);
    return m ? m[1].trim() : null;
  };
  return {
    machine: pick(/Using machine:([^\]]+)/),
    producer: pick(/PRODUCER:([^\]]+)/),
    firmware: pick(/\[(V\d[^\]]*)\]/),
    grbl: pick(/VER:([^\]\s]+)/),
    opt: pick(/OPT:([^\]]+)/),
    mode: pick(/Mode=([A-Za-z]+)/),
    ssid: pick(/SS[ID]{1,2}=([^:\]]+)/), // the firmware prints SSDI, not SSID
    ip: pick(/IP=([0-9.]+)/),
    mac: pick(/MAC=([0-9A-Fa-f-]+)/),
    raw: text,
  };
}

// One compact line; the raw banner goes in the tooltip.
function firmwareSummary(fw) {
  const bits = [];
  if (fw.machine) bits.push(fw.machine);
  if (fw.firmware) bits.push("fw " + fw.firmware.replace(/\(.*\)$/, ""));
  if (fw.grbl) bits.push("GRBL " + fw.grbl.replace(/[.:]+$/, ""));
  if (fw.mode) bits.push(fw.mode + (fw.ip ? " " + fw.ip : ""));
  return bits.join(" \u00b7 ") || "connected";
}

// Pure: [ESP410] returns {"AP_LIST":[{SSID,SIGNAL,IS_PROTECTED},...]} spread
// over several lines, then "ok". SSIDs may contain anything, so parse, don't regex.
function parseApList(lines) {
  const body = lines.filter((l) => l !== "ok" && !l.startsWith("error:")).join("");
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (_) {
    throw new Error("Could not parse the scan reply.");
  }
  const list = Array.isArray(parsed.AP_LIST) ? parsed.AP_LIST : [];
  return list
    .map((ap) => ({ ssid: ap.SSID || "", signal: Number(ap.SIGNAL) || 0, secure: String(ap.IS_PROTECTED) === "1" }))
    .filter((ap) => ap.ssid)
    .sort((a, b) => b.signal - a.signal);
}

// Pure: [ESP210] answers with [FILE:/name|SIZE:1234] lines then a
// [SD Free:3.69 GB Used:480.00 KB Total:3.69 GB] summary, then ok.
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
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1048576).toFixed(2)} MB`;
  return `${(bytes / 1073741824).toFixed(2)} GB`;
}

// --- file manager --------------------------------------------------------

let sdFiles = [];
let sdSummary = null;

function renderSdList(host) {
  host.textContent = "";
  if (!sdFiles.length) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.textContent = sdSummary ? "No files on the card." : "Press List to read the card.";
    host.appendChild(p);
    return;
  }
  for (const f of sdFiles) {
    const row = document.createElement("div");
    row.className = "file-row";

    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = f.name;
    name.title = f.name;
    row.appendChild(name);

    const size = document.createElement("span");
    size.className = "file-size";
    size.textContent = humanSize(f.size);
    row.appendChild(size);

    const run = document.createElement("button");
    run.type = "button";
    run.className = "btn btn-sm";
    run.textContent = "Run";
    run.title = "Stream this file from the card";
    run.addEventListener("click", async () => {
      if (!confirm(`Run "${f.name}" from the SD card?\n\nThis starts the job on the machine.`)) return;
      try {
        await esp.command(`[ESP220]${f.name}`, 6000);
        addLog(`Started ${f.name}`, "ok");
      } catch (err) { addLog(err.message, "error"); }
    });
    row.appendChild(run);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-sm btn-danger";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      if (!confirm(`Delete "${f.name}" from the SD card?\n\nThis cannot be undone.`)) return;
      try {
        await esp.command(`[ESP215]/${f.name}`, 6000);
        addLog(`Deleted ${f.name}`, "ok");
        await listSd();
      } catch (err) { addLog(err.message, "error"); }
    });
    row.appendChild(del);
    host.appendChild(row);
  }
}

async function listSd() {
  const host = $("sdFiles");
  try {
    const parsed = parseSdList(await esp.command("[ESP210]", 8000));
    sdFiles = parsed.files;
    sdSummary = parsed.summary;
    renderSdList(host);
    $("sdSummary").textContent = sdSummary
      ? `${sdFiles.length} file${sdFiles.length === 1 ? "" : "s"} \u00b7 ${sdSummary.free} free of ${sdSummary.total}`
      : "";
    addLog(`SD card: ${sdFiles.length} file(s)`, "ok");
  } catch (err) {
    addLog(err.message, "error");
  }
}

async function spiffsInfo() {
  try {
    const lines = await esp.command("[ESP720]", 5000);
    const out = lines.filter((l) => l !== "ok").join(" ");
    $("spiffsInfo").textContent = out || "(no reply)";
    addLog("SPIFFS: " + out, "info");
  } catch (err) { addLog(err.message, "error"); }
}

async function spiffsRun(name) {
  if (!name) return addLog("Enter a file name first", "warn");
  try {
    await esp.command(`[ESP700]${name}`, 8000);
    addLog(`Ran ${name} from SPIFFS`, "ok");
  } catch (err) { addLog(err.message, "error"); }
}

async function spiffsShow(name) {
  if (!name) return addLog("Enter a file name first", "warn");
  try {
    const lines = await esp.command(`[ESP701]${name}`, 6000);
    const body = lines.filter((l) => l !== "ok").join("\n");
    $("spiffsInfo").textContent = body || "(empty file)";
    addLog(`Showed ${name}`, "info");
  } catch (err) { addLog(err.message, "error"); }
}

async function spiffsFormat() {
  const typed = prompt(
    "Format the internal SPIFFS partition?\n\n"
    + "This erases every file stored there (the web UI's own files too, if any). "
    + "It does NOT touch the SD card.\n\n"
    + "Type FORMAT to confirm:"
  );
  if (typed === null) return;
  if (typed.trim().toUpperCase() !== "FORMAT") return addLog("Format cancelled", "warn");
  try {
    await esp.command("[ESP710]FORMAT", 15000);
    addLog("SPIFFS formatted", "ok");
    await spiffsInfo();
  } catch (err) { addLog(err.message, "error"); }
}

// --- scan UI -------------------------------------------------------------

let lastScan = [];

function renderScan(host) {
  host.textContent = "";
  if (!lastScan.length) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.textContent = "No networks found. Try Scan again.";
    host.appendChild(p);
    return;
  }
  for (const ap of lastScan) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ap-row";
    row.title = `Use "${ap.ssid}" as the network name`;

    const name = document.createElement("span");
    name.className = "ap-ssid";
    name.textContent = ap.ssid;
    row.appendChild(name);

    const meta = document.createElement("span");
    meta.className = "ap-meta";
    meta.textContent = `${ap.signal}%${ap.secure ? " \u00b7 secured" : " \u00b7 open"}`;
    row.appendChild(meta);

    row.addEventListener("click", () => {
      const target = document.querySelector('#settingsForm input[data-setting="Sta/SSID"]');
      if (!target) return addLog("Read settings first", "warn");
      target.value = ap.ssid;
      target.dispatchEvent(new Event("input"));
      target.focus();
      addLog(`Network name set to "${ap.ssid}" \u2014 enter the password, then Set`, "ok");
    });
    host.appendChild(row);
  }
}

async function scanNetworks() {
  const host = $("scanResults");
  const btn = $("btnScan");
  btn.disabled = true;
  btn.textContent = "Scanning\u2026";
  try {
    // The first call only starts the async scan; a second picks up the result.
    let list = parseApList(await esp.command("[ESP410]", 6000));
    if (!list.length) {
      await new Promise((r) => setTimeout(r, 1500));
      list = parseApList(await esp.command("[ESP410]", 6000));
    }
    lastScan = list;
    renderScan(host);
    addLog(`Found ${list.length} network${list.length === 1 ? "" : "s"}`, "ok");
  } catch (err) {
    addLog(err.message, "error");
    host.textContent = "";
  } finally {
    btn.disabled = !esp.connected;
    btn.textContent = "Scan";
  }
}

// Pure: [ESP400] replies with pretty-printed JSON lines, then "ok".
function parseSettings(lines) {
  const body = lines.filter((l) => l !== "ok" && !l.startsWith("error:")).join("");
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (_) {
    throw new Error("Could not parse the settings reply. Is this a Grbl_Esp32 controller?");
  }
  if (!parsed || !Array.isArray(parsed.EEPROM)) throw new Error("The reply has no EEPROM list.");
  return parsed.EEPROM;
}

// Pure: [ESP401]P=<name> T=<type> V=<value>
function esp401Command(s, value) {
  return `[ESP401]P=${s.P} T=${s.T} V=${value}`;
}

async function readSettings() {
  settings = parseSettings(await esp.command("[ESP400]", 8000));
  addLog(`Read ${settings.length} settings`, "ok");
  return settings;
}

async function writeSetting(s, value) {
  const shown = isSecret(s) ? "********" : value;
  await esp.command(esp401Command(s, value), 4000, esp401Command(s, shown));
  s.V = String(value);
  // Read it back: a value that lost characters on the way (see checkSettingValue)
  // would otherwise look like success.
  const echo = await readSettingBack(s);
  if (echo !== null && echo !== String(value)) {
    addLog(`${LABELS[s.P] || s.P}: controller stored ${isSecret(s) ? "a different value" : `"${echo}"`} - not what was sent`, "warn");
  } else {
    addLog(`${LABELS[s.P] || s.P} = ${shown}`, "ok");
  }
}

// $<name> echoes "<name>=<value>". Returns null if the firmware does not answer.
async function readSettingBack(s) {
  try {
    const lines = await esp.command("$" + s.P, 3000);
    const hit = lines.find((l) => l.startsWith(s.P + "="));
    return hit ? hit.slice(s.P.length + 1) : null;
  } catch (_) {
    return null;
  }
}

// Enum settings carry an O array of single-key objects: [{NONE:0},{STA:1},...]
function enumOptions(s) {
  if (!Array.isArray(s.O)) return null;
  return s.O.map((entry) => {
    const [name, value] = Object.entries(entry)[0];
    return { name, value: String(value) };
  });
}

// ---------- Rendering ----------

function fieldFor(s) {
  const wrap = document.createElement("div");
  wrap.className = "field";

  const label = document.createElement("label");
  label.textContent = LABELS[s.P] || s.P;
  label.title = s.P;
  wrap.appendChild(label);

  const opts = enumOptions(s);
  let input;
  if (opts) {
    input = document.createElement("select");
    for (const o of opts) {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.name;
      input.appendChild(opt);
    }
    input.value = String(s.V);
  } else {
    input = document.createElement("input");
    input.type = isSecret(s) ? "password" : s.T === "I" ? "number" : "text";
    if (s.T === "I") {
      if (s.M !== undefined) input.min = String(s.M);
      if (s.S !== undefined) input.max = String(s.S);
    }
    input.value = s.V === undefined ? "" : String(s.V);
    input.autocomplete = "off";
    input.spellcheck = false;
    input.dataset.setting = s.P;
  }

  if (isSecret(s)) {
    // input + reveal toggle share the middle grid cell
    const cell = document.createElement("div");
    cell.className = "secret";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "eye";
    toggle.title = "Show password";
    toggle.setAttribute("aria-label", "Show password");
    toggle.setAttribute("aria-pressed", "false");
    // innerHTML is safe here: a static constant, no user data. textContent would
    // show the markup instead of drawing it.
    toggle.innerHTML = EYE_CLOSED;
    toggle.addEventListener("click", () => {
      const hidden = input.type === "password";
      input.type = hidden ? "text" : "password";
      toggle.innerHTML = hidden ? EYE_OPEN : EYE_CLOSED;
      toggle.title = hidden ? "Hide password" : "Show password";
      toggle.setAttribute("aria-pressed", String(hidden));
      toggle.classList.toggle("on", hidden);
    });
    cell.appendChild(input);
    cell.appendChild(toggle);
    wrap.appendChild(cell);
  } else {
    wrap.appendChild(input);
  }

  const save = document.createElement("button");
  save.type = "button";
  save.className = "btn";
  save.textContent = "Set";

  // Live validation: mark the field red and say why, before anything is sent.
  const problem = document.createElement("div");
  problem.className = "hint problem";
  const validate = () => {
    const bad = opts ? [] : findIllegal(input.value);
    const tooLong = s.T === "S" && s.S !== undefined && input.value.length > s.S;
    // type=number blanks the field for non-numeric input, so empty is invalid too
    const badInt = s.T === "I" && !/^-?\d+$/.test(input.value);
    const issues = bad.map((x) => `"${x.ch}" is not allowed - ${x.why}`);
    if (tooLong) issues.push(`longer than the ${s.S} characters the controller accepts`);
    if (badInt) issues.push("must be a whole number");
    input.classList.toggle("invalid", issues.length > 0);
    save.disabled = issues.length > 0;
    problem.textContent = issues.join("; ");
    problem.classList.toggle("hidden", issues.length === 0);
    return issues.length === 0;
  };
  if (!opts) {
    input.addEventListener("input", validate);
    input.addEventListener("change", validate);
  }

  save.addEventListener("click", async () => {
    const value = input.value.trim();
    if (s.T === "S" && value === "" && /SSID/i.test(s.P)) return addLog("A network name cannot be empty", "warn");
    const verdict = checkSettingValue(s, value);
    if (!verdict.ok) return addLog(verdict.message, "error");
    try {
      await writeSetting(s, value);
      if (s.P === "Radio/Mode") await refreshRadio();
    } catch (err) {
      addLog(err.message, "error");
    }
  });
  wrap.appendChild(save);

  // The firmware's help string usually repeats the name; only show it when it adds something.
  if (s.H && s.H.trim().toLowerCase() !== label.textContent.trim().toLowerCase()) {
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = s.H;
    wrap.appendChild(hint);
  }
  if (!opts) wrap.appendChild(problem);
  validate();
  return wrap;
}

// Sits above the network-name field: a Scan button plus the results once known.
function scanPanel() {
  const wrap = document.createElement("div");
  wrap.className = "scan";
  const head = document.createElement("div");
  head.className = "row row-between";
  const title = document.createElement("span");
  title.className = "muted-sm";
  title.textContent = "Pick your network \u2014 or type the name below";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "btnScan";
  btn.className = "btn btn-sm";
  btn.textContent = "Scan networks";
  btn.disabled = !esp.connected;
  btn.addEventListener("click", scanNetworks);
  head.appendChild(title);
  head.appendChild(btn);
  const results = document.createElement("div");
  results.id = "scanResults";
  results.className = "scan-results";
  wrap.appendChild(head);
  wrap.appendChild(results);
  if (lastScan.length) renderScan(results);
  return wrap;
}

function renderForm() {
  const host = $("settingsForm");
  host.textContent = "";
  if (!settings.length) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.textContent = "Connect and press Read settings.";
    host.appendChild(p);
    return;
  }
  const byName = new Map(settings.map((s) => [s.P, s]));
  for (const group of GROUPS) {
    const present = group.keys.map((k) => byName.get(k)).filter(Boolean);
    if (!present.length) continue;
    const section = document.createElement("div");
    section.className = "group";
    const h = document.createElement("h3");
    h.textContent = group.title;
    section.appendChild(h);
    const withScan = group.title.startsWith("Station");
    for (const s of present) {
      if (withScan && s.P === "Sta/SSID") section.appendChild(scanPanel());
      section.appendChild(fieldFor(s));
    }
    host.appendChild(section);
  }
  if (!host.children.length) {
    const p = document.createElement("p");
    p.className = "muted-sm";
    p.textContent = "This controller does not expose any WiFi settings.";
    host.appendChild(p);
  }
}

// ---------- Radio state ----------

async function refreshRadio() {
  try {
    const lines = await esp.command("[ESP115]", 3000);
    const value = lines.find((l) => l === "ON" || l === "OFF") || "unknown";
    const on = value === "ON";
    $("radioText").textContent = on ? "Radio on" : value === "OFF" ? "Radio off" : "Radio unknown";
    $("radioDot").className = "dot " + (on ? "ok" : value === "OFF" ? "warn" : "");
  } catch (err) {
    $("radioText").textContent = "Radio unknown";
    $("radioDot").className = "dot err";
    addLog(err.message, "warn");
  }
}

// ---------- UI ----------

function updateUI() {
  const conn = esp.connected;
  $("connDot").className = "dot " + (conn ? "ok" : "err");
  $("connText").textContent = conn ? "USB Connected" : "USB Disconnected";
  $("btnConn").textContent = conn ? "Disconnect" : "Connect USB";
  for (const id of ["btnRead", "btnRadioOn", "btnRadioOff", "btnRestart", "btnSendRaw",
    "btnListSd", "btnSpiffsInfo", "btnSpiffsFormat", "btnSpiffsShow", "btnSpiffsRun"]) $(id).disabled = !conn;
}

function wire() {
  if (!("serial" in navigator)) {
    $("compatBanner").classList.remove("hidden");
    $("btnConn").disabled = true;
  } else {
    navigator.serial.addEventListener("disconnect", () => { esp.disconnect().then(updateUI); });
  }

  $("btnConn").addEventListener("click", async () => {
    try {
      if (esp.connected) await esp.disconnect();
      else {
        await esp.connect($("chkAllPorts").checked);
        const fw = parseFirmware(await esp.command("$I", 3000));
        $("fwInfo").textContent = firmwareSummary(fw);
        $("fwInfo").title = fw.raw;
        await refreshRadio();
        await readSettings().then(renderForm).catch((err) => addLog(err.message, "error"));
      }
    } catch (err) {
      if (err && err.name !== "NotFoundError") addLog("Connect failed: " + err.message, "error");
    }
    updateUI();
  });

  $("btnListSd").addEventListener("click", listSd);
  $("btnSpiffsInfo").addEventListener("click", spiffsInfo);
  $("btnSpiffsFormat").addEventListener("click", spiffsFormat);
  $("btnSpiffsShow").addEventListener("click", () => spiffsShow($("spiffsName").value.trim()));
  $("btnSpiffsRun").addEventListener("click", () => spiffsRun($("spiffsName").value.trim()));
  $("spiffsName").addEventListener("keydown", (ev) => { if (ev.key === "Enter") spiffsShow($("spiffsName").value.trim()); });

  $("btnRead").addEventListener("click", async () => {
    try {
      await readSettings();
      renderForm();
    } catch (err) { addLog(err.message, "error"); }
  });

  const radio = async (cmd, label) => {
    try {
      await esp.command(cmd, 4000);
      addLog(label, "ok");
      await refreshRadio();
    } catch (err) { addLog(err.message, "error"); }
  };
  $("btnRadioOn").addEventListener("click", () => radio("[ESP115]ON", "Radio switched on"));
  $("btnRadioOff").addEventListener("click", () => radio("[ESP115]OFF", "Radio switched off"));

  $("btnRestart").addEventListener("click", async () => {
    if (!confirm("Restart the controller? The USB connection will drop.")) return;
    try {
      await esp.command("[ESP444]RESTART", 3000);
      addLog("Restart requested", "ok");
    } catch (err) {
      addLog("Restart sent (connection dropped, which is expected): " + err.message, "warn");
    }
  });

  const sendRaw = async (force = false) => {
    const cmd = $("rawCmd").value.trim();
    if (!cmd) return;
    if (!force) {
      const bad = scanConsoleCommand(cmd);
      if (bad.length) {
        const list = bad.map((x) => `"${x.ch}" (${x.why})`).join(", ");
        if (!confirm(`This line contains ${list}.\n\n`
          + "The controller strips those bytes before the command reaches it, so what it "
          + "receives will differ from what you typed. There is no escape syntax.\n\n"
          + "Send it anyway?")) return;
      }
    }
    $("rawCmd").value = "";
    try {
      const lines = await esp.command(cmd, 6000);
      for (const l of lines) if (l !== "ok") addLog("<< " + l, l.startsWith("error:") ? "error" : "info");
    } catch (err) { addLog(err.message, "error"); }
  };
  // addEventListener passes the event; keep it out of the force flag.
  $("btnSendRaw").addEventListener("click", () => sendRaw());
  $("rawCmd").addEventListener("keydown", (ev) => { if (ev.key === "Enter") sendRaw(); });

  $("allowedChars").textContent = ALLOWED_TEXT;
  updateUI();
  addLog("Config tool ready. Click 'Connect USB' to pair your engraver.", "info");
}

document.addEventListener("DOMContentLoaded", wire);
