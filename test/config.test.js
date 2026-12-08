// The config tool speaks the controller's own WebUI settings API. These tests
// pin the wire format against the Grbl_Esp32 source it was read from.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./config-harness.js");

const c = load();

const SAMPLE = {
  EEPROM: [
    { F: "network", P: "Radio/Mode", H: "Radio mode", T: "B", V: "2", O: [{ NONE: 0 }, { STA: 1 }, { AP: 2 }, { BT: 3 }] },
    { F: "network", P: "AP/SSID", H: "AP SSID", T: "S", V: "hanboost_41066", S: 32, M: 0 },
    { F: "network", P: "AP/Channel", H: "AP Channel", T: "I", V: "1", S: 14, M: 1 },
  ],
};

test("parseSettings: joins pretty-printed JSON lines and ignores the ok", () => {
  const lines = JSON.stringify(SAMPLE, null, 1).split("\n").concat(["ok"]);
  const out = c.parseSettings(lines);
  assert.equal(out.length, 3);
  assert.equal(out.find((s) => s.P === "AP/SSID").V, "hanboost_41066");
});

test("parseSettings: tolerates the ok arriving on the same line list", () => {
  const lines = ["{", '"EEPROM":', "[]", "}", "ok"];
  assert.deepEqual(c.parseSettings(lines), []);
});

test("parseSettings: rejects a non-JSON reply with a useful message", () => {
  assert.throws(() => c.parseSettings(["error:3"]), /Could not parse/);
  assert.throws(() => c.parseSettings(["ok"]), /Could not parse/);
});

test("parseSettings: rejects JSON without an EEPROM list", () => {
  assert.throws(() => c.parseSettings(['{"foo":1}', "ok"]), /no EEPROM list/);
});

test("esp401Command: writes the documented P/T/V form", () => {
  const ssid = SAMPLE.EEPROM[1];
  assert.equal(c.esp401Command(ssid, "my-laser"), "[ESP401]P=AP/SSID T=S V=my-laser");
  const mode = SAMPLE.EEPROM[0];
  assert.equal(c.esp401Command(mode, "1"), "[ESP401]P=Radio/Mode T=B V=1");
});

