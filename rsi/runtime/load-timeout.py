#!/usr/bin/env python3
"""load-timeout.py <gate-log> [...] — is every failure this gate log reports a load timeout?

The merge lane replays a gate that failed ONLY on the wall-clock shape once on the same
tree, quieter, before the failure spends a rework attempt (AGENTS.md #15). This is the one
classifier both merge paths use; gate.sh stays a pure judge.

Exit 0 and print `LOAD_TIMEOUT <shapes...>` only when the log carries at least one failure
line and every failure line matches:
  rc=124, "not reached", "timed out"/"test timed out", "signal: killed",
  "hanging worker was not started", or "was not started" on a `case_` line.

Exit 1 with `SEMANTIC <line>` for an assertion/compile/test failure, `UNKNOWN <line>` for a
failure-shaped line that is neither (fail closed: a log we cannot classify is never
replayed), or `NO_FAILURE <reason>` when nothing failure-shaped was found. A unittest
`FAILED (…)` summary is not a failure of its own when the same log already classified the
`case_` timeout it summarizes; otherwise it is UNKNOWN.
"""
import re
import sys

# The gate's own structural lines say nothing about the branch: step headers, the step
# summary (`FAIL: check (see …)`), the final verdict, scope/diff banners.
STRUCTURAL = [
    re.compile(r'^GATE_RESULT='),
    re.compile(r'^--- [\w.-]+$'),
    re.compile(r'^ok: '),
    re.compile(r'^env: '),
    re.compile(r'^FAIL: [\w.-]+ \(see .*\)$'),
    re.compile(r'^changed files: '),
    re.compile(r'^diff size: '),
    re.compile(r'^scope: '),
    re.compile(r'^(?:leaf UI slice|shared/full UI test run|checking \d+ changed UI file)'),
    re.compile(r'^PASS '),
    # `FAIL <job>` is check.sh's/job_shell_test's summary header, not a test failure: the case
    # failure that follows it (`FAIL <case>: ...`) is classified on its own line.
    re.compile(r'^FAIL [\w-]+$'),
    re.compile(r'^\s*$'),
]

TIMEOUT = [
    (re.compile(r'\brc=124\b'), 'rc=124'),
    # `rc=124` is the only load exit (test-lane-dogfood-report.sh:193, printed at :197), so a
    # `not reached` line carrying a different exit code (`FAIL case_x: dispatch not reached
    # (rc=1; )`) is a real failure: the non-124 rc= wins and the line falls through to UNKNOWN,
    # never the replay.
    (re.compile(r'\bnot reached\b(?![^\n]*\brc=(?!124\b)[0-9]+\b)'), 'not reached'),
    (re.compile(r'\btest timed out\b'), 'test timed out'),
    (re.compile(r'\btimed out\b'), 'timed out'),
    (re.compile(r'\bsignal: killed\b'), 'signal: killed'),
    (re.compile(r'hanging worker was not started'), 'hanging worker was not started'),
    (re.compile(r'case_\w+:.*\bwas not started\b'), 'was not started'),
]

SEMANTIC = [
    re.compile(r'\bAssertionError\b'),
    re.compile(r'\berror TS\d+\b'),
    re.compile(r'^\s*(?:✗|×)\s'),
    re.compile(r'^not ok\b'),
    re.compile(r'^--- FAIL:'),
    re.compile(r'^FAIL\s+\S+\.(?:test|spec)\.'),
    re.compile(r'\bFailed Tests\b'),
    re.compile(r'\bTest Files\b.*\bfailed\b'),
    re.compile(r'\b(?:panic|fatal error):'),
    re.compile(r'\b(?:SyntaxError|TypeError|ReferenceError|RangeError)\b'),
    re.compile(r'\bexpected\b.*\bgot\b'),
    # A Python unittest error header (`ERROR: test_a (x.y.T)`) is a real failure of its own.
    re.compile(r'\bERROR: test_'),
]

# Failure-shaped but neither a timeout nor a recognized assertion: a non-124 exit code, a
# bare kill/abort, a compile error we do not name. Never replay these.
UNKNOWN = [
    re.compile(r'\brc=[1-9][0-9]*\b'),
    re.compile(r'\b(?:killed|aborted|segfault)\b'),
    re.compile(r'\b(?:FAILED|FAILURE)\b'),
]

# gate.sh copies a timed-out shell-test step's unittest tail into the gate log. That
# `FAILED (errors=1)` summary describes the same step as the `case_` timeout line above it, so
# it is not a second failure — but only those `case_` shapes license the exemption. A log
# cropped to a traceback (`TimeoutExpired ... timed out after 20 seconds`) plus the summary is a
# real failure, and an `ERROR: test_` header is SEMANTIC on its own line.
FAILED_SUMMARY = re.compile(r'^FAILED \(.*\)$')
SUMMARY_TIMEOUT = ('rc=124', 'not reached', 'was not started', 'hanging worker was not started')


def classify(line):
    for rx in STRUCTURAL:
        if rx.search(line):
            return 'structural', None
    for rx in SEMANTIC:
        if rx.search(line):
            return 'semantic', line.strip()
    for rx, name in TIMEOUT:
        if rx.search(line):
            return 'timeout', name
    for rx in UNKNOWN:
        if rx.search(line):
            return 'unknown', line.strip()
    return 'neutral', None


def main(argv):
    if len(argv) < 2:
        print('usage: load-timeout.py <gate-log> [...]', file=sys.stderr)
        return 2
    shapes = []
    for path in argv[1:]:
        try:
            with open(path, 'r', errors='replace') as fh:
                lines = fh.read().splitlines()
        except OSError as exc:
            print('NO_FAILURE unreadable log %s: %s' % (path, exc))
            return 1
        case_timeout_seen = False
        for line in lines:
            kind, detail = classify(line)
            if kind == 'semantic':
                print('SEMANTIC %s' % detail)
                return 1
            if kind == 'unknown':
                # The summary is neutral only when this log already classified the `case_`
                # timeout it summarizes; otherwise it is the one line that names the failure.
                if FAILED_SUMMARY.search(line) and case_timeout_seen:
                    continue
                print('UNKNOWN %s' % detail)
                return 1
            if kind == 'timeout':
                if detail in SUMMARY_TIMEOUT:
                    case_timeout_seen = True
                if detail not in shapes:
                    shapes.append(detail)
    if not shapes:
        print('NO_FAILURE no timeout-shaped failure line in the log')
        return 1
    print('LOAD_TIMEOUT %s' % ' '.join(shapes))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
