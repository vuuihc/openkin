#!/usr/bin/env python3
"""Tests for the imported-session fixture in scripts/journeys_seed.py.

Run directly: `python3 -B scripts/journeys-seed-imported.test.py`. Hermetic: a
fake Api records every call, and the transcript lands under a temp dir this
test owns. No daemon, no network, and the operator's own ~/.claude is never a
target — refusing it is one of the behaviours under test.

Why the operator home is read from the password database and not `~`: the walk
this fixture serves boots its daemon with HOME=$(mktemp -d) and passes that same
directory as KIN_SEED_CLAUDE_HOME, so os.path.expanduser("~") IS the throwaway
home there. Comparing against it would refuse the one configuration that is
safe. The fixture must refuse the account's real home (and anything outside the
temp directory) while accepting a temp HOME the daemon really uses.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SCRIPTS)
import journeys_seed as seed  # noqa: E402


class FakeApi:
    """Records calls; the imported row appears only after the import POST."""

    def __init__(self, imported=None, import_status=200, import_body=None):
        self.calls = []
        self.rows = []
        self.imported = imported
        self.import_status = import_status
        self.import_body = (
            import_body
            if import_body is not None
            else {"imported": 1, "providers": {"claude-code": 1}}
        )

    def call(self, method, path, body=None):
        self.calls.append(
            (method, path, json.loads(json.dumps(body)) if body is not None else None)
        )
        if method == "POST" and path == "/api/agent-sessions/import":
            if self.import_status == 200 and self.imported is not None:
                if not any(row.get("id") == self.imported["id"] for row in self.rows):
                    self.rows.append(dict(self.imported))
            return self.import_status, self.import_body
        if method == "GET" and path.startswith("/api/agent-sessions"):
            return 200, [dict(row) for row in self.rows]
        return 404, {"error": f"unexpected {method} {path}"}

    def posts(self):
        return [call for call in self.calls if call[0] == "POST"]

    def reads(self):
        return [call for call in self.calls if call[0] == "GET"]


# Literal, so this suite imports against an unmodified tree and each case fails
# on the missing helper (a per-test FAIL that names the case) rather than on a
# module-level AttributeError. The seed's constants must agree; the assertions
# below read them.
ENV = "KIN_SEED_CLAUDE_HOME"


def imported_row():
    return {
        "id": "session-imported-1",
        "external_ref": seed.IMPORTED_SESSION_ID,
        "title": seed.IMPORTED_TITLE,
        "cwd": "/tmp/kin-seed-imported-workspace",
        "agent_id": "claude-code",
        "device_id": "self",
    }


@contextlib.contextmanager
def imported_home(value=None, unset=False):
    """Set (or remove) KIN_SEED_CLAUDE_HOME for one test and restore it after."""
    previous = os.environ.get(ENV)
    if unset:
        os.environ.pop(ENV, None)
    else:
        os.environ[ENV] = value
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop(ENV, None)
        else:
            os.environ[ENV] = previous


def run_seed(api):
    """Run the fixture and return (printed output, its target tuple or None)."""
    report = seed.Report(False)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        target = seed.seed_imported(api, report)
    return out.getvalue(), target


def transcripts(home):
    """Every transcript under home/.claude/projects, absolute, regardless of slug."""
    found = []
    projects = os.path.join(home, ".claude", "projects")
    for root, _dirs, names in os.walk(projects):
        for name in names:
            if name.endswith(".jsonl"):
                found.append(os.path.join(root, name))
    return found


class ImportedSessionFixtureTest(unittest.TestCase):
    def test_imported_fixture_writes_a_catalog_readable_record(self):
        """The file is the shape the claude-code catalog scans, under .claude/projects.

        The catalog resolves a session from the record's sessionId and cwd, turns
        the first user text (or customTitle) into the row title, and skips a path
        under subagents/. Each of those is asserted here; a transcript the
        catalog cannot read would leave the phone list's imported group empty
        even though the seed "succeeded".
        """
        with tempfile.TemporaryDirectory() as home, imported_home(home):
            api = FakeApi(imported=imported_row())
            out, target = run_seed(api)
            self.assertIsNotNone(target, out)
            files = transcripts(home)
            self.assertEqual(len(files), 1, files)
            rel = os.path.relpath(files[0], home)
            parts = rel.split(os.sep)
            self.assertNotIn("subagents", parts)
            self.assertNotIn("tool-results", parts)
            self.assertEqual(parts[:2], [".claude", "projects"])
            # The catalog keys the row by the file's sessionId ref, so the file
            # name is the ref a later read-back can match.
            stem = os.path.splitext(os.path.basename(files[0]))[0]
            self.assertEqual(stem, seed.IMPORTED_SESSION_ID)
            with open(files[0], encoding="utf-8") as fh:
                raw = fh.read()
            records = [json.loads(line) for line in raw.splitlines() if line.strip()]
            self.assertTrue(records)
            for record in records:
                self.assertEqual(record["sessionId"], seed.IMPORTED_SESSION_ID)
                self.assertEqual(record["cwd"], records[0]["cwd"])
                self.assertTrue(record["cwd"])
            self.assertEqual({record["type"] for record in records}, {"user", "assistant"})
            for record in records:
                self.assertEqual(record["message"]["role"], record["type"])
            self.assertTrue(
                any(record.get("customTitle") == seed.IMPORTED_TITLE for record in records)
            )
            # A second run rewrites the same one file instead of adding a row.
            run_seed(FakeApi(imported=imported_row()))
            self.assertEqual(transcripts(home), files)
            with open(files[0], encoding="utf-8") as fh:
                self.assertEqual(fh.read(), raw)

    def test_imported_fixture_posts_the_import_and_reports_the_target(self):
        with tempfile.TemporaryDirectory() as home, imported_home(home):
            api = FakeApi(imported=imported_row())
            out, target = run_seed(api)
            row = imported_row()
            self.assertEqual(target, (row["id"], row["title"]))
            self.assertIn(
                f"imported target session={row['id']} title={row['title']}",
                out,
            )
            posts = api.posts()
            self.assertEqual(len(posts), 1, api.calls)
            method, path, body = posts[0]
            self.assertEqual(path, "/api/agent-sessions/import")
            self.assertIn(body.get("device_id"), (None, "", "self"))
            self.assertEqual(body.get("agents"), ["claude-code"])
            # The confirmation is a read after the import, not the POST's own
            # count: only a row really in the list puts the group on the phone.
            calls = api.calls
            import_at = calls.index(posts[0])
            reads_after = [
                i
                for i, call in enumerate(calls)
                if call[0] == "GET" and call[1].startswith("/api/agent-sessions") and i > import_at
            ]
            self.assertTrue(reads_after, calls)

    def test_imported_fixture_skips_without_the_home_env(self):
        with tempfile.TemporaryDirectory() as home:
            previous = os.environ.get("HOME")
            # Run from inside the fixture's own temp dir: with the missing-env
            # guard deleted, expanduser("") resolves to the cwd, and only a cwd
            # under the temp root gets past the separate temp-directory guard to
            # write a transcript (and report a target) where this test can see it.
            cwd = os.getcwd()
            os.environ["HOME"] = home
            os.chdir(home)
            try:
                with imported_home(unset=True):
                    api = FakeApi(imported=imported_row())
                    out, target = run_seed(api)
            finally:
                os.chdir(cwd)
                if previous is None:
                    os.environ.pop("HOME", None)
                else:
                    os.environ["HOME"] = previous
            self.assertIsNone(target)
            self.assertIn(f"{ENV} is not set", out)
            self.assertEqual(api.calls, [])
            # Nothing may be written even under the HOME the daemon would use.
            self.assertEqual(os.listdir(home), [])

    def test_imported_fixture_refuses_a_home_that_is_the_operator_home(self):
        with tempfile.TemporaryDirectory() as home, imported_home(home):
            with mock.patch.object(seed, "_operator_home", return_value=home):
                api = FakeApi(imported=imported_row())
                out, target = run_seed(api)
            self.assertIsNone(target)
            self.assertIn("skip imported:", out)
            self.assertIn("operator home", out)
            self.assertEqual(api.calls, [])
            self.assertEqual(os.listdir(home), [])

    def test_imported_fixture_refuses_a_home_outside_the_temp_dir(self):
        outside = os.path.join(os.path.sep, "kin-seed-not-a-temp-home")
        with imported_home(outside):
            api = FakeApi(imported=imported_row())
            out, target = run_seed(api)
        self.assertIsNone(target)
        self.assertIn("skip imported:", out)
        self.assertIn("temp", out)
        self.assertEqual(api.calls, [])
        self.assertFalse(os.path.exists(outside))

    def test_imported_fixture_skips_when_the_import_reports_an_error(self):
        with tempfile.TemporaryDirectory() as home, imported_home(home):
            api = FakeApi(
                import_body={"imported": 0, "errors": {"claude-code": "catalog unavailable"}}
            )
            out, target = run_seed(api)
            self.assertIsNone(target)
            self.assertIn("skip imported:", out)
            self.assertIn("catalog unavailable", out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
