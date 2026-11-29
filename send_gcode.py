#!/usr/bin/env python3
"""
Safe GRBL USB sender for the Hanboost laser engraver (/dev/ttyUSB0).
Supports status/settings inspection, low-power framing preview, test swatch,
and smooth character-counting G-code streaming with Ctrl-C emergency stop.
"""

import argparse
from collections import deque
from pathlib import Path
import re
import signal
import sys
import time
import serial

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_PORT = "/dev/ttyUSB0"
DEFAULT_BAUD = 115200
GRBL_RX_BUFFER = 256  # Reported [OPT:VPH,63,512] -> 512-byte RX buffer; 256 is smooth & safe


def open_serial(port=DEFAULT_PORT, baud=DEFAULT_BAUD):
    ser = serial.Serial(port, baud, timeout=0.5, write_timeout=2.0)
    time.sleep(0.4)
    ser.reset_input_buffer()
    return ser


def query_status(ser):
    ser.write(b"?")
    ser.flush()
    time.sleep(0.2)
    raw = ser.read_all().decode("latin1", errors="replace").strip()
    return raw


def clear_door_zero(ser):
    """If GRBL is in Door:0 (door closed, awaiting resume), send ~ to resume to Idle."""
    status = query_status(ser)
    if "Door:0" in status:
        ser.write(b"~")
        ser.flush()
        time.sleep(0.4)
        ser.reset_input_buffer()
        status = query_status(ser)
    return status


def send_and_read(ser, cmd, wait=0.8):
    ser.reset_input_buffer()
    # IMPORTANT: Send LF only (\n), NOT \r\n — THMG ESP32 GRBL emits two 'ok's for \r\n!
    ser.write((cmd.strip() + "\n").encode("ascii"))
    ser.flush()
    end = time.time() + wait
    lines = []
    while time.time() < end:
        line = ser.readline().decode("latin1", errors="replace").strip()
        if line:
            lines.append(line)
            if line == "ok" or line.startswith("error:"):
                break
    return lines


def parse_grbl_settings(lines):
    settings = {}
    for ln in lines:
        m = re.match(r"^\$(\d+)=([0-9.+-]+)", ln)
        if m:
            settings[int(m.group(1))] = float(m.group(2))
    return settings


def gcode_bounds(path: Path):
    min_x = min_y = float("inf")
    max_x = max_y = float("-inf")
    max_s = 0.0
    for raw in path.read_text().splitlines():
        line = raw.split(";", 1)[0].strip()
        if not line:
            continue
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
    return min_x, max_x, min_y, max_y, max_s


def emergency_stop(ser):
    try:
        ser.write(b"!")  # Immediate feed hold
        ser.flush()
        time.sleep(0.05)
        ser.write(b"\x18")  # Soft reset (turns laser off immediately)
        ser.flush()
        time.sleep(0.1)
        ser.write(b"M5\n")
        ser.flush()
    except Exception:
        pass


def stream_gcode(ser, gcode_path: Path, yes=False):
    min_x, max_x, min_y, max_y, max_s = gcode_bounds(gcode_path)
    print(f"File: {gcode_path.name}", flush=True)
    print(f"Bounds: X [{min_x:.2f} .. {max_x:.2f}] mm, Y [{min_y:.2f} .. {max_y:.2f}] mm, Max S={max_s:.0f}", flush=True)

    # Check machine state first (auto-resume Door:0 if lid is closed)
    status = clear_door_zero(ser)
    print(f"Machine status: {status or '(no response)'}", flush=True)
    if "Door" in status:
        print("ERROR: Safety door interlock is open. Close the lid before running.", flush=True)
        return 1
    if "Alarm" in status:
        print("ERROR: Machine is in Alarm state. Home ($H) or unlock ($X) first.", flush=True)
        return 1

    # Read settings to check travel limits & laser mode
    s_lines = send_and_read(ser, "$$", wait=1.5)
    settings = parse_grbl_settings(s_lines)
    if settings:
        if 130 in settings and max_x > settings[130] + 0.5:
            print(f"ERROR: Design max X ({max_x:.1f} mm) exceeds machine $130 ({settings[130]:.1f} mm)!", flush=True)
            return 1
        if 131 in settings and max_y > settings[131] + 0.5:
            print(f"ERROR: Design max Y ({max_y:.1f} mm) exceeds machine $131 ({settings[131]:.1f} mm)!", flush=True)
            return 1
        if 32 in settings and int(settings[32]) != 1:
            print(f"WARNING: GRBL $32 (Laser Mode) is {int(settings[32])}, not 1! Recommended: $32=1", flush=True)
        if 30 in settings and max_s > settings[30]:
            print(f"WARNING: G-code S{max_s:.0f} exceeds machine $30={settings[30]:.0f}.", flush=True)

    if not yes:
        ans = input("Type 'FIRE' to start streaming to the laser engraver (Ctrl+C to abort anytime): ").strip()
        if ans != "FIRE":
            print("Cancelled.")
            return 0

    # Prepare clean executable lines
    commands = []
    for raw in gcode_path.read_text().splitlines():
        line = raw.split(";", 1)[0].strip()
        if line:
            commands.append(line)

    stop_flag = False

    def handle_sigint(signum, frame):
        nonlocal stop_flag
        stop_flag = True
        print("\n[!] Signal received — triggering emergency laser OFF!", flush=True)
        emergency_stop(ser)

    old_int = signal.signal(signal.SIGINT, handle_sigint)
    old_term = signal.signal(signal.SIGTERM, handle_sigint)

    try:
        ser.reset_input_buffer()
        in_flight = deque()
        bytes_in_flight = 0
        acked = 0
        total = len(commands)
        start_t = time.time()
        last_log_t = start_t

        idx = 0
        while idx < total or in_flight:
            if stop_flag:
                return 130

            # Fill GRBL RX buffer safely using character-counting protocol
            while idx < total:
                payload = (commands[idx] + "\n").encode("ascii")
                if bytes_in_flight + len(payload) > GRBL_RX_BUFFER:
                    break
                ser.write(payload)
                in_flight.append(len(payload))
                bytes_in_flight += len(payload)
                idx += 1
            ser.flush()

            # Read responses
            resp = ser.readline().decode("latin1", errors="replace").strip()
            if not resp:
                continue
            if resp == "ok":
                if in_flight:
                    bytes_in_flight -= in_flight.popleft()
                acked += 1
                now = time.time()
                if acked == total or (now - last_log_t >= 15.0):
                    last_log_t = now
                    elapsed = now - start_t
                    pct = 100.0 * acked / total
                    eta = (elapsed / acked) * (total - acked) if acked > 0 else 0.0
                    print(f"Progress: {acked}/{total} ({pct:5.1f}%) | Elapsed: {elapsed:5.0f}s | ETA: {eta:5.0f}s", flush=True)
            elif resp.startswith("error:"):
                print(f"\nGRBL reported {resp} — stopping laser for safety!", flush=True)
                emergency_stop(ser)
                return 1
            elif "ALARM" in resp or "Door" in resp:
                print(f"\nGRBL safety interrupt: {resp}", flush=True)
                emergency_stop(ser)
                return 1

        print("Stream complete! Waiting for motion buffer to finish...", flush=True)
        for _ in range(120):
            st = query_status(ser)
            if "Idle" in st:
                break
            if "Door" in st or "Alarm" in st:
                print(f"Ended in state: {st}", flush=True)
                break
            time.sleep(0.25)
        send_and_read(ser, "M5", wait=0.5)
        print("Done — laser OFF.", flush=True)
        return 0
    finally:
        signal.signal(signal.SIGINT, old_int)
        signal.signal(signal.SIGTERM, old_term)


