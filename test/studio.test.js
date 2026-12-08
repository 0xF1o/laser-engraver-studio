const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness.js");

const s = load();

test("analyzeGcode: a file with X but no Y stays finite", () => {
  const b = s.analyzeGcode("M4 S500\nG1 X10 F950 S500\n");
  assert.equal(b.minY, 0);
  assert.equal(b.maxY, 0);
  assert.ok(Number.isFinite(b.minX) && Number.isFinite(b.maxX));
});

test("analyzeGcode: a file with Y but no X stays finite", () => {
  const b = s.analyzeGcode("G0 Y5\n");
  assert.equal(b.minX, 0);
  assert.equal(b.maxX, 0);
  assert.equal(b.maxY, 5);
});

test("analyzeGcode: reads bounds, power, feed and flags firmware writes", () => {
  const b = s.analyzeGcode("G21\nG0 X1 Y2\nG1 X5 Y9 F800 S400\n$100=800\n; comment\n");
  assert.deepEqual([b.minX, b.maxX, b.minY, b.maxY], [1, 5, 2, 9]);
  assert.equal(b.maxS, 400);
  assert.equal(b.maxF, 800);
  assert.equal(b.commands, 4);
  assert.equal(b.hasUnsafeDollar, true);
});

test("analyzeGcode: the $RST reset is flagged too", () => {
  assert.equal(s.analyzeGcode("$RST=*\n").hasUnsafeDollar, true);
  assert.equal(s.analyzeGcode("G0 X1\n").hasUnsafeDollar, false);
});

test("generateFrameGcode: never emits Infinity or NaN", () => {
  const b = s.analyzeGcode("M4 S500\nG1 X10 F950 S500\n");
  const frame = s.generateFrameGcode(Math.max(1, b.maxX - b.minX), Math.max(1, b.maxY - b.minY), b.minX, b.minY, 15, 2);
  assert.doesNotMatch(frame, /Infinity|NaN/);
  assert.match(frame, /M3 S15/);
  assert.match(frame, /M5/);
});

test("generateFrameGcode: traces the box twice at the requested offset", () => {
  const frame = s.generateFrameGcode(30, 20, 2, 3, 15, 2).split("\n");
  assert.ok(frame.includes("G0 X2.000 Y3.000 F1000"));
  assert.ok(frame.includes("G1 X32.000 Y23.000"));
  assert.equal(frame.filter((l) => l === "G1 X32.000 Y3.000 F950").length, 2);
});

test("generateSwatchGcode: four bars, top power last", () => {
  const g = s.generateSwatchGcode(950);
  for (const p of [300, 500, 700, 900]) assert.match(g, new RegExp(`S${p}\\b`));
  assert.match(g, /F950/);
  assert.ok(g.endsWith("\n"));
});

test("clampBox: keeps the box on the bed", () => {
  assert.deepEqual(s.clampBox({ offset_x: -5, offset_y: 100, width_mm: 10, height_mm: 10 }),
    { offset_x: 1, offset_y: 44, width_mm: 10, height_mm: 10 });
});

test("clampBox: NaN input never reaches the geometry", () => {
  const b = s.clampBox({ offset_x: undefined, offset_y: NaN, width_mm: "abc", height_mm: 60 });
  for (const v of Object.values(b)) assert.ok(Number.isFinite(v), JSON.stringify(b));
  assert.equal(b.height_mm, s.MAX_LAYER_MM);
  assert.equal(b.width_mm, s.MIN_LAYER_MM);
});

test("clampMm: clamps to the layer range", () => {
  assert.equal(s.clampMm(1, 34), s.MIN_LAYER_MM);
  assert.equal(s.clampMm(999, 34), s.MAX_LAYER_MM);
  assert.equal(s.clampMm("", 34), 34);
  assert.equal(s.clampMm(20, 34), 20);
});

test("setThreshold: clamps and keeps both inputs in sync", () => {
  assert.equal(s.setThreshold("100"), 100);
  assert.equal(s.setThreshold("0"), 1);
  assert.equal(s.setThreshold("999"), 254);
  assert.equal(s.setThreshold(""), 140);
  assert.equal(s.setThreshold("abc"), 140);
});

test("adjustGray: brightness, contrast and gamma move the samples", () => {
  const mid = () => Float32Array.from([128]);
  assert.ok(s.adjustGray(mid(), { brightness: 60 })[0] > 128);
  assert.ok(s.adjustGray(mid(), { brightness: -60 })[0] < 128);
  assert.ok(s.adjustGray(Float32Array.from([200]), { contrast: 80 })[0] > 200);
  assert.ok(s.adjustGray(Float32Array.from([200]), { contrast: -80 })[0] < 200);
  // gamma is applied as v^(1/gamma): below 1 darkens, above 1 lifts the shadows
  assert.ok(s.adjustGray(Float32Array.from([60]), { gamma: 0.5 })[0] < 60);
  assert.ok(s.adjustGray(Float32Array.from([60]), { gamma: 2 })[0] > 60);
});

test("adjustGray: output stays inside 0..255", () => {
  const out = s.adjustGray(Float32Array.from([0, 1, 254, 255]), { brightness: 100, contrast: 100, gamma: 0.4 });
  for (const v of out) assert.ok(v >= 0 && v <= 255, String(v));
});

test("adjustGray: identity when everything is neutral", () => {
  const src = Float32Array.from([0, 10, 128, 255]);
  assert.equal(s.adjustGray(src, { brightness: 0, contrast: 0, gamma: 1 }), src);
});

test("blurGray: a flat field stays flat", () => {
  const flat = new Float32Array(64).fill(128);
  for (const v of s.blurGray(flat, 8, 8, 2)) assert.equal(v, 128);
});

test("blurGray: smooths an impulse and conserves the mean", () => {
  const src = new Float32Array(81);
  src[40] = 81; // single hot pixel in the middle of 9x9
  const out = s.blurGray(src, 9, 9, 1);
  assert.ok(out[40] < 81, "impulse should spread");
  assert.ok(out[39] > 0 && out[31] > 0, "neighbours should pick it up");
  const mean = out.reduce((a, b) => a + b, 0) / out.length;
  assert.ok(Math.abs(mean - 1) < 0.01, `mean ${mean}`);
});

test("debounce: collapses a burst into one call", async () => {
  let calls = 0;
  const fn = s.debounce(() => { calls++; }, 20);
  for (let i = 0; i < 10; i++) fn();
  assert.equal(calls, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, 1);
});
