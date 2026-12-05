import contextlib
import fcntl
import json
import os
import signal
import subprocess
import tempfile
import unittest
from pathlib import Path

from ops.rsi import runner


class RunnerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "repo"
        self.wt = Path(self.tmp.name) / "wt"
        self.lock = Path(self.tmp.name) / "rsi.lock"
        self.root.mkdir(parents=True)
        self._git("init", "-b", "main")
        self._git("config", "user.email", "test@example.com")
        self._git("config", "user.name", "Tester")

        (self.root / "ops/rsi/prompts").mkdir(parents=True)
        for src_name in ("heavy.sh",):
            dst = self.root / "ops/rsi" / src_name
            dst.write_text((Path(__file__).parent / src_name).read_text(encoding="utf-8"), encoding="utf-8")
            dst.chmod(0o755)
        (self.root / "ops/rsi/prompts/sprint.md").write_text("Sprint prompt\n", encoding="utf-8")
        (self.root / "ops/rsi/prompts/polish.md").write_text("Polish prompt\n", encoding="utf-8")
        (self.root / "ops/rsi/BACKLOG.md").write_text("- [x] done item\n- [ ] build widget\n", encoding="utf-8")
        (self.root / "ops/rsi/FEEDBACK.md").write_text("- [ ] polish header\n", encoding="utf-8")
        (self.root / ".gitignore").write_text("ops/rsi/runs/\nnode_modules\n", encoding="utf-8")
        self.stub = Path(self.tmp.name) / "stub_agent.sh"
        self._write_stub("echo ok > widget.txt")
        self._write_config(mode="off", timeout_sec=10)
        (self.root / "ops/rsi/state.json").write_text(json.dumps({
            "paused": False, "pause_reason": "", "consecutive_failures": 0,
            "active_pid": None, "active_item": None, "last_run": None, "history": [],
        }), encoding="utf-8")
        self._git("add", "-A")
        self._git("commit", "-m", "init")
        self._prev_lock = os.environ.get("OPENKIN_RSI_LOCK")
        self._prev_heavy = os.environ.get("OPENKIN_HEAVY_LOCK")
        self._prev_notify = os.environ.get("OPENKIN_RSI_NO_NOTIFY")
        os.environ["OPENKIN_RSI_LOCK"] = str(self.lock)
        os.environ["OPENKIN_HEAVY_LOCK"] = str(Path(self.tmp.name) / "heavy.lock")
        os.environ["OPENKIN_RSI_NO_NOTIFY"] = "1"

    def tearDown(self) -> None:
        for key, prev in (
            ("OPENKIN_RSI_LOCK", self._prev_lock),
            ("OPENKIN_HEAVY_LOCK", self._prev_heavy),
            ("OPENKIN_RSI_NO_NOTIFY", self._prev_notify),
        ):
            if prev is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = prev
        self.tmp.cleanup()

    def _git(self, *args: str) -> None:
        subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True, text=True)

    def _write_stub(self, body: str) -> None:
        self.stub.write_text(f"#!/usr/bin/env bash\nset -e\n{body}\n", encoding="utf-8")
        self.stub.chmod(0o755)

    def _write_config(self, mode: str, timeout_sec: int, check_cmd: str = "true") -> None:
        cfg = {
            "mode": mode, "max_concurrent": 1, "max_consecutive_failures": 2,
            "repo_root": str(self.root), "worktree_root": str(self.wt),
            "agent_cmd": [str(self.stub)],
            "sprint": {"timeout_sec": timeout_sec, "check_cmd": check_cmd, "auto_merge_main": True,
                       "prompt_file": "ops/rsi/prompts/sprint.md", "queue_file": "ops/rsi/BACKLOG.md"},
            "polish": {"timeout_sec": timeout_sec, "check_cmd": check_cmd, "auto_merge_main": False,
                       "prompt_file": "ops/rsi/prompts/polish.md", "queue_file": "ops/rsi/FEEDBACK.md"},
        }
        (self.root / "ops/rsi/config.json").write_text(json.dumps(cfg), encoding="utf-8")

    def test_off_and_paused_noop(self) -> None:
        self.assertEqual(runner.main(["--root", str(self.root), "tick"]), 0)
        runner.main(["--root", str(self.root), "mode", "sprint"])
        runner.main(["--root", str(self.root), "pause", "wait"])
        self.assertEqual(runner.main(["--root", str(self.root), "tick"]), 0)
        self.assertFalse((self.root / "widget.txt").exists())

    def test_queue_selection_and_dry_run(self) -> None:
        runner.main(["--root", str(self.root), "mode", "polish"])
        _, items_done = runner.parse_queue(self.root / "ops/rsi/BACKLOG.md")
        self.assertEqual(items_done, 1)
        self.assertEqual(runner.main(["--root", str(self.root), "tick", "--dry-run"]), 0)
        self.assertFalse(self.wt.exists())

    def test_two_failures_auto_pause(self) -> None:
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="false")
        self._git("commit", "-am", "fail check")
        self._write_stub("echo x > a.txt")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 1)
        self.assertFalse(json.loads((self.root / "ops/rsi/state.json").read_text())["paused"])
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 1)
        st = json.loads((self.root / "ops/rsi/state.json").read_text())
        self.assertTrue(st["paused"])
        self.assertEqual(st["consecutive_failures"], 2)

    def test_flock_exclusion_on_tick(self) -> None:
        runner.main(["--root", str(self.root), "mode", "sprint"])
        with self.lock.open("w") as fh:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                self.assertEqual(runner.main(["--root", str(self.root), "tick"]), 0)
                self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 1)
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)

    def test_timeout_kills_process_group(self) -> None:
        pid_file = Path(self.tmp.name) / "child.pid"
        self._write_config(mode="sprint", timeout_sec=1)
        self._write_stub(f"sleep 30 & echo $! > {pid_file}; wait")
        self._git("commit", "-am", "timeout cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 1)
        cpid = int(pid_file.read_text().strip())
        with contextlib.suppress(ProcessLookupError):
            os.kill(cpid, 0)
            self.fail(f"grandchild {cpid} survived timeout killpg")

    def test_happy_path_run_once_merges_and_checks_off(self) -> None:
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="true")
        self._git("commit", "-am", "happy cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 0)
        self.assertEqual((self.root / "widget.txt").read_text().strip(), "ok")
        self.assertIn("- [x] build widget", (self.root / "ops/rsi/BACKLOG.md").read_text())
        self.assertEqual(list(self.wt.glob("*")), [])

    def test_worktree_links_node_modules_and_preserves_target(self) -> None:
        tracked = self.root / "ui/package.json"
        tracked.parent.mkdir(parents=True, exist_ok=True)
        tracked.write_text("{}\n", encoding="utf-8")
        pkg = self.root / "ui/node_modules/pkg.txt"
        pkg.parent.mkdir(parents=True)
        pkg.write_text("keep\n", encoding="utf-8")
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="test -f ui/node_modules/pkg.txt")
        self._git("add", "ui/package.json")
        self._git("commit", "-am", "link node_modules cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 0)
        self.assertEqual(pkg.read_text().strip(), "keep")

    def test_stream_json_updates_status_md_and_live_log(self) -> None:
        cfg_path = self.root / "ops/rsi/config.json"
        self._write_stub(
            "printf '%s\\n' "
            "'{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"s1\",\"model\":\"claude-test\"}' "
            "'{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"tool_use\",\"name\":\"Read\",\"input\":{\"file_path\":\"a.ts\"}}]}}' "
            "'{\"type\":\"result\",\"is_error\":false,\"result\":\"done widget\"}' && echo ok > widget.txt"
        )
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="true")
        cfg = json.loads(cfg_path.read_text())
        cfg["agent_cmd"] = [str(self.stub), "--verbose", "--output-format", "stream-json"]
        cfg_path.write_text(json.dumps(cfg))
        self._git("commit", "-am", "stream-json cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 0)
        st = json.loads((self.root / "ops/rsi/state.json").read_text())
        log_txt = Path(st["last_run"]["log"]).read_text()
        self.assertIn("工具: Read a.ts", log_txt)
        self.assertIn("done widget", log_txt)
        status_txt = (self.root / "ops/rsi/STATUS.md").read_text()
        self.assertIn("OpenKin RSI 进度状态 — 空闲", status_txt)
        self.assertIn("+08:00", status_txt)
        self.assertIn("build widget", status_txt)

    def test_heavy_lock_isolated_from_outer_lock(self) -> None:
        outer_lock = Path(self.tmp.name) / "outer-heavy.lock"
        outer_lock.mkdir()
        (outer_lock / "pid").write_text(str(os.getpid()))
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="true")
        self._git("commit", "-am", "outer heavy lock cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 0)
        self.assertTrue(outer_lock.is_dir())

    def test_rate_limit_falls_back_to_second_agent_in_same_worktree(self) -> None:
        fb = Path(self.tmp.name) / "fb_agent.sh"
        fb.write_text("#!/usr/bin/env bash\nset -e\ntest -f partial.txt\necho ok > widget.txt\n", encoding="utf-8")
        fb.chmod(0o755)
        self._write_stub("echo part > partial.txt\necho 'HTTP 429 rate_limit_error'\nexit 1")
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="true")
        cfg_path = self.root / "ops/rsi/config.json"
        cfg = json.loads(cfg_path.read_text())
        cfg["fallback_agent_cmd"] = [str(fb)]
        cfg_path.write_text(json.dumps(cfg))
        self._git("commit", "-am", "fallback cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "run-once"]), 0)
        self.assertEqual((self.root / "partial.txt").read_text().strip(), "part")
        self.assertEqual((self.root / "widget.txt").read_text().strip(), "ok")

    def test_rate_limit_without_fallback_does_not_auto_pause(self) -> None:
        self._write_stub("echo 'Request rejected (429) rate_limit_error'\nexit 1")
        self._write_config(mode="sprint", timeout_sec=10, check_cmd="true")
        self._git("commit", "-am", "429 no fallback cfg")
        self.assertEqual(runner.main(["--root", str(self.root), "tick"]), 0)
        self.assertEqual(runner.main(["--root", str(self.root), "tick"]), 0)
        st = json.loads((self.root / "ops/rsi/state.json").read_text())
        self.assertFalse(st["paused"])
        self.assertEqual(st["consecutive_failures"], 0)
        self.assertEqual(st["last_run"]["status"], "rate_limited")