test("esp401Command: never emits the [ESPxxx=value] form the firmware rejects", () => {
  const cmd = c.esp401Command(SAMPLE.EEPROM[1], "x");
  assert.doesNotMatch(cmd, /\[ESP\d+=/, "the = form is for $settings only");
});

test("enumOptions: flattens the O array of single-key objects", () => {
  assert.deepEqual(c.enumOptions(SAMPLE.EEPROM[0]), [
    { name: "NONE", value: "0" },
    { name: "STA", value: "1" },
    { name: "AP", value: "2" },
    { name: "BT", value: "3" },
  ]);
});

test("enumOptions: returns null for settings without an enum", () => {
  assert.equal(c.enumOptions(SAMPLE.EEPROM[1]), null);
});

test("every setting the tool exposes is labelled", () => {
  for (const group of c.GROUPS) {
    for (const key of group.keys) {
      assert.ok(c.LABELS[key], `missing label for ${key}`);
    }
  }
});

test("the exposed settings are the ones the firmware actually reports", () => {
  // names taken from the WebCommand table in T1-Firmware-V1.0.2
  const known = new Set([
    "Radio/Mode", "AP/SSID", "AP/Password", "AP/IP", "AP/Channel",
    "Sta/SSID", "Sta/Password", "Sta/IPMode", "Sta/IP", "Sta/Gateway", "Sta/Netmask",
    "Http/Enable", "Http/Port", "Telnet/Enable", "Telnet/Port", "System/Hostname",
  ]);
  for (const group of c.GROUPS) {
    for (const key of group.keys) assert.ok(known.has(key), `${key} is not in the firmware table`);
  }
});

// The real $I banner, pasted from a T1 Pro over USB.
const BANNER = [
  "[PRODUCER:THMG LS WIFI V1.1]",
  "[V1.0.6(8M.H35.20261006)]",
  "[VER:1.1h.20261006:]",
  "[OPT:VPH,63,512]",
  "[MSG:Using machine:THMG L1 MINI V1.3]",
  "[MSG:Mode=AP:SSDI=hanboost_41066:IP=192.168.4.1:MAC=E0-8C-FE-10-6A-A1]",
  "ok",
];

test("parseFirmware: pulls the useful fields out of the $I banner", () => {
  const fw = c.parseFirmware(BANNER);
  assert.equal(fw.machine, "THMG L1 MINI V1.3");
  assert.equal(fw.producer, "THMG LS WIFI V1.1");
  assert.equal(fw.firmware, "V1.0.6(8M.H35.20261006)");
  assert.equal(fw.grbl, "1.1h.20261006:");
  assert.equal(fw.opt, "VPH,63,512");
  assert.equal(fw.mode, "AP");
  assert.equal(fw.ssid, "hanboost_41066");
  assert.equal(fw.ip, "192.168.4.1");
  assert.equal(fw.mac, "E0-8C-FE-10-6A-A1");
});

test("parseFirmware: keeps the raw banner for the tooltip", () => {
  assert.match(c.parseFirmware(BANNER).raw, /PRODUCER:THMG/);
});

test("parseFirmware: survives a terse or missing banner", () => {
  const fw = c.parseFirmware(["ok"]);
  assert.equal(fw.machine, null);
  assert.equal(c.firmwareSummary(fw), "connected");
});

test("firmwareSummary: one short line instead of six brackets", () => {
  const line = c.firmwareSummary(c.parseFirmware(BANNER));
  assert.equal(line, "THMG L1 MINI V1.3 · fw V1.0.6 · GRBL 1.1h.20261006 · AP 192.168.4.1");
  assert.ok(line.length < 80, `too long: ${line.length}`);
});

test("secrets: only password fields get the reveal toggle", () => {
  assert.equal(c.isSecret({ P: "AP/Password" }), true);
  assert.equal(c.isSecret({ P: "Sta/Password" }), true);
  assert.equal(c.isSecret({ P: "AP/SSID" }), false);
  assert.equal(c.isSecret({ P: "System/Hostname" }), false);
});

test("secrets: the eye glyphs are inline SVG, not text", () => {
  assert.match(c.EYE_OPEN, /^<svg/);
  assert.match(c.EYE_CLOSED, /^<svg/);
  assert.notEqual(c.EYE_OPEN, c.EYE_CLOSED);
});

// The controller strips realtime bytes from the stream before a line is built,
// so these cannot be escaped - the tool must refuse them instead.
test("checkSettingValue: rejects the GRBL realtime bytes", () => {
  const pw = { P: "Sta/Password", T: "S", S: 64 };
  for (const ch of ["!", "?", "~", "="]) {
    const v = c.checkSettingValue(pw, `pass${ch}word`);
    assert.equal(v.ok, false, `"${ch}" must be rejected`);
    assert.match(v.message, /no escape syntax/);
  }
});

test("checkSettingValue: rejects non-ASCII, which is realtime by value", () => {
  const v = c.checkSettingValue({ P: "Sta/Password", T: "S", S: 64 }, "Müller123");
  assert.equal(v.ok, false);
  assert.match(v.message, /non-ASCII/);
});

test("checkSettingValue: names the offending character and what it does", () => {
  const v = c.checkSettingValue({ P: "Sta/Password", T: "S", S: 64 }, "a!b");
  assert.match(v.message, /"!" \(feed hold\)/);
});

test("checkSettingValue: accepts ordinary passwords", () => {
  const pw = { P: "Sta/Password", T: "S", S: 64 };
  for (const good of ["12345678", "correct horse", "a-b_c.d+e@f", "s3cret#1"]) {
    assert.equal(c.checkSettingValue(pw, good).ok, true, good);
  }
});

test("checkSettingValue: enforces integer and length limits", () => {
  assert.equal(c.checkSettingValue({ P: "Http/Port", T: "I" }, "80").ok, true);
  assert.equal(c.checkSettingValue({ P: "Http/Port", T: "I" }, "8O").ok, false);
  assert.equal(c.checkSettingValue({ P: "AP/SSID", T: "S", S: 32 }, "x".repeat(33)).ok, false);
});

test("secrets: the password never reaches the log in clear", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "config.js"), "utf8");
  // esp.command takes a separate display string, and writeSetting passes the masked one
  assert.match(src, /command\(line, timeoutMs = 6000, display = line\)/);
  assert.match(src, /esp\.command\(esp401Command\(s, value\), 4000, esp401Command\(s, shown\)\)/);
  assert.match(src, /const shown = isSecret\(s\) \? "\*{8}" : value;/);
});

test("findIllegal: reports each distinct offending character once", () => {
  const bad = c.findIllegal("a!!b?c");
  assert.deepEqual(bad.map((b) => b.ch), ["!", "?"]);
});

test("findIllegal: non-ASCII counts as realtime", () => {
  assert.equal(c.findIllegal("Müller")[0].ch, "ü");
  assert.equal(c.findIllegal("ok-123")[0], undefined);
});

test("scanConsoleCommand: ignores the structural '=' in [ESP401] and $ settings", () => {
  assert.deepEqual(c.scanConsoleCommand("[ESP401]P=AP/SSID T=S V=hanboost_1"), []);
  assert.deepEqual(c.scanConsoleCommand("$Radio/Mode=AP"), []);
  assert.deepEqual(c.scanConsoleCommand("[ESP115]OFF"), []);
});

