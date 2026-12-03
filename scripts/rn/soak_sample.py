#!/usr/bin/env python3
"""One soak's screen sampler: bounded hierarchy probes, screenshots, samples.

The runner (`scripts/rn/soak.sh`) starts this module once and stops it with a
stop file. Each iteration takes a screenshot when one is due, probes the
accessibility hierarchy through `maestro hierarchy`, and appends one JSON line
to the samples log (`t_s`, `texts`, `visible_texts`, `shot`, `error`).

Two rules live here because they are what made the 2026-12-03 soak blind:

* A probe is bounded by the plan's `probe_timeout_s`, and a timed-out probe's
  whole process group is killed (`start_new_session=True` + `os.killpg`), not
  only the driver process. #991 measured two 45s hierarchy calls eating the
  entire 90s stall; a child left behind would also keep the next poll busy.
* The screenshot is taken *before* the probe within an iteration when both are
  due (`screenshot_before_probe`). A hung probe then cannot delay the one
  in-stall shot, and the sample's `t_s` stays the shot's capture time.

`texts` is every accessibility string in the mounted tree; `visible_texts` is
the subset whose element frame intersects the screen. The reconnect band is
the list header, so a list scrolled past it still carries its text: only an
intersecting frame is an observation.

Standard library only. No simulator is needed to exercise `run()`: the probe
and screenshot are commands the caller supplies.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
from pathlib import Path

ATTRIBUTE_KEYS = ("text", "accessibilityText", "label", "value", "placeholderValue", "hint")
# Maestro's hierarchy element carries `bounds` as `[x1,y1][x2,y2]`; some dumps
# expose the same frame as iOS's `frame` string. Both are points.
BOUNDS_RE = re.compile(
    r"\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]"
    r"\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]"
)
FRAME_RE = re.compile(
    r"\{\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\s*,\s*"
    r"\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\}"
)
RAW_ATTRIBUTES_RE = re.compile(
    r'(?:text|accessibilityText|label|value|placeholderValue|hint)="([^"]*)"'
)
KILL_WAIT_S = 5


def parse_frame(value):
    """`(x1, y1, x2, y2)` from a bounds/frame string, or None when it is not one."""
    if not isinstance(value, str):
        return None
    match = BOUNDS_RE.search(value)
    if match:
        return tuple(float(part) for part in match.groups())
    match = FRAME_RE.search(value)
    if match:
        x, y, width, height = (float(part) for part in match.groups())
        return (x, y, x + width, y + height)
    return None


def parse_hierarchy(path):
    """Every accessibility string in a Maestro hierarchy dump, with its frame.

    Keeps the runner's old JSON-tree walk and its raw-attribute fallback. The
    fallback only fires on an unparseable dump, where an element has no frame:
    it still feeds `texts` for the transcript markers, but it cannot prove
    anything visible.
    """
    raw = Path(path).read_text(errors="replace")
    try:
        tree = json.loads(raw)
    except (json.JSONDecodeError, ValueError):
        return [
            {"text": value, "bounds": None}
            for value in RAW_ATTRIBUTES_RE.findall(raw)
        ]

    found = []

    def walk(node):
        if isinstance(node, list):
            for item in node:
                walk(item)
            return
        if not isinstance(node, dict):
            return
        attributes = node.get("attributes")
        if isinstance(attributes, dict):
            bounds = parse_frame(attributes.get("bounds"))
            if bounds is None:
                bounds = parse_frame(attributes.get("frame"))
            for key in ATTRIBUTE_KEYS:
                value = attributes.get(key)
                if isinstance(value, str) and value.strip():
                    found.append({"text": value, "bounds": bounds})
        for child in node.get("children") or []:
            walk(child)

    walk(tree)
    return found


def visible_texts(elements, screen):
    """The texts of elements whose frame intersects the screen rectangle.

    `screen` is `(x1, y1, x2, y2)`. An element with no frame, or one entirely
    above/below/beside the rectangle, is mounted but not observed.
    """
    x1, y1, x2, y2 = (float(value) for value in screen)
    visible = []
    for element in elements:
        bounds = element.get("bounds")
        if bounds is None:
            continue
        left, top, right, bottom = bounds
        if right <= x1 or left >= x2 or bottom <= y1 or top >= y2:
            continue
        visible.append(element["text"])
    return visible


def _run_bounded(command, timeout_s, stdout, stderr):
    """Run one command in its own process group; kill the group on expiry.

    Returns the exit code, or None when the bound fired. A timed-out probe is
    killed with its children so the next poll starts from a quiet driver.
    """
    try:
        process = subprocess.Popen(
            command, stdout=stdout, stderr=stderr, start_new_session=True
        )
    except OSError:
        return None
    try:
        return process.wait(timeout=timeout_s)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=KILL_WAIT_S)
        except subprocess.TimeoutExpired:
            pass
        return None


def _probe(command, timeout_s, output_path, log_path):
    """One bounded hierarchy poll: (texts, elements, error)."""
    with open(output_path, "wb") as output, open(log_path, "wb") as log:
        code = _run_bounded(command, timeout_s, output, log)
    if code != 0:
        return [], [], "hierarchy failed or timed out"
    try:
        elements = parse_hierarchy(output_path)
    except OSError:
        return [], [], "hierarchy parse failed"
    return [element["text"] for element in elements], elements, None


def _shoot(command, timeout_s, shots_dir, index, t_s):
    """One bounded screenshot: (path, error). The path is appended to the command."""
    path = Path(shots_dir) / ("%04d-t%d.png" % (index, round(t_s)))
    code = _run_bounded(
        list(command) + [str(path)],
        timeout_s,
        subprocess.DEVNULL,
        subprocess.DEVNULL,
    )
    if code != 0:
        return None, "screenshot failed"
    return str(path), None


def _append(path, record):
    with open(path, "a") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")


def run(
    plan,
    *,
    probe_cmd,
    shot_cmd,
    log_path,
    stop_file=None,
    duration_s=None,
    run_start=None,
    probe_output=None,
    probe_log=None,
    shots_dir=None,
):
    """Sample until the stop file appears or `duration_s` of wall time passes."""
    probe_timeout = float(plan["probe_timeout_s"])
    sample_interval = float(plan.get("sample_interval_s", 1))
    shot_interval = float(plan.get("screenshot_interval_s", 15))
    shot_timeout = float(plan.get("screenshot_timeout_s", 15))
    shot_first = bool(plan.get("screenshot_before_probe", True))
    screen = plan.get("screen") or {}
    screen_rect = (
        0.0,
        0.0,
        float(screen.get("width", 0)),
        float(screen.get("height", 0)),
    )
    run_start = time.time() if run_start is None else float(run_start)
    log_path = Path(log_path)
    shots_dir = Path(shots_dir or plan.get("out") or ".")
    shots_dir.mkdir(parents=True, exist_ok=True)
    probe_output = Path(probe_output or str(log_path) + ".hierarchy.json")
    probe_log = Path(probe_log or str(log_path) + ".hierarchy.log")

    next_shot_at = 0.0
    index = 0
    while True:
        if stop_file is not None and os.path.exists(stop_file):
            break
        started = time.time()
        elapsed = started - run_start
        if duration_s is not None and elapsed >= duration_s:
            break
        t_s = round(elapsed, 2)
        shot = None
        error = None
        if shot_first and t_s >= next_shot_at:
            shot, error = _shoot(shot_cmd, shot_timeout, shots_dir, index, t_s)
            next_shot_at = round(time.time() - run_start, 2) + shot_interval
            index += 1
        texts, elements, probe_error = _probe(
            probe_cmd, probe_timeout, probe_output, probe_log
        )
        if probe_error:
            error = "; ".join(part for part in (error, probe_error) if part)
        if not shot_first and t_s >= next_shot_at:
            shot, shot_error = _shoot(shot_cmd, shot_timeout, shots_dir, index, t_s)
            if shot_error:
                error = "; ".join(part for part in (error, shot_error) if part)
            next_shot_at = round(time.time() - run_start, 2) + shot_interval
            index += 1
        _append(
            log_path,
            {
                "t_s": t_s,
                "texts": texts,
                "visible_texts": visible_texts(elements, screen_rect),
                "shot": shot,
                "error": error,
            },
        )
        remaining = sample_interval - (time.time() - started)
        if remaining > 0:
            time.sleep(remaining)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument(
        "--probe",
        required=True,
        help="command line run once per sample; its stdout is the hierarchy",
    )
    parser.add_argument(
        "--shot",
        required=True,
        help="command line for one screenshot; the file path is appended",
    )
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--stop-file", type=Path)
    parser.add_argument("--duration-s", type=float)
    parser.add_argument("--run-start", type=float)
    parser.add_argument("--probe-output", type=Path)
    parser.add_argument("--probe-log", type=Path)
    parser.add_argument("--shots-dir", type=Path)
    args = parser.parse_args(argv)
    plan = json.loads(args.plan.read_text())
    run(
        plan,
        probe_cmd=shlex.split(args.probe),
        shot_cmd=shlex.split(args.shot),
        log_path=args.log,
        stop_file=args.stop_file,
        duration_s=args.duration_s,
        run_start=args.run_start,
        probe_output=args.probe_output,
        probe_log=args.probe_log,
        shots_dir=args.shots_dir,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
