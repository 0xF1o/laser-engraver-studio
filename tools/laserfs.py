#!/usr/bin/env python3
"""laserfs - a tiny file manager for the SD card on a Hanboost T1 / T1 Pro.

Interactive:

    ./laserfs.py                  # talks to 192.168.4.1:80
    ./laserfs.py 10.0.0.5:8080    # host[:port]

Scriptable - commands are read from stdin, one per line, so it pipes:

    printf 'ls\nput job.nc\nls\n' | ./laserfs.py
    ./laserfs.py < script.txt
    echo 'rm old.nc' | ./laserfs.py 127.0.0.1:9790

The card is only reachable over HTTP; there is no serial command to write
files. Endpoints used:

    GET  /upload                            -> JSON listing
    POST /upload   (multipart)              -> write a file
    GET  /upload?action=delete&filename=X   -> delete a file
    GET  /upload?action=deletedir&filename=X
    GET  /upload?action=createdir&filename=X
    ?path=/sub                              -> operate inside a directory

Standard library only.
"""

import json
import os
import shlex
import sys

try:  # readline gives history + tab completion; absent on some platforms
    import readline
except ImportError:  # pragma: no cover
    readline = None

import urllib.error
import urllib.parse
import urllib.request
import uuid

TIMEOUT = 15
DEFAULT_HOST = "192.168.4.1:80"

HELP = """\
commands:
  ls [path]            list files (default: current directory)
  cd <path>            change directory
  pwd                  show current directory
  put <file> [name]    upload a file
  rm <name>            delete a file
  mkdir <name>         create a directory
  rmdir <name>         delete a directory
  help                 this text
  quit                 exit

host defaults to 192.168.4.1:80, override with an argument or LASER_HOST.
"""


def parse_target(text):
    """'host', 'host:port', 'http://host:port' -> (base_url, host, port)."""
    text = (text or DEFAULT_HOST).strip()
    if "://" in text:
        text = text.split("://", 1)[1]
    text = text.rstrip("/")
    if ":" in text:
        host, _, port = text.rpartition(":")
        port = int(port)
    else:
        host, port = text, 80
    return f"http://{host}:{port}", host, port