def main():
    parser = argparse.ArgumentParser(description="Safe USB GRBL sender for Hanboost laser engraver.")
    parser.add_argument("--port", default=DEFAULT_PORT, help=f"Serial port (default: {DEFAULT_PORT})")
    parser.add_argument("--baud", type=int, default=DEFAULT_BAUD, help=f"Baud rate (default: {DEFAULT_BAUD})")
    parser.add_argument("--status", action="store_true", help="Print GRBL status, build info, and $$ settings")
    parser.add_argument("--home", action="store_true", help="Run homing cycle ($H)")
    parser.add_argument("--home-first", action="store_true", help="Run homing cycle ($H) before streaming")
    parser.add_argument("--zero", action="store_true", help="Set current position as work origin (G92 X0 Y0)")
    parser.add_argument("--frame", action="store_true", help="Run low-power alignment frame preview")
    parser.add_argument("--test-swatch", action="store_true", help="Run small 4-bar power test swatch")
    parser.add_argument("--engrave", action="store_true", help="Run full badge engraving (engrave.gcode)")
    parser.add_argument("--file", type=Path, help="Stream a custom G-code file")
    parser.add_argument("--yes", action="store_true", help="Skip interactive FIRE confirmation")
    args = parser.parse_args()

    ser = open_serial(args.port, args.baud)
    try:
        if args.status:
            st = clear_door_zero(ser)
            print("Status (?):", st)
            info = send_and_read(ser, "$I", wait=0.8)
            if info:
                print("Build ($I):")
                for ln in info:
                    print(" ", ln)
            settings_lines = send_and_read(ser, "$$", wait=1.5)
            if settings_lines:
                print("Settings ($$):")
                for ln in settings_lines:
                    print(" ", ln)
            else:
                print("Note: $I / $$ returned nothing (door interlock may still be open).")
            return

        if args.home or args.home_first:
            st = clear_door_zero(ser)
            if "Door" in st:
                print(f"ERROR: Safety door open ({st}).")
                sys.exit(1)
            print("Homing ($H)...", flush=True)
            for ln in send_and_read(ser, "$H", wait=20.0):
                print(" ", ln, flush=True)
            if args.home and not (args.frame or args.test_swatch or args.engrave or args.file):
                return

        if args.zero:
            print("Setting current position as origin (G92 X0 Y0)...")
            for ln in send_and_read(ser, "G92 X0 Y0", wait=1.0):
                print(" ", ln)
            return

        target = None
        if args.frame:
            target = BASE_DIR / "frame_preview.gcode"
        elif args.test_swatch:
            target = BASE_DIR / "test_swatch.gcode"
        elif args.engrave:
            target = BASE_DIR / "engrave.gcode"
        elif args.file:
            target = args.file

        if target is None:
            parser.print_help()
            return
        if not target.exists():
            print(f"ERROR: {target} not found. Run generate_design.py first.")
            sys.exit(1)

        rc = stream_gcode(ser, target, yes=args.yes)
        sys.exit(rc)
    finally:
        ser.close()


if __name__ == "__main__":
    main()
