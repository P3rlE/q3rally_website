#!/usr/bin/env python3
"""Allowlisted maintenance commands for the private Q3Rally Server Admin socket."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import subprocess
import sys
import tempfile
import time
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


CONFIG = Path("/etc/q3rally-serveradmin/managed.json")
STATE = Path("/var/lib/q3rally-serveradmin")
SOCKET_DIR = Path("/run/q3rally-serveradmin")
DEPLOY_LOCK = "/run/lock/q3rally-v09-dedicated.lock"
LIMIT = 32768
MODES = {
    0: ("Racing", "q3r_racing"),
    6: ("Deathmatch", "q3r_dm"),
    9: ("Drag Race", "q3r_drag"),
    23: ("Autoball", "q3r_autoball"),
}
FIELDS = {"timelimit": 120, "laplimit": 99, "fraglimit": 999, "capturelimit": 999, "bot_minplayers": 64}
MAP = r"[a-z0-9][a-z0-9_-]{0,62}"
BOT = r"[A-Za-z0-9][A-Za-z0-9_-]{0,30}"
STATE_NAME = r"q3rally-[a-z0-9][a-z0-9-]{0,63}"
ROW = re.compile(
    rf'^set d([1-9][0-9]*) "(kickbots; )?set g_gametype ([0-9]+); '
    + "".join(rf"set {field} ([0-9]+); " for field in FIELDS)
    + rf'map ({MAP}); set nextmap vstr d([1-9][0-9]*)"$'
)
STATUS_HEADER = "cl score ping name            address                                 rate"
CONSOLE_ROW = re.compile(r"^\s*(\d{1,2})\s+(-?\d+)\s+(CON|ZMB|\d+)\s+(.+)\s+\^7(\S+)\s+\d+\s*$")
ARENA_DIR = re.compile(rf"scripts/({MAP})\.arena", re.I)
MAP_FILE = re.compile(rf"maps/({MAP})\.bsp", re.I)
BOT_FILE = re.compile(r"scripts/(?:bots\.txt|[a-z0-9_-]+\.bot)", re.I)
BOT_NAME = re.compile(rf'(?:^|[\s{{])name\s+"?({BOT})(?:"|\s|}})', re.I)
OOB = b"\xff" * 4
PENDING = {"scheduled", "waiting", "restarting"}
RESTART_LEAD = timedelta(minutes=5)
RESTART_NOTICES = {
    "advance": "Server maintenance is due within five minutes. Restart when all players have disconnected.",
    "waiting": "Server maintenance is due. The server will restart when all players have disconnected.",
}
BACKUP_ID = re.compile(r"[0-9]{16,20}")


class Rejected(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def load_config(path):
    managed = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(managed, list) or not managed:
        raise ValueError("Configure at least one managed instance.")
    ports, names = set(), set()
    for entry in managed:
        if not isinstance(entry, dict) or set(entry) != {"unit", "port", "state", "base", "modes"}:
            raise ValueError("Each managed instance needs unit, port, state, base and modes.")
        unit, port, name, base, modes = (entry[key] for key in ("unit", "port", "state", "base", "modes"))
        if (
            not isinstance(name, str) or not re.fullmatch(STATE_NAME, name)
            or not isinstance(unit, str) or unit != name + ".service" or name in names
            or type(port) is not int or not 1 <= port <= 65535 or port in ports
            or not isinstance(base, str) or not re.fullmatch(r"/opt/[A-Za-z0-9._-]+", base)
            or Path(base).name in {".", ".."}
            or not isinstance(modes, list) or not modes
            or any(type(mode) is not int or mode not in MODES for mode in modes)
            or len(set(modes)) != len(modes)
        ):
            raise ValueError("Use unique matching q3rally unit/state names, a local port, an /opt release and supported modes.")
        ports.add(port)
        names.add(name)
    return {entry["port"]: entry for entry in managed}


def rotation_parts(data):
    lines = data.decode("utf-8").splitlines(keepends=True)
    matches = [(index, row) for index, line in enumerate(lines) if (row := ROW.fullmatch(line.rstrip("\r\n")))]
    if not matches or len(matches) > 32:
        raise Rejected("This rotation does not match the supported rollout.cfg format.", 409)
    start, end = matches[0][0], matches[-1][0] + 1
    if end - start != len(matches) or not re.fullmatch(r"\s*vstr d1\s*", "".join(lines[end:])):
        raise Rejected("The rotation must be a contiguous d1 loop at the end of rollout.cfg.", 409)
    rows = []
    for expected, (_, match) in enumerate(matches, start=1):
        index, kick, mode, *values, map_name, next_index = match.groups()
        if int(index) != expected or int(next_index) != expected % len(matches) + 1:
            raise Rejected("The rotation has a broken next-map link.", 409)
        rows.append({"map": map_name, "mode": int(mode), "kickBots": bool(kick), **dict(zip(FIELDS, map(int, values)))})
    return "".join(lines[:start]), rows, "".join(lines[end:]), "\r\n" if lines[start].endswith("\r\n") else "\n"


def render_rotation(data, rows, allowed_modes, maps):
    before, _, after, newline = rotation_parts(data)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 32:
        raise Rejected("Use 1 to 32 maps in the rotation.")
    result = []
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict) or set(row) != {"map", "mode", "kickBots", *FIELDS}:
            raise Rejected("An entry is missing rotation fields.")
        map_name, mode = row["map"], row["mode"]
        if type(mode) is not int or mode not in allowed_modes:
            raise Rejected("Choose a supported game mode for this server.")
        if not isinstance(map_name, str) or map_name not in maps or mode not in maps[map_name]:
            raise Rejected("Choose an installed map that supports that mode.")
        if type(row["kickBots"]) is not bool or any(
            type(row[key]) is not int or not 0 <= row[key] <= maximum for key, maximum in FIELDS.items()
        ):
            raise Rejected("Check the bot count and match limits.")
        kick = "kickbots; " if row["kickBots"] or mode == 9 else ""
        cvars = "".join(f"set {key} {0 if mode == 9 and key == 'bot_minplayers' else row[key]}; " for key in FIELDS)
        result.append(f'set d{index} "{kick}set g_gametype {mode}; {cvars}map {map_name}; set nextmap vstr d{index % len(rows) + 1}"{newline}')
    return (before + "".join(result) + after).encode("utf-8")


def rotation_backup(entry, identifier):
    if not isinstance(identifier, str) or not BACKUP_ID.fullmatch(identifier):
        raise Rejected("Invalid rotation backup.")
    path = STATE / f"{entry['state']}-{identifier}.cfg"
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except FileNotFoundError:
        raise Rejected("That rotation backup no longer exists.", 404) from None
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= LIMIT:
            raise Rejected("Could not read the rotation backup.", 409)
        _, rows, _, _ = rotation_parts(file.read(LIMIT + 1))
    return rows


def rotation_history(entry):
    prefix = entry["state"] + "-"
    identifiers = sorted(
        (path.stem[len(prefix):] for path in STATE.glob(f"{prefix}*.cfg")
         if BACKUP_ID.fullmatch(path.stem[len(prefix):])),
        key=int, reverse=True,
    )
    versions = []
    for identifier in identifiers[:20]:
        try:
            rows = rotation_backup(entry, identifier)
            at = datetime.fromtimestamp(int(identifier) / 1_000_000_000, timezone.utc)
        except (OSError, ValueError, OverflowError):
            continue
        versions.append({"id": identifier, "at": at.isoformat(), "rows": rows})
    return versions


def game_assets(entry, current_rows=()):
    maps, types, bots = set(), {}, {}
    directories = (Path(entry["base"]) / "baseq3r", Path("/var/lib") / entry["state"] / "baseq3r")
    for directory in directories:
        def collect(name, read):
            if match := MAP_FILE.fullmatch(name):
                maps.add(match[1].lower())
            elif match := ARENA_DIR.fullmatch(name):
                try:
                    arena = read().decode("utf-8", "replace")
                except (OSError, BadZipFile, RuntimeError):
                    return
                if supported := re.search(r'\btype\s+"([^"]+)"', arena):
                    types[match[1].lower()] = set(supported[1].lower().split())
            elif BOT_FILE.fullmatch(name):
                try:
                    content = read().decode("utf-8", "replace")
                except (OSError, BadZipFile, RuntimeError):
                    return
                for bot in BOT_NAME.findall(content):
                    bots[bot.lower()] = bot

        for pack in sorted(directory.glob("*.pk3")):
            if pack.is_symlink() or not pack.is_file():
                continue
            try:
                with ZipFile(pack) as archive:
                    for item in archive.infolist():
                        if MAP_FILE.fullmatch(item.filename) or item.file_size <= 131072:
                            collect(item.filename, lambda: archive.read(item))
            except (BadZipFile, OSError):
                continue
        for subdir in ("maps", "scripts"):
            if (directory / subdir).is_symlink():
                continue
            for file in (directory / subdir).glob("*"):
                if not file.is_symlink() and file.is_file() and (subdir == "maps" or file.stat().st_size <= 131072):
                    collect(f"{subdir}/{file.name}", file.read_bytes)
    supported = {
        name: {mode for mode in entry["modes"] if MODES[mode][1] in types.get(name, set())}
        for name in maps
    }
    for row in current_rows:
        if row["map"] in supported and row["mode"] in entry["modes"]:
            supported[row["map"]].add(row["mode"])
    return {name: modes for name, modes in sorted(supported.items()) if modes}, sorted(bots.values(), key=str.lower)


@contextmanager
def rotation_directory(entry):
    parent = os.open(Path("/var/lib") / entry["state"], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        directory = os.open("baseq3r", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            yield directory
        finally:
            os.close(directory)
    finally:
        os.close(parent)


def validate_managed_rotation(entry):
    with rotation_directory(entry) as directory:
        data, _ = read_rotation(directory)
    _, rows, _, _ = rotation_parts(data)
    maps, _ = game_assets(entry, rows)
    if any(row["mode"] not in maps.get(row["map"], set()) for row in rows):
        raise Rejected("A rotation map or mode is outside the managed configuration.", 409)


def read_rotation(directory):
    fd = os.open("rollout.cfg", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or not 0 < info.st_size <= LIMIT:
            raise Rejected("Expected a root-owned rollout.cfg without group or public write access.", 409)
        return file.read(LIMIT + 1), info


def write_rotation(directory, original, info, updated, name):
    backup = STATE / f"{name}-{time.time_ns()}.cfg"
    with backup.open("xb") as file:
        file.write(original)
        file.flush()
        os.fsync(file.fileno())
    temporary = f".serveradmin-{secrets.token_hex(12)}.cfg"
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(updated)
            os.fchown(file.fileno(), info.st_uid, info.st_gid)
            os.fchmod(file.fileno(), stat.S_IMODE(info.st_mode))
            file.flush()
            os.fsync(file.fileno())
        latest, _ = read_rotation(directory)
        if latest != original:
            raise Rejected("The rotation changed on disk. Reload it before saving.", 409)
        os.replace(temporary, "rollout.cfg", src_dir_fd=directory, dst_dir_fd=directory)
        os.fsync(directory)
    finally:
        try:
            os.unlink(temporary, dir_fd=directory)
        except FileNotFoundError:
            pass


def command(*args, timeout=3):
    return subprocess.run(args, text=True, encoding="utf-8", errors="replace", timeout=timeout, capture_output=True)


def service(entry):
    response = command("systemctl", "show", "-p", "LoadState,ActiveState,MainPID,InvocationID", "--", entry["unit"])
    return dict(line.split("=", 1) for line in response.stdout.splitlines() if "=" in line)


def query(port, request):
    nonce = secrets.token_hex(8)
    kind = {"getinfo": b"infoResponse", "getstatus": b"statusResponse"}[request]
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.settimeout(0.7)
            probe.connect(("127.0.0.1", port))
            probe.send(OOB + f"{request} {nonce}".encode())
            packet = probe.recv(16384)
    except OSError:
        return None
    header, _, payload = packet.partition(b"\n")
    info, _, rows = payload.lstrip(b"\\").partition(b"\n")
    fields = info.decode("utf-8", "replace").split("\\")
    result = dict(zip(fields[::2], fields[1::2]))
    if header == OOB + kind and result.get("challenge") == nonce:
        return result, rows.splitlines()
    return None


def occupancy(port):
    public = query(port, "getinfo")
    if public is None:
        return None, "The game port is not responding."
    fields, _ = public
    humans = fields.get("g_humanplayers", "")
    if humans.isdecimal() and int(humans) > 0:
        return False, "Waiting for connected players to leave."
    full = query(port, "getstatus")
    if humans == "0" and full:
        all_slots = full[0].get("sv_maxclients", "")
        if (
            all_slots.isdecimal() and 0 < int(all_slots) <= 64
            and all_slots == fields.get("sv_maxclients")
            and fields.get("clients") == str(len(full[1]))
        ):
            return True, ""
    return None, "Could not verify that all player slots are empty of humans."


def console_fd(entry):
    status = service(entry)
    pid = status.get("MainPID", "")
    if status.get("ActiveState") != "active" or not pid.isdecimal() or int(pid) < 2:
        raise Rejected("The game console is offline.", 409)
    try:
        fd = os.open(SOCKET_DIR / (entry["state"] + ".fifo"), os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    except OSError:
        raise Rejected("The console becomes available after the game's next restart.", 409) from None
    try:
        pipe = os.fstat(fd)
        game_input = os.stat(f"/proc/{pid}/fd/0")
        if not stat.S_ISFIFO(pipe.st_mode) or not os.path.samestat(pipe, game_input):
            raise Rejected("The console becomes available after the game's next restart.", 409)
        return fd, pid, status["InvocationID"]
    except Exception:
        os.close(fd)
        raise


def console(entry, operation, invocation=None):
    fd, pid, current = console_fd(entry)
    nonce = f"q3admin-{secrets.token_hex(12)}"
    begin, end = nonce + "-begin", nonce + "-end"
    since = f"@{int(time.time()) - 1}"
    try:
        if invocation is not None and current != invocation:
            raise Rejected("The game restarted. Refresh the roster and try again.", 409)
        os.write(fd, f"echo {begin}; {operation}; echo {end}\n".encode("ascii"))
    finally:
        os.close(fd)
    for _ in range(12):
        result = command("journalctl", "--quiet", "--no-pager", "-o", "cat", "--since", since,
                         f"_SYSTEMD_UNIT={entry['unit']}", f"_PID={pid}")
        lines = result.stdout.splitlines()
        if begin in lines and end in lines:
            return lines[lines.index(begin) + 1:lines.index(end)], current
        time.sleep(0.12)
    raise Rejected("The game did not confirm the command. Refresh the roster before retrying.", 503)


def roster(entry):
    lines, invocation = console(entry, "status")
    start = next((index + 2 for index, line in enumerate(lines) if line.strip() == STATUS_HEADER), None)
    if start is None or start > len(lines) or not lines[start - 1].startswith("-- -----"):
        raise Rejected("Could not read the game console roster.", 503)
    key = (STATE / "roster.key").read_bytes()
    slots = {}
    for line in lines[start:]:
        if not line.strip():
            break
        match = CONSOLE_ROW.fullmatch(line)
        if not match:
            raise Rejected("Could not verify the game console roster.", 503)
        slot, score, ping, raw_name, address = match.groups()
        slot = int(slot)
        if ping == "ZMB":
            continue
        if slot >= 64 or slot in slots:
            raise Rejected("Could not verify the game console roster.", 503)
        raw_name = raw_name.rstrip()
        identity = f"{invocation}\0{slot}\0{raw_name}\0{address}".encode()
        slots[slot] = {
            "slot": slot, "score": int(score), "ping": int(ping) if ping.isdecimal() else None,
            "name": re.sub(r"\^[0-9]|[\x00-\x1f\x7f-\x9f]", "", raw_name).strip() or "Unnamed",
            "bot": address.lower() == "bot",
            "token": hmac.new(key, identity, "sha256").hexdigest(),
        }
    return slots, invocation


def load_restart(entry):
    path = STATE / (entry["state"] + ".json")
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def store_restart(entry, job):
    path = STATE / (entry["state"] + ".json")
    fd, name = tempfile.mkstemp(prefix=".restart-", dir=STATE)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(job, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(name, path)
        fd = os.open(STATE, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        Path(name).unlink(missing_ok=True)
    return job


def now():
    return datetime.now(timezone.utc)


def parse_schedule(body, current_time):
    try:
        value = body.get("at")
        if not isinstance(value, str) or len(value) >= 40:
            raise ValueError()
        at = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
        if at.utcoffset() is None or not current_time < at <= current_time + timedelta(days=366):
            raise ValueError()
    except (ValueError, OverflowError):
        raise Rejected("Choose a future time within the next year.") from None
    job = {"id": secrets.token_hex(12), "at": at.astimezone(timezone.utc).isoformat(),
           "state": "scheduled", "message": "Waiting for the planned time."}
    repeat = body.get("repeat", "once")
    if repeat == "once":
        return job
    if repeat != "weekly":
        raise Rejected("Choose a one-time or weekly restart.")
    try:
        zone, local = body.get("zone"), body.get("localAt")
        if not isinstance(zone, str) or not 1 <= len(zone) <= 80:
            raise ValueError()
        if not isinstance(local, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}", local):
            raise ValueError()
        timezone_rule = ZoneInfo(zone)
        wall_time = datetime.fromisoformat(local)
        if not any(wall_time.replace(tzinfo=timezone_rule, fold=fold).astimezone(timezone.utc) == at
                   for fold in (0, 1)):
            raise ValueError()
    except (ValueError, ZoneInfoNotFoundError, OverflowError):
        raise Rejected("Choose a valid local time and time zone for weekly restarts.") from None
    return {**job, "repeat": {"zone": zone, "localAt": local}}


def next_weekly(rule, current_time):
    zone = ZoneInfo(rule["zone"])
    first = datetime.fromisoformat(rule["localAt"])
    days = (current_time.astimezone(zone).date() - first.date()).days
    occurrence = first + timedelta(weeks=max(1, days // 7))
    candidate = occurrence.replace(tzinfo=zone).astimezone(timezone.utc)
    if candidate <= current_time:
        candidate = (occurrence + timedelta(weeks=1)).replace(tzinfo=zone).astimezone(timezone.utc)
    return candidate


def complete_restart(entry, job, current_time):
    if "repeat" not in job:
        return store_restart(entry, {**job, "state": "completed", "message": "Game port verified after restart."})
    return store_restart(entry, {
        "id": job["id"], "at": next_weekly(job["repeat"], current_time).isoformat(),
        "state": "scheduled", "message": "Previous restart verified. Waiting for the next weekly window.",
        "repeat": job["repeat"], "lastCompletedAt": current_time.isoformat(),
    })


def notify_players(entry, job, phase, invocation):
    notices = job.get("notices", {})
    if phase in notices:
        return job
    # Persist the attempt before sending so a worker crash cannot repeat a broadcast.
    job = store_restart(entry, {**job, "notices": {**notices, phase: "attempted"}})
    message = RESTART_NOTICES[phase]
    try:
        lines, _ = console(entry, f'say "{message}"', invocation)
    except (OSError, Rejected, subprocess.SubprocessError):
        return job
    if f"console: {message}" in lines:
        return store_restart(entry, {**job, "notices": {**job["notices"], phase: "sent"}})
    return job


def due(entry):
    job = load_restart(entry)
    if not job or job["state"] not in PENDING:
        return
    current_time = now()
    at = datetime.fromisoformat(job["at"])
    if at > current_time + RESTART_LEAD:
        return
    if job["state"] == "restarting":
        current = service(entry)
        if (
            current.get("ActiveState") == "active" and current.get("InvocationID")
            and current["InvocationID"] != job["previousInvocation"] and query(entry["port"], "getinfo")
        ):
            complete_restart(entry, job, current_time)
        elif current_time - datetime.fromisoformat(job["started"]) > timedelta(minutes=2):
            store_restart(entry, {**job, "state": "failed", "message": "The game did not come back online after the restart. Check the service log."})
        return
    if at > current_time and "advance" in job.get("notices", {}):
        return
    current = service(entry)
    invocation = current.get("InvocationID")
    if current.get("ActiveState") != "active" or not invocation:
        message = "Waiting for the game service to be online."
    else:
        empty, message = occupancy(entry["port"])
        if empty is False:
            job = notify_players(entry, job, "advance" if at > current_time else "waiting", invocation)
        if at <= current_time and empty:
            job = store_restart(entry, {**job, "state": "restarting", "message": "Restart requested.",
                                        "started": current_time.isoformat(), "previousInvocation": invocation})
            result = command("systemctl", "--no-block", "restart", "--", entry["unit"])
            if result.returncode:
                store_restart(entry, {**job, "state": "failed", "message": "systemd rejected the restart. Check the service log."})
            return
    if at <= current_time and (job.get("message") != message or job["state"] != "waiting"):
        store_restart(entry, {**job, "state": "waiting", "message": message})


def maintenance(entry, action, body):
    if action == "settings":
        try:
            with rotation_directory(entry) as directory:
                data, _ = read_rotation(directory)
            _, rows, _, _ = rotation_parts(data)
            maps, _ = game_assets(entry, rows)
            rotation = {"revision": hashlib.sha256(data).hexdigest(), "rows": rows,
                        "maps": {name: sorted(modes) for name, modes in maps.items()},
                        "modes": {mode: MODES[mode][0] for mode in entry["modes"]}}
        except (OSError, ValueError) as error:
            rotation = {"error": str(error) if isinstance(error, Rejected) else "Could not read rollout.cfg."}
        return {"rotation": rotation, "restart": load_restart(entry)}
    if action == "rotation-history":
        return {"versions": rotation_history(entry)}
    if action in {"save-rotation", "restore-rotation"}:
        with rotation_directory(entry) as directory:
            data, info = read_rotation(directory)
            if body.get("revision") != hashlib.sha256(data).hexdigest():
                raise Rejected("The rotation changed. Reload it before saving.", 409)
            _, rows, _, _ = rotation_parts(data)
            selected = body.get("rows")
            if action == "restore-rotation":
                selected = rotation_backup(entry, body.get("id"))
                rows += selected
            maps, _ = game_assets(entry, rows)
            updated = render_rotation(data, selected, entry["modes"], maps)
            if updated != data:
                write_rotation(directory, data, info, updated, entry["state"])
        return {"revision": hashlib.sha256(updated).hexdigest()}
    if action == "restart":
        return {"restart": load_restart(entry)}
    if action == "schedule":
        current = load_restart(entry)
        if current and current["state"] in PENDING:
            raise Rejected("A restart is already planned. Cancel it before scheduling another.", 409)
        return {"restart": store_restart(entry, parse_schedule(body, now()))}
    if action == "cancel":
        current = load_restart(entry)
        if not current or current["id"] != body.get("id") or current["state"] not in {"scheduled", "waiting"}:
            raise Rejected("That restart is no longer waiting. Refresh its status.", 409)
        return {"restart": store_restart(entry, {**current, "state": "cancelled", "message": "Restart cancelled."})}
    if action == "roster":
        players, _ = roster(entry)
        _, bots = game_assets(entry)
        return {"players": list(players.values()), "bots": bots}
    if action == "kick":
        slot, token = body.get("slot"), body.get("token")
        if type(slot) is not int or not 0 <= slot < 64 or not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{64}", token):
            raise Rejected("Invalid player selection.")
        players, invocation = roster(entry)
        if slot not in players or not hmac.compare_digest(token, players[slot]["token"]):
            raise Rejected("That slot changed. Refresh the roster and select the player again.", 409)
        console(entry, f"clientkick {slot}", invocation)
        remaining, _ = roster(entry)
        if slot in remaining and hmac.compare_digest(token, remaining[slot]["token"]):
            raise Rejected("The game did not remove the player.", 409)
        return {}
    if action == "add-bot":
        bot, skill = body.get("bot"), body.get("skill")
        _, known = game_assets(entry)
        if not isinstance(bot, str) or bot not in known or not re.fullmatch(BOT, bot):
            raise Rejected("Choose an installed bot.")
        if type(skill) is not int or not 1 <= skill <= 5:
            raise Rejected("Choose a skill from 1 to 5.")
        players, invocation = roster(entry)
        console(entry, f"addbot {bot} {skill}", invocation)
        updated, _ = roster(entry)
        if not any(row["bot"] and row["name"].lower() == bot.lower()
                   and row["token"] != players.get(slot, {}).get("token") for slot, row in updated.items()):
            raise Rejected("The game did not add the bot. Check its log for the reason.", 409)
        return {}
    raise Rejected("Unknown maintenance action.", 404)


@contextmanager
def locked():
    fd = os.open(DEPLOY_LOCK, os.O_CREAT | os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(fd, "a", encoding="ascii") as lock:
        info = os.fstat(lock.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise OSError("Invalid Q3Rally deployment lock.")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Rejected("The maintenance service is busy. Try again shortly.", 503) from None
        yield


def dispatch(config, request):
    if not isinstance(request, dict) or type(request.get("port")) is not int or not isinstance(request.get("body"), dict):
        raise Rejected("Invalid maintenance request.")
    entry = config.get(request["port"])
    if entry is None:
        raise Rejected("Maintenance is unavailable for this instance.", 404)
    with locked():
        return maintenance(entry, request.get("action"), request["body"])


def reply(config):
    with socket.socket(fileno=os.dup(0)) as client, client.makefile("rb") as stream:
        client.settimeout(5)
        try:
            line = stream.readline(LIMIT + 1)
            if len(line) > LIMIT:
                raise Rejected("Request is too large.", 413)
            data = dispatch(config, json.loads(line))
            result = {"status": 200, "data": data}
        except Rejected as error:
            result = {"status": error.status, "data": {"error": str(error)}}
        except (UnicodeError, RecursionError, json.JSONDecodeError):
            result = {"status": 400, "data": {"error": "Invalid JSON request."}}
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            print(f"q3rally maintenance: {error}", file=sys.stderr)
            result = {"status": 503, "data": {"error": "Maintenance is temporarily unavailable. Check the server admin journal."}}
        client.sendall(json.dumps(result).encode() + b"\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=CONFIG)
    parser.add_argument("--check-config", type=Path, metavar="INSTANCES_JSON")
    parser.add_argument("--run-due", action="store_true")
    args = parser.parse_args()
    config = load_config(args.config)
    if args.check_config:
        dashboard = {(entry["port"], entry.get("unit")) for entry in json.loads(args.check_config.read_text(encoding="utf-8"))}
        for port, entry in config.items():
            if (port, entry["unit"]) not in dashboard or service(entry).get("LoadState") != "loaded":
                parser.error(f"{entry['unit']} is missing from the installed dashboard or systemd.")
            try:
                validate_managed_rotation(entry)
            except (OSError, ValueError) as error:
                parser.error(f"{entry['unit']}: {error}")
    elif args.run_due:
        try:
            with locked():
                for entry in config.values():
                    try:
                        due(entry)
                    except (OSError, ValueError, subprocess.SubprocessError) as error:
                        print(f"{entry['unit']}: {error}", file=sys.stderr)
        except Rejected:
            pass
    else:
        reply(config)


if __name__ == "__main__":
    main()