class Card:
    def __init__(self, base):
        self.base = base
        self.cwd = "/"

    # --- plumbing -----------------------------------------------------
    def _request(self, query=None, data=None, headers=None):
        url = self.base + "/upload"
        if query:
            url += "?" + urllib.parse.urlencode(query)
        req = urllib.request.Request(url, data=data, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
        except urllib.error.URLError as e:
            raise RuntimeError(f"cannot reach {self.base}: {e.reason}")

    def _json(self, query=None, data=None, headers=None):
        status, body = self._request(query, data, headers)
        if status == 401:
            raise RuntimeError("401: the controller wants a login. Sign in at /login and pass the cookie.")
        try:
            return json.loads(body)
        except json.JSONDecodeError:
            raise RuntimeError(f"not JSON (HTTP {status}): {body[:200]!r}")

    def _path(self, target):
        """Resolve a user-supplied path against the current directory.

        The firmware understands no relative paths at all, so '..' and '.' are
        resolved here rather than being sent on.
        """
        if not target:
            return self.cwd
        if not target.startswith("/"):
            target = self.cwd.rstrip("/") + "/" + target
        parts = []
        for part in target.split("/"):
            if part in ("", "."):
                continue
            if part == "..":
                if parts:
                    parts.pop()
                continue
            parts.append(part)
        return "/" + "/".join(parts)

    # --- commands -----------------------------------------------------
    def ls(self, args):
        path = self._path(args[0] if args else "")
        data = self._json({"path": path})
        files = data.get("files", [])
        print(f"{path.rstrip('/') or '/'}:")
        if not files:
            print("  (empty)")
        for f in files:
            size = "<DIR>" if f.get("size") == "-1" else f.get("size", "?")
            print(f"  {size:>12}  {f.get('name', '?')}")
        print(f"\n{len(files)} entr{'y' if len(files) == 1 else 'ies'}"
              f" · {data.get('used', '?')} used of {data.get('total', '?')}"
              f" · {data.get('status', '?')}")

    def cd(self, args):
        if not args:
            self.cwd = "/"
            return
        path = self._path(args[0])
        data = self._json({"path": path})
        if data.get("status") != "Ok":
            raise RuntimeError(data.get("status", "cannot enter that directory"))
        self.cwd = path if path.endswith("/") else path + "/"
        print(f"now in {self.cwd}")

    def pwd(self, args):
        print(self.cwd)

    def put(self, args):
        if not args:
            raise RuntimeError("usage: put <file> [name]")
        src = args[0]
        if not os.path.isfile(src):
            raise RuntimeError(f"no such file: {src}")
        name = args[1] if len(args) > 1 else os.path.basename(src)
        # The upload handler ignores ?path= - it writes "/" + the multipart
        # filename. So the directory has to travel in the filename itself.
        if "/" not in name and self.cwd != "/":
            name = self.cwd.rstrip("/") + "/" + name
        with open(src, "rb") as fh:
            payload = fh.read()

        boundary = "----laserfs" + uuid.uuid4().hex
        body = b"".join([
            f"--{boundary}\r\n".encode(),
            f'Content-Disposition: form-data; name="file"; filename="{name}"\r\n'.encode(),
            b"Content-Type: application/octet-stream\r\n\r\n",
            payload,
            f"\r\n--{boundary}--\r\n".encode(),
        ])
        data = self._json(
            None, body,
            {"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        if data.get("status") not in (None, "Ok"):
            raise RuntimeError(f"upload rejected: {data['status']}")
        # The reply always lists the card root, so a file uploaded into a
        # subdirectory legitimately is not in it.
        base = name.rsplit("/", 1)[-1]
        listed = any(f.get("name") == base for f in data.get("files", []))
        hint = "" if listed or self.cwd != "/" else " (not in the listing - check the card)"
        print(f"uploaded {name} ({len(payload)} bytes){hint}")

    def _action(self, action, args, what):
        if not args:
            raise RuntimeError(f"usage: {what} <name>")
        data = self._json({"action": action, "filename": args[0], "path": self.cwd})
        message = data.get("status", "?")
        lowered = message.lower()
        if any(word in lowered for word in ("does not exist", "cannot", "error", "no such")):
            raise RuntimeError(message)
        print(message)

    def rm(self, args):
        self._action("delete", args, "rm")

    def mkdir(self, args):
        self._action("createdir", args, "mkdir")

    def rmdir(self, args):
        self._action("deletedir", args, "rmdir")


FAILURES = 0


def run_line(card, line):
    """Execute one command line. Returns False when the session should end."""
    global FAILURES
    try:
        argv = shlex.split(line)
    except ValueError as exc:
        FAILURES += 1
        print(f"error: {exc}", file=sys.stderr)
        return True
    if not argv:
        return True

    cmd, args = argv[0].lower(), argv[1:]
    if cmd in ("quit", "exit", "q"):
        return False
    if cmd in ("help", "?"):
        print(HELP, end="")
        return True
    handler = getattr(card, cmd, None)
    if handler is None:
        FAILURES += 1
        print(f"error: unknown command {cmd!r} (try help)", file=sys.stderr)
        return True
    try:
        handler(args)
    except RuntimeError as exc:
        FAILURES += 1
        print(f"error: {exc}", file=sys.stderr)
    return True


COMMANDS = ("ls", "cd", "pwd", "put", "rm", "mkdir", "rmdir", "help", "quit")


class Completer:
    """Tab completion for command names, then file names on the card."""

    def __init__(self, card):
        self.card = card
        self.matches = []

    def _remote_names(self):
        try:
            data = self.card._json({"path": self.card.cwd})
        except RuntimeError:
            return []
        # dirs get a trailing slash so the next completion descends into them
        return [f["name"] + "/" if f.get("size") == "-1" else f["name"]
                for f in data.get("files", []) if f.get("name")]

    def __call__(self, word, state):
        if state == 0:
            # readline hands us only the word being completed, so the command
            # has to come from the whole line.
            line = readline.get_line_buffer() if readline else word
            self.matches = self._complete(line, word)
        return self.matches[state] if state < len(self.matches) else None

    def _complete(self, line, word):
        try:
            argv = shlex.split(line)
        except ValueError:
            argv = line.split()
        # a trailing space means the next word is being started
        at_command = len(argv) == 0 or (len(argv) == 1 and not line.endswith(" "))

        if at_command:
            return [c + " " for c in COMMANDS if c.startswith(word)]

        cmd = argv[0]
        if cmd == "cd":
            return [n for n in self._remote_names() if n.startswith(word)]
        if cmd == "put":
            # first argument is a local path, the optional second is a remote name
            if len(argv) == 1 or (len(argv) == 2 and not line.endswith(" ")):
                return self._local_names(word)
            return []
        if cmd == "ls":
            return [n for n in self._remote_names() if n.startswith(word)]
        if cmd in ("rm", "rmdir", "mkdir"):
            return [n for n in self._remote_names() if n.startswith(word)]
        return []

    @staticmethod
    def _local_names(word):
        expanded = os.path.expanduser(word)
        directory, prefix = os.path.split(expanded)
        try:
            names = os.listdir(directory or ".")
        except OSError:
            return []
        out = []
        for name in names:
            if name.startswith(prefix):
                path = os.path.join(directory, name) if directory else name
                out.append(path + "/" if os.path.isdir(path) else path)
        return out


def install_completion(card):
    if readline is None:
        return False
    completer = Completer(card)
    readline.set_completer(completer)
    readline.set_completer_delims(" \t\n")
    if "libedit" in (readline.__doc__ or ""):
        readline.parse_and_bind("bind ^I rl_complete")
    else:
        readline.parse_and_bind("tab: complete")
    return True


def main(argv):
    target = argv[1] if len(argv) > 1 else os.environ.get("LASER_HOST", DEFAULT_HOST)
    base, host, port = parse_target(target)
    card = Card(base)

    interactive = sys.stdin.isatty()
    if interactive:
        hint = "tab completes" if install_completion(card) else "no tab completion here"
        print(f"laserfs - {host}:{port}   (help, quit; {hint})")

    while True:
        if interactive:
            try:
                line = input(f"{card.cwd}> ")
            except (EOFError, KeyboardInterrupt):
                print()
                break
        else:
            line = sys.stdin.readline()
            if not line:
                break
            line = line.rstrip("\n")
        if not run_line(card, line):
            break
    # a scripted run reports failures through the exit code; interactive does not
    return 0 if interactive or FAILURES == 0 else 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:
        print()
        sys.exit(130)
