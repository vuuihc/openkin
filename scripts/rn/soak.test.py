#!/usr/bin/env python3
"""Hermetic contracts for the simulator stream soak. No simulator, daemon or
network is used: every fixture is a soak.json written to a temporary file, and
the runner contract is its `--plan-json` self-check."""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / "scripts/rn/soak.sh"
CLASSIFIER = ROOT / "scripts/rn/soak.py"
MARKER = "Tablet reading fixture"
# The seeded answer's final row (`scripts/journeys_fake_agent/claude`), which is
# the live edge the reading pane follows. #991's 849.1s sample carried this
# sentence while the marker at the top of the same answer had scrolled out of
# the accessibility tree.
EDGE = "Final row: the tablet reading answer ends here"
# `None` means "omit after_seq entirely"; the sentinel keeps the default.
DEFAULT = object()

# The runner's plan: 150s baseline, two 20s blips with 90s of quiet between and
# after them, one 90s stall, 90s of recovery, a hard restart, 90s more.
PHASES = (
    ("baseline", "settle", 0, 150),
    ("blip-1", "blip", 150, 170),
    ("settle-1", "settle", 170, 260),
    ("blip-2", "blip", 260, 280),
    ("settle-2", "settle", 280, 370),
    ("stall", "stall", 370, 460),
    ("recover-1", "recover", 460, 550),
    ("restart", "restart", 550, 555),
    ("recover-2", "recover", 555, 645),
)

BANNER_TEXT = {
    "resuming": "正在重连…",
    "unreachable": "节点没有响应，请确认节点在线后再试",
    "offline": "手机没有网络，请恢复网络后再试",
}


def fixture(
    *,
    stall_banner="resuming",
    blip_banner=None,
    stall_seconds=90,
    after_seq=41,
    stall_after_seq=DEFAULT,
    drop_stall_request=False,
    duplicate_marker_at=None,
    drop_marker_at=None,
    live_edge_from=None,
    duplicate_edge_at=None,
    include_stall=True,
    include_restart=True,
    blips=2,
    duration=None,
):
    """One good soak.json, with a named defect injected for a red case."""
    phases = []
    t = 0
    for name, kind, start, end in PHASES:
        if kind == "blip" and name not in (f"blip-{n}" for n in range(1, blips + 1)):
            continue
        if kind == "stall" and not include_stall:
            continue
        if kind == "restart" and not include_restart:
            continue
        if kind == "stall":
            end = start + stall_seconds
        phases.append({"name": name, "kind": kind, "start_s": start, "end_s": end})

    stall = next((p for p in phases if p["kind"] == "stall"), None)
    restart = next((p for p in phases if p["kind"] == "restart"), None)
    for phase in phases:
        if phase["kind"] in ("blip", "stall", "restart"):
            phase["expected_after_seq"] = after_seq

    last = max(p["end_s"] for p in phases)
    if duration is not None:
        last = duration

    def banner_at(t_s):
        if stall is not None and stall_banner and stall["start_s"] + 55 <= t_s <= stall["end_s"]:
            return stall_banner
        for phase in phases:
            if phase["kind"] == "blip" and blip_banner and phase["start_s"] <= t_s <= phase["end_s"]:
                return blip_banner
        return None

    samples = []
    for t_s in range(0, last + 1, 5):
        # RN exposes the same Text as two accessibility nodes, which is why
        # #991 measured a baseline marker count of 2 rather than 1.
        texts = [
            "conversation:composer",
            f"{MARKER}: a long answer for the pane",
            f"{MARKER}: a long answer for the pane",
        ]
        banner = banner_at(t_s)
        if banner:
            texts.append(BANNER_TEXT[banner])
        if duplicate_marker_at is not None and t_s >= duplicate_marker_at:
            texts.append(f"{MARKER}: a long answer for the pane")
        if drop_marker_at is not None and t_s >= drop_marker_at:
            texts = [text for text in texts if MARKER not in text]
        if live_edge_from is not None and t_s >= live_edge_from:
            texts.append(EDGE)
        if duplicate_edge_at is not None and t_s >= duplicate_edge_at:
            texts.append(EDGE)
        samples.append({"t_s": t_s, "texts": texts})

    requests = [{"t_s": 0.5, "target": "/api/events?after_seq=41"}]
    if stall is not None:
        for t_s in (stall["start_s"] + 30, stall["start_s"] + 50, stall["start_s"] + 70):
            if drop_stall_request:
                continue
            seq = after_seq if stall_after_seq is DEFAULT else stall_after_seq
            target = "/api/events" if seq is None else f"/api/events?after_seq={seq}"
            requests.append({"t_s": t_s, "target": target})
    if restart is not None:
        requests.append(
            {"t_s": restart["start_s"] + 1, "target": f"/api/events?after_seq={after_seq}"}
        )
        requests.append(
            {"t_s": restart["end_s"] + 5, "target": f"/api/events?after_seq={after_seq}"}
        )

    return {
        "run": {"device": "iPhone 17e"},
        "phases": phases,
        "samples": samples,
        "stream_requests": requests,
        "transcript_markers": [MARKER],
        "transcript_live_edge_markers": [EDGE],
    }


