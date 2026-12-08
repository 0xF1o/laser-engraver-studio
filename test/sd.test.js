// Running jobs from the SD card: the firmware streams the file itself, so the
// studio only lists, starts and watches. STOP must still abort it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness.js");

const s = load();
const { appState, grbl } = s;

const LISTING = [
  "[FILE:/DLC32001.nc|SIZE:49082]",
  "[FILE:/cfg.g|SIZE:41]",
  "[SD Free:3.69 GB Used:480.00 KB Total:3.69 GB]",
  "ok",
];

function fakePort(state = "Idle") {
  const written = [];
  grbl.connected = true;
  grbl.state = state;
  grbl.settings = { 130: 55, 131: 55 };
  grbl.streamQueue = [];
  grbl.streamResolver = null;
  grbl.streamActive = false;
  grbl.writer = {
    write(chunk) {
      const text = new TextDecoder().decode(chunk);
      for (const line of text.split("\n")) {
        if (!line) continue;
        written.push(line);
        const reply = line === "?" ? `<${grbl.state}|WPos:1.000,2.000,0.000|FS:0,0>` : "ok";
        setTimeout(() => grbl._handleLine(reply), 0);
      }
      return Promise.resolve();
    },
  };
  return written;
}

function resetState() {
  appState.logs.length = 0;
  appState.sd = { files: [], job: null, preview: null };
  appState.job = { active: false, phase: "idle", acked: 0, total: 0, percent: 0, elapsedS: 0, etaS: 0, message: "" };
}

test("parseSdList: reads names, sizes and free space", () => {
  const { files, summary } = s.parseSdList(LISTING);
  assert.deepEqual(files[0], { name: "/DLC32001.nc", size: 49082 });
  assert.equal(files.length, 2);
  assert.equal(summary.free, "3.69 GB");
});

test("parseSdList: an empty card is not an error", () => {
  const { files, summary } = s.parseSdList(["[SD Free:3.69 GB Used:0 B Total:3.69 GB]", "ok"]);
  assert.deepEqual(files, []);
  assert.equal(summary.used, "0 B");
});

test("parseSdList: no card means no summary", () => {
  const { files, summary } = s.parseSdList(["No SD Card", "error:60"]);
  assert.deepEqual(files, []);
  assert.equal(summary, null);
});

test("runSdFile: refuses when the lid is open", async () => {
  resetState();
  fakePort("Door:1");
  await s.runSdFile("/x.nc");
  assert.equal(appState.sd.job, null);
  assert.equal(appState.job.active, false);
});

test("runSdFile: refuses when the machine is in alarm", async () => {
  resetState();
  fakePort("Alarm");
  await s.runSdFile("/x.nc");
  assert.equal(appState.sd.job, null);
});

test("runSdFile: refuses while another job is running", async () => {
  resetState();
  fakePort("Idle");
  appState.job.active = true;
  await s.runSdFile("/x.nc");
  assert.equal(appState.sd.job, null);
});

test("runSdFile: starts the job and marks the studio busy", async () => {
  resetState();
  const written = fakePort("Run");
  global.confirm = () => true;
  await s.runSdFile("/DLC32001.nc");
  assert.ok(written.includes("[ESP220]/DLC32001.nc"), written.join("|"));
  assert.equal(appState.job.active, true);
  assert.equal(appState.job.phase, "sd");
  assert.equal(appState.sd.job.name, "/DLC32001.nc");
});

