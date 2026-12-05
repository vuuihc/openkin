#!/usr/bin/env python3
"""Lean mode-driven OpenKin RSI v2 runner (Python stdlib only)."""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any

DEFAULT_LOCK = Path(os.environ.get("OPENKIN_RSI_LOCK", "/tmp/openkin-rsi-v2.lock"))
QUEUE_RE = re.compile(r"^(\s*-\s+\[\s\]\s+)(.+?)\s*$")
DONE_RE = re.compile(r"^\s*-\s+\[[xX]\]\s+")
WORKTREE_NODE_MODULES = ("ui/node_modules", "desktop/node_modules", "mobile-rn/node_modules")


def link_node_modules(root: Path, wt_dir: Path) -> None:
    """Symlink ignored node_modules dirs into an isolated git worktree so builds/checks run directly."""
    for rel in WORKTREE_NODE_MODULES:
        src, dst = root / rel, wt_dir / rel
        if src.is_dir() and dst.parent.is_dir() and not dst.exists() and not dst.is_symlink():
            dst.symlink_to(src)


def cleanup_worktree(root: Path, wt_dir: Path) -> None:
    """Unlink worktree node_modules symlinks before removal without touching main checkout targets."""
    for rel in WORKTREE_NODE_MODULES:
        dst = wt_dir / rel
        if dst.is_symlink():
            dst.unlink()
    git(root, "worktree", "remove", "--force", str(wt_dir), check=False)


def repo_root_from_cli(root_arg: str | None) -> Path:
    return Path(root_arg).resolve() if root_arg else Path(__file__).resolve().parents[2]


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def save_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def parse_queue(path: Path) -> tuple[list[tuple[int, str]], int]:
    if not path.is_file():
        return [], 0
    pending, done = [], 0
    for idx, line in enumerate(path.read_text(encoding="utf-8").splitlines()):
        if DONE_RE.match(line):
            done += 1
        elif m := QUEUE_RE.match(line):
            pending.append((idx, m.group(2)))
    return pending, done


def mark_done(path: Path, line_idx: int) -> None:
    lines = path.read_text(encoding="utf-8").splitlines()
    if 0 <= line_idx < len(lines):
        lines[line_idx] = re.sub(r"^(\s*-\s+)\[\s\]", r"\1[x]", lines[line_idx], count=1)
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:36].strip("-") or "task"


TZ_CST = dt.timezone(dt.timedelta(hours=8))

STATUS_ZH = {
    "merged": "已合入 main",
    "branch_ready": "分支待审",
    "rate_limited": "触发限流（等待自动重试）",
    "agent_timeout": "执行超时",
    "check_timeout": "校验超时",
    "dirty_root": "主仓未干净",
    "no_changes": "无代码改动",
    "rebase_conflict": "变基冲突",
}

RATE_LIMIT_RE = re.compile(
    r"(rate_limit_error|HTTP 429|Request rejected \(429\)|5-hour limit|usage limit|quota exceeded)",
    re.IGNORECASE,
)


def now_utc() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def now_cst() -> str:
    return dt.datetime.now(TZ_CST).strftime("%Y-%m-%d %H:%M:%S +08:00")


def fmt_cst(ts: str | None) -> str:
    if not ts:
        return ""
    try:
        parsed = dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.astimezone(TZ_CST).strftime("%Y-%m-%d %H:%M:%S +08:00")
    except ValueError:
        return ts


def status_zh(code: str) -> str:
    if code in STATUS_ZH:
        return STATUS_ZH[code]
    if code.startswith("check_exit_"):
        return f"校验失败({code.removeprefix('check_exit_')})"
    if code.startswith("agent_exit_"):
        return f"执行失败({code.removeprefix('agent_exit_')})"
    return code


