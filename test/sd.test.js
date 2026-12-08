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
  appState.sd = { files: [], job: null };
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