class SoakClassifierTests(unittest.TestCase):
    def verdict(self, payload):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "soak.json"
            path.write_text(json.dumps(payload))
            result = subprocess.run(
                ["python3", "-B", str(CLASSIFIER), str(path)],
                cwd=ROOT,
                text=True,
                capture_output=True,
                timeout=20,
            )
        self.assertIn(result.returncode, (0, 1), result.stderr)
        return result.returncode, json.loads(result.stdout), result.stdout

    def assert_ok(self, payload):
        code, verdict, text = self.verdict(payload)
        self.assertEqual(code, 0, text)
        self.assertTrue(verdict["ok"], text)
        return verdict

    def assert_red(self, payload, needle):
        code, verdict, text = self.verdict(payload)
        self.assertEqual(code, 1, text)
        self.assertFalse(verdict["ok"], text)
        self.assertTrue(
            any(needle in reason for reason in verdict["reasons"]),
            f"expected a reason containing {needle!r}, got {verdict['reasons']}",
        )
        return verdict

    def test_a_good_run_is_green(self):
        verdict = self.assert_ok(fixture())
        self.assertEqual(verdict["phases"], {"blips": 2, "stalls": 1, "restarts": 1})
        self.assertEqual(len(verdict["banner_episodes"]), 1)
        self.assertEqual(verdict["banner_episodes"][0]["kinds"], ["resuming"])
        self.assertGreaterEqual(verdict["duration_s"], 600)

    def test_short_blip_keeps_the_banner_quiet(self):
        self.assert_ok(fixture(blip_banner=None))
        self.assert_red(fixture(blip_banner="resuming"), "blip-1")

    def test_a_stall_past_the_stream_bound_names_one_banner(self):
        # The control case: no observed banner means the sampler was blind, and
        # the run proves nothing.
        self.assert_red(fixture(stall_banner=None), "blind")
        # A second episode inside the same stall is two banners, not one.
        payload = fixture()
        for sample in payload["samples"]:
            if 430 <= sample["t_s"] <= 435:
                sample["texts"] = [text for text in sample["texts"] if "重连" not in text]
        self.assert_red(payload, "2 banner episodes")
        # A banner that never clears is not a recovery.
        payload = fixture()
        for sample in payload["samples"]:
            if sample["t_s"] >= 460:
                sample["texts"].append(BANNER_TEXT["unreachable"])
        self.assert_red(payload, "never cleared")
        # And a reconnect banner during an ordinary settle is a finding.
        payload = fixture()
        next(
            sample for sample in payload["samples"] if sample["t_s"] == 180
        )["texts"].append(BANNER_TEXT["unreachable"])
        self.assert_red(payload, "settle-1")

    def test_recovery_resumes_after_the_applied_seq(self):
        self.assert_ok(fixture(after_seq=41, stall_after_seq=41))
        self.assert_red(fixture(stall_after_seq=None), "without after_seq")
        self.assert_red(fixture(stall_after_seq=0), "resume from 0")
        self.assert_red(fixture(stall_after_seq=40), "resumed after seq 40")
        self.assert_red(fixture(drop_stall_request=True), "no /api/events request")
        payload = fixture()
        payload["stream_requests"].append(
            {"t_s": 160, "target": "/api/events?after_seq=40"}
        )
        self.assert_red(payload, "blip-1: a reconnect resumed after seq 40")
        payload = fixture()
        payload["stream_requests"].append(
            {"t_s": 520, "target": "/api/events?after_seq=0"}
        )
        self.assert_red(payload, "outside every disruption")
        payload = fixture()
        next(
            phase for phase in payload["phases"] if phase["name"] == "blip-1"
        )["expected_after_seq"] = 40
        self.assert_ok(payload)
        # Each seeded answer exactly once on the reading surface.
        self.assert_red(fixture(duplicate_marker_at=500), "duplicated the answer")
        self.assert_red(fixture(drop_marker_at=500), "missing at")

    def test_a_scrolled_away_marker_is_not_a_lost_turn(self):
        # #991 measured this blind spot: the top marker counted 2 until the
        # stall, then 0 at 849.1s, while that same sample showed the answer's
        # final row and no sample ever counted above baseline. The pane had
        # followed the live edge, so absence of the first line is the viewport,
        # not a lost turn.
        verdict = self.assert_ok(fixture(drop_marker_at=475, live_edge_from=475))
        self.assertNotIn("lost it", " ".join(verdict["reasons"]))

    def test_a_repeated_live_edge_is_a_duplicated_turn(self):
        # With the top marker scrolled away, the tail is the only place a
        # second delivery is visible. One row at the edge is the scroll; two
        # are the reconnect duplicating the answer, and the run stays red.
        self.assert_red(
            fixture(drop_marker_at=475, live_edge_from=475, duplicate_edge_at=475),
            "duplicated the answer",
        )

    def test_a_marker_missing_without_its_live_edge_is_a_lost_turn(self):
        # The real loss the rule must keep red: the answer is gone, so the
        # live-edge row is absent from the quiet recovery samples too.
        self.assert_red(
            fixture(drop_marker_at=475, live_edge_from=None),
            "a reconnect lost it",
        )

    def test_the_ten_minute_run_covers_the_planned_phases(self):
        self.assert_red(fixture(duration=590), "ten-minute floor")
        self.assert_red(fixture(blips=1), "short blip")
        self.assert_red(fixture(include_stall=False), "long stall")
        self.assert_red(fixture(include_restart=False), "hard restart")
        self.assert_red(fixture(stall_seconds=45), "under the 90s bound")

    def test_the_runner_plan_covers_the_soak_rules(self):
        result = subprocess.run(
            ["bash", str(RUNNER), "--plan-json"],
            cwd=ROOT,
            text=True,
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads(result.stdout)
        self.assertEqual(plan["transcript_markers"], ["Tablet reading fixture"])
        self.assertEqual(
            plan["transcript_live_edge_markers"],
            ["Final row: the tablet reading answer ends here"],
            "the plan must name the answer's live edge, not only its first line",
        )
        phases = plan["phases"]
        kinds = [phase["kind"] for phase in phases]
        self.assertEqual(kinds.count("blip"), 2, plan)
        self.assertEqual(kinds.count("stall"), 1, plan)
        self.assertGreaterEqual(kinds.count("restart"), 1, plan)
        stall = next(phase for phase in phases if phase["kind"] == "stall")
        self.assertGreaterEqual(
            stall["seconds"],
            90,
            "the long stall must outlive the 45s idle bound twice over",
        )
        self.assertEqual(
            [phase["seconds"] for phase in phases if phase["kind"] == "blip"],
            [20, 20],
            "a short blip stays under the 45s idle bound",
        )
        self.assertGreaterEqual(sum(p["seconds"] for p in phases), 600)
        self.assertGreaterEqual(plan["memory_floor_mb"], 4096)
        self.assertGreaterEqual(plan["swap_floor_mb"], 512)
        self.assertLessEqual(plan["sample_interval_s"], 10)
        self.assertGreaterEqual(plan["screenshot_interval_s"], 5)
        self.assertLessEqual(plan["screenshot_interval_s"], 30)

    def test_check_job_is_listed_and_executed(self):
        env = dict(os.environ, RSI_CHECK_JOB_STUB='echo "EXECUTED $0"')
        env.pop("KIN_CHECK_SCOPE", None)
        result = subprocess.run(
            ["bash", "scripts/check.sh", "--list"],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("rn-stream-soak", result.stdout.splitlines())
        result = subprocess.run(
            ["bash", "scripts/check.sh"],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(result.stdout, r"ok\s+rn-stream-soak")

    def test_check_job_runs_this_suite(self):
        source = (ROOT / "scripts/check.sh").read_text()
        body = re.search(
            r"^job_rn_stream_soak\(\) \{\n.*?^\}", source, re.M | re.S
        )
        self.assertIsNotNone(body, "check.sh has no rn-stream-soak job body")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts/rn").mkdir(parents=True)
            (root / "scripts/rn/soak.test.py").write_text(
                'print("SOAK_JOB_EXECUTED")\nraise SystemExit(7)\n'
            )
            result = subprocess.run(
                ["/bin/bash", "-c", body[0] + "\njob_rn_stream_soak"],
                cwd=root,
                text=True,
                capture_output=True,
                timeout=10,
            )
        self.assertEqual(result.returncode, 7, result.stdout + result.stderr)
        self.assertIn("SOAK_JOB_EXECUTED", result.stdout)


if __name__ == "__main__":
    unittest.main()