test("scanConsoleCommand: still flags realtime bytes in the value", () => {
  assert.equal(c.scanConsoleCommand("[ESP401]P=AP/Password T=S V=bad!pass")[0].ch, "!");
  assert.equal(c.scanConsoleCommand("$Sta/Password=a~b")[0].ch, "~");
  assert.equal(c.scanConsoleCommand("G1 X10!Y5")[0].ch, "!");
});

test("scanConsoleCommand: a clean command passes", () => {
  assert.deepEqual(c.scanConsoleCommand("G1 X10 Y5 F900"), []);
  assert.deepEqual(c.scanConsoleCommand("?"), []);
});

test("the help table lists every reserved character the code rejects", () => {
  const listed = c.RESERVED_TABLE.map((r) => r.ch);
  for (const ch of Object.keys(c.RESERVED)) {
    assert.ok(listed.some((l) => l === ch || (ch === "\u0018" && l === "\\x18")), `${ch} missing from the help table`);
  }
  assert.ok(listed.includes("non-ASCII"));
  assert.match(c.ALLOWED_TEXT, /letters, digits/);
});

test("scanConsoleCommand: a bare realtime byte is intentional, not corruption", () => {
  assert.deepEqual(c.scanConsoleCommand("?"), []);
  assert.deepEqual(c.scanConsoleCommand("!"), []);
  assert.deepEqual(c.scanConsoleCommand("~"), []);
});

// Verbatim shape of a real [ESP410] reply.
const AP_LIST = [
  '{"AP_LIST":[',
  '{"SSID":"xxx",',
  '"SIGNAL":"100",',
  '"IS_PROTECTED":"1"',
  '},',
  '{"SSID":"DIRECT-5F-HP Color LJ 3302",',
  '"SIGNAL":"32",',
  '"IS_PROTECTED":"1"',
  '},',
  '{"SSID":"Guest",',
  '"SIGNAL":"12",',
  '"IS_PROTECTED":"0"',
  '}',
  ']}',
  "ok",
];

test("parseApList: joins the JSON lines and ignores the ok", () => {
  const list = c.parseApList(AP_LIST);
  assert.equal(list.length, 3);
  assert.equal(list[0].ssid, "xxx");
  assert.equal(list[0].signal, 100);
  assert.equal(list[0].secure, true);
});

test("parseApList: sorts strongest first and marks open networks", () => {
  const list = c.parseApList(AP_LIST);
  assert.deepEqual(list.map((a) => a.signal), [100, 32, 12]);
  assert.equal(list[2].secure, false);
});

test("parseApList: keeps SSIDs with spaces and punctuation intact", () => {
  const list = c.parseApList(AP_LIST);
  assert.equal(list[1].ssid, "DIRECT-5F-HP Color LJ 3302");
});

test("parseApList: an empty scan is not an error", () => {
  assert.deepEqual(c.parseApList(['{"AP_LIST":[', "]}", "ok"]), []);
  assert.deepEqual(c.parseApList(['{"AP_LIST":[]}', "ok"]), []);
});

test("parseApList: rejects a non-JSON reply", () => {
  assert.throws(() => c.parseApList(["error:3"]), /Could not parse the scan reply/);
});

// Verbatim shape of a real [ESP210] reply.
const SD_LIST = [
  "[FILE:/DLC32001.nc|SIZE:49082]",
  "[FILE:/th965067.nc|SIZE:188511]",
  "[FILE:/th002995.nc|SIZE:188236]",
  "[SD Free:3.69 GB Used:480.00 KB Total:3.69 GB]",
  "ok",
];

test("parseSdList: extracts names, sizes and the space summary", () => {
  const { files, summary } = c.parseSdList(SD_LIST);
  assert.equal(files.length, 3);
  assert.deepEqual(files[0], { name: "/DLC32001.nc", size: 49082 });
  assert.deepEqual(summary, { free: "3.69 GB", used: "480.00 KB", total: "3.69 GB" });
});

test("parseSdList: an empty card is not an error", () => {
  const { files, summary } = c.parseSdList(["[SD Free:3.69 GB Used:0 B Total:3.69 GB]", "ok"]);
  assert.deepEqual(files, []);
  assert.equal(summary.free, "3.69 GB");
});

test("parseSdList: no card means no summary and no files", () => {
  const { files, summary } = c.parseSdList(["No SD Card", "error:60"]);
  assert.deepEqual(files, []);
  assert.equal(summary, null);
});

test("humanSize: matches the firmware's own formatting closely enough", () => {
  assert.equal(c.humanSize(41), "41 B");
  assert.equal(c.humanSize(1024), "1.00 KB");
  assert.equal(c.humanSize(49082), "47.93 KB");
  assert.equal(c.humanSize(188511), "184.09 KB");
  assert.equal(c.humanSize(3.69 * 1024 * 1024 * 1024), "3.69 GB");
});
