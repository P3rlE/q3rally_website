import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import app
import control
import setup
from test_control import ENTRY, ROTATION


def utc(value):
    return datetime.fromisoformat(value).replace(tzinfo=timezone.utc)


class WeeklyScheduleTest(unittest.TestCase):
    def test_weekly_times_follow_wall_clock_across_dst(self):
        plan = control.parse_schedule({
            "at": "2027-03-21T17:00:00.000Z", "repeat": "weekly",
            "zone": "Europe/Berlin", "localAt": "2027-03-21T18:00",
        }, utc("2027-03-20T12:00"))
        self.assertEqual(control.next_weekly(plan["repeat"], utc("2027-03-21T17:05")), utc("2027-03-28T16:00"))
        self.assertEqual(control.next_weekly(plan["repeat"], utc("2027-04-04T17:00")), utc("2027-04-11T16:00"))
        with self.assertRaises(control.Rejected):
            control.parse_schedule({"at": plan["at"], "repeat": "weekly", "zone": "/etc/passwd"}, utc("2027-03-20T12:00"))

    def test_notices_are_once_per_phase_and_do_not_restart_an_occupied_server(self):
        with tempfile.TemporaryDirectory() as state, patch.object(control, "STATE", Path(state)), \
                patch.object(control, "service", return_value={"ActiveState": "active", "InvocationID": "old"}), \
                patch.object(control, "occupancy", return_value=(False, "Waiting.")), \
                patch.object(control, "console", return_value=([], "old")) as pipe, \
                patch.object(control, "command") as command, patch.object(control, "now") as now:
            planned = utc("2027-03-21T17:00")
            job = {"id": "test", "at": planned.isoformat(), "state": "scheduled"}
            control.store_restart(ENTRY, job)
            now.return_value = planned - timedelta(minutes=6)
            control.due(ENTRY)
            pipe.assert_not_called()
            now.return_value = planned - timedelta(minutes=4)
            control.due(ENTRY)
            control.due(ENTRY)
            self.assertEqual(pipe.call_count, 1)
            now.return_value = planned
            control.due(ENTRY)
            control.due(ENTRY)
            self.assertEqual(pipe.call_count, 2)
            self.assertEqual(control.load_restart(ENTRY)["state"], "waiting")
            command.assert_not_called()

    def test_only_a_verified_restart_advances_the_weekly_plan(self):
        old = utc("2027-03-21T17:00")
        current = old + timedelta(minutes=1)
        plan = {"id": "test", "at": old.isoformat(), "state": "restarting", "started": old.isoformat(),
                "previousInvocation": "old", "repeat": {"zone": "Europe/Berlin", "localAt": "2027-03-21T18:00"},
                "notices": {"advance": "sent", "waiting": "sent"}}
        with tempfile.TemporaryDirectory() as state, patch.object(control, "STATE", Path(state)), \
                patch.object(control, "now", return_value=current), \
                patch.object(control, "service", return_value={"ActiveState": "active", "InvocationID": "new"}), \
                patch.object(control, "query", return_value=None) as game:
            control.store_restart(ENTRY, plan)
            control.due(ENTRY)
            self.assertEqual(control.load_restart(ENTRY)["state"], "restarting")
            game.return_value = ({}, [])
            control.due(ENTRY)
            result = control.load_restart(ENTRY)
            self.assertEqual(result["at"], utc("2027-03-28T16:00").isoformat())
            self.assertEqual(result["lastCompletedAt"], current.isoformat())
            self.assertNotIn("notices", result)


class BackupTest(unittest.TestCase):
    def test_history_returns_only_this_instance_and_only_rotation_fields(self):
        identifier = "1800000000000000000"
        with tempfile.TemporaryDirectory() as state, patch.object(control, "STATE", Path(state)):
            private = b'set rconPassword "do-not-export"\n' + ROTATION
            (Path(state) / f"{ENTRY['state']}-{identifier}.cfg").write_bytes(private)
            (Path(state) / f"q3rally-other-{identifier}.cfg").write_bytes(private)
            history = control.rotation_history(ENTRY)
            self.assertEqual([version["id"] for version in history], [identifier])
            self.assertNotIn("do-not-export", json.dumps(history))
            with self.assertRaises(control.Rejected):
                control.rotation_backup(ENTRY, "../any.cfg")


class LadderHealthTest(unittest.TestCase):
    def test_counts_only_attempts_since_a_success_and_hides_sensitive_reasons(self):
        lines = [
            ("Ladder: upload failed for match A (timeout, HTTP 0), retrying in 1.0 s", False),
            ("Ladder: submitting 'A' (3 players)", False),
            ("Ladder: upload dropped for ghost B (token is secret, HTTP 403)", True),
            ("Ladder: uploaded match C (HTTP 201)", False),
            ("Ladder: upload failed for match D (timeout, HTTP 0)", False),
        ]
        rows = [{"time": "now", **app.ladder_event(line, hidden)} for line, hidden in lines]
        self.assertEqual(app.ladder_health(rows), {
            "failures": 2, "dropped": True, "reason": "timeout", "http": None, "time": "now",
        })
        self.assertEqual(rows[2]["reason"], "Details hidden in the dashboard")
        self.assertEqual(rows[2]["http"], 403)
        self.assertEqual(app.ladder_health(rows[3:]), {"failures": 0})


    def test_journal_preserves_newest_first_order_with_filtered_events(self):
        newest = {"MESSAGE": "Ladder: upload dropped for match B (HTTP error, HTTP 403)",
                  "__REALTIME_TIMESTAMP": "1797175397802142"}
        older = {"MESSAGE": "Ladder: upload failed for match A (timeout, HTTP 0)",
                 "__REALTIME_TIMESTAMP": "1797175397652119"}
        with patch.object(app, "command") as journal:
            journal.return_value.returncode = 0
            journal.return_value.stdout = "\n".join(map(json.dumps, [newest, older]))
            events = app.read_journal(ENTRY["unit"], 20, app.UPLOADS)
        self.assertIn("--reverse", journal.call_args.args)
        self.assertEqual(app.ladder_health(events)["http"], 403)


class SetupTest(unittest.TestCase):
    def test_only_uses_local_ipv4_listeners_with_actual_process_ids(self):
        rows = """UNCONN 0 0 0.0.0.0:27960 0.0.0.0:* users:(("q3",pid=12,fd=5))
UNCONN 0 0 127.0.0.1:27970 0.0.0.0:* users:(("q3",pid=42,fd=5))
UNCONN 0 0 192.0.2.1:27971 0.0.0.0:* users:(("q3",pid=33,fd=5))
UNCONN 0 0 0.0.0.0:27972 0.0.0.0:*
"""
        self.assertEqual(list(setup.listeners(rows)), [(27960, 12), (27970, 42)])

    def test_generates_files_without_overwriting_existing_configuration(self):
        instance = {"name": "Drag", "port": 27971, "unit": ENTRY["unit"]}
        managed = {**ENTRY, "base": "/opt/q3rally-v0.9", "modes": [9, 23]}
        with tempfile.TemporaryDirectory() as root:
            output = Path(root) / "generated"
            setup.save_configs(output, [instance], [managed])
            self.assertEqual(app.load_config(output / "instances.json"), [instance])
            self.assertEqual(control.load_config(output / "managed.json"), {27971: managed})
            with self.assertRaises(FileExistsError):
                setup.save_configs(output, [instance], [])
            self.assertTrue((output / "managed.json").exists())


if __name__ == "__main__":
    unittest.main()