def format_stream_line(raw: str) -> tuple[str | None, str | None]:
    """Convert one Claude stream-json line (or plain line) into (log_text, step_summary)."""
    stripped = raw.strip()
    if not stripped:
        return None, None
    hhmmss = dt.datetime.now(TZ_CST).strftime("%H:%M:%S")
    if not stripped.startswith("{"):
        return raw.rstrip("\n"), None
    try:
        ev = json.loads(stripped)
    except json.JSONDecodeError:
        return raw.rstrip("\n"), None
    etype = ev.get("type")
    if etype == "system":
        if ev.get("subtype") == "init":
            return f"[{hhmmss}] 会话已启动 session={ev.get('session_id', '')} model={ev.get('model', '')}", "会话已启动"
        return None, None
    if etype == "assistant":
        lines, last_step = [], None
        for block in ev.get("message", {}).get("content", []) or []:
            if not isinstance(block, dict):
                continue
            btype = block.get("type")
            if btype == "tool_use":
                name = str(block.get("name", "tool"))
                inp = block.get("input") or {}
                arg = next((str(inp[k]) for k in ("file_path", "path", "command", "pattern", "description") if isinstance(inp, dict) and inp.get(k)), "")
                arg = " ".join(arg.split())[:90]
                last_step = f"工具: {name} {arg}".strip()
                lines.append(f"[{hhmmss}] {last_step}")
            elif btype == "text":
                first = next((ln.strip() for ln in str(block.get("text", "")).splitlines() if ln.strip()), "")
                if first:
                    last_step = f"进展: {first[:120]}"
                    lines.append(f"[{hhmmss}] {last_step}")
        return ("\n".join(lines), last_step) if lines else (None, None)
    if etype == "result":
        res = str(ev.get("result", "")).rstrip()
        is_err = bool(ev.get("is_error", False))
        step = "执行出错" if is_err else "代码执行完成"
        body = f"[{hhmmss}] === 执行结果 ({step}) ===" + (f"\n{res}" if res else "")
        return body, step
    return None, None


def run_pg_cmd(
    argv: list[str],
    cwd: Path,
    log_fh: Any,
    timeout_sec: int,
    on_start: Any = None,
    on_step: Any = None,
    parse_stream: bool = False,
) -> tuple[int, bool]:
    if not parse_stream:
        proc = subprocess.Popen(argv, cwd=str(cwd), stdin=subprocess.DEVNULL, stdout=log_fh, stderr=subprocess.STDOUT, start_new_session=True, text=True)
        if on_start:
            on_start(proc.pid)
        try:
            return proc.wait(timeout=timeout_sec), False
        except subprocess.TimeoutExpired:
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(proc.pid, sig)
                except ProcessLookupError:
                    break
                try:
                    proc.wait(timeout=3)
                    break
                except subprocess.TimeoutExpired:
                    continue
            return 124, True

    proc = subprocess.Popen(
        argv,
        cwd=str(cwd),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        text=True,
        bufsize=1,
    )
    if on_start:
        on_start(proc.pid)
    timed_out = False

    def kill_pg() -> None:
        nonlocal timed_out
        timed_out = True
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(proc.pid, sig)
            except ProcessLookupError:
                break
            time.sleep(0.2)

    timer = threading.Timer(timeout_sec, kill_pg)
    timer.daemon = True
    timer.start()
    try:
        assert proc.stdout is not None
        with proc.stdout:
            for raw in proc.stdout:
                text, step = format_stream_line(raw)
                if text:
                    log_fh.write(text + "\n")
                    log_fh.flush()
                if step and on_step:
                    on_step(step)
        rc = proc.wait()
        return (124, True) if timed_out else (rc, False)
    finally:
        timer.cancel()


