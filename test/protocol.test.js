// Conformance against the T1 protocol notes (PROTOCOL.md, from the THXYLaser
// V1.2.69 APK + the Grbl_Esp32 source it runs): the firmware only accepts a
// whitelisted dialect, LF-only framing, and M4 requires laser mode ($32=1).
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness.js");

const s = load();
const { appState, grbl } = s;

const ALLOWED = new Set([
  "G0", "G1", "G2", "G3", "G4", "G17", "G20", "G21", "G28", "G40", "G54", "G90", "G91", "G92",
  "M3", "M4", "M5", "M7", "M8", "M9",
]);

function commandWords(gcode) {
  const words = new Set();
  for (const raw of gcode.split("\n")) {
    const line = raw.split(";")[0].trim();
    if (!line) continue;
    for (const tok of line.split(/\s+/)) {
      if (/^[GM]\d+$/.test(tok)) words.add(tok);
      else if (/^\$/.test(tok)) words.add("$");
      else if (/^[FS][-0-9.]*$/.test(tok)) words.add(tok[0]);
      else if (/^[XYZ][-0-9.]*$/.test(tok)) words.add(tok[0]);
      else if (tok === "?") words.add("?");
      else words.add(tok);
    }
  }
  return words;
}

// A layer with a pre-built mask: rebuildCompositeGcode then skips rendering,
// so the real raster generator runs without a canvas.
function seedLayer() {
  const bits = new Uint8Array(64);
  bits[10] = 1; bits[11] = 1; bits[20] = 1; bits[45] = 1; bits[46] = 1; bits[47] = 1;
  appState.layers = [{
    id: "t1", kind: "image", title: "seed",
    offset_x: 10, offset_y: 10, width_mm: 20, height_mm: 20,
    threshold: 140, invert: false, dither: false,
    adjust: { brightness: 0, contrast: 0, gamma: 1, blur: 0 },
    maskW: 8, maskH: 8, maskBits: bits, previewCanvas: null,
  }];
  appState.mode = "layers";
  s.rebuildCompositeGcode();
  return appState.engraveGcode;
}

function allGenerated() {
  seedLayer();
  return [appState.engraveGcode, appState.frameGcode, s.generateSwatchGcode(appState.feed)];
}

test("dialect: every command word we emit is on the firmware whitelist", () => {
  for (const gcode of allGenerated()) {
    for (const w of commandWords(gcode)) {
      const ok = ALLOWED.has(w) || ["$", "F", "S", "?", "X", "Y", "Z"].includes(w);
      assert.ok(ok, `unexpected command word "${w}" would be rejected by the firmware`);
    }
  }
});

test("dialect: we never emit inch units (G20)", () => {
  for (const gcode of allGenerated()) assert.ok(!commandWords(gcode).has("G20"));
});

test("framing: LF only, no CR anywhere", () => {
  for (const gcode of allGenerated()) assert.doesNotMatch(gcode, /\r/);
});

test("framing: ends with a newline so the last command is terminated", () => {
  for (const gcode of allGenerated()) assert.ok(gcode.endsWith("\n"));
});

test("laser mode: M4 is the default and appears in the raster header", () => {
  const gcode = seedLayer();
  assert.equal(appState.laserMode, "M4");
  assert.ok(gcode.includes("M4 S0"), "header should arm the laser in M4");
  assert.ok(!commandWords(gcode).has("M3"));
});

test("laser mode: switching to M3 replaces M4 everywhere in the raster", () => {
  appState.laserMode = "M3";
  const gcode = seedLayer();
  assert.ok(gcode.includes("M3 S0"), "header should arm the laser in M3");
  assert.ok(!commandWords(gcode).has("M4"));
  appState.laserMode = "M4";
});

test("laser mode: the calibration swatch follows the selected mode", () => {
  assert.ok(s.generateSwatchGcode(950).includes("M4 S0"));
  appState.laserMode = "M3";
  assert.ok(s.generateSwatchGcode(950).includes("M3 S0"));
  appState.laserMode = "M4";
});

