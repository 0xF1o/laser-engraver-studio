// Minimal DOM/browser stubs so studio.js can be loaded outside a browser.
// Only what the module touches at load time and in the pure-ish code paths.
const vm = require("vm");
const fs = require("fs");
const path = require("path");

const canvasCtx = new Proxy({}, {
  get(target, key) {
    if (key === "measureText") return (s) => ({ width: (s ? String(s).length : 0) * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
    if (key === "getImageData") return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
    if (key === "createImageData") return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
    return () => {};
  },
  set() { return true; },
});

function fakeElement(id) {
  return {
    id, value: "", textContent: "", className: "", checked: false, disabled: false,
    files: null, scrollHeight: 0, scrollTop: 0, clientHeight: 0, style: {}, dataset: {},
    width: 400, height: 400,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    addEventListener() {}, removeEventListener() {}, appendChild() {}, remove() {},
    setPointerCapture() {}, releasePointerCapture() {},
    getContext() { return canvasCtx; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
    querySelectorAll() { return []; },
    click() {},
  };
}

function load() {
  const elements = {};
  global.document = {
    getElementById: (id) => elements[id] || (elements[id] = fakeElement(id)),
    createElement: (tag) => fakeElement(tag),
    addEventListener() {},
    querySelectorAll() { return []; },
    activeElement: null,
    body: { appendChild() {} },
  };
  global.navigator = { serial: { addEventListener() {} } };
  global.window = global;
  // studio.js starts a keepalive setInterval; unref so the test run can exit
  const realSetInterval = global.setInterval;
  global.setInterval = (...args) => { const t = realSetInterval(...args); if (t.unref) t.unref(); return t; };

  const src = fs.readFileSync(path.join(__dirname, "..", "studio.js"), "utf8");
  // expose the module's top-level bindings to the tests
  const expose = "\n;globalThis.__studio = { appState, grbl, analyzeGcode, clampBox, clampMm, generateFrameGcode, "
    + "generateSwatchGcode, rebuildCompositeGcode, setThreshold, adjustGray, blurGray, debounce, "
    + "parseSdList, humanSize, refreshSdList, renderSdList, runSdFile, finishSdJob, pollSdJob, "
    + "parseToolpath, importSdFile, renderGcodeLayer, fmtHms, "
    + "MIN_LAYER_MM, MAX_LAYER_MM, BED_MM, loadPref, savePref };";
  vm.runInThisContext(src + expose, { filename: "studio.js" });
  return globalThis.__studio;
}

module.exports = { load };
