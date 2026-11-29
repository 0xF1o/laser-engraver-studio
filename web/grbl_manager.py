"""
Thread-safe GRBL 1.1h USB controller, smooth character-counting streamer,
and dual-layer keepalive manager (USB heartbeat + Linux sleep inhibitor)
tailored for the Hanboost T1 Pro (1.6 W, THMG L1 MINI V1.3).
"""

from collections import deque
import glob
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time
import serial

DEFAULT_PORT = "/dev/ttyUSB0"
DEFAULT_BAUD = 115200
GRBL_RX_BUFFER = 256  # Safe half of [OPT:VPH,63,512]

STATUS_RE = re.compile(
    r"<([^|>]+)\|(?:WPos|MPos):([0-9.+-]+),([0-9.+-]+),([0-9.+-]+)"
    r"(?:\|FS:([0-9.+-]+),([0-9.+-]+))?"
)


def list_serial_ports():
    ports = sorted(set(glob.glob("/dev/ttyUSB*") + glob.glob("/dev/ttyACM*")))
    return ports


def parse_status_line(line: str):
    m = STATUS_RE.search(line)
    if not m:
        return None
    return {
        "state": m.group(1),
        "x": float(m.group(2)),
        "y": float(m.group(3)),
        "z": float(m.group(4)),
        "feed": float(m.group(5)) if m.group(5) is not None else 0.0,
        "spindle_s": float(m.group(6)) if m.group(6) is not None else 0.0,
    }


def gcode_bounds(gcode_text: str):
    min_x = min_y = float("inf")
    max_x = max_y = float("-inf")
    max_s = 0.0
    cmd_count = 0
    for raw in gcode_text.splitlines():
        line = raw.split(";", 1)[0].strip()
        if not line:
            continue
        cmd_count += 1
        mx = re.search(r"X([0-9.+-]+)", line)
        my = re.search(r"Y([0-9.+-]+)", line)
        ms = re.search(r"S([0-9.+-]+)", line)
        if mx:
            v = float(mx.group(1))
            min_x, max_x = min(min_x, v), max(max_x, v)
        if my:
            v = float(my.group(1))
            min_y, max_y = min(min_y, v), max(max_y, v)
        if ms:
            max_s = max(max_s, float(ms.group(1)))
    if min_x == float("inf"):
        min_x = max_x = min_y = max_y = 0.0
    return {
        "min_x": round(min_x, 3),
        "max_x": round(max_x, 3),
        "min_y": round(min_y, 3),
        "max_y": round(max_y, 3),
        "max_s": round(max_s, 1),
        "commands": cmd_count,
    }