def git(cwd: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", "-C", str(cwd), *args], text=True, capture_output=True, check=check)


def cmd_status(root: Path) -> int:
    cfg, st = load_json(root / "ops/rsi/config.json"), load_json(root / "ops/rsi/state.json")
    write_status_md(root, cfg, st)
    mode = cfg.get("mode", "off")
    q_path = root / cfg["polish" if mode == "polish" else "sprint"]["queue_file"]
    pending, done = parse_queue(q_path)
    print(json.dumps({
        "mode": mode, "paused": st.get("paused", False), "pause_reason": st.get("pause_reason", ""),
        "consecutive_failures": st.get("consecutive_failures", 0),
        "max_consecutive_failures": cfg.get("max_consecutive_failures", 2),
        "queue_file": str(q_path.relative_to(root)), "pending": len(pending), "done": done,
        "next_item": pending[0][1] if pending else None,
        "active_pid": st.get("active_pid"), "last_run": st.get("last_run"),
    }, indent=2, ensure_ascii=False))
    return 0


def write_status_md(root: Path, cfg: dict[str, Any], st: dict[str, Any], phase: str = "") -> None:
    """Render ops/rsi/STATUS.md in Chinese with UTC+8 timestamps for easy mobile/desktop checking."""
    mode = cfg.get("mode", "off")
    mode_label = {"sprint": "sprint（敏捷追赶）", "polish": "polish（体验打磨）", "off": "off（已关闭）"}.get(mode, mode)
    q_rel = cfg["polish" if mode == "polish" else "sprint"]["queue_file"]
    q_path = root / q_rel
    pending, done = parse_queue(q_path)
    total = done + len(pending)
    state_label = "运行中" if st.get("active_pid") else ("已暂停" if st.get("paused") else "空闲")
    phase_label = {"agent": "编码执行中", "check": "编译测试校验中"}.get(phase, phase or "运行中")
    lines = [
        f"# OpenKin RSI 进度状态 — {state_label}",
        "",
        f"- **更新时间（东八区）：** {now_cst()}",
        f"- **当前模式：** {mode_label}（`{q_rel}`：已完成 **{done}/{total}**，待办 **{len(pending)}**）",
    ]
    if st.get("paused"):
        lines.append(f"- **暂停原因：** {st.get('pause_reason') or '手动暂停'}")
    if st.get("active_pid"):
        lines.extend([
            f"- **正在执行：** {st.get('active_item') or ''}",
            f"- **当前阶段与进程：** {phase_label}（`PID {st.get('active_pid')}`，开始于 `{fmt_cst(st.get('active_started_at'))}`）",
            f"- **最新一步：** {st.get('active_step') or '启动中...'}",
            f"- **实时日志：** `{st.get('active_log') or ''}`",
        ])
    elif pending:
        lines.append(f"- **下一项待办：** {pending[0][1]}")
    if st.get("last_run"):
        lr = st["last_run"]
        lines.append(f"- **上次运行：** {status_zh(str(lr.get('status', '')))} @ `{fmt_cst(lr.get('ts'))}` — {lr.get('item')}")
    lines.extend(["", "## 任务队列"])
    if q_path.is_file():
        lines.extend(ln for ln in q_path.read_text(encoding="utf-8").splitlines() if re.match(r"^\s*-\s+\[[ xX]\]\s+", ln))
    hist = list(st.get("history", []))[:8]
    if hist:
        lines.extend(["", "## 最近运行记录", "| 时间（东八区） | 结果 | 任务 | 日志 |", "| --- | --- | --- | --- |"])
        for h in hist:
            lines.append(f"| {fmt_cst(h.get('ts'))} | {status_zh(str(h.get('status', '')))} | {str(h.get('item', ''))[:60]} | `{h.get('log', '')}` |")
    status_path = root / "ops/rsi/STATUS.md"
    status_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = status_path.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    tmp.replace(status_path)


def notify(title: str, message: str, open_path: Path | None = None) -> None:
    """Send a desktop alert on critical events only (auto-pause or queue completion)."""
    if os.environ.get("OPENKIN_RSI_NO_NOTIFY") == "1":
        return
    try:
        tn = shutil.which("terminal-notifier") or ("/opt/homebrew/bin/terminal-notifier" if Path("/opt/homebrew/bin/terminal-notifier").exists() else None)
        if tn:
            cmd = [tn, "-title", title, "-message", message, "-group", "openkin-rsi"]
            if open_path and open_path.exists():
                cmd.extend(["-open", f"file://{open_path}"])
            subprocess.run(cmd, check=False, capture_output=True, timeout=5)
            return
        osa = shutil.which("osascript") or "/usr/bin/osascript"
        if Path(osa).exists():
            script = f'display notification {json.dumps(message)} with title {json.dumps(title)}'
            subprocess.run([osa, "-e", script], check=False, capture_output=True, timeout=5)
    except Exception:
        pass


def cmd_mode(root: Path, mode: str) -> int:
    p = root / "ops/rsi/config.json"
    cfg = load_json(p)
    cfg["mode"] = mode
    save_json(p, cfg)
    write_status_md(root, cfg, load_json(root / "ops/rsi/state.json"))
    print(f"mode={mode}")
    return 0


def cmd_pause(root: Path, reason: str) -> int:
    p = root / "ops/rsi/state.json"
    st = load_json(p)
    st["paused"], st["pause_reason"] = True, reason or "manual pause"
    save_json(p, st)
    write_status_md(root, load_json(root / "ops/rsi/config.json"), st)
    print(f"paused: {st['pause_reason']}")
    return 0


def cmd_resume(root: Path) -> int:
    p = root / "ops/rsi/state.json"
    st = load_json(p)
    st["paused"], st["pause_reason"], st["consecutive_failures"] = False, "", 0
    save_json(p, st)
    write_status_md(root, load_json(root / "ops/rsi/config.json"), st)
    print("resumed")
    return 0


def _clear_active(st: dict[str, Any]) -> None:
    st["active_pid"] = None
    st["active_item"] = None
    st.pop("active_started_at", None)
    st.pop("active_log", None)
    st.pop("active_step", None)


def is_rate_limited(log_path: Path, offset: int = 0) -> bool:
    try:
        with log_path.open("rb") as fh:
            if offset > 0:
                fh.seek(offset)
            data = fh.read()
        tail = data[-4096:].decode("utf-8", errors="ignore")
        return bool(RATE_LIMIT_RE.search(tail))
    except OSError:
        return False


def record_rate_limit(
    root: Path, st: dict[str, Any], st_path: Path, cfg: dict[str, Any], info: dict[str, Any], is_tick: bool
) -> int:
    """Record rate limit without consuming failure budget or auto-pausing the queue."""
    _clear_active(st)
    st["last_run"] = info
    st["history"] = ([info] + list(st.get("history", [])))[:20]
    save_json(st_path, st)
    write_status_md(root, cfg, st)
    print(json.dumps(info, ensure_ascii=False))
    return 0 if is_tick else 1


def record_failure(root: Path, st: dict[str, Any], st_path: Path, cfg: dict[str, Any], info: dict[str, Any]) -> int:
    _clear_active(st)
    st["consecutive_failures"] = int(st.get("consecutive_failures", 0)) + 1
    st["last_run"] = info
    st["history"] = ([info] + list(st.get("history", [])))[:20]
    cap = int(cfg.get("max_consecutive_failures", 2))
    if st["consecutive_failures"] >= cap:
        st["paused"] = True
        st["pause_reason"] = f"auto-paused after {st['consecutive_failures']} consecutive failures: {info['status']}"
    save_json(st_path, st)
    write_status_md(root, cfg, st)
    if st.get("paused"):
        notify("OpenKin RSI 已暂停（需要介入）", f"{info['status']}: {str(info.get('item', ''))[:80]}", root / "ops/rsi/STATUS.md")
    return 1


def cmd_tick(root: Path, dry_run: bool, is_tick: bool) -> int:
    cfg_path = root / "ops/rsi/config.json"
    st_path = root / "ops/rsi/state.json"
    cfg = load_json(cfg_path)
    st = load_json(st_path)
    mode = cfg.get("mode", "off")
    if mode == "off":
        print("idle: mode=off")
        return 0
    if mode not in ("sprint", "polish"):
        print(f"error: unknown mode {mode!r}", file=sys.stderr)
        return 1
    if st.get("paused"):
        print(f"paused: {st.get('pause_reason') or 'manual'}")
        return 0
    cap = int(cfg.get("max_consecutive_failures", 2))
    if int(st.get("consecutive_failures", 0)) >= cap:
        print(f"paused: consecutive_failures={st.get('consecutive_failures')} >= {cap}")
        return 0

    mode_cfg = cfg[mode]
    q_path = root / mode_cfg["queue_file"]
    pending, _ = parse_queue(q_path)
    if not pending:
        print(f"idle: no pending items in {mode_cfg['queue_file']}")
        return 0
    line_idx, item = pending[0]

    lock_path = Path(os.environ.get("OPENKIN_RSI_LOCK", str(DEFAULT_LOCK)))
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    lock_fh = lock_path.open("w", encoding="utf-8")
    try:
        fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("busy: another runner holds lock")
        lock_fh.close()
        return 0 if is_tick else 1

    try:
        run_id = f"{dt.datetime.now(dt.timezone.utc).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}"
        slug = slugify(item)
        wt_root = Path(cfg.get("worktree_root", "/tmp/openkin-worktrees"))
        wt_dir = wt_root / f"{run_id}-{slug}"
        branch = f"rsi-v2/{run_id}-{slug}"
        if dry_run:
            print(json.dumps({
                "dry_run": True,
                "mode": mode,
                "item": item,
                "branch": branch,
                "worktree": str(wt_dir),
                "check_cmd": mode_cfg["check_cmd"],
            }, ensure_ascii=False))
            return 0

        dirty = git(
            root, "status", "--porcelain", "--", ".", ":!ops/rsi/state.json", ":!ops/rsi/config.json", ":!ops/rsi/STATUS.md",
            check=False,
        ).stdout.strip()
        if dirty:
            return record_failure(root, st, st_path, cfg, {
                "ts": now_utc(), "mode": mode, "item": item, "status": "dirty_root",
            })

        wt_root.mkdir(parents=True, exist_ok=True)
        git(root, "worktree", "add", "-b", branch, str(wt_dir), "main")
        link_node_modules(root, wt_dir)
        runs_dir = root / "ops/rsi/runs"
        runs_dir.mkdir(parents=True, exist_ok=True)
        log_path = runs_dir / f"{run_id}-{slug}.log"

        prompt_txt = (root / mode_cfg["prompt_file"]).read_text(encoding="utf-8")
        full_prompt = f"{prompt_txt.rstrip()}\n\n## Assigned Task\n- {item}\n"
        agent_argv = list(cfg["agent_cmd"]) + [full_prompt]
        timeout_sec = int(mode_cfg.get("timeout_sec", 1800))
        parse_stream = "stream-json" in agent_argv
        last_flush = [0.0]

        def flush_live(phase: str = "agent") -> None:
            now = time.monotonic()
            if now - last_flush[0] < 2.0 and phase == "agent":
                return
            last_flush[0] = now
            save_json(st_path, st)
            write_status_md(root, cfg, st, phase=phase)

        def set_pid(pid: int) -> None:
            st["active_pid"] = pid
            st["active_item"] = item
            st["active_started_at"] = now_utc()
            st["active_log"] = str(log_path)
            st["active_step"] = "正在启动..."
            save_json(st_path, st)
            write_status_md(root, cfg, st, phase="agent")

        def on_step(step: str) -> None:
            st["active_step"] = step
            flush_live("agent")

        with log_path.open("w", encoding="utf-8") as log_fh:
            log_fh.write(f"=== {now_cst()} mode={mode} item={item} ===\n")
            log_fh.flush()
            rc, timed_out = run_pg_cmd(agent_argv, wt_dir, log_fh, timeout_sec, on_start=set_pid, on_step=on_step, parse_stream=parse_stream)
            if not timed_out and rc != 0 and is_rate_limited(log_path):
                fb_cmd = cfg.get("fallback_agent_cmd")
                if fb_cmd:
                    log_fh.write(f"\n=== 检测到限流 (429)，切换备选 Agent 在当前工作区继续 ({now_cst()}) ===\n")
                    log_fh.flush()
                    fb_offset = log_path.stat().st_size
                    st["active_step"] = "主 Agent 限流，已切换备选 Agent 继续"
                    last_flush[0] = 0.0
                    flush_live("agent")
                    fb_prompt = (
                        "The previous agent hit a rate limit mid-task in this git worktree. "
                        "Check `git status` and `git diff` first to keep any good partial work, "
                        "finish the task cleanly, run `./scripts/check.sh`, and commit.\n\n"
                        f"{full_prompt}"
                    )
                    fb_argv = list(fb_cmd) + [fb_prompt]
                    rc, timed_out = run_pg_cmd(
                        fb_argv, wt_dir, log_fh, timeout_sec, on_start=set_pid, on_step=on_step, parse_stream=("stream-json" in fb_cmd)
                    )
                    if not timed_out and rc != 0 and is_rate_limited(log_path, offset=fb_offset):
                        cleanup_worktree(root, wt_dir)
                        return record_rate_limit(root, st, st_path, cfg, {
                            "ts": now_utc(), "mode": mode, "item": item, "status": "rate_limited",
                            "branch": branch, "log": str(log_path),
                        }, is_tick)
                else:
                    cleanup_worktree(root, wt_dir)
                    return record_rate_limit(root, st, st_path, cfg, {
                        "ts": now_utc(), "mode": mode, "item": item, "status": "rate_limited",
                        "branch": branch, "log": str(log_path),
                    }, is_tick)
            if timed_out or rc != 0:
                cleanup_worktree(root, wt_dir)
                return record_failure(root, st, st_path, cfg, {
                    "ts": now_utc(), "mode": mode, "item": item,
                    "status": "agent_timeout" if timed_out else f"agent_exit_{rc}",
                    "branch": branch, "log": str(log_path),
                })

            if git(wt_dir, "status", "--porcelain", check=False).stdout.strip():
                git(wt_dir, "add", "-A")
                git(wt_dir, "commit", "-m", f"feat(rsi): {slug}")

            ahead = int(git(wt_dir, "rev-list", "--count", "main..HEAD").stdout.strip() or "0")
            if ahead == 0:
                cleanup_worktree(root, wt_dir)
                return record_failure(root, st, st_path, cfg, {
                    "ts": now_utc(), "mode": mode, "item": item, "status": "no_changes",
                    "log": str(log_path),
                })

            heavy = str(root / "ops/rsi/heavy.sh")
            check_argv = ["bash", heavy, *shlex.split(mode_cfg["check_cmd"])]
            st["active_step"] = f"正在校验 `{mode_cfg['check_cmd']}`"
            last_flush[0] = 0.0
            flush_live("check")
            log_fh.write(f"\n=== 校验: {mode_cfg['check_cmd']} ({now_cst()}) ===\n")
            log_fh.flush()
            chk_rc, chk_to = run_pg_cmd(check_argv, wt_dir, log_fh, timeout_sec)
            if chk_to or chk_rc != 0:
                cleanup_worktree(root, wt_dir)
                return record_failure(root, st, st_path, cfg, {
                    "ts": now_utc(), "mode": mode, "item": item,
                    "status": "check_timeout" if chk_to else f"check_exit_{chk_rc}",
                    "branch": branch, "log": str(log_path),
                })

            if git(wt_dir, "status", "--porcelain", "--", "web/dist/index.html", check=False).stdout.strip():
                git(wt_dir, "add", "web/dist/index.html")
                git(wt_dir, "commit", "--amend", "--no-edit")

        merged = False
        if mode_cfg.get("auto_merge_main", True):
            rb = git(wt_dir, "rebase", "main", check=False)
            if rb.returncode != 0:
                git(wt_dir, "rebase", "--abort", check=False)
                cleanup_worktree(root, wt_dir)
                return record_failure(root, st, st_path, cfg, {
                    "ts": now_utc(), "mode": mode, "item": item, "status": "rebase_conflict",
                    "branch": branch, "log": str(log_path),
                })
            git(root, "merge", "--ff-only", branch)
            cleanup_worktree(root, wt_dir)
            git(root, "branch", "-d", branch, check=False)
            merged = True
        else:
            cleanup_worktree(root, wt_dir)

        mark_done(q_path, line_idx)
        info = {
            "ts": now_utc(), "mode": mode, "item": item,
            "status": "merged" if merged else "branch_ready",
            "branch": branch, "log": str(log_path),
        }
        st["active_pid"] = None
        st["active_item"] = None
        st.pop("active_started_at", None)
        st.pop("active_log", None)
        st.pop("active_step", None)
        st["consecutive_failures"] = 0
        st["last_run"] = info
        st["history"] = ([info] + list(st.get("history", [])))[:20]
        save_json(st_path, st)
        write_status_md(root, cfg, st)
        if merged:
            git(root, "add", str(q_path.relative_to(root)), "ops/rsi/state.json")
            git(root, "commit", "-m", f"chore(ops): mark {slug} done")
        remaining, _ = parse_queue(q_path)
        if not remaining:
            notify("OpenKin RSI 队列已完成", f"模式 {mode} 全部任务已完成，查看 STATUS.md 验收", root / "ops/rsi/STATUS.md")
        print(json.dumps(info, ensure_ascii=False))
        return 0
    finally:
        fcntl.flock(lock_fh.fileno(), fcntl.LOCK_UN)
        lock_fh.close()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="OpenKin RSI v2 runner")
    p.add_argument("--root", help="Repository root override")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    mp = sub.add_parser("mode")
    mp.add_argument("value", choices=["sprint", "polish", "off"])
    pp = sub.add_parser("pause")
    pp.add_argument("reason", nargs="?", default="manual pause")
    sub.add_parser("resume")
    for name in ("tick", "run-once"):
        tp = sub.add_parser(name)
        tp.add_argument("--dry-run", action="store_true")

    args = p.parse_args(argv)
    root = repo_root_from_cli(args.root)
    if args.cmd == "status":
        return cmd_status(root)
    if args.cmd == "mode":
        return cmd_mode(root, args.value)
    if args.cmd == "pause":
        return cmd_pause(root, args.reason)
    if args.cmd == "resume":
        return cmd_resume(root)
    return cmd_tick(root, args.dry_run, args.cmd == "tick")


if __name__ == "__main__":
    raise SystemExit(main())
