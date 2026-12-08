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
