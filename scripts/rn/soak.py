#!/usr/bin/env python3
"""Classify one ten-minute simulator soak of the RN conversation stream.

The runner (`scripts/rn/soak.sh`) writes one `soak.json`: the phase table, one
sample per accessibility poll (`t_s`, the visible texts, the screenshot path),
and every `/api/events` request its logging proxy saw. This module turns that
file into a verdict; it never boots a simulator and needs only the standard
library.

The rules mirror the shipped stream (`mobile-rn/src/thread/stream.ts`) and the
banner it publishes (`mobile-rn/src/thread/threadModel.ts`):

* `SSE_IDLE_TIMEOUT_MS = 45_000`, `SSE_FIRST_BYTE_TIMEOUT_MS = 10_000`,
  `RECONNECT_BASE_MS = 500`, `RECONNECT_MAX_ATTEMPTS = 5`. A 20s stall cannot
  even abort the live stream, so no banner may appear. A stall at least twice
  the idle bound must abort it, retry, paint the band once (the second
  consecutive retry is the one `onReconnect` paints), and clear it when bytes
  arrive again.
* A reconnect resumes from the highest applied seq; the proxy's request log is
  the only place that cursor is visible because the daemon does not read
  `after_seq` yet (`stream.ts` line 141).
* The transcript keeps its turns through a reconnect. A seeded answer that
  appears twice is a duplicate delivery; one that disappears is a lost turn.
  Survival is judged where the reader is, not at the answer's first line: the
  seeded answer is longer than the pane, so once the list follows its live edge
  the top marker scrolls out of the accessibility tree while the answer is
  still there. `soak.json` therefore also names the answer's final row
  (`transcript_live_edge_markers`); a quiet post-recovery sample that lacks the
  top marker is a lost turn only when it lacks the live-edge row too. #991
  measured the blind spot: the marker went 2 → 0 at 849.1s while that same
  sample carried `Final row: the tablet reading answer ends here…`, and no
  sample ever counted above baseline. A real loss removes the tail as well and
  stays red; a second copy of the tail is a duplicate delivery, counted against
  the same pre-disruption baseline.

  The expected count is the answer's own multiplicity, not the number of
  deliveries. RN exposes each `Text` as two accessibility nodes (#991 measured
  the marker baseline at 2), and the live-edge row is one more such `Text`.
  When the edge row was on screen before the disruption, its own baseline is
  that multiplicity. Below the fold (`edge_baseline == 0`), that multiplicity is
  the marker baseline measured on the same tree: a ten-minute run measured the
  edge row twice with no baseline sample, and one answer is not a duplicate.
  A second delivery doubles both counts, so the red comparison stays
  `edge_count > expected_edge` and a real duplicate is still caught. This rule
  only stops reading the tree's duplication (and a scroll) as a defect; it
  does not excuse a repeated answer.

An unobserved banner during the long stall is not a pass: it means the sampler
was blind, and the run is not evidence. Observed means on screen: the sampler
records the texts whose element frame intersects the window (`visible_texts`),
and a band mounted above the viewport is not one of them.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# The shipped sentence for each banner (`mobile-rn/src/i18n.ts` and the shared
# catalogs). The zh catalog is the default locale; the English strings are
# here so a device left in English still classifies.
BANNER_PHRASES = (
    ("resuming", "正在重连…"),
    ("resuming", "Reconnecting…"),
    ("unreachable", "节点没有响应"),
    ("unreachable", "The node is not answering"),
    ("offline", "手机没有网络"),
    ("offline", "The phone has no network"),
)

MIN_RUN_SECONDS = 600
MIN_BLIPS = 2
# `SSE_IDLE_TIMEOUT_MS` is 45s; a stall that only just crosses it can still be
# absorbed by the first retry. Twice the bound leaves room for the retry that
# paints the band, so the control case is about the rule, not a race.
MIN_STALL_SECONDS = 90
# A restarted daemon accepts its first stream retry a second or two later, and
# the app's second retry is the one that paints. An episode starting just after
# the restart phase closed still belongs to that restart.
RESTART_GRACE_S = 15


def banner_in(texts):
    """Which banner, if any, the visible accessibility texts carry."""
    for kind, needle in BANNER_PHRASES:
        if any(needle in text for text in texts):
            return kind
    return None


def _sample_banner(sample):
    """The banner a sample observed.

    A mounted element can be off screen: the band is the list header, so a
    list scrolled past it still carries its text in the hierarchy. The sampler
    records the frame-filtered texts as `visible_texts`; a banner there is an
    observation, one only in `texts` is not. Older payloads and the hermetic
    fixtures carry just `texts`.
    """
    texts = sample.get("visible_texts")
    if texts is None:
        texts = sample.get("texts") or []
    return banner_in(texts)


def _count_marker(sample, marker):
    return sum(1 for text in sample.get("texts") or [] if marker in text)


def _in_window(sample, phase):
    return phase["start_s"] <= sample["t_s"] <= phase["end_s"]


def _episodes(samples):
    """Contiguous runs of banner samples, in time order.

    A sample whose hierarchy call failed is unknown, not quiet: it neither
    opens nor closes an episode, so one slow driver call cannot split one
    banner into two.
    """
    episodes = []
    current = None
    for sample in samples:
        if sample.get("error"):
            continue
        banner = sample["banner"]
        if banner is None:
            if current is not None:
                current["cleared_s"] = sample["t_s"]
                episodes.append(current)
                current = None
            continue
        if current is None:
            current = {
                "start_s": sample["t_s"],
                "end_s": sample["t_s"],
                "kinds": set(),
            }
        current["end_s"] = sample["t_s"]
        current["kinds"].add(banner)
    if current is not None:
        current["cleared_s"] = None
        episodes.append(current)
    for episode in episodes:
        episode["kinds"] = sorted(episode["kinds"])
    return episodes


def _phase_of(t_s, phases):
    for phase in phases:
        if phase["start_s"] <= t_s <= phase["end_s"]:
            return phase
    return None


def _int_after_seq(request):
    target = request.get("target") or ""
    if not target.startswith("/api/events"):
        return None
    _, _, query = target.partition("?")
    for part in query.split("&"):
        key, _, value = part.partition("=")
        if key == "after_seq":
            try:
                return int(value)
            except ValueError:
                return None
    return None


def classify(soak):
    """Return the verdict dict for one soak.json payload."""
    reasons = []
    phases = sorted(soak.get("phases") or [], key=lambda p: p["start_s"])
    samples = sorted(soak.get("samples") or [], key=lambda s: s["t_s"])
    requests = sorted(soak.get("stream_requests") or [], key=lambda r: r["t_s"])
    markers = list(soak.get("transcript_markers") or [])
    live_edges = list(soak.get("transcript_live_edge_markers") or [])

    if not phases or not samples:
        return {"ok": False, "reasons": ["no phases or samples in soak.json"]}

    blips = [p for p in phases if p.get("kind") == "blip"]
    stalls = [p for p in phases if p.get("kind") == "stall"]
    restarts = [p for p in phases if p.get("kind") == "restart"]

    # 1. The run covers the planned phases at real wall-clock length.
    duration = samples[-1]["t_s"] - samples[0]["t_s"]
    if duration < MIN_RUN_SECONDS:
        reasons.append(
            f"run is {duration:.0f}s, under the {MIN_RUN_SECONDS}s ten-minute floor"
        )
    if len(blips) < MIN_BLIPS:
        reasons.append(f"run has {len(blips)} short blip(s), needs {MIN_BLIPS}")
    if len(stalls) != 1:
        reasons.append(f"run has {len(stalls)} long stall(s), needs exactly 1")
    if not restarts:
        reasons.append("run has no hard restart")
    for stall in stalls:
        length = stall["end_s"] - stall["start_s"]
        if length < MIN_STALL_SECONDS:
            reasons.append(
                f"stall is {length:.0f}s, under the {MIN_STALL_SECONDS}s bound "
                "that outlives the 45s idle timeout plus a retry"
            )
    for phase in phases:
        if phase.get("error"):
            reasons.append(f"{phase['name']}: {phase['error']}")

    # 2. Banner episodes.
    for sample in samples:
        sample["banner"] = _sample_banner(sample)
    episodes = _episodes(samples)

    allowed = set(id(p) for p in stalls + restarts)
    restart_windows = [
        (phase["end_s"], phase["end_s"] + RESTART_GRACE_S) for phase in restarts
    ]
    stall_episodes = []
    for episode in episodes:
        owner = _phase_of(episode["start_s"], phases)
        if owner is not None and id(owner) in allowed:
            if owner.get("kind") == "stall":
                stall_episodes.append(episode)
            continue
        if any(start <= episode["start_s"] <= end for start, end in restart_windows):
            continue
        where = owner["name"] if owner else "outside every phase"
        reasons.append(
            "reconnect banner ("
            + "/".join(episode["kinds"])
            + f") appeared during {where} at {episode['start_s']:.0f}s; "
            "only a stall past the stream bound may paint it"
        )

    # 2a. A short blip is shorter than the idle bound: the live stream is never
    # aborted, so any banner sample inside its window is a finding.
    for blip in blips:
        painted = [
            sample
            for sample in samples
            if _in_window(sample, blip)
            and not sample.get("error")
            and sample["banner"] is not None
        ]
        if painted:
            reasons.append(
                f"{blip['name']}: a {blip['end_s'] - blip['start_s']:.0f}s blip "
                "painted a reconnect banner at "
                + ", ".join(f"{s['t_s']:.0f}s" for s in painted[:3])
            )

    # 2b. The control case: the long stall must be seen, once, and cleared.
    if len(stalls) == 1:
        stall = stalls[0]
        if not stall_episodes:
            reasons.append(
                "the long stall produced no banner sample: the harness is blind, "
                "so the run is not evidence"
            )
        elif len(stall_episodes) > 1:
            reasons.append(
                f"the long stall produced {len(stall_episodes)} banner episodes, "
                "not one"
            )
        else:
            episode = stall_episodes[0]
            if episode.get("cleared_s") is None:
                reasons.append("the stall's banner never cleared")
            else:
                later_quiet = [
                    sample
                    for sample in samples
                    if sample["t_s"] > episode["cleared_s"]
                    and sample["banner"] is None
                    and not sample.get("error")
                    and _phase_of(sample["t_s"], phases) is not None
                    and _phase_of(sample["t_s"], phases).get("kind")
                    in ("recover", "restart")
                ]
                if not later_quiet:
                    reasons.append(
                        "no quiet sample after the stall's banner cleared in a "
                        "recovery phase"
                    )

    # Every episode must end by the run's last sample; an uncleared episode is
    # caught per-stall above, and this covers a restart episode that never rose.
    for episode in episodes:
        if episode.get("cleared_s") is None:
            reasons.append(
                "a reconnect banner was still up at the end of the run "
                f"(raised at {episode['start_s']:.0f}s)"
            )

    # 3. Reconnects resume after the last applied event. A short blip is
    # expected to keep the live stream open, so it only fails when a reconnect
    # did happen with the wrong cursor; a stall/restart must produce evidence.
    for phase in stalls + restarts + blips:
        expected = phase.get("expected_after_seq")
        if not isinstance(expected, int) or expected <= 0:
            reasons.append(
                f"{phase['name']}: no expected_after_seq was recorded, so the "
                "resume cursor cannot be checked"
            )
            continue
        window_end = phase["end_s"]
        following = next(
            (later for later in phases if later["start_s"] >= phase["end_s"]),
            None,
        )
        if following is not None and following.get("kind") == "recover":
            window_end = following["end_s"]
        opened = [
            request
            for request in requests
            if phase["start_s"] <= request["t_s"] <= window_end
            and (request.get("target") or "").startswith("/api/events")
        ]
        if not opened:
            if phase.get("kind") != "blip":
                reasons.append(
                    f"{phase['name']}: no /api/events request was observed in its "
                    "window; the resume cursor has no evidence"
                )
            continue
        for request in opened:
            seq = _int_after_seq(request)
            if seq is None or seq == 0:
                reasons.append(
                    f"{phase['name']}: a reconnect requested "
                    f"{request.get('target')!r} without after_seq; a resume from "
                    "0 replays the whole log"
                )
            elif seq != expected:
                reasons.append(
                    f"{phase['name']}: a reconnect resumed after seq {seq}, but "
                    f"the last applied event was {expected}"
                )

    disruption_windows = [
        (phase["start_s"], phase["end_s"]) for phase in stalls + restarts + blips
    ]
    for request in requests:
        if not (request.get("target") or "").startswith("/api/events"):
            continue
        if any(start <= request["t_s"] <= end for start, end in disruption_windows):
            continue
        seq = _int_after_seq(request)
        if seq is None or seq == 0:
            reasons.append(
                f"a reconnect at {request['t_s']:.0f}s outside every disruption "
                "resumed without after_seq; a resume from 0 replays the whole log"
            )

    # 4. The transcript keeps every seeded answer exactly once.
    if not markers:
        reasons.append("soak.json names no transcript marker")
    else:
        for marker in markers:
            baseline_samples = [
                sample
                for sample in samples
                if sample["t_s"] < min(
                    (p["start_s"] for p in phases if p.get("kind") != "settle"),
                    default=samples[-1]["t_s"] + 1,
                )
            ]
            # A failed poll is unknown, not a zero: on 2026-12-04 the
            # sampler's first 16 hierarchy probes were killed at the 15s bound
            # during the baseline, while the transcript was on screen. Reading
            # those empty samples as a closed transcript sends the operator to
            # the wrong surface; name the blind baseline instead.
            seen = [
                sample
                for sample in baseline_samples
                if not sample.get("error") or sample.get("texts")
            ]
            if not seen:
                reasons.append(
                    f"the baseline was blind: none of {len(baseline_samples)} "
                    "samples before the first disruption saw the transcript"
                )
                continue
            counts = [_count_marker(sample, marker) for sample in seen]
            baseline = max(counts) if counts else 0
            if baseline < 1:
                reasons.append(
                    f"marker {marker!r} never appeared before the first "
                    "disruption; the transcript was not open"
                )
                continue
            # The live edge has its own pre-disruption baseline: the final
            # row may only come on screen once the pane follows the answer, so
            # absence before the disruption is not a loss. When no baseline
            # sample carried it, the answer's multiplicity is the marker
            # baseline measured on the same tree (RN duplicates each Text),
            # not 1: one answer must not read as a duplicate.
            edge_baseline = max(
                (
                    sum(_count_marker(sample, edge) for edge in live_edges)
                    for sample in baseline_samples
                ),
                default=0,
            )
            expected_edge = edge_baseline or baseline
            disrupted = min(
                (p["start_s"] for p in phases if p.get("kind") != "settle"),
                default=samples[-1]["t_s"] + 1,
            )
            for sample in samples:
                if sample["t_s"] < disrupted or sample.get("error"):
                    continue
                count = _count_marker(sample, marker)
                if count > baseline:
                    reasons.append(
                        f"marker {marker!r} appears {count} times at "
                        f"{sample['t_s']:.0f}s, up from {baseline}: a "
                        "reconnect duplicated the answer"
                    )
                    break
                edge_count = sum(_count_marker(sample, edge) for edge in live_edges)
                # A second copy of the answer's final row doubles its own
                # multiplicity, so a count above `expected_edge` is a
                # duplicate delivery, not a scroll.
                if live_edges and edge_count > expected_edge:
                    reasons.append(
                        f"marker {marker!r}: its live edge appears "
                        f"{edge_count} times at {sample['t_s']:.0f}s, up from "
                        f"{expected_edge}: a reconnect duplicated the answer"
                    )
                    break
                owner = _phase_of(sample["t_s"], phases)
                # The answer's first line can scroll out of the visible tree;
                # if its final row is on screen, the turn survived and only the
                # viewport moved. A real loss takes the live edge with it.
                at_live_edge = bool(live_edges) and (
                    edge_count == edge_baseline if edge_baseline else edge_count >= 1
                )
                if (
                    count < baseline
                    and not at_live_edge
                    and sample["banner"] is None
                    and owner is not None
                    and owner.get("kind") in ("recover", "restart")
                ):
                    reasons.append(
                        f"marker {marker!r} is missing at {sample['t_s']:.0f}s "
                        f"after recovery (was {baseline}): a reconnect lost it"
                    )
                    break

    verdict = {
        "ok": not reasons,
        "reasons": reasons,
        "duration_s": round(duration, 1),
        "phases": {
            "blips": len(blips),
            "stalls": len(stalls),
            "restarts": len(restarts),
        },
        "banner_episodes": [
            {
                "start_s": round(episode["start_s"], 1),
                "end_s": round(episode["end_s"], 1),
                "cleared_s": (
                    None
                    if episode.get("cleared_s") is None
                    else round(episode["cleared_s"], 1)
                ),
                "kinds": episode["kinds"],
            }
            for episode in episodes
        ],
    }
    return verdict


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("soak_json", type=Path)
    parser.add_argument(
        "--quiet", action="store_true", help="print nothing; only the exit code"
    )
    args = parser.parse_args(argv)
    try:
        payload = json.loads(args.soak_json.read_text())
    except (OSError, json.JSONDecodeError) as error:
        print(f"soak.py: {args.soak_json}: {error}", file=sys.stderr)
        return 2
    verdict = classify(payload)
    if not args.quiet:
        print(json.dumps(verdict, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if verdict["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
