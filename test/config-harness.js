// Loads config.js outside a browser. Only the protocol helpers are exercised;
// the DOM rendering is covered by eye against the served page.
const vm = require("vm");
const fs = require("fs");
const path = require("path");

const ctx = new Proxy({}, {
  get(target, key) {
    if (key === "measureText") return (s) => ({ width: (s ? String(s).length : 0) * 6 });
    if (key === "getImageData") return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
    if (key === "createImageData") return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
    return () => {};
  },
  set() { return true; },
});

function fakeElement(id) {
  return {
    id, value: "", textContent: "", className: "", checked: false, disabled: false,
    scrollHeight: 0, scrollTop: 0, clientHeight: 0, style: {}, children: [],
    classList: { add() {}, remove() {}, contains() { return false; } },
    addEventListener() {}, appendChild(c) { this.children.push(c); }, remove() {},
    getContext() { return ctx; },
    querySelectorAll() { return []; },
  };
}

function load() {
  const elements = {};
  global.document = {
    getElementById: (id) => elements[id] || (elements[id] = fakeElement(id)),
    createElement: (tag) => fakeElement(tag),
    addEventListener() {},
    querySelectorAll() { return []; },
    body: { appendChild() {} },
  };
  global.navigator = {};
  global.window = global;
  global.localStorage = { getItem: () => null, setItem: () => {} };
  const realSetInterval = global.setInterval;
  global.setInterval = (...a) => { const t = realSetInterval(...a); if (t.unref) t.unref(); return t; };

  const src = fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8");
  const expose = "\n;globalThis.__config = { parseSettings, parseFirmware, firmwareSummary, esp401Command, enumOptions, isSecret, checkSettingValue, parseApList, parseSdList, humanSize, RESERVED, findIllegal, scanConsoleCommand, RESERVED_TABLE, ALLOWED_TEXT, EYE_OPEN, EYE_CLOSED, GROUPS, LABELS };";
  vm.runInThisContext(src + expose, { filename: "config.js" });
  return globalThis.__config;
}

module.exports = { load };
