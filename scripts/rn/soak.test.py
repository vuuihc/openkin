#!/usr/bin/env python3
"""Hermetic contracts for the simulator stream soak. No simulator, daemon or
network is used: every fixture is a soak.json written to a temporary file, and
the runner contract is its `--plan-json` self-check."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / "scripts/rn/soak.sh"
CLASSIFIER = ROOT / "scripts/rn/soak.py"
# The sampler is a module, not a shell function: cadence and visibility are
# judged here without a simulator.
sys.path.insert(0, str(ROOT / "scripts/rn"))
import soak_sample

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
    extra_edge_at=None,
    edge_copies=1,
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
            # The same tree duplication the marker gets: RN exposes the answer's
            # final row as `edge_copies` accessibility nodes, one per copy.
            texts.extend([EDGE] * edge_copies)
        if duplicate_edge_at is not None and t_s >= duplicate_edge_at:
            # A second delivered copy carries the same tree duplication again.
            texts.extend([EDGE] * edge_copies)
        if extra_edge_at is not None and t_s >= extra_edge_at:
            # A second delivery of which only one further accessibility node
            # is exposed: exactly one row above the answer's own multiplicity.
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


def classify_payload(payload):
    """Run the production classifier over one in-memory soak.json payload."""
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
    return result.returncode, result.stdout, result.stderr


class SoakClassifierTests(unittest.TestCase):
    def verdict(self, payload):
        code, stdout, stderr = classify_payload(payload)
        self.assertIn(code, (0, 1), stderr)
        return code, json.loads(stdout), stdout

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

    def test_a_single_answer_repeated_by_the_tree_is_not_a_duplicate(self):
        # The real 22:24 shape: RN exposes each Text as two accessibility
        # nodes, so one answer's marker and its live-edge row both count 2.
        # The edge row was below the fold before the stall (edge_baseline 0),
        # so its expected count is the marker baseline measured on the same
        # tree, not 1. Nothing here is a second delivery, so the run is ok.
        verdict = self.assert_ok(fixture(live_edge_from=475, edge_copies=2))
        self.assertNotIn("duplicated", " ".join(verdict["reasons"]))

    def test_a_repeated_live_edge_is_a_duplicated_turn(self):
        # With the top marker scrolled away, the tail is the only place a
        # second delivery is visible. One answer shows its edge row twice (one
        # per tree copy); a reconnect delivering the answer again makes that
        # count 4, and the run stays red.
        self.assert_red(
            fixture(
                drop_marker_at=475,
                live_edge_from=475,
                duplicate_edge_at=475,
                edge_copies=2,
            ),
            "duplicated the answer",
        )

    def test_one_extra_live_edge_row_is_a_duplicated_turn(self):
        # The marker scrolled away before the disruption, so the tail is the
        # only signal. One answer's edge row counts 2 on RN's tree; a second
        # delivery that exposes one more row makes it 3 — one above the
        # multiplicity, not the doubled 4 — and must still be red.
        self.assert_red(
            fixture(
                drop_marker_at=475,
                live_edge_from=475,
                extra_edge_at=475,
                edge_copies=2,
            ),
            "duplicated the answer",
        )

    def test_a_marker_missing_without_its_live_edge_is_a_lost_turn(self):
        # The real loss the rule must keep red: the answer is gone, so the
        # live-edge row is absent from the quiet recovery samples too.
        self.assert_red(
            fixture(drop_marker_at=475, live_edge_from=None),
            "a reconnect lost it",
        )

    def test_a_blind_baseline_is_not_reported_as_a_closed_transcript(self):
        # The 2026-12-04 rerun: the sampler's first 16 hierarchy polls were
        # killed at the 15s probe bound while the app was on the reading
        # surface (the t=529 screenshot shows the answer), so every
        # pre-disruption sample was an error. A failed poll is unknown, not a
        # zero: the verdict must name the blind baseline, not infer a closed
        # transcript from samples that never saw the screen.
        payload = fixture()
        disrupted = min(
            phase["start_s"]
            for phase in payload["phases"]
            if phase["kind"] != "settle"
        )
        for sample in payload["samples"]:
            if sample["t_s"] < disrupted:
                sample["texts"] = []
                sample["error"] = "hierarchy failed or timed out"
        verdict = self.assert_red(payload, "baseline was blind")
        self.assertNotIn("transcript was not open", " ".join(verdict["reasons"]))
        # A successful baseline that simply lacks the marker keeps the old,
        # accurate message: that is an answer that was not on screen.
        payload = fixture()
        for sample in payload["samples"]:
            if sample["t_s"] < disrupted:
                sample["texts"] = ["conversation:composer"]
        self.assert_red(payload, "transcript was not open")

        # A screenshot failure is not a failed hierarchy poll: when the tree
        # was captured and carries the answer, that sample still establishes
        # the baseline even though the screenshot write itself failed.
        payload = fixture()
        for sample in payload["samples"]:
            if sample["t_s"] < disrupted:
                sample["texts"] = []
                sample["error"] = "hierarchy failed or timed out"
        sample = next(
            sample for sample in payload["samples"] if sample["t_s"] == 100
        )
        sample["texts"] = [
            "conversation:composer",
            f"{MARKER}: a long answer for the pane",
            f"{MARKER}: a long answer for the pane",
        ]
        sample["error"] = "screenshot failed"
        verdict = self.assert_ok(payload)
        self.assertNotIn("baseline was blind", " ".join(verdict["reasons"]))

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


class SoakSamplerTests(unittest.TestCase):
    """The sampler's cadence and visibility, without a simulator.

    Every fixture here is synthetic: the hierarchy payloads follow Maestro's
    documented element schema (`attributes.bounds` as `[x1,y1][x2,y2]`), the
    probe and screenshot commands are local Python scripts.
    """

    BAND = BANNER_TEXT["resuming"]

    def plan(self, **overrides):
        result = subprocess.run(
            ["bash", str(RUNNER), "--plan-json"],
            cwd=ROOT,
            text=True,
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads(result.stdout)
        plan.update(overrides)
        return plan

    def verdict(self, payload):
        code, stdout, stderr = classify_payload(payload)
        self.assertIn(code, (0, 1), stderr)
        return code, json.loads(stdout), stdout

    def hierarchy(self, directory, band_bounds):
        path = Path(directory) / "hierarchy.json"
        path.write_text(
            json.dumps(
                {
                    "attributes": {
                        "accessibilityText": "App",
                        "bounds": "[0,0][390,844]",
                    },
                    "children": [
                        {
                            "attributes": {
                                "accessibilityText": "conversation:composer",
                                "bounds": "[0,780][390,844]",
                            },
                            "children": [],
                        },
                        {
                            "attributes": {
                                "accessibilityText": self.BAND,
                                "bounds": band_bounds,
                            },
                            "children": [],
                        },
                    ],
                }
            )
        )
        return path

    def sampled_payload(self, directory, screen, band_bounds):
        """A good run whose band is visible only where its frame says it is.

        `texts` stays the mounted tree (the band is the list header, so its
        text is present even when the list scrolled past it); `visible_texts`
        is what the sampler's bounds intersection produces.
        """
        elements = soak_sample.parse_hierarchy(self.hierarchy(directory, band_bounds))
        visible = soak_sample.visible_texts(elements, screen)
        payload = fixture()
        for sample in payload["samples"]:
            mounted = list(sample["texts"])
            sample["visible_texts"] = [text for text in mounted if text != self.BAND]
            if self.BAND in mounted and self.BAND in visible:
                sample["visible_texts"].append(self.BAND)
        return payload

    @staticmethod
    def kill_recorded(pids):
        for pid in pids:
            try:
                os.kill(pid, 9)
            except OSError:
                pass

    def assert_process_gone(self, pid):
        deadline = time.time() + 5
        while time.time() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.05)
        self.fail(f"the probe's child {pid} survived the timeout")

    def test_a_hung_probe_cannot_consume_the_stall(self):
        # A probe that sleeps past its bound must be killed as a process group:
        # the old loop let one 45s poll spend half the 90s stall, and a child
        # left behind keeps the driver busy into the next poll (AGENTS.md §13).
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            pids_path = root / "pids.txt"
            probe = root / "probe.py"
            probe.write_text(
                "import subprocess, sys, time\n"
                "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
                f"with open({str(pids_path)!r}, 'a') as handle:\n"
                "    handle.write(str(child.pid) + '\\n')\n"
                "time.sleep(60)\n"
            )
            plan = self.plan(
                probe_timeout_s=5, sample_interval_s=1, screenshot_interval_s=3600
            )
            log = root / "samples.jsonl"
            soak_sample.run(
                plan,
                probe_cmd=[sys.executable, str(probe)],
                shot_cmd=[sys.executable, "-c", "pass"],
                log_path=log,
                duration_s=20,
                shots_dir=root / "shots",
            )
            samples = [json.loads(line) for line in log.read_text().splitlines()]
            self.assertGreaterEqual(len(samples), 3, samples)
            gaps = [
                later["t_s"] - earlier["t_s"]
                for earlier, later in zip(samples, samples[1:])
            ]
            self.assertTrue(all(gap <= 7 for gap in gaps), gaps)
            self.assertTrue(all(sample["error"] for sample in samples), samples)
            recorded = [int(line) for line in pids_path.read_text().splitlines()]
            self.assertTrue(recorded, "the fake probe never spawned its child")
            try:
                self.assert_process_gone(recorded[-1])
            finally:
                self.kill_recorded(recorded)

    def test_the_runner_plan_bounds_a_probe_under_the_stall(self):
        plan = self.plan()
        self.assertIn("probe_timeout_s", plan)
        self.assertEqual(plan["screen"], {"width": 390, "height": 844})
        stalls = [phase for phase in plan["phases"] if phase["kind"] == "stall"]
        self.assertEqual(len(stalls), 1, plan["phases"])
        self.assertGreaterEqual(stalls[0]["seconds"], 90)
        # #991 measured two 45s hierarchy polls consuming the whole 90s stall:
        # 45 + 1 + 45 = 91. Two hung probes plus the gap must fit inside half
        # the stall so a probe still lands while the band is up.
        self.assertLess(
            2 * plan["probe_timeout_s"] + plan["sample_interval_s"],
            stalls[0]["seconds"] / 2,
            plan,
        )

    def test_an_offscreen_band_is_not_an_observation(self):
        plan = self.plan()
        screen = (0, 0, plan["screen"]["width"], plan["screen"]["height"])
        with tempfile.TemporaryDirectory() as directory:
            # The band is the list header: scrolled past, its frame sits above
            # the window while its text is still mounted.
            offscreen = self.sampled_payload(directory, screen, "[0,-88][390,-8]")
            onscreen = self.sampled_payload(directory, screen, "[0,44][390,108]")
        code, verdict, text = self.verdict(offscreen)
        self.assertEqual(code, 1, text)
        self.assertTrue(
            any("blind" in reason for reason in verdict["reasons"]),
            verdict["reasons"],
        )
        code, verdict, text = self.verdict(onscreen)
        self.assertEqual(code, 0, text)
        self.assertTrue(verdict["ok"], text)

    def test_run_records_mounted_and_visible_texts_separately(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stop = root / "stop"
            hierarchy = self.hierarchy(root, "[0,-88][390,-8]")
            probe = root / "probe.py"
            probe.write_text(
                "import pathlib, sys\n"
                f"print(pathlib.Path({str(hierarchy)!r}).read_text(), end='')\n"
                f"pathlib.Path({str(stop)!r}).write_text('stop')\n"
            )
            plan = self.plan(
                probe_timeout_s=5,
                sample_interval_s=1,
                screenshot_interval_s=3600,
            )
            log = root / "samples.jsonl"
            soak_sample.run(
                plan,
                probe_cmd=[sys.executable, str(probe)],
                shot_cmd=[sys.executable, "-c", "pass"],
                log_path=log,
                stop_file=stop,
                duration_s=10,
                shots_dir=root / "shots",
            )
            samples = [json.loads(line) for line in log.read_text().splitlines()]
            self.assertEqual(len(samples), 1, samples)
            sample = samples[0]
            self.assertIn(self.BAND, sample["texts"])
            self.assertNotIn(self.BAND, sample["visible_texts"])
            self.assertIn("conversation:composer", sample["visible_texts"])

    def test_a_hung_probe_still_takes_the_shot_on_time(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shot_log = root / "shots.log"
            shot = root / "shot.py"
            shot.write_text(
                "import sys, time\n"
                f"with open({str(shot_log)!r}, 'a') as handle:\n"
                "    handle.write(f'{time.time()} {sys.argv[1]}\\n')\n"
                "open(sys.argv[1], 'wb').write(b'png')\n"
            )
            plan = self.plan(
                probe_timeout_s=3,
                sample_interval_s=1,
                screenshot_interval_s=10,
                screenshot_timeout_s=5,
            )
            self.assertTrue(
                plan["screenshot_before_probe"],
                "the plan must take the screenshot before the probe",
            )
            run_start = time.time()
            soak_sample.run(
                plan,
                probe_cmd=[sys.executable, "-c", "import time; time.sleep(60)"],
                shot_cmd=[sys.executable, str(shot)],
                log_path=root / "samples.jsonl",
                duration_s=25,
                run_start=run_start,
                shots_dir=root / "shots",
            )
            samples = [
                json.loads(line)
                for line in (root / "samples.jsonl").read_text().splitlines()
            ]
            shots = [sample for sample in samples if sample["shot"]]
            self.assertGreaterEqual(len(shots), 1, samples)
            self.assertGreaterEqual(
                sum(1 for sample in samples if sample["error"]),
                2,
                "the fake probe must actually hang for this test to prove anything",
            )
            captured = {
                path: float(when)
                for when, path in (
                    line.split(" ", 1) for line in shot_log.read_text().splitlines()
                )
            }
            for sample in shots:
                when = captured[sample["shot"]]
                self.assertLess(
                    abs(when - (run_start + sample["t_s"])),
                    1.5,
                    f"{sample['shot']}: logged t_s={sample['t_s']} but the shot "
                    f"was captured {when - run_start:.2f}s into the run",
                )


class _DriverShimFixture:
    """Fake `maestro`, `xcrun`, `timeout`, `killall` and `sleep` for the
    runner's driver steps, shared by the pre-flight and warm-up suites.

    Every external tool the runner touches sits behind one dispatcher, so a
    case can make pairing succeed, make the sampler-shaped probe fail, and
    read the exact order the runner called things in.
    """

    # The real failure shape, as Maestro 2.12.1 printed it on 2026-12-04.
    DEAD_DRIVER = (
        "java.net.ConnectException: Failed to connect to /127.0.0.1:64888\n"
        "DTServiceHubClient failed to bless service hub for simulator iPhone 17e\n"
        "xcuitest.installer.LocalXCTestInstaller$IOSDriverTimeoutException: "
        "iOS driver not ready in time, consider increasing timeout by "
        "configuring MAESTRO_DRIVER_STARTUP_TIMEOUT env variable\n"
    )

    # Every external tool the runner and the pre-flight touch, behind one
    # dispatcher: `timeout` runs what it wrapped, `maestro` fails until
    # RECOVER_AFTER probes, `xcrun` answers the device list and records the
    # reset actions, and `killall` records the fallback a hung shutdown earns.
    DISPATCHER = '''
import json, os, pathlib, sys

root = pathlib.Path(os.environ["FIXTURE_ROOT"])
name, args = pathlib.Path(sys.argv[0]).name, sys.argv[1:]
with (root / "calls").open("a") as log:
    log.write(json.dumps([name, args]) + "\\n")

if name == "timeout":
    # The real bound is the one the runner chose; this shim records it (the
    # call log above) and runs the command the runner wrapped.
    rest = list(args)
    while rest and rest[0].startswith("--"):
        rest.pop(0)
    os.execvp(rest[1], rest[1:])
elif name == "maestro":
    count_file = root / "maestro-count"
    count = int(count_file.read_text()) if count_file.exists() else 0
    count_file.write_text(str(count + 1))
    if args[:1] == ["test"]:
        if os.environ.get("PAIRING_OK") == "1":
            print("pairing ok")
            sys.exit(0)
        # Reached only when the normal runner skipped its pre-flight.
        sys.stderr.write("maestro test reached without a driver probe\\n")
        sys.exit(1)
    if os.environ.get("WARM_FAILS") == "1" and "--no-reinstall-driver" in args:
        # The sampler-shaped probe (#1009's cold driver), failed on demand.
        sys.stderr.write(os.environ["DEAD_OUTPUT"])
        sys.exit(1)
    if os.environ.get("NOT_CONNECTED_UNTIL_BOOTED") == "1" and args[:1] == ["--device"] and not (root / "booted").exists():
        sys.stderr.write("Device with id " + args[1] + " is not connected\\n")
        sys.exit(1)
    if count < int(os.environ["RECOVER_AFTER"]):
        sys.stderr.write(os.environ["DEAD_OUTPUT"])
        sys.exit(1)
    print("{}")
elif name == "killall":
    sys.exit(0)
elif name == "sleep":
    # The phase table is the run's contract, not the suite's cost: a soak case
    # that boots nothing still executes the real runner through every phase.
    sys.exit(0)
elif name == "xcrun":
    if args[:3] == ["simctl", "list", "devices"]:
        runtime = "com.apple.CoreSimulator.SimRuntime.iOS-26-0"
        udid = "TEST-PHONE-UDID"
        if args[3:4] == ["available"]:
            print('{"devices":{"' + runtime + '":'
                  '[{"state":"Shutdown","name":"iPhone 17e","udid":"' + udid + '"}]}}')
        elif os.environ.get("BOOTED") == "1":
            print('{"devices":{"' + runtime + '":'
                  '[{"state":"Booted","name":"iPhone 17e","udid":"' + udid + '"}]}}')
        else:
            print('{"devices":{}}')
        sys.exit(0)
    if args[:2] == ["simctl", "shutdown"]:
        sys.exit(int(os.environ.get("SHUTDOWN_RC", "0")))
    if args[:2] == ["simctl", "boot"]:
        (root / "booted").touch()
    sys.exit(0)
elif name == "go":
    out = pathlib.Path(args[args.index("-o") + 1])
    out.write_text("#!/bin/bash\\nexec sleep 300\\n")
    out.chmod(0o755)
    (pathlib.Path(os.environ["KIN_STATE_DIR"]) / "token").write_text("test-token")
elif name == "curl":
    url = args[-1]
    if url.endswith("/api/health"):
        print('{"ok":true}')
    elif url.endswith("/api/tasks"):
        print('{"id":"task-1"}')
    elif "/api/tasks/task-1" in url:
        print('{"status":"succeeded"}')
    elif url.endswith("/api/pairing/sessions"):
        print('{"secret":"pair-secret"}')
    sys.exit(0)
elif name == "java":
    print('openjdk version "17.0.0"')
elif name == "vm_stat":
    print("Mach Virtual Memory Statistics: (page size of 16384 bytes)")
    print("Pages free:                               1000000.")
    print("Pages speculative:                         1000.")
    print("Pages inactive:                           2000000.")
elif name == "sysctl":
    print("vm.swapusage: total = 8192.00M  used = 0.00M  free = 8192.00M")
'''

    def fixture_root(self):
        """A throwaway repo root with every external tool behind a shim."""
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root / "scripts/rn").mkdir(parents=True)
        (root / "scripts/journeys_fake_agent").mkdir()
        (root / "scripts/journeys_fake_agent/claude").write_text("#!/bin/bash\nexit 0\n")
        (root / "scripts/journeys_seed.py").write_text("raise SystemExit(0)\n")
        (root / "mobile-rn/node_modules").mkdir(parents=True)
        (root / "home/.expo/ios-simulator-app-cache/Expo-Go-58.0.7.tar.app").mkdir(parents=True)
        (root / "bin").mkdir()
        shutil.copy(RUNNER, root / "scripts/rn/soak.sh")
        # The sampler and classifier run for real once pairing succeeds: the
        # sampler is what proves the warm probe came first, and the classifier
        # is what turns the shimmed phases into a verdict.
        shutil.copy(ROOT / "scripts/rn/soak_sample.py", root / "scripts/rn/soak_sample.py")
        shutil.copy(CLASSIFIER, root / "scripts/rn/soak.py")
        dispatcher = root / "bin/tool"
        dispatcher.write_text("#!" + sys.executable + "\n" + self.DISPATCHER)
        dispatcher.chmod(0o755)
        for tool in ("maestro", "xcrun", "timeout", "killall", "sleep", "go",
                     "curl", "java", "vm_stat", "sysctl", "npx"):
            (root / "bin" / tool).symlink_to(dispatcher)
        return root

    @staticmethod
    def calls(root):
        calls_path = root / "calls"
        return (
            [json.loads(line) for line in calls_path.read_text().splitlines()]
            if calls_path.exists()
            else []
        )

    def base_env(self, root, **values):
        env = dict(
            os.environ,
            FIXTURE_ROOT=str(root),
            HOME=str(root / "home"),
            PATH=str(root / "bin") + ":" + os.environ["PATH"],
            RECOVER_AFTER="1",
            DEAD_OUTPUT=self.DEAD_DRIVER,
            SHUTDOWN_RC="0",
            BOOTED="0",
            PAIRING_OK="0",
            WARM_FAILS="0",
        )
        env.update(values)
        env.pop("RSI_LANE_PID", None)
        env.pop("RSI_SIM_SLOT", None)
        env.pop("RSI_SIM_SLOT_WAIT", None)
        env.pop("RSI_LANE_LOCK", None)
        return env

    def runtime(self, *, recover_after=1, dead_output=None, shutdown_rc=0,
                foreign_owner=False, booted=False, fresh_lane=False,
                not_connected_until_booted=False):
        """Run `--driver-check-only` against PATH shims; return (result, calls)."""
        root = self.fixture_root()
        env = self.base_env(
            root,
            RECOVER_AFTER=str(recover_after),
            DEAD_OUTPUT=dead_output or self.DEAD_DRIVER,
            SHUTDOWN_RC=str(shutdown_rc),
            BOOTED="1" if booted else "0",
            NOT_CONNECTED_UNTIL_BOOTED="1" if not_connected_until_booted else "0",
        )
        if foreign_owner:
            slot = root / "sim-slot"
            slot.mkdir()
            (slot / "pid").write_text("other-lane")
            env.update(RSI_LANE_PID="this-lane", RSI_SIM_SLOT=str(slot))
        elif fresh_lane:
            # This lane's slot is missing, so no other owner holds the device.
            env.update(RSI_LANE_PID="this-lane", RSI_SIM_SLOT=str(root / "sim-slot"))
        result = subprocess.run(
            ["/bin/bash", str(root / "scripts/rn/soak.sh"), "--driver-check-only"],
            cwd=root,
            env=env,
            text=True,
            capture_output=True,
            timeout=60,
        )
        return result, self.calls(root)

    def normal_runtime(self):
        """The normal phase-table path, hermetically, until the driver stops it.

        Every external step is a shim (daemon, seed, Metro, pairing), so the
        only way this run ends without phases is the driver precondition it
        must hit before the pairing flow.
        """
        root = self.fixture_root()
        env = self.base_env(root, RECOVER_AFTER="999")
        result = subprocess.run(
            ["/bin/bash", str(root / "scripts/rn/soak.sh")],
            cwd=root,
            env=env,
            text=True,
            capture_output=True,
            timeout=120,
        )
        return result, self.calls(root)

    @staticmethod
    def probes(calls):
        # The pre-flight names this soak's device with Maestro's global
        # `--device`; the sampler's own probe adds --no-reinstall-driver.
        return [
            args
            for name, args in calls
            if name == "maestro"
            and "hierarchy" in args
            and "--no-reinstall-driver" not in args
        ]

    @staticmethod
    def simctl(calls, action):
        return [
            args
            for name, args in calls
            if name == "xcrun" and args[:2] == ["simctl", action]
        ]

    def plan(self):
        result = subprocess.run(
            ["bash", str(RUNNER), "--plan-json"],
            cwd=ROOT,
            text=True,
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)


class SoakDriverPreflightTests(_DriverShimFixture, unittest.TestCase):
    """The UI-driver pre-flight, with fake `maestro`, `xcrun`, `timeout` and
    `killall`.

    A dead XCTest driver used to surface only after the 600s pairing step: on
    2026-12-04 04:04 a fresh erase spent 290s inside Maestro's driver startup
    and then exited `IOSDriverTimeoutException`, and the 04:32 rerun failed the
    same way at 146s, both before one sample. The runner must probe the driver
    under a bound derived from the phase table, reset the simulator's service
    hub exactly once, retry exactly once, and exit with a PRECONDITION instead
    of recording a phase.
    """

    def test_a_dead_driver_names_the_precondition_within_the_bound(self):
        result, calls = self.runtime(recover_after=999)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION maestro-driver:", result.stderr)
        # The precondition quotes the driver's own last error, not a summary.
        self.assertIn("IOSDriverTimeoutException", result.stderr)
        self.assertEqual(len(self.probes(calls)), 2, calls)
        # No phase may be recorded: the run never reached the phase table.
        self.assertNotIn("phase baseline", result.stdout + result.stderr)
        # The probe ran under the plan's derived bound (1.5 stall phases).
        bound = self.plan()["driver_probe_timeout_s"]
        self.assertEqual(bound, 180)
        timed = [args for name, args in calls if name == "timeout" and args[1:2] == [str(bound)]]
        self.assertTrue(timed, f"no probe ran under timeout {bound}: {calls}")

    def test_an_unrecognised_driver_error_still_names_the_precondition(self):
        # A log with no line the pattern recognises must still quote its last
        # line: under `set -euo pipefail` the empty grep may not kill the run
        # into a bare exit 1 that names nothing.
        result, calls = self.runtime(
            recover_after=999, dead_output="unexpected driver failure\n"
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION maestro-driver:", result.stderr)
        self.assertIn("unexpected driver failure", result.stderr)
        self.assertEqual(len(self.probes(calls)), 2, calls)

    def test_one_service_hub_reset_is_attempted_before_giving_up(self):
        result, calls = self.runtime(recover_after=999)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        probes = [
            index
            for index, (name, args) in enumerate(calls)
            if name == "maestro"
            and "hierarchy" in args
            and "--no-reinstall-driver" not in args
        ]
        self.assertEqual(len(probes), 2, calls)
        # The recovery runs between the two probes, in order: shutdown, boot,
        # bootstatus. A cleanup shutdown after the second probe cannot satisfy
        # this, and removing the recovery shutdown leaves only boot/bootstatus.
        recovery = [
            args[1]
            for index, (name, args) in enumerate(calls)
            if name == "xcrun"
            and args[:1] == ["simctl"]
            and probes[0] < index < probes[1]
            and args[1:2] in (["shutdown"], ["boot"], ["bootstatus"])
        ]
        self.assertEqual(recovery, ["shutdown", "boot", "bootstatus"], calls)

    def test_a_driver_that_recovers_on_the_retry_proceeds(self):
        result, calls = self.runtime(recover_after=1)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("driver-check: ok", result.stdout)
        probes = self.probes(calls)
        self.assertEqual(len(probes), 2, calls)
        for probe in probes:
            self.assertEqual(
                probe,
                ["--device", "TEST-PHONE-UDID", "hierarchy", "--no-ansi"],
                calls,
            )
        # The retry was preceded by the one service-hub reset.
        self.assertEqual(len(self.simctl(calls, "boot")), 1, calls)
        self.assertTrue(all(args[2] == "TEST-PHONE-UDID" for args in self.simctl(calls, "boot")), calls)

    def test_a_shut_down_device_boots_once_before_the_retry_probe(self):
        # `--driver-check-only` resolves only a shut-down device: the first
        # targeted probe's "is not connected" is the expected pre-boot state,
        # not a dead driver. Name that state, boot once, and let the retry pass.
        result, calls = self.runtime(recover_after=1, not_connected_until_booted=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("driver-check: ok", result.stdout)
        self.assertIn(
            "driver-preflight: device is shut down; booting it once",
            result.stderr,
        )
        self.assertEqual(len(self.probes(calls)), 2, calls)
        self.assertEqual(len(self.simctl(calls, "boot")), 1, calls)

    def test_a_foreign_slot_owner_is_never_probed_reset_or_killed(self):
        # Another lane's iPhone 17e and a failing driver: a check-only probe
        # would reset (shutdown, killall, boot) a device this lane does not
        # own. The slot's pid file names its holder, so a foreign owner stops
        # the run before the first probe touches anything. The device is left
        # shut down so the booted-device refusal cannot mask this guard.
        result, calls = self.runtime(
            recover_after=1, foreign_owner=True, booted=False
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION simulator:", result.stderr)
        self.assertEqual(self.probes(calls), [], calls)
        self.assertEqual(self.simctl(calls, "shutdown"), [], calls)
        self.assertEqual(self.simctl(calls, "boot"), [], calls)
        self.assertFalse(any(name == "killall" for name, _ in calls), calls)

    def test_an_already_booted_device_is_never_probed_reset_or_killed(self):
        # The check is a self-test, not permission to take a device it did not
        # boot. No foreign owner holds the slot here: the booted device itself
        # refuses the check before the first probe, so the reset (shutdown,
        # killall, boot) and the cleanup shutdown never run.
        result, calls = self.runtime(
            recover_after=1, fresh_lane=True, booted=True
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION simulator:", result.stderr)
        self.assertIn("already booted", result.stderr)
        self.assertEqual(self.probes(calls), [], calls)
        self.assertEqual(self.simctl(calls, "shutdown"), [], calls)
        self.assertEqual(self.simctl(calls, "boot"), [], calls)
        self.assertFalse(any(name == "killall" for name, _ in calls), calls)

    def test_a_fresh_lane_with_no_slot_can_still_run_the_check(self):
        # A missing slot is free: no lane holds the simulator, and the boot
        # shim will acquire the slot on this lane's first boot. Refusing here
        # would make the check unusable before a lane's first run.
        root = self.fixture_root()
        env = self.base_env(root, RECOVER_AFTER="1")
        env.update(RSI_LANE_PID="this-lane", RSI_SIM_SLOT=str(root / "sim-slot"))
        result = subprocess.run(
            ["/bin/bash", str(root / "scripts/rn/soak.sh"), "--driver-check-only"],
            cwd=root,
            env=env,
            text=True,
            capture_output=True,
            timeout=60,
        )
        calls = self.calls(root)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("driver-check: ok", result.stdout)
        self.assertEqual(len(self.probes(calls)), 2, calls)

    def test_a_shutdown_error_does_not_kill_the_simulator_app(self):
        # An immediate "already shutdown" style error is not the wedge the
        # Simulator app kill recovers from: only a shutdown that hit its bound
        # may earn the killall fallback.
        result, calls = self.runtime(recover_after=1, shutdown_rc=1)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("driver-check: ok", result.stdout)
        self.assertFalse(any(name == "killall" for name, _ in calls), calls)
        # The reset still booted the device and only the reset and cleanup
        # shutdowns ran (no second shutdown after a killall).
        self.assertEqual(len(self.simctl(calls, "boot")), 1, calls)
        self.assertEqual(len(self.simctl(calls, "shutdown")), 2, calls)

    def test_a_hung_shutdown_kills_the_simulator_app_and_retries(self):
        # A shutdown that hit its 20s bound is the one failure the Simulator
        # app kill recovers: kill it once, retry the shutdown, then boot.
        result, calls = self.runtime(recover_after=1, shutdown_rc=124)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len([1 for name, _ in calls if name == "killall"]), 1, calls)
        self.assertEqual(len(self.simctl(calls, "boot")), 1, calls)
        self.assertEqual(len(self.simctl(calls, "shutdown")), 3, calls)

    def test_the_normal_runner_preflights_the_driver_before_pairing(self):
        # The check-only tests exercise a separate invocation site; only the
        # normal path proves the phase table itself is guarded. Deleting its
        # pre-flight call leaves the run reaching pair/maestro test and this
        # case red.
        result, calls = self.normal_runtime()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION maestro-driver:", result.stderr)
        probes = [
            index
            for index, (name, args) in enumerate(calls)
            if name == "maestro"
            and "hierarchy" in args
            and "--no-reinstall-driver" not in args
        ]
        self.assertEqual(len(probes), 2, calls)
        self.assertFalse(
            any(name == "maestro" and args[:1] == ["test"] for name, args in calls),
            f"the pairing flow ran without the driver pre-flight: {calls}",
        )
        self.assertFalse(
            any(
                name == "curl" and args[-1].endswith("/api/pairing/sessions")
                for name, args in calls
            ),
            f"the run reached pairing instead of the driver precondition: {calls}",
        )
        installed = [
            index
            for index, (name, args) in enumerate(calls)
            if name == "xcrun" and args[:2] == ["simctl", "install"]
        ]
        self.assertEqual(len(installed), 1, calls)
        self.assertEqual(calls[installed[0]][1][2], "TEST-PHONE-UDID", calls)
        self.assertLess(installed[0], probes[0], calls)


class SoakDriverWarmTests(_DriverShimFixture, unittest.TestCase):
    """The post-pairing driver warm-up, with the pre-flight's tool shims.

    #1009's real run reached the stall band, but its baseline was blind: the
    pre-flight's driver was cold again after `simctl erase`/install/launch and
    pairing, so the sampler's first 16 hierarchy probes were killed at the 15s
    sample bound and all 9 baseline samples carried no transcript. The runner
    must warm the sampler's exact command once after pairing and before the
    sampler starts, under the same phase-derived bound, and a warm probe that
    never answers must be a PRECONDITION, never a blind run.

    `sleep` is shimmed so the ten-minute phase table costs no wall time. The
    sampler still runs one real iteration (its 5s cadence is Python's own),
    which is what proves the warm probe came before it; the run itself ends
    red because the shimmed hierarchy is empty, and that verdict is not what
    these cases judge.
    """

    def warm_runtime(self, *, warm_fails=False):
        """The normal runner through pairing, the warm step and one sample."""
        root = self.fixture_root()
        env = self.base_env(
            root,
            RECOVER_AFTER="1",
            PAIRING_OK="1",
            WARM_FAILS="1" if warm_fails else "0",
        )
        result = subprocess.run(
            ["/bin/bash", str(root / "scripts/rn/soak.sh")],
            cwd=root,
            env=env,
            text=True,
            capture_output=True,
            timeout=180,
        )
        return result, self.calls(root)

    @staticmethod
    def sampler_shaped(calls):
        """Every `maestro hierarchy` call shaped like the sampler's probe."""
        return [
            (index, args)
            for index, (name, args) in enumerate(calls)
            if name == "maestro"
            and "hierarchy" in args
            and "--no-reinstall-driver" in args
        ]

    def test_the_driver_is_warmed_after_pairing_and_before_the_first_sample(self):
        result, calls = self.warm_runtime()
        plan = self.plan()
        warm_bound = plan["warm_timeout_s"]
        self.assertEqual(warm_bound, plan["driver_probe_timeout_s"], plan)
        self.assertEqual(warm_bound, 180, plan)

        pairing = [
            index
            for index, (name, args) in enumerate(calls)
            if name == "maestro" and args[:1] == ["test"]
        ]
        self.assertEqual(len(pairing), 1, calls)

        # The warm probe is the one sampler-shaped command the runner wraps in
        # its derived bound; the sampler calls Maestro directly, unwrapped.
        wrapped = [
            index
            for index, (name, args) in enumerate(calls)
            if name == "timeout"
            and args[1:2] == [str(warm_bound)]
            and "hierarchy" in args
            and "--no-reinstall-driver" in args
        ]
        self.assertEqual(len(wrapped), 1, calls)
        warm = wrapped[0]
        self.assertEqual(
            calls[warm + 1],
            [
                "maestro",
                [
                    "--device",
                    "TEST-PHONE-UDID",
                    "hierarchy",
                    "--no-ansi",
                    "--no-reinstall-driver",
                ],
            ],
            calls,
        )
        self.assertLess(pairing[0], warm, f"the warm probe ran before pairing: {calls}")

        # The sampler then probes on its own, and every one of its probes comes
        # after the warm probe. Without the warm step its first probe is cold.
        sampler = self.sampler_shaped(calls)
        self.assertEqual(sampler[0][0], warm + 1, calls)
        self.assertGreaterEqual(
            len(sampler),
            2,
            f"the sampler never probed, so the warm probe's position is unproven: {calls}",
        )
        self.assertTrue(
            all(index > warm for index, _ in sampler[1:]),
            f"a sampler probe ran before the warm probe: {calls}",
        )
        self.assertRegex(result.stdout, r"driver-warm: seconds=\d+(\.\d+)?")
        self.assertNotIn("PRECONDITION", result.stderr)

    def test_a_warm_probe_that_never_answers_stops_before_any_phase(self):
        result, calls = self.warm_runtime(warm_fails=True)
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("PRECONDITION maestro-warm:", result.stderr)
        # The precondition quotes the driver's own failure, not a summary.
        self.assertIn("IOSDriverTimeoutException", result.stderr)
        combined = result.stdout + result.stderr
        self.assertNotIn("phase baseline", combined)
        self.assertNotIn("phase ", combined)
        # Pairing ran (the warm step follows it) and the sampler never started:
        # the only sampler-shaped call is the one the warm step made.
        self.assertTrue(
            any(name == "maestro" and args[:1] == ["test"] for name, args in calls),
            calls,
        )
        self.assertEqual(len(self.sampler_shaped(calls)), 1, calls)


if __name__ == "__main__":
    unittest.main()
