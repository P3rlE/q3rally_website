#!/usr/bin/env python3
"""Find running Q3Rally servers and prepare Server Admin configuration files."""

import argparse
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import shutil
import subprocess
import sys

import app
import control


DEDICATED = re.compile(r"(?:q3rally[-_]server|ioq3ded)(?:[._-][A-Za-z0-9._-]+)?", re.I)
ACCOUNT = re.compile(r"[A-Za-z_][A-Za-z0-9._-]*")


def listeners(output):
    for line in output.splitlines():
        fields = line.split(maxsplit=5)
        if len(fields) != 6:
            continue
        endpoint = re.fullmatch(r"(?:0\.0\.0\.0|127\.0\.0\.1|\*):([0-9]{1,5})", fields[3])
        if not endpoint:
            continue
        for pid in set(re.findall(r"\bpid=([0-9]+)", fields[5])):
            yield int(endpoint[1]), int(pid)


def game_unit(process, pid):
    for group in (process / "cgroup").read_text().splitlines():
        if not group.startswith("0::/system.slice/"):
            continue
        unit = group.rsplit("/", 1)[-1]
        if app.UNIT_NAME.fullmatch(unit):
            status = control.service({"unit": unit})
            if status.get("MainPID") == str(pid) and status.get("LoadState") == "loaded":
                return unit
    return None


def launch_settings(args):
    settings = {}
    configs = set()
    for index, arg in enumerate(args):
        if arg.lower() in {"+set", "+seta"} and index + 2 < len(args):
            settings[args[index + 1].lower()] = args[index + 2]
        if arg.lower() == "+exec" and index + 1 < len(args):
            configs.add(args[index + 1])
    return settings, configs


def managed_entry(instance, version, settings, configs):
    unit, port = instance.get("unit"), instance["port"]
    if not unit or not re.fullmatch(control.STATE_NAME, unit.removesuffix(".service")):
        raise ValueError("the game needs a q3rally-<name>.service with the game binary as its main process")
    if not re.match(r"^Q3Rally (?:v)?0\.9(?=[\s.+-]|$)", version, re.I):
        raise ValueError("the game does not report a supported v0.9 version")
    state = unit.removesuffix(".service")
    if settings.get("fs_homepath") != f"/var/lib/{state}" or "rollout.cfg" not in configs:
        raise ValueError(f"start the game with +set fs_homepath /var/lib/{state} +exec rollout.cfg")
    base = settings.get("fs_basepath", "")
    if not re.fullmatch(r"/opt/[A-Za-z0-9._-]+", base) or Path(base).name in {".", ".."}:
        raise ValueError("set fs_basepath to the release directory under /opt")
    entry = {"unit": unit, "port": port, "state": state, "base": base}
    with control.rotation_directory(entry) as directory:
        data, _ = control.read_rotation(directory)
    _, rows, _, _ = control.rotation_parts(data)
    entry["modes"] = sorted({row["mode"] for row in rows})
    if not set(entry["modes"]).issubset(control.MODES):
        raise ValueError("the rotation includes a mode the editor cannot manage")
    control.validate_managed_rotation(entry)
    return entry


def discover():
    result = control.command("ss", "-H", "-l", "-n", "-u", "-4", "-p")
    if result.returncode:
        raise ValueError("could not list local IPv4 UDP sockets with ss")
    found = {}
    for port, pid in sorted(set(listeners(result.stdout))):
        process = Path("/proc") / str(pid)
        try:
            executable = Path(os.readlink(process / "exe")).name.removesuffix(" (deleted)")
            if not DEDICATED.fullmatch(executable):
                continue
            args = (process / "cmdline").read_bytes().decode("utf-8", "replace").split("\0")
            settings, configs = launch_settings(args)
            unit = game_unit(process, pid)
        except (OSError, subprocess.SubprocessError):
            continue
        reply = control.query(port, "getstatus")
        if reply is None:
            print(f"{port}/udp: game found, but IPv4 loopback status did not answer", file=sys.stderr)
            continue
        fields = reply[0]
        name = app.CONTROLS.sub("", app.COLORS.sub("", fields.get("sv_hostname", ""))).strip()[:80]
        instance = {"name": name or f"Q3Rally on UDP {port}", "port": port}
        if unit:
            instance["unit"] = unit
        candidate, reason = None, ""
        try:
            candidate = managed_entry(instance, fields.get("version", ""), settings, configs)
        except (OSError, ValueError) as error:
            reason = str(error)
        if port in found:
            raise ValueError(f"multiple game processes share UDP port {port}")
        found[port] = (instance, candidate, reason)
    return found


def save_configs(output, instances, managed):
    # A new directory keeps existing operator or production configuration intact.
    canonical = output.absolute()
    canonical.mkdir(mode=0o755)
    try:
        for name, entries in (("instances.json", instances), ("managed.json", managed)):
            if not entries:
                continue
            path = canonical / name
            with path.open("x", encoding="utf-8") as file:
                file.write(json.dumps(entries, indent=2, ensure_ascii=False) + "\n")
        app.load_config(canonical / "instances.json")
        if managed:
            control.load_config(canonical / "managed.json")
    except (OSError, ValueError):
        for name in ("instances.json", "managed.json"):
            (canonical / name).unlink(missing_ok=True)
        canonical.rmdir()
        raise
    return canonical


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--operator", required=True, help="existing account that will open the dashboard by SSH")
    parser.add_argument("--manage", action="append", type=int, default=[], metavar="PORT",
                        help="include maintenance for an eligible port (repeat for multiple servers)")
    parser.add_argument("--output", type=Path, help="write the generated files in a new directory")
    args = parser.parse_args()
    if os.geteuid() != 0:
        parser.error("run with sudo so the preflight can verify UDP processes and rotation permissions")
    if not ACCOUNT.fullmatch(args.operator):
        parser.error("use an existing local SSH account")
    try:
        pwd.getpwnam(args.operator)
    except KeyError:
        parser.error("the SSH account does not exist on this host")
    if not all(shutil.which(command) for command in ("ss", "systemctl", "journalctl")):
        parser.error("the host needs iproute2 and systemd with journald")
    try:
        discovered = discover()
        if not discovered:
            raise ValueError("no running Q3Rally UDP listener answered on 127.0.0.1")
        instances, managed = [], []
        for port, (instance, candidate, reason) in sorted(discovered.items()):
            # Console-supplied server names are display data.
            outcome = "eligible for maintenance" if candidate else f"monitoring only ({reason})"
            print(f"{port}/udp  {instance['name']}  [{instance.get('unit', 'UDP only')}]  {outcome}")
            instances.append(instance)
            if port in args.manage and candidate is not None:
                managed.append(candidate)
        unmatched = set(args.manage) - {entry["port"] for entry in managed}
        if unmatched:
            raise ValueError(f"maintenance was requested for unavailable ports: {', '.join(map(str, sorted(unmatched)))}")
        print("Check that OpenSSH allows local Unix socket forwarding for the operator.")
        if args.output:
            output = save_configs(args.output, instances, managed)
            files = [str(output / "instances.json")]
            if managed:
                files.append(str(output / "managed.json"))
            print("Install after reviewing the generated files:")
            print(shlex.join(["sudo", "bash", "install.sh", args.operator, *files]))
        else:
            print("Preflight only. Pass --output to write configuration files.")
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f"serveradmin setup: {error}\n")


if __name__ == "__main__":
    main()
