#!/usr/bin/env python3
"""Hermetic contracts for the simulator stream soak. No simulator, daemon or
network is used: every fixture is a soak.json written to a temporary file, and
the runner contract is its `--plan-json` self-check."""

from __future__ import annotations

import json
import os
import re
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

    def test_the_2026_12_04_soak_is_green_with_the_stall_band_on_screen(self):
        # The clean ten-minute soak on the merged tree (#994 band floats out of
        # the scroller, #997 bounded probes, #1000 live-edge multiplicity). The
        # payload is the run itself, trimmed to what the classifier reads: the
        # row's acceptance stays replayable instead of living in prose.
        payload = json.loads(
            (ROOT / "scripts/rn/testdata/soak-20261204-clean.json").read_text()
        )
        verdict = self.assert_ok(payload)
        self.assertGreaterEqual(verdict["duration_s"], 600, verdict)
        self.assertEqual(
            verdict["phases"], {"blips": 2, "stalls": 1, "restarts": 1}, verdict
        )
        episodes = verdict["banner_episodes"]
        self.assertEqual(len(episodes), 1, episodes)
        episode = episodes[0]
        self.assertEqual(episode["kinds"], ["resuming"], episode)
        stall = next(phase for phase in payload["phases"] if phase["kind"] == "stall")
        self.assertGreaterEqual(episode["start_s"], stall["start_s"], episode)
        self.assertLessEqual(episode["start_s"], stall["end_s"], episode)
        # Observed means on screen: the sample's visible_texts must carry the
        # band, not only the mounted tree. A frame-filtered reading is the whole
        # reason the sampler can tell an offscreen header from a painted band.
        on_screen = [
            sample
            for sample in payload["samples"]
            if not sample.get("error")
            and episode["start_s"] <= sample["t_s"] <= episode["end_s"]
            and any(
                "正在重连…" in text
                for text in (sample.get("visible_texts") or [])
            )
        ]
        self.assertTrue(on_screen, "the stall episode has no on-screen band sample")
        # Counterfactual on the same payload: the band mounted in `texts` but
        # absent from every `visible_texts` is the blind sampler #991 measured,
        # and the classifier must refuse to call that run evidence.
        blind = json.loads(json.dumps(payload))
        for sample in blind["samples"]:
            sample["visible_texts"] = [
                text
                for text in (sample.get("visible_texts") or [])
                if "正在重连…" not in text
            ]
        self.assert_red(blind, "harness is blind")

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


if __name__ == "__main__":
    unittest.main()
