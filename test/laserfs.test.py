#!/usr/bin/env python3
"""Tests for tools/laserfs.py - runs the CLI as a subprocess against a stub
HTTP server that mimics the controller's /upload endpoint."""

import http.server
import json
import os
import subprocess
import sys
import threading
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
TOOL = os.path.join(os.path.dirname(HERE), "tools", "laserfs.py")

FILES = {"/a.nc": 49082, "/b.nc": 41}
DIRS = {"/"}


def human(n):
    """Same shape the firmware sends: '47.93 KB', '41 B'."""
    for unit, size in (("GB", 1024 ** 3), ("MB", 1024 ** 2), ("KB", 1024)):
        if n >= size:
            return f"{n / size:.2f} {unit}"
    return f"{n} B"


class Stub(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, payload, status=200):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _listing(self, path="/", status="Ok"):
        prefix = path.rstrip("/")
        entries = []
        for name, size in sorted(FILES.items()):
            if os.path.dirname(name) == (prefix or "/"):
                entries.append({"name": os.path.basename(name), "size": human(size)})
        for d in sorted(DIRS):
            if d != "/" and os.path.dirname(d) == (prefix or "/"):
                entries.append({"name": os.path.basename(d), "size": "-1"})
        self._json({"files": entries, "path": path, "total": "3.69 GB",
                    "used": "480.00 KB", "status": status})

    def do_GET(self):
        from urllib.parse import urlparse, parse_qs
        q = parse_qs(urlparse(self.path).query)
        action = (q.get("action") or [None])[0]
        name = (q.get("filename") or [""])[0]
        path = (q.get("path") or ["/"])[0]

        if action == "delete":
            target = path.rstrip("/") + "/" + name
            if target in FILES:
                del FILES[target]
                return self._listing(path, f"{name} deleted")
            return self._listing(path, f"{name} does not exist!")
        if action == "createdir":
            DIRS.add(path.rstrip("/") + "/" + name)
            return self._listing(path, f"{name} created")
        if action == "deletedir":
            target = path.rstrip("/") + "/" + name
            if target in DIRS:
                DIRS.discard(target)
                return self._listing(path, f"{name} deleted")
            return self._listing(path, f"{name} does not exist!")
        return self._listing(path)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length)
        # pull the multipart filename, which is what the firmware uses
        marker = b'filename="'
        start = body.index(marker) + len(marker)
        name = body[start:body.index(b'"', start)].decode()
        FILES[name if name.startswith("/") else "/" + name] = len(body)
        self._listing("/", "Ok")


class LaserfsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(("127.0.0.1", 0), Stub)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def run_tool(self, script, host=None):
        target = host or f"127.0.0.1:{self.port}"
        return subprocess.run(
            [sys.executable, TOOL, target],
            input=script, capture_output=True, text=True, timeout=60,
        )

    def setUp(self):
        FILES.clear()
        FILES.update({"/a.nc": 49082, "/b.nc": 41})
        DIRS.clear()
        DIRS.add("/")

    def test_ls_lists_files_with_sizes(self):
        out = self.run_tool("ls\n")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("a.nc", out.stdout)
        self.assertIn("47.93 KB", out.stdout)
        self.assertIn("480.00 KB used of 3.69 GB", out.stdout)

    def test_put_uploads_and_reports_success(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".nc", delete=False) as fh:
            fh.write("G21\nG90\nM5\n")
            src = fh.name
        try:
            out = self.run_tool(f"put {src} new.nc\nls\n")
        finally:
            os.unlink(src)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("uploaded new.nc", out.stdout)
        self.assertIn("new.nc", out.stdout)

    def test_put_into_subdirectory_sends_the_path_in_the_filename(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".nc", delete=False) as fh:
            fh.write("x")
            src = fh.name
        try:
            out = self.run_tool(f"mkdir work\ncd work\nput {src} inner.nc\n")
        finally:
            os.unlink(src)
        self.assertEqual(out.returncode, 0, out.stderr)
        # the firmware ignores ?path= on upload, so the name must carry it
        self.assertIn("/work/inner.nc", FILES)

    def test_rm_missing_file_fails_the_run(self):
        out = self.run_tool("rm nothere.nc\n")
        self.assertEqual(out.returncode, 1)
        self.assertIn("does not exist", out.stderr)

    def test_unknown_command_fails_the_run(self):
        out = self.run_tool("bogus\n")
        self.assertEqual(out.returncode, 1)
        self.assertIn("unknown command", out.stderr)

    def test_put_with_missing_local_file_fails_the_run(self):
        out = self.run_tool("put /definitely/not/here.nc\n")
        self.assertEqual(out.returncode, 1)
        self.assertIn("no such file", out.stderr)

    def test_cd_pwd_and_directories(self):
        out = self.run_tool("mkdir sub\ncd sub\npwd\n")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("/sub/", out.stdout)
        self.assertIn("/sub", DIRS)

    def test_dotdot_resolves_locally(self):
        # the firmware understands no relative paths, so '..' must never reach it
        out = self.run_tool("mkdir a\ncd a\nmkdir b\ncd b\npwd\ncd ..\npwd\ncd ../..\npwd\n")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("/a/b/", out.stdout)
        self.assertIn("/a/", out.stdout)
        self.assertNotIn("does not exist", out.stdout)

    def test_rmdir_removes_a_non_empty_directory(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".nc", delete=False) as fh:
            fh.write("M5\n")
            src = fh.name
        try:
            out = self.run_tool(f"mkdir d\ncd d\nput {src} f.nc\ncd /\nrmdir d\n")
        finally:
            os.unlink(src)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("d deleted", out.stdout)
        self.assertNotIn("/d", DIRS)

    def test_ls_shows_directories_as_dir(self):
        DIRS.add("/sub")
        out = self.run_tool("ls\n")
        self.assertIn("<DIR>", out.stdout)
        self.assertIn("sub", out.stdout)

    def test_help_and_quit(self):
        out = self.run_tool("help\nquit\n")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("commands:", out.stdout)

    def test_empty_input_is_harmless(self):
        out = self.run_tool("")
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_unreachable_host_reports_and_fails(self):
        # port 1 on localhost refuses instantly, so this does not wait out the timeout
        out = self.run_tool("ls\n", host="127.0.0.1:1")
        self.assertEqual(out.returncode, 1)
        self.assertIn("cannot reach", out.stderr)

    def test_host_argument_accepts_a_url(self):
        out = self.run_tool("ls\n", host=f"http://127.0.0.1:{self.port}")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertIn("a.nc", out.stdout)



class CompletionTest(unittest.TestCase):
    """Tab completion: command names, then names on the card."""

    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(("127.0.0.1", 0), Stub)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        FILES.clear()
        FILES.update({"/a.nc": 49082, "/b.nc": 41})
        DIRS.clear()
        DIRS.add("/")
        DIRS.add("/sub")
        import importlib.util
        spec = importlib.util.spec_from_file_location("laserfs", TOOL)
        self.mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.mod)
        self.card = self.mod.Card(f"http://127.0.0.1:{self.port}")
        self.comp = self.mod.Completer(self.card)

    def complete(self, line):
        """Emulate readline: pass the whole line and the word being completed."""
        word = "" if line.endswith(" ") else line.split()[-1] if line.split() else line
        self.comp.matches = self.comp._complete(line, word)
        return self.comp.matches

    def test_completes_command_names(self):
        self.assertEqual(self.complete("l"), ["ls "])
        self.assertEqual(self.complete("mk"), ["mkdir "])
        self.assertIn("quit ", self.complete(""))

    def test_completes_remote_names_for_ls_and_cd(self):
        self.assertIn("a.nc", self.complete("ls "))
        self.assertIn("b.nc", self.complete("cd "))

    def test_directories_get_a_trailing_slash(self):
        self.assertIn("sub/", self.complete("cd "))
        self.assertNotIn("a.nc/", self.complete("cd "))

    def test_filters_by_prefix(self):
        self.assertEqual(self.complete("rm a"), ["a.nc"])
        self.assertEqual(self.complete("rm zzz"), [])

    def test_put_completes_local_paths(self):
        import tempfile
        with tempfile.NamedTemporaryFile(suffix=".nc", delete=False) as fh:
            path = fh.name
        try:
            matches = self.complete("put " + path[:len(path) - 3])
            self.assertTrue(any(m.startswith(path[:len(path) - 3]) for m in matches), matches)
        finally:
            os.unlink(path)

    def test_unknown_command_completes_nothing(self):
        self.assertEqual(self.complete("bogus "), [])

    def test_completer_call_returns_matches_then_none(self):
        self.assertEqual(self.comp("l", 0), "ls ")
        self.assertIsNone(self.comp("l", 1))

    def test_completes_the_word_not_the_whole_line(self):
        # readline passes only the current word; the command comes from the line
        self.comp.matches = self.comp._complete("rm a", "a")
        self.assertEqual(self.comp.matches, ["a.nc"])


if __name__ == "__main__":
    unittest.main()
