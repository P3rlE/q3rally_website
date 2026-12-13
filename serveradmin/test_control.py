import tempfile
import unittest
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import control


ROTATION = (
    b'seta sv_hostname "Q3Rally test"\nexec rollout-ladder.cfg\n\n'
    b'set d1 "kickbots; set g_gametype 9; set timelimit 0; set laplimit 0; set fraglimit 0; set capturelimit 0; set bot_minplayers 0; map q3r_drag_night; set nextmap vstr d2"\n'
    b'set d2 "set g_gametype 23; set timelimit 5; set laplimit 0; set fraglimit 0; set capturelimit 5; set bot_minplayers 3; map q3r_rooftop; set nextmap vstr d1"\n'
    b'\nvstr d1\n'
)
ENTRY = {"port": 27971, "unit": "q3rally-v09-drag-autoball.service", "state": "q3rally-v09-drag-autoball"}


class RotationTest(unittest.TestCase):
    def test_reorder_preserves_nonrotation_config_and_drag_rules(self):
        _, (drag, autoball), _, _ = control.rotation_parts(ROTATION)
        drag.update(kickBots=False, bot_minplayers=6)
        assets = {"q3r_drag_night": {9}, "q3r_rooftop": {23}}
        result = control.render_rotation(ROTATION, [autoball, drag], {9, 23}, assets)
        before, rows, after, _ = control.rotation_parts(result)
        self.assertIn("exec rollout-ladder.cfg\n", before)
        self.assertEqual(after, "\nvstr d1\n")
        self.assertEqual(rows[0], autoball)
        self.assertTrue(rows[1]["kickBots"])
        self.assertEqual(rows[1]["bot_minplayers"], 0)

    def test_rejects_bad_links_and_map_mode_pairs(self):
        with self.assertRaises(control.Rejected):
            control.rotation_parts(ROTATION.replace(b"nextmap vstr d2", b"nextmap vstr d8"))
        _, rows, _, _ = control.rotation_parts(ROTATION)
        with self.assertRaises(control.Rejected):
            control.render_rotation(ROTATION, rows, {9, 23}, {"q3r_drag_night": {23}, "q3r_rooftop": {23}})
        rows[0]["map"] = "q3r_drag_night; quit"
        with self.assertRaises(control.Rejected):
            control.render_rotation(ROTATION, rows, {9, 23}, {"q3r_drag_night": {9}, "q3r_rooftop": {23}})


class RestartTest(unittest.TestCase):
    def test_no_decision_if_public_info_misses_private_slots(self):
        replies = [
            ({"g_humanplayers": "0", "sv_maxclients": "6", "clients": "1"}, []),
            ({"sv_maxclients": "8"}, [b"0 0 bot"]),
        ]
        with patch.object(control, "query", side_effect=replies):
            self.assertIsNone(control.occupancy(27971)[0])

    def test_only_restarts_when_due_and_proven_empty(self):
        with tempfile.TemporaryDirectory() as state, patch.object(control, "STATE", Path(state)), \
                patch.object(control, "service", return_value={"ActiveState": "active", "InvocationID": "old"}) as service, \
                patch.object(control, "occupancy") as occupancy, patch.object(control, "command") as command:
            at = control.now()
            job = {"id": "test", "at": (at + timedelta(minutes=5)).isoformat(), "state": "scheduled"}
            control.store_restart(ENTRY, job)
            control.due(ENTRY)
            occupancy.assert_not_called()
            control.store_restart(ENTRY, {**job, "at": (at - timedelta(minutes=1)).isoformat()})

            for value in (False, None):
                occupancy.return_value = (value, "Waiting.")
                control.due(ENTRY)
                self.assertEqual(control.load_restart(ENTRY)["state"], "waiting")
                command.assert_not_called()

            occupancy.return_value = (True, "")
            command.return_value.returncode = 0
            control.due(ENTRY)
            command.assert_called_once_with("systemctl", "--no-block", "restart", "--", ENTRY["unit"])
            self.assertEqual(control.load_restart(ENTRY)["state"], "restarting")
            control.due(ENTRY)
            self.assertEqual(control.load_restart(ENTRY)["state"], "restarting")
            service.return_value["InvocationID"] = "new"
            with patch.object(control, "query", return_value=({"challenge": "yes"}, [])):
                control.due(ENTRY)
            self.assertEqual(control.load_restart(ENTRY)["state"], "completed")
            self.assertEqual(command.call_count, 1)


if __name__ == "__main__":
    unittest.main()