test("runSdFile: a Busy reply leaves the studio idle", async () => {
  resetState();
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      setTimeout(() => { grbl._handleLine("Busy"); grbl._handleLine("ok"); }, 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  await s.runSdFile("/x.nc");
  assert.equal(appState.sd.job, null);
  assert.equal(appState.job.active, false);
});

test("pollSdJob: finishes when the machine returns to Idle", () => {
  resetState();
  fakePort("Run");
  appState.sd.job = { name: "/x.nc", startedAt: Date.now(), sawBusy: true };
  appState.job.active = true;
  grbl.state = "Idle";
  s.pollSdJob();
  assert.equal(appState.sd.job, null);
  assert.equal(appState.job.active, false);
  assert.match(appState.job.message, /Finished/);
});

test("pollSdJob: keeps running while the machine is busy", () => {
  resetState();
  const written = fakePort("Run");
  appState.sd.job = { name: "/x.nc", startedAt: Date.now(), sawBusy: false };
  appState.job.active = true;
  s.pollSdJob();
  assert.ok(appState.sd.job, "job should still be tracked");
  assert.equal(appState.sd.job.sawBusy, true);
  assert.ok(written.includes("?"), "should poll status");
});

test("pollSdJob: does not hang on a file with no motion", () => {
  resetState();
  fakePort("Idle");
  appState.sd.job = { name: "/x.nc", startedAt: Date.now() - 10000, sawBusy: false };
  appState.job.active = true;
  s.pollSdJob();
  assert.equal(appState.sd.job, null, "a file that never moves must still finish");
});

test("emergencyStop closes out an SD job", async () => {
  resetState();
  fakePort("Run");
  appState.sd.job = { name: "/x.nc", startedAt: Date.now(), sawBusy: true };
  appState.job.active = true;
  await grbl.emergencyStop();
  assert.equal(appState.sd.job, null);
  assert.equal(appState.job.active, false);
});

test("emergencyStop still sends reset, which closes the SD file", async () => {
  resetState();
  const written = fakePort("Run");
  appState.sd.job = { name: "/x.nc", startedAt: Date.now(), sawBusy: true };
  appState.job.active = true;
  await grbl.emergencyStop();
  assert.ok(written.includes("!"), "feed hold");
  assert.ok(written.some((w) => w.includes("\x18")), "soft reset closes the file");
  assert.ok(written.includes("M5"), "laser off");
});

// --- preview: [ESP221] reads the file back over serial -------------------

const NC = [
  "; header comment",
  "G21",
  "G90",
  "M5",
  "G0 X2.000 Y3.000",
  "M4 S0",
  "G1 X10.000 Y3.000 F950 S550",
  "G1 X10.000 Y8.000",
  "G0 X2.000 Y8.000",
  "G1 X2.000 Y3.000",
  "M5",
  "ok",
];

test("parseToolpath: collects burn moves into polylines", () => {
  const path = s.parseToolpath(NC);
  assert.equal(path.moves, 5);
  assert.deepEqual(path.bounds, { minX: 2, maxX: 10, minY: 3, maxY: 8 });
  // G0 lifts the pen, so the two G1 runs are separate polylines
  assert.equal(path.segments.length, 2);
  assert.deepEqual(path.segments[0], [[2, 3], [10, 3], [10, 8]]);
  assert.deepEqual(path.segments[1], [[2, 8], [2, 3]]);
});

test("parseToolpath: a file with no moves returns null", () => {
  assert.equal(s.parseToolpath(["G21", "G90", "M5", "ok"]), null);
  assert.equal(s.parseToolpath([]), null);
});

test("parseToolpath: ignores comments and unknown lines", () => {
  const path = s.parseToolpath(["; G1 X99 Y99", "M3 S100", "G1 X5 Y5", "ok"]);
  assert.deepEqual(path.bounds, { minX: 0, maxX: 5, minY: 0, maxY: 5 });
});

test("parseToolpath: keeps a modal axis from the previous line", () => {
  // only Y given: X should carry over from the previous move
  const path = s.parseToolpath(["G1 X5 Y1", "G1 Y9", "ok"]);
  assert.deepEqual(path.bounds, { minX: 0, maxX: 5, minY: 0, maxY: 9 });
});

test("importSdFile: refuses files too big to read over serial", async () => {
  resetState();
  fakePort("Idle");
  appState.layers = [];
  await s.importSdFile("/big.nc", 2 * 1024 * 1024);
  assert.equal(appState.layers.length, 0);
});

test("importSdFile: refuses while a job is running", async () => {
  resetState();
  fakePort("Idle");
  appState.layers = [];
  appState.job.active = true;
  await s.importSdFile("/x.nc", 100);
  assert.equal(appState.layers.length, 0);
});

test("importSdFile: reads the file and adds it as a gcode layer", async () => {
  resetState();
  appState.layers = [];
  const written = [];
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      written.push(line);
      const reply = line.startsWith("[ESP221]") ? NC : line === "?" ? ["<Idle|WPos:0,0,0|FS:0,0>"] : ["ok"];
      setTimeout(() => reply.forEach((r) => grbl._handleLine(r)), 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  await s.importSdFile("/job.nc", 400);

  assert.ok(written.includes("[ESP221]/job.nc"), written.join("|"));
  assert.equal(appState.layers.length, 1);
  const layer = appState.layers[0];
  assert.equal(layer.kind, "gcode");
  assert.equal(layer.title, "job.nc");
  assert.equal(layer.source.moves, 5);
  // 1:1, at the file's own coordinates: NC runs X[2..10] Y[3..8]
  assert.equal(layer.offset_x, 2);
  assert.equal(layer.offset_y, 3);
  assert.equal(layer.width_mm, 8);
  assert.equal(layer.height_mm, 5);
});

test("importSdFile: leaves the design empty when there are no moves", async () => {
  resetState();
  appState.layers = [];
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      const reply = line.startsWith("[ESP221]") ? ["G21", "G90", "M5", "ok"] : line === "?" ? ["<Idle|WPos:0,0,0|FS:0,0>"] : ["ok"];
      setTimeout(() => reply.forEach((r) => grbl._handleLine(r)), 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  await s.importSdFile("/empty.nc", 100);
  assert.equal(appState.layers.length, 0);
});

test("fmtHms: always hh:mm:ss", () => {
  assert.equal(s.fmtHms(0), "00:00:00");
  assert.equal(s.fmtHms(5), "00:00:05");
  assert.equal(s.fmtHms(65), "00:01:05");
  assert.equal(s.fmtHms(3661), "01:01:01");
  assert.equal(s.fmtHms(36000), "10:00:00");
});

test("importSdFile: an oversized file is scaled to fit, not moved", async () => {
  resetState();
  appState.layers = [];
  // a 100 x 40 mm path on a 55 mm bed
  const big = ["G0 X0 Y0", "G1 X100 Y0", "G1 X100 Y40", "G1 X0 Y40", "ok"];
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      const reply = line.startsWith("[ESP221]") ? big : line === "?" ? ["<Idle|WPos:0,0,0|FS:0,0>"] : ["ok"];
      setTimeout(() => reply.forEach((r) => grbl._handleLine(r)), 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  await s.importSdFile("/big.nc", 100);
  const layer = appState.layers[0];
  assert.ok(layer.width_mm <= s.MAX_LAYER_MM + 0.01, `width ${layer.width_mm}`);
  // aspect kept: 100:40 stays 2.5:1
  assert.ok(Math.abs(layer.width_mm / layer.height_mm - 2.5) < 0.02, "aspect preserved");
});

test("importSdFile: a file placed off the bed is moved on, and says so", async () => {
  resetState();
  appState.layers = [];
  // starts at X=-5, which is outside the usable area
  const off = ["G0 X-5 Y10", "G1 X10 Y10", "G1 X10 Y20", "ok"];
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      const reply = line.startsWith("[ESP221]") ? off : line === "?" ? ["<Idle|WPos:0,0,0|FS:0,0>"] : ["ok"];
      setTimeout(() => reply.forEach((r) => grbl._handleLine(r)), 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  await s.importSdFile("/off.nc", 100);
  const layer = appState.layers[0];
  assert.ok(layer.offset_x >= 1, `offset_x ${layer.offset_x}`);
  assert.ok(appState.logs.some((l) => /outside the usable bed/.test(l.msg)), "should warn");
});

test("importSdFile: warns when the read stopped short of the file size", async () => {
  resetState();
  appState.layers = [];
  // the card says 696 bytes but the firmware only returns part of it
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      const reply = line.startsWith("[ESP221]")
        ? ["G21", "G90", "G0 X8 Y20", "G1 X28 Y20", "ok"]
        : line === "?" ? ["<Idle|WPos:0,0,0|FS:0,0>"] : ["ok"];
      setTimeout(() => reply.forEach((r) => grbl._handleLine(r)), 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  await s.importSdFile("/short.nc", 696);
  assert.ok(appState.logs.some((l) => /read stopped early/.test(l.msg)), "should report the truncation");
});

test("importSdFile: a complete read raises no truncation warning", async () => {
  resetState();
  appState.layers = [];
  grbl.connected = true;
  grbl.state = "Idle";
  grbl.writer = {
    write(chunk) {
      const line = new TextDecoder().decode(chunk).trim();
      const reply = line.startsWith("[ESP221]")
        ? ["G21", "G90", "G0 X8 Y20", "G1 X28 Y20", "ok"]
        : line === "?" ? ["<Idle|WPos:0,0,0|FS:0,0>"] : ["ok"];
      setTimeout(() => reply.forEach((r) => grbl._handleLine(r)), 0);
      return Promise.resolve();
    },
  };
  global.confirm = () => true;
  // those 4 lines are 33 bytes including CRLF, which is what the card reports
  await s.importSdFile("/ok.nc", 33);
  assert.ok(!appState.logs.some((l) => /read stopped early/.test(l.msg)));
});
