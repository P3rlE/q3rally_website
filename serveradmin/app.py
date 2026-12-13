#!/usr/bin/env python3
"""Q3Rally service dashboard for a systemd-activated SSH socket."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from functools import partial
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
from threading import Lock
import time


ROOT = Path(__file__).resolve().parent
PAGE = "/serveradmin/"
CONTROL_SOCKET = "/run/q3rally-serveradmin/control.sock"
CONTROL_ROUTE = re.compile(r"/serveradmin/api/instances/([0-9]{1,5})/([a-z-]+)\Z")
READ_ACTIONS = {"settings", "restart", "roster", "rotation-history"}
WRITE_ACTIONS = {"save-rotation", "restore-rotation", "schedule", "cancel", "kick", "add-bot"}
MAX_BODY = 24 * 1024
CONSOLE_LOG = re.compile(r"^\s*(?:q3admin-[a-f0-9]{24}-(?:begin|end)\s*$|\d{1,2}\s+-?\d+\s+(?:CON|ZMB|\d+)\s+.*\^7\S+\s+\d+\s*$)")
OOB = b"\xff\xff\xff\xff"
MODES = {0: "Racing", 6: "Deathmatch", 9: "Drag Race", 23: "Autoball"}
UNIT_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.@-]*\.service\Z")
LOCAL_HOST = re.compile(r"(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?\Z", re.I)
PLAYER = re.compile(r'^(-?[0-9]{1,10})\s+(-?[0-9]{1,10})\s+"(.*)"$')
COLORS = re.compile(r"\^[0-9]")
CONTROLS = re.compile(r"[\x00-\x1f\x7f-\x9f]")
SENSITIVE = re.compile(
    r"password|passphrase|api[ _-]?key|x-(?:ladder|q3rally)[-\w]*key|"
    r"\btoken\b|\bsecret\b|\bcredential\w*\b|\bauthorization\b|"
    r"\brcon\b|(?:https?://\S+)[?&](?:key|auth|token)=",
    re.I,
)
UPLOADS = r"^Ladder: (uploaded |upload failed |upload dropped |submitting )"
UPLOADED = r"^Ladder: uploaded (match|ghost) "
UPLOAD_FAILURE = re.compile(
    r"^Ladder: upload (?P<status>failed|dropped) for [a-z]+ \S+ \((?P<reason>.*), HTTP (?P<code>-?[0-9]{1,3})\)"
)
STATIC = {
    PAGE: ("index.html", "text/html; charset=utf-8"),
    PAGE + "dashboard.css": ("dashboard.css", "text/css; charset=utf-8"),
    PAGE + "dashboard.js": ("dashboard.js", "text/javascript; charset=utf-8"),
    PAGE + "maintenance.js": ("maintenance.js", "text/javascript; charset=utf-8"),
}


def load_config(path):
    instances = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(instances, list) or not instances:
        raise ValueError("Configure at least one Q3Rally server.")
    units, ports = set(), set()
    for entry in instances:
        if not isinstance(entry, dict):
            raise ValueError("Each instance must be an object.")
        name, unit, port = (entry.get(field) for field in ("name", "unit", "port"))
        if not isinstance(name, str) or not name.strip() or len(name) > 80:
            raise ValueError("Each instance needs a name of at most 80 characters.")
        if unit is not None:
            if not isinstance(unit, str) or not UNIT_NAME.fullmatch(unit) or unit in units:
                raise ValueError("Use a unique systemd .service unit or omit the unit for UDP-only monitoring.")
            units.add(unit)
        if type(port) is not int or not 1 <= port <= 65535 or port in ports:
            raise ValueError("Each instance needs a unique local UDP port.")
        ports.add(port)
    return instances


def command(*args):
    try:
        return subprocess.run(
            args, capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=3, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None


def service_status(unit):
    result = command(
        "systemctl", "show", "--no-pager",
        "--property=LoadState,ActiveState,SubState", "--", unit,
    )
    if result is None:
        return {"state": "unknown", "detail": ""}
    values = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    state = "not-found" if values.get("LoadState") == "not-found" else values.get("ActiveState", "unknown")
    return {"state": state, "detail": values.get("SubState", "")}


def query(port, request, response):
    challenge = secrets.token_hex(8).encode()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.settimeout(0.7)
            probe.connect(("127.0.0.1", port))
            probe.send(OOB + request + b" " + challenge)
            packet = probe.recv(16384)
    except OSError:
        return None
    header, _, payload = packet.partition(b"\n")
    if header != OOB + response:
        return None
    info, _, rows = payload.decode("utf-8", errors="replace").partition("\n")
    fields = info.lstrip("\\").split("\\")
    values = dict(zip(fields[::2], fields[1::2]))
    if values.get("challenge") != challenge.decode():
        return None
    return values, rows


def number(value):
    return int(value) if value and re.fullmatch(r"[0-9]{1,5}", value) else None


def game_status(port):
    status = query(port, b"getstatus", b"statusResponse")
    lobby = query(port, b"getinfo", b"infoResponse")
    if status is None and lobby is None:
        return None
    values, rows = status if status else ({}, "")
    info = lobby[0] if lobby else {}
    clients = number(info.get("clients"))
    humans = number(info.get("g_humanplayers"))
    mode = number(values.get("g_gametype") or info.get("gametype"))
    roster = []
    for row in rows.splitlines():
        player = PLAYER.fullmatch(row.strip())
        if player:
            score, ping, name = player.groups()
            name = CONTROLS.sub("", COLORS.sub("", name)).strip() or "Unnamed"
            roster.append({"name": name, "score": int(score), "ping": int(ping)})
    slots = number(info.get("sv_maxclients") or values.get("sv_maxclients"))
    return {
        "map": values.get("mapname") or info.get("mapname"),
        "mode": MODES.get(mode, f"Mode {mode}" if mode is not None else None),
        "version": values.get("version") or info.get("gameversion"),
        "clients": clients if clients is not None else (len(roster) if status else None),
        "humans": humans,
        "bots": clients - humans if clients is not None and humans is not None and clients >= humans else None,
        "slots": slots,
        "roster": roster if status else None,
    }


def ladder_event(message, hidden):
    if re.match(UPLOADED, message):
        return {"outcome": "success"}
    if not (match := UPLOAD_FAILURE.match(message)):
        return {}
    code = int(match["code"])
    reason = "Details hidden in the dashboard" if hidden else CONTROLS.sub(" ", match["reason"]).strip()[:140]
    return {"outcome": match["status"], "reason": reason, "http": code if 100 <= code <= 599 else None}


def ladder_health(events):
    if events is None:
        return None
    failures = []
    for event in events:
        if event.get("outcome") == "success":
            break
        if event.get("outcome") in {"failed", "dropped"}:
            failures.append(event)
    if not failures:
        return {"failures": 0}
    latest = failures[0]
    return {"failures": len(failures), "dropped": any(item["outcome"] == "dropped" for item in failures),
            "reason": latest["reason"], "http": latest["http"], "time": latest["time"]}


def read_journal(unit, limit, pattern=None):
    args = [
        "journalctl", "--quiet", "--no-pager", "--reverse", "--output=json",
        "--output-fields=MESSAGE,__REALTIME_TIMESTAMP",
        f"--unit={unit}", f"--lines={limit}",
    ]
    if pattern:
        args.append(f"--grep={pattern}")
    result = command(*args)
    if result is None or (result.returncode and (result.stderr.strip() or not pattern)):
        return None
    entries = []
    for line in result.stdout.splitlines():
        try:
            raw = json.loads(line)
            message = raw["MESSAGE"]
            if not isinstance(message, str) or CONSOLE_LOG.search(message):
                continue
            timestamp = datetime.fromtimestamp(
                int(raw["__REALTIME_TIMESTAMP"]) / 1_000_000, timezone.utc,
            ).isoformat(timespec="seconds")
        except (KeyError, TypeError, OverflowError, OSError, ValueError):
            continue
        hidden = bool(SENSITIVE.search(message))
        details = ladder_event(message, hidden) if pattern == UPLOADS else {}
        message = "[Sensitive log line hidden]" if hidden else CONTROLS.sub(" ", message)
        entries.append({"time": timestamp, "message": message[:1200], **details})
    return entries


def collect(instance):
    unit, port = instance.get("unit"), instance["port"]
    service = service_status(unit) if unit else {"state": "unmanaged", "detail": ""}
    game = game_status(port)
    logs = read_journal(unit, 60) if unit else None
    uploads = read_journal(unit, 20, UPLOADS) if unit else None
    latest = read_journal(unit, 1, UPLOADED) if unit else None
    return {
        "name": instance["name"],
        "unit": unit,
        "port": port,
        "service": service,
        "game": game,
        "logs": logs,
        "uploads": uploads,
        "lastUpload": latest[0] if latest else None,
        "ladderHealth": ladder_health(uploads),
    }


class Dashboard:
    def __init__(self, instances):
        self.instances = instances
        self.lock = Lock()
        self.cached = None
        self.checked = 0.0
        self.assets = {
            route: ((ROOT / "static" / file).read_bytes(), mime)
            for route, (file, mime) in STATIC.items()
        }

    def snapshot(self):
        with self.lock:
            if self.cached is None or time.monotonic() - self.checked >= 5:
                with ThreadPoolExecutor(max_workers=4) as pool:
                    servers = list(pool.map(collect, self.instances))
                self.cached = json.dumps({
                    "checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "servers": servers,
                }).encode()
                self.checked = time.monotonic()
            return self.cached


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "Q3RallyServerAdmin"
    sys_version = ""

    def __init__(self, dashboard, request, address, server):
        self.dashboard = dashboard
        request.settimeout(10)
        super().__init__(request, address, server)

    def log_message(self, _format, *_args):
        pass

    def send_content(self, code, body, mime, *, redirect=None):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            "base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        )
        if redirect:
            self.send_header("Location", redirect)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def local_host(self):
        hosts = self.headers.get_all("Host") or []
        return hosts[0] if len(hosts) == 1 and LOCAL_HOST.fullmatch(hosts[0]) else None

    def send_json(self, status, data):
        self.send_content(status, json.dumps(data).encode(), "application/json")

    def control(self, route, body):
        port, action = int(route[1]), route[2]
        if not any(instance["port"] == port and instance.get("unit") for instance in self.dashboard.instances):
            self.send_json(404, {"error": "Maintenance is unavailable for this instance."})
            return
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
                conn.settimeout(8)
                conn.connect(CONTROL_SOCKET)
                conn.sendall(json.dumps({"port": port, "action": action, "body": body}).encode() + b"\n")
                with conn.makefile("rb") as stream:
                    response = json.loads(stream.readline(256 * 1024))
            self.send_json(response["status"], response["data"])
        except FileNotFoundError:
            self.send_json(404, {"error": "Maintenance is unavailable for this instance."})
        except (OSError, ValueError, KeyError):
            self.send_json(503, {"error": "Could not reach the maintenance service."})

    def do_POST(self):
        host = self.local_host()
        origins = self.headers.get_all("Origin") or []
        if not host or origins != [f"http://{host}"] or self.headers.get("Sec-Fetch-Site") not in (None, "same-origin"):
            self.send_json(403, {"error": "Open this dashboard through your local SSH tunnel."})
            return
        route = CONTROL_ROUTE.fullmatch(self.path)
        if not route or route[2] not in WRITE_ACTIONS:
            self.send_json(404, {"error": "Unknown maintenance action."})
            return
        lengths = self.headers.get_all("Content-Length") or []
        if self.headers.get_content_type() != "application/json" or self.headers.get("Transfer-Encoding"):
            self.send_json(415, {"error": "Use a JSON request."})
            return
        if len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0]) or int(lengths[0]) > MAX_BODY:
            self.send_json(413, {"error": "Invalid maintenance request size."})
            return
        try:
            body = json.loads(self.rfile.read(int(lengths[0])))
            if not isinstance(body, dict):
                raise ValueError("Expected an object.")
        except (OSError, ValueError, RecursionError):
            self.send_json(400, {"error": "Invalid JSON request."})
            return
        self.control(route, body)

    def do_GET(self):
        if self.local_host() is None:
            self.send_content(403, b"Open this dashboard through your local SSH tunnel.", "text/plain")
            return
        if self.path in ("/", "/serveradmin"):
            self.send_content(302, b"", "text/plain", redirect=PAGE)
        elif self.path in self.dashboard.assets:
            self.send_content(200, *self.dashboard.assets[self.path])
        elif self.path == PAGE + "api/status":
            if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
                self.send_content(403, b"Cross-origin access is disabled.", "text/plain")
                return
            self.send_content(200, self.dashboard.snapshot(), "application/json")
        elif (route := CONTROL_ROUTE.fullmatch(self.path)) and route[2] in READ_ACTIONS:
            if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
                self.send_json(403, {"error": "Cross-origin access is disabled."})
            else:
                self.control(route, {})
        else:
            self.send_content(404, b"Not found.", "text/plain")

    do_HEAD = do_GET


def serve(config):
    if os.environ.get("LISTEN_PID") != str(os.getpid()) or os.environ.get("LISTEN_FDS") != "1":
        raise ValueError("Start this application with its systemd socket unit.")
    listener = socket.socket(fileno=3)
    if listener.family != socket.AF_UNIX or not listener.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN):
        listener.close()
        raise ValueError("Expected a listening Unix-domain socket.")
    with ThreadingHTTPServer(("", 0), partial(DashboardHandler, Dashboard(config)), bind_and_activate=False) as server:
        server.socket.close()
        server.socket = listener
        server.serve_forever()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config")
    parser.add_argument("--check-config", action="store_true")
    args = parser.parse_args()
    try:
        config = load_config(args.config)
        if not args.check_config:
            serve(config)
    except (OSError, ValueError) as error:
        parser.exit(1, f"q3rally-serveradmin: {error}\n")


if __name__ == "__main__":
    main()
