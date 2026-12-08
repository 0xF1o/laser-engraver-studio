const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness.js");

const s = load();
const { grbl, appState } = s;

const GCODE = [
  "G21", "G90", "M5", "M4 S0",
  "G0 X1 Y1 S0", "G1 X5 F950 S550",
  "G0 X1 Y1.2 S0", "G1 X5 F950 S550",
  "M5",
].join("\n") + "\n";

// Fake GRBL: acks every line asynchronously, answers ? with a status line.
// failAt makes the Nth G1 return error:9 instead of ok.
function fakePort({ state = "Idle", failAt = 0 } = {}) {
  const written = [];
  let g1 = 0;
  grbl.connected = true;
  grbl.state = state;
  grbl.settings = { 130: 55, 131: 55 };
  grbl.streamQueue = [];
  grbl.streamResolver = null;
  grbl.streamActive = false;
  grbl.stopRequested = false;
  grbl.writer = {
    write(chunk) {
      const text = new TextDecoder().decode(chunk);
      for (const line of text.split("\n")) {
        if (!line) continue;
        written.push(line);
        let reply = line === "?" ? `<${grbl.state}|WPos:1.000,2.000,0.000|FS:0,0>` : "ok";
        if (failAt && line.startsWith("G1") && ++g1 >= failAt) reply = "error:9";
        setTimeout(() => grbl._handleLine(reply), 0);
      }
      return Promise.resolve();
    },
  };
  return written;
}

test("streamGcode: acks every command and turns the laser off last", async () => {
  const written = fakePort();
  await grbl.streamGcode("Test", GCODE, { homeFirst: false });
  assert.equal(appState.job.acked, appState.job.total);
  assert.equal(appState.job.phase, "finished");
  assert.equal(written[written.length - 2], "M5");
  assert.equal(appState.logs.filter((l) => l.msg.startsWith("<< ok")).length, 0,
    "the final M5 ack must not leak into the console as unsolicited");
});

test("streamGcode: an open lid blocks the job before any motion", async () => {
  const written = fakePort({ state: "Door:1" });
  await assert.rejects(() => grbl.streamGcode("Test", GCODE, { homeFirst: false }), /Safety lid is open/);
  assert.equal(written.filter((l) => l.startsWith("G0 ") || l.startsWith("G1 ")).length, 0);
});

test("streamGcode: an alarm blocks the job", async () => {
  fakePort({ state: "Alarm" });
  await assert.rejects(() => grbl.streamGcode("Test", GCODE, { homeFirst: false }), /Machine is in Alarm/);
});

test("streamGcode: a mid-job GRBL error aborts and fires the stop sequence", async () => {
  const written = fakePort({ failAt: 1 });
  await grbl.streamGcode("Test", GCODE, { homeFirst: false });
  assert.equal(appState.job.phase, "error");
  assert.match(appState.job.message, /error:9/);
  assert.ok(written.some((l) => l.includes("M5")), "must still turn the laser off");
});

test("streamGcode: resume from Y skips the rows above the cut", async () => {
  const written = fakePort();
  await grbl.streamGcode("Test", GCODE, { homeFirst: false, startY: 1.2 });
  const body = written.filter((l) => l.startsWith("G0 X") || l.startsWith("G1 X"));
  assert.ok(body.some((l) => l.includes("Y1.2")), "keeps the resume row");
  assert.ok(!body.some((l) => l.includes("Y1.000")), "drops the rows above it");
  assert.ok(written.includes("G21") && written.includes("G90"), "keeps the setup prefix");
});