test("laser mode: the frame preview stays a constant-power M3 trace at S15", () => {
  for (const gcode of allGenerated()) {
    if (!gcode.includes("Alignment Frame")) continue;
    assert.ok(gcode.includes("M3 S15"), "frame preview should be a constant low-power trace");
    assert.ok(!commandWords(gcode).has("M4"));
  }
});

test("preflight: M4 is blocked when the firmware is not in laser mode", () => {
  grbl.settings = { 32: 0, 30: 1000, 110: 1000, 111: 1000 };
  assert.throws(() => grbl.checkFirmware(["G21", "M4 S0", "G1 X1"]), /\$32=0/);
});

test("preflight: M3 is allowed without laser mode", () => {
  grbl.settings = { 32: 0, 30: 1000, 110: 1000, 111: 1000 };
  assert.doesNotThrow(() => grbl.checkFirmware(["G21", "M3 S0", "G1 X1"]));
});

test("preflight: nothing is assumed before $$ has been read", () => {
  grbl.settings = {};
  assert.doesNotThrow(() => grbl.checkFirmware(["G21", "M4 S0", "G1 X1"]));
});

test("preflight: laser mode on with the documented settings passes", () => {
  grbl.settings = { 32: 1, 30: 1000, 110: 1000, 111: 1000 };
  assert.doesNotThrow(() => grbl.checkFirmware(["G21", "M4 S0", "G1 X1"]));
});

test("preflight: a non-default $30 or an over-limit feed only warns", () => {
  grbl.settings = { 32: 1, 30: 255, 110: 1000, 111: 1000 };
  const before = appState.logs.length;
  assert.doesNotThrow(() => grbl.checkFirmware(["M4 S0"]));
  assert.ok(appState.logs.length > before, "should warn about the $30 scale");

  grbl.settings = { 32: 1, 30: 1000, 110: 500, 111: 500 };
  const before2 = appState.logs.length;
  assert.doesNotThrow(() => grbl.checkFirmware(["M4 S0"]));
  assert.ok(appState.logs.slice(before2).some((l) => /exceeds the machine limit/.test(l.msg)));
  grbl.settings = {};
});

test("confirmations: every laser-firing button asks first", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "studio.js"), "utf8");
  for (const id of ["btnEngrave", "btnSwatch"]) {
    const block = src.slice(src.indexOf(`$("${id}").addEventListener`)).slice(0, 700);
    assert.match(block, /confirmFire\(/, `${id} must confirm before firing`);
    assert.match(block, /if \(!ok\) return;/, `${id} must honour a cancelled dialog`);
  }
});

test("radio: the preference defaults to on and round-trips through storage", () => {
  const store = {};
  global.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  assert.equal(s.loadPref("missing", true), true);
  s.savePref("x", false);
  assert.equal(s.loadPref("x", true), false);
  assert.equal(store.x, "false");
});

test("radio: connect sends the ESP115 off command when the option is on", async () => {
  const written = [];
  global.document.getElementById("chkRadioOff").checked = true;
  global.navigator.serial = {
    addEventListener() {},
    requestPort: async () => ({
      open: async () => {},
      close: async () => {},
      writable: { getWriter: () => ({ write: async (c) => { written.push(new TextDecoder().decode(c)); }, releaseLock() {} }) },
      readable: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {}, releaseLock() {} }) },
    }),
  };
  const origSleep = global.sleep;
  await grbl.connect(true).catch(() => {});
  const joined = written.join("");
  assert.match(joined, /\[ESP115\]OFF/, "must disable the radio after connecting");
  assert.doesNotMatch(joined, /\[ESP115=OFF\]/, "the = form is rejected by the firmware");
});

test("radio: connect leaves the radio alone when the option is off", async () => {
  const written = [];
  global.document.getElementById("chkRadioOff").checked = false;
  global.navigator.serial.requestPort = async () => ({
    open: async () => {},
    close: async () => {},
    writable: { getWriter: () => ({ write: async (c) => { written.push(new TextDecoder().decode(c)); }, releaseLock() {} }) },
    readable: { getReader: () => ({ read: async () => ({ done: true }), cancel: async () => {}, releaseLock() {} }) },
  });
  await grbl.connect(true).catch(() => {});
  assert.doesNotMatch(written.join(""), /ESP115/);
  global.document.getElementById("chkRadioOff").checked = true;
});
