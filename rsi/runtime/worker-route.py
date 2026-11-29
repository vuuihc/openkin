#!/usr/bin/env python3
"""Resolve a brief's worker route: `codex` or `deepseek`.

Usage: worker-route.py --brief <path> --state <dir>

A brief may carry one line `Worker route: codex` (value case-insensitive,
surrounding spaces ignored). Any other value — and an absent, empty or
unreadable brief — routes to `deepseek`, the standing worker model. A
`<state>/sol-limited-until` epoch in the future means the ChatGPT allowance is
exhausted, so a Codex route falls back to `deepseek` and says `sol-limited` on
stderr.

Prints exactly one word on stdout and always exits 0: a routing decision is not
an error. Stdlib only, no repo imports, no network, no model call.
"""
from __future__ import annotations

import os
import re
import sys
import time

MARKER = re.compile(r"^\s*Worker route:\s*(\S*)\s*$", re.IGNORECASE)


def arg(argv: list[str], name: str) -> str:
    for i, value in enumerate(argv[:-1]):
        if value == name:
            return argv[i + 1]
    return ""


def marker_route(path: str) -> str:
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                m = MARKER.match(line)
                if m:
                    return "codex" if m.group(1).strip().lower() == "codex" else "deepseek"
    except OSError:
        return "deepseek"
    return "deepseek"


def limited_until(state: str) -> int:
    try:
        with open(os.path.join(state, "sol-limited-until"), encoding="utf-8") as fh:
            return int(fh.read().strip() or "0")
    except (OSError, ValueError):
        return 0


def resolve(brief: str, state: str, now: int | None = None) -> str:
    if marker_route(brief) != "codex":
        return "deepseek"
    until = limited_until(state)
    if until > (now if now is not None else int(time.time())):
        sys.stderr.write(f"worker-route: sol-limited until {until}; falling back to deepseek\n")
        return "deepseek"
    return "codex"


def main(argv: list[str]) -> int:
    brief = arg(argv, "--brief")
    state = arg(argv, "--state") or os.environ.get("RSI_STATE") or os.environ.get("STATE") or ""
    try:
        route = resolve(brief, state)
    except Exception as exc:  # never turn a routing decision into a failed dispatch
        sys.stderr.write(f"worker-route: {exc}; falling back to deepseek\n")
        route = "deepseek"
    sys.stdout.write(route + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