class GrblController:
    def __init__(self, port=DEFAULT_PORT, baud=DEFAULT_BAUD):
        self.port = port
        self.baud = baud
        self.ser = None
        self._io_lock = threading.RLock()
        self._state_lock = threading.RLock()

        # Live machine state
        self.connected = False
        self.state = "Disconnected"
        self.pos = {"x": 0.0, "y": 0.0, "z": 0.0}
        self.feed = 0.0
        self.spindle_s = 0.0
        self.settings = {}
        self.build_info = []
        self.last_status_ts = 0.0
        self.last_error = ""

        # Console ring buffer
        self.logs = deque(maxlen=150)

        # Streaming job state
        self._job_thread = None
        self._stop_event = threading.Event()
        self.job = {
            "active": False,
            "name": "",
            "phase": "idle",  # idle, homing, running, paused, finished, aborted, error
            "acked": 0,
            "total": 0,
            "percent": 0.0,
            "elapsed_s": 0.0,
            "eta_s": 0.0,
            "last_y": 0.0,
            "message": "",
        }

        # Keepalive state (enabled by default so long prints stay alive!)
        self.keepalive_enabled = True
        self.keepalive_interval_s = 5.0
        self.keepalive_pings = 0
        self.keepalive_last_ts = 0.0
        self.sleep_inhibit_active = False
        self._inhibit_proc = None
        self._shutdown = False

        self._poll_thread = threading.Thread(target=self._background_loop, daemon=True)
        self._poll_thread.start()
        self._sync_sleep_inhibitor()

    def log(self, msg: str, level: str = "info"):
        ts = time.strftime("%H:%M:%S")
        with self._state_lock:
            self.logs.append({"ts": ts, "level": level, "msg": msg})

    def _sync_sleep_inhibitor(self):
        """Hold a lightweight Linux systemd-inhibit lock while keepalive is active."""
        if self.keepalive_enabled:
            if self._inhibit_proc is None or self._inhibit_proc.poll() is not None:
                inhibit_bin = shutil.which("systemd-inhibit")
                if inhibit_bin:
                    try:
                        self._inhibit_proc = subprocess.Popen(
                            [
                                inhibit_bin,
                                "--what=idle:sleep",
                                "--who=HanboostT1Pro",
                                "--why=Laser engraver keepalive active",
                                "sleep",
                                "86400",
                            ],
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                        )
                        time.sleep(0.05)
                        if self._inhibit_proc.poll() is None:
                            self.sleep_inhibit_active = True
                        else:
                            self._inhibit_proc = None
                            self.sleep_inhibit_active = False
                    except Exception:
                        self._inhibit_proc = None
                        self.sleep_inhibit_active = False
        else:
            if self._inhibit_proc is not None:
                try:
                    self._inhibit_proc.terminate()
                    self._inhibit_proc.wait(timeout=1.0)
                except Exception:
                    pass
                self._inhibit_proc = None
            self.sleep_inhibit_active = False

    def set_keepalive(self, enabled: bool, interval_s: float = None):
        with self._state_lock:
            self.keepalive_enabled = bool(enabled)
            if interval_s is not None:
                self.keepalive_interval_s = max(2.0, min(60.0, float(interval_s)))
        self._sync_sleep_inhibitor()
        self.log(
            f"Keepalive {'ENABLED' if self.keepalive_enabled else 'DISABLED'} "
            f"(interval={self.keepalive_interval_s:.0f}s, host_inhibit={self.sleep_inhibit_active})"
        )

    def connect(self, port: str = None, baud: int = None):
        with self._io_lock:
            if port:
                self.port = port
            if baud:
                self.baud = int(baud)
            self._close_locked()
            try:
                ser = serial.Serial(self.port, self.baud, timeout=0.4, write_timeout=2.0)
                time.sleep(0.35)
                ser.reset_input_buffer()
                self.ser = ser
                self.connected = True
                self.last_error = ""
                self.log(f"Connected to {self.port} @ {self.baud} baud", "ok")
                # Query status and clear Door:0 if lid is closed
                st = self._query_status_locked()
                if st and "Door:0" in st:
                    self.ser.write(b"~")
                    self.ser.flush()
                    time.sleep(0.35)
                    self.ser.reset_input_buffer()
                    self._query_status_locked()
                self._refresh_info_locked()
                return True, f"Connected to {self.port}"
            except Exception as exc:
                self.connected = False
                self.state = "Disconnected"
                self.last_error = str(exc)
                self.log(f"Connect failed ({self.port}): {exc}", "error")
                return False, str(exc)

    def disconnect(self):
        if self.job["active"]:
            self.emergency_stop()
        with self._io_lock:
            self._close_locked()
            self.log("Disconnected from serial port")

    def _close_locked(self):
        if self.ser is not None:
            try:
                self.ser.close()
            except Exception:
                pass
            self.ser = None
        self.connected = False
        self.state = "Disconnected"

    def _query_status_locked(self):
        if not self.ser or not self.ser.is_open:
            self.connected = False
            self.state = "Disconnected"
            return None
        try:
            self.ser.write(b"?")
            self.ser.flush()
            time.sleep(0.15)
            raw = self.ser.read_all().decode("latin1", errors="replace")
            for ln in raw.splitlines():
                parsed = parse_status_line(ln)
                if parsed:
                    with self._state_lock:
                        self.state = parsed["state"]
                        self.pos = {"x": parsed["x"], "y": parsed["y"], "z": parsed["z"]}
                        self.feed = parsed["feed"]
                        self.spindle_s = parsed["spindle_s"]
                        self.last_status_ts = time.time()
                    return parsed["state"]
            return None
        except Exception as exc:
            self.last_error = str(exc)
            self._close_locked()
            self.log(f"Serial link lost: {exc}", "error")
            return None

    def _send_cmd_locked(self, cmd: str, wait: float = 1.0):
        if not self.ser or not self.ser.is_open:
            raise RuntimeError("Engraver is not connected")
        self.ser.reset_input_buffer()
        # LF-only (\n) — THMG ESP32 GRBL emits double 'ok' on \r\n!
        self.ser.write((cmd.strip() + "\n").encode("ascii"))
        self.ser.flush()
        end = time.time() + wait
        lines = []
        while time.time() < end:
            line = self.ser.readline().decode("latin1", errors="replace").strip()
            if not line:
                continue
            if line.startswith("<"):
                parsed = parse_status_line(line)
                if parsed:
                    with self._state_lock:
                        self.state = parsed["state"]
                        self.pos = {"x": parsed["x"], "y": parsed["y"], "z": parsed["z"]}
                        self.last_status_ts = time.time()
                continue
            lines.append(line)
            if line == "ok" or line.startswith("error:"):
                break
        return lines

    def _refresh_info_locked(self):
        try:
            info = self._send_cmd_locked("$I", wait=0.8)
            if info:
                self.build_info = [ln for ln in info if ln != "ok"]
            s_lines = self._send_cmd_locked("$$", wait=1.5)
            parsed = {}
            for ln in s_lines:
                m = re.match(r"^\$(\d+)=([0-9.+-]+)", ln)
                if m:
                    parsed[int(m.group(1))] = float(m.group(2))
            if parsed:
                self.settings = parsed
        except Exception:
            pass

    def _background_loop(self):
        """Auto-detect USB attach/detach and run periodic keepalive heartbeats."""
        while not self._shutdown:
            time.sleep(0.5)
            now = time.time()
            if self.job["active"]:
                # Streaming thread handles real-time '?' polling; just update keepalive timer
                continue

            if not self.connected:
                # Auto-connect if default/configured port appears
                if os.path.exists(self.port):
                    self.connect(self.port, self.baud)
                continue

            # Connected and idle: poll at keepalive interval (or 3s when active UI polling)
            poll_every = self.keepalive_interval_s if self.keepalive_enabled else 10.0
            if now - self.keepalive_last_ts >= poll_every:
                with self._io_lock:
                    if self.connected and not self.job["active"]:
                        st = self._query_status_locked()
                        if st is not None:
                            self.keepalive_last_ts = now
                            if self.keepalive_enabled:
                                self.keepalive_pings += 1

    def send_command(self, cmd: str, wait: float = 2.0):
        if self.job["active"]:
            return False, ["Cannot send manual command while a job is running"]
        with self._io_lock:
            if not self.connected:
                return False, ["Not connected"]
            # Clear Door:0 before command
            st = self._query_status_locked()
            if st and "Door:0" in st:
                self.ser.write(b"~")
                self.ser.flush()
                time.sleep(0.35)
                self.ser.reset_input_buffer()
            self.log(f">> {cmd}")
            lines = self._send_cmd_locked(cmd, wait=wait)
            for ln in lines:
                self.log(f"<< {ln}", "error" if ln.startswith("error:") else "info")
            self._query_status_locked()
            return True, lines

    def home(self):
        return self.send_command("$H", wait=25.0)

    def unlock(self):
        return self.send_command("$X", wait=2.0)

    def zero_origin(self):
        return self.send_command("G92 X0 Y0", wait=2.0)

    def jog(self, dx: float, dy: float, feed: int = 800):
        feed = max(50, min(1000, int(feed)))
        # Keep strictly within 0..55 mm bounds and laser OFF
        target_x = max(0.0, min(55.0, self.pos["x"] + float(dx)))
        target_y = max(0.0, min(55.0, self.pos["y"] + float(dy)))
        ok1, r1 = self.send_command("M5", wait=1.0)
        if not ok1:
            return False, r1
        return self.send_command(f"G90 G0 X{target_x:.3f} Y{target_y:.3f} F{feed}", wait=5.0)

    def pause(self):
        with self._io_lock:
            if self.ser and self.ser.is_open:
                self.ser.write(b"!")
                self.ser.flush()
                self.job["phase"] = "paused"
                self.log("Feed hold (!) sent — job paused", "warn")
                return True
        return False

    def resume(self):
        with self._io_lock:
            if self.ser and self.ser.is_open:
                self.ser.write(b"~")
                self.ser.flush()
                if self.job["active"]:
                    self.job["phase"] = "running"
                self.log("Cycle start (~) sent — resumed", "ok")
                return True
        return False

    def emergency_stop(self):
        self._stop_event.set()
        self.log("EMERGENCY STOP triggered (! + Reset + M5)", "error")
        with self._io_lock:
            if self.ser and self.ser.is_open:
                try:
                    self.ser.write(b"!")
                    self.ser.flush()
                    time.sleep(0.05)
                    self.ser.write(b"\x18")
                    self.ser.flush()
                    time.sleep(0.35)
                    self.ser.write(b"M5\n")
                    self.ser.flush()
                    time.sleep(0.15)
                    self._query_status_locked()
                except Exception as exc:
                    self.log(f"E-stop serial note: {exc}", "warn")
        with self._state_lock:
            self.job["active"] = False
            self.job["phase"] = "aborted"
            self.job["message"] = "Stopped by user (laser OFF)"
        return True

    def start_gcode_job(self, name: str, gcode_text: str, home_first: bool = True, start_y: float = None):
        if self.job["active"]:
            return False, "A job is already running"
        if not self.connected:
            return False, "Engraver is not connected on USB"

        bounds = gcode_bounds(gcode_text)
        max_x_lim = self.settings.get(130, 55.0)
        max_y_lim = self.settings.get(131, 55.0)
        if bounds["max_x"] > max_x_lim + 0.5 or bounds["max_y"] > max_y_lim + 0.5:
            return (
                False,
                f"Design bounds ({bounds['max_x']:.1f} x {bounds['max_y']:.1f} mm) "
                f"exceed bed limits ({max_x_lim:.1f} x {max_y_lim:.1f} mm)",
            )

        # Build executable command list (optionally resuming from start_y)
        commands = []
        setup_prefix = []
        skipping = start_y is not None and start_y > 0.0
        for raw in gcode_text.splitlines():
            line = raw.split(";", 1)[0].strip()
            if not line:
                continue
            if skipping:
                # Always keep modal setup lines before first Y move
                if any(line.startswith(p) for p in ("G21", "G90", "M5", "M4", "M3", "G0 F")):
                    setup_prefix.append(line)
                    continue
                my = re.search(r"Y([0-9.+-]+)", line)
                if my and float(my.group(1)) >= float(start_y):
                    skipping = False
                    commands.extend(setup_prefix)
                    commands.append(line)
                continue
            commands.append(line)

        if not commands:
            return False, "No G-code commands to execute"

        self._stop_event.clear()
        with self._state_lock:
            self.job = {
                "active": True,
                "name": name,
                "phase": "homing" if home_first else "running",
                "acked": 0,
                "total": len(commands),
                "percent": 0.0,
                "elapsed_s": 0.0,
                "eta_s": 0.0,
                "last_y": 0.0,
                "message": "Starting job...",
            }

        self._job_thread = threading.Thread(
            target=self._stream_worker,
            args=(name, commands, home_first),
            daemon=True,
        )
        self._job_thread.start()
        return True, f"Started '{name}' ({len(commands)} commands)"

    def _stream_worker(self, name: str, commands: list[str], home_first: bool):
        try:
            with self._io_lock:
                if not self.ser or not self.ser.is_open:
                    raise RuntimeError("Serial connection closed")

                st = self._query_status_locked()
                if st and "Door:0" in st:
                    self.ser.write(b"~")
                    self.ser.flush()
                    time.sleep(0.35)
                    self.ser.reset_input_buffer()
                    st = self._query_status_locked()

                if st and "Door" in st:
                    raise RuntimeError(f"Safety lid is open ({st}). Close the lid before starting.")
                if st and "Alarm" in st:
                    raise RuntimeError(f"Machine is in {st}. Home ($H) or unlock ($X) first.")

                if home_first:
                    self.log("Homing ($H) before job...")
                    res = self._send_cmd_locked("$H", wait=25.0)
                    if any(ln.startswith("error:") or "ALARM" in ln for ln in res):
                        raise RuntimeError(f"Homing failed: {res}")
                    self._query_status_locked()

                with self._state_lock:
                    self.job["phase"] = "running"
                    self.job["message"] = f"Engraving {name}..."

                self.log(f"Streaming '{name}' ({len(commands)} commands)", "ok")
                self.ser.reset_input_buffer()

                in_flight = deque()
                bytes_in_flight = 0
                acked = 0
                total = len(commands)
                start_t = time.time()
                last_poll_t = start_t
                idx = 0

                while idx < total or in_flight:
                    if self._stop_event.is_set():
                        return

                    while idx < total:
                        payload = (commands[idx] + "\n").encode("ascii")
                        if bytes_in_flight + len(payload) > GRBL_RX_BUFFER:
                            break
                        self.ser.write(payload)
                        in_flight.append(len(payload))
                        bytes_in_flight += len(payload)
                        my = re.search(r"Y([0-9.+-]+)", commands[idx])
                        if my:
                            self.job["last_y"] = float(my.group(1))
                        idx += 1
                    self.ser.flush()

                    # Periodic real-time '?' status & keepalive ping during streaming
                    now = time.time()
                    if now - last_poll_t >= 1.5:
                        last_poll_t = now
                        self.ser.write(b"?")
                        self.ser.flush()
                        if self.keepalive_enabled:
                            self.keepalive_pings += 1
                            self.keepalive_last_ts = now

                    resp = self.ser.readline().decode("latin1", errors="replace").strip()
                    if not resp:
                        continue
                    if resp.startswith("<"):
                        parsed = parse_status_line(resp)
                        if parsed:
                            with self._state_lock:
                                self.state = parsed["state"]
                                self.pos = {"x": parsed["x"], "y": parsed["y"], "z": parsed["z"]}
                                self.feed = parsed["feed"]
                                self.spindle_s = parsed["spindle_s"]
                                self.last_status_ts = time.time()
                        continue
                    if resp == "ok":
                        if in_flight:
                            bytes_in_flight -= in_flight.popleft()
                        acked += 1
                        elapsed = time.time() - start_t
                        eta = (elapsed / acked) * (total - acked) if acked > 0 else 0.0
                        with self._state_lock:
                            self.job["acked"] = acked
                            self.job["percent"] = round(100.0 * acked / total, 1)
                            self.job["elapsed_s"] = round(elapsed, 1)
                            self.job["eta_s"] = round(eta, 1)
                    elif resp.startswith("error:") or "ALARM" in resp or "Door" in resp:
                        raise RuntimeError(f"GRBL interrupted job: {resp}")

                # Wait for planner buffer to finish
                for _ in range(120):
                    if self._stop_event.is_set():
                        return
                    st = self._query_status_locked()
                    if st and "Idle" in st:
                        break
                    if st and ("Door" in st or "Alarm" in st):
                        break
                    time.sleep(0.25)

                self._send_cmd_locked("M5", wait=1.0)
                self._query_status_locked()

            with self._state_lock:
                self.job["active"] = False
                self.job["phase"] = "finished"
                self.job["percent"] = 100.0
                self.job["eta_s"] = 0.0
                self.job["message"] = f"Completed '{name}' — laser OFF"
            self.log(f"Finished '{name}' cleanly — laser OFF", "ok")

        except Exception as exc:
            self.log(f"Job error: {exc}", "error")
            with self._io_lock:
                if self.ser and self.ser.is_open:
                    try:
                        self.ser.write(b"!\x18M5\n")
                        self.ser.flush()
                    except Exception:
                        pass
            with self._state_lock:
                self.job["active"] = False
                self.job["phase"] = "error"
                self.job["message"] = str(exc)

    def get_snapshot(self):
        with self._state_lock:
            return {
                "connected": self.connected,
                "port": self.port,
                "baud": self.baud,
                "available_ports": list_serial_ports(),
                "state": self.state,
                "pos": dict(self.pos),
                "feed": self.feed,
                "spindle_s": self.spindle_s,
                "settings": dict(self.settings),
                "build_info": list(self.build_info),
                "last_error": self.last_error,
                "keepalive": {
                    "enabled": self.keepalive_enabled,
                    "interval_s": self.keepalive_interval_s,
                    "pings": self.keepalive_pings,
                    "last_ts": self.keepalive_last_ts,
                    "sleep_inhibit_active": self.sleep_inhibit_active,
                },
                "job": dict(self.job),
                "logs": list(self.logs)[-60:],
            }
