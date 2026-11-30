#!/bin/bash
# Sweep old host orphans after a lane exits. Never infer ownership from a slug list.
set -uo pipefail
source "$(cd "$(dirname "$0")" && pwd)/common.sh"
DRY_RUN=0; PS_FILE=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --apply) shift ;; # Explicit spelling used by lane_release_host; applying is the default.
    --ps-file) [ "$#" -ge 2 ] || exit 2; PS_FILE="$2"; shift 2 ;;
    *) echo 'usage: reap-orphans.sh [--dry-run|--apply] [--ps-file <path>]' >&2; exit 2 ;;
  esac
done
T="$(mktemp -d "${TMPDIR:-/tmp}/reap-orphans.XXXXXX")" || exit 1
trap 'rm -rf "$T"' EXIT
skip() { [ "$DRY_RUN" -eq 0 ] || printf 'skip %s %s\n' "$pid" "$*"; return 0; }
under() { [ "$1" = "$2" ] || [ "${1#"$2"/}" != "$1" ]; }
protected_cwd() {
  local lane
  if under "$1" "$node_root"; then echo 'live node cwd'; return 0; fi
  if under "$1" "$ctrl_root"; then echo 'control tree cwd'; return 0; fi
  for lane in "${lanes[@]}"; do
    [ -n "$lane" ] || continue
    if under "$1" "$lane"; then echo 'live lane cwd'; return 0; fi
  done
  return 1
}
old_enough() {
  local age="$1" days=0 a b c seconds
  if [[ "$age" == *-* ]]; then
    days="${age%%-*}"; age="${age#*-}"
    [[ "$days" =~ ^[0-9]{1,6}$ ]] || return 1
    days=$((10#$days))
  fi
  [[ "$age" =~ ^[0-9]{1,3}:[0-9]{2}(:[0-9]{2})?$ ]] || return 1
  IFS=: read -r a b c <<< "$age"
  [ "$((10#$b))" -lt 60 ] || return 1
  if [ -n "$c" ]; then
    [ "$((10#$c))" -lt 60 ] || return 1
    seconds=$((days * 86400 + 10#$a * 3600 + 10#$b * 60 + 10#$c))
  else
    seconds=$((days * 86400 + 10#$a * 60 + 10#$b))
  fi
  [ "$seconds" -ge 3600 ]
}
sweep() {
  local pid ppid etime cmd line cwd kind bin resolved cur parent ancestors=" $$ "
  local node_root ctrl_root killed=0 caffeinate=0 daemons=0 reason started=$SECONDS
  local -a cwds parents lanes seen protected
  lanes=("") # Bash 3.2 treats an empty array as unset under nounset.
  # Always inspect real ancestry, even when candidate facts come from a fixture.
  if ! bounded_run 15 ps -axo pid=,ppid=,etime=,command= > "$T/ps"; then
    echo 'reap-orphans: no verdict (ps timed out or failed)' >&2; return 1
  fi
  while read -r pid ppid etime cmd; do
    [[ "$pid" =~ ^[0-9]+$ && "$ppid" =~ ^[0-9]+$ ]] || continue
    parents[$pid]="$ppid"
  done < "$T/ps"
  cur="$$"
  while [ "$cur" -gt 1 ]; do
    parent="${parents[$cur]:-}"
    [ -n "$parent" ] || { echo 'reap-orphans: no verdict (ancestry incomplete)' >&2; return 1; }
    case "$ancestors" in *" $parent "*) break ;; esac
    ancestors="$ancestors$parent "; cur="$parent"
  done
  if ! bounded_run 15 lsof -n -w -a -d cwd -Fpn > "$T/cwds" 2>/dev/null; then
    echo 'reap-orphans: no verdict (lsof timed out or failed)' >&2; return 1
  fi
  pid=""
  while IFS= read -r line; do
    case "$line" in
      p*) pid="${line#p}" ;;
      n*) [[ "$pid" =~ ^[0-9]+$ ]] && cwds[$pid]="${line#n}" ;;
    esac
  done < "$T/cwds"
  # Python is already required by common.sh; use it only for JSON and realpath.
  # An unreadable lane record is not evidence that the lane finished.
  if ! python3 - "$KIN_BIN" "$RSI_CTRL" "$WT_ROOT" "$STATE/lanes" > "$T/roots" <<'PY'
import json, os, re, sys
binary, ctrl, worktrees, state = sys.argv[1:]
print(os.path.realpath(os.path.dirname(binary)))
print(os.path.realpath(ctrl))
for name in os.listdir(state):
    if not re.fullmatch(r'[0-9]+\.json', name):
        continue
    path = os.path.join(state, name)
    with open(path) as f:
        lane = json.load(f)
    if lane.get('status') not in ('running', 'claimed'):
        continue
    slug = lane.get('slug')
    if not isinstance(slug, str) or not slug or '/' in slug or '\\' in slug:
        raise ValueError('live lane has no safe slug')
    print(os.path.realpath(os.path.join(worktrees, 'rsi-' + slug)))
PY
  then
    echo 'reap-orphans: no verdict (lane records unreadable)' >&2; return 1
  fi
  { read -r node_root; read -r ctrl_root; while IFS= read -r root; do lanes[${#lanes[@]}]="$root"; done; } < "$T/roots"
  # A tree kill must not cross into another lane or the live node through a child.
  # Use the same cwd predicate for roots and descendants, with real ps ancestry.
  for pid in "${!cwds[@]}"; do
    if protected_cwd "${cwds[$pid]}" >/dev/null; then
      cur="$pid"
      while [ "$cur" -gt 1 ] && [ -z "${protected[$cur]:-}" ]; do
        protected[$cur]=1
        cur="${parents[$cur]:-1}"
      done
    fi
  done
  if [ -n "$PS_FILE" ]; then
    [ -f "$PS_FILE" ] && cp "$PS_FILE" "$T/candidates" || { echo 'reap-orphans: no verdict (ps file unreadable)' >&2; return 1; }
  else
    cp "$T/ps" "$T/candidates" || return 1
  fi
  while read -r pid ppid etime cmd; do
    [[ "$pid" =~ ^[0-9]+$ && "$ppid" =~ ^[0-9]+$ ]] || continue
    kind=""
    if [[ "$cmd" =~ ^caffeinate[[:space:]]+-dimsu([[:space:]]|$) ]]; then
      kind=caffeinate
    elif [[ "$cmd" =~ ^([^[:space:]]*/)?kin[[:space:]]+serve[[:space:]] ]] \
      && [[ "$cmd" =~ (^|[[:space:]])--port[[:space:]]+([0-9]+)($|[[:space:]]) ]]; then
      [ "${BASH_REMATCH[2]}" != 7777 ] || { skip 'live node port'; continue; }
      kind=daemon
    else
      continue
    fi
    [ "$pid" -gt 1 ] || { skip 'reserved pid'; continue; }
    case "$ancestors" in *" $pid "*) skip 'self or ancestor'; continue ;; esac
    if ! [ "$ppid" -eq 1 ]; then skip 'parent still present'; continue; fi
    old_enough "$etime" || { skip 'younger than one hour or invalid age'; continue; }
    [ -z "${seen[$pid]:-}" ] || continue
    seen[$pid]=1
    cwd="${cwds[$pid]:-}"
    [ -n "$cwd" ] || { skip 'cwd unavailable'; continue; }
    if reason="$(protected_cwd "$cwd")"; then skip "$reason"; continue; fi
    if [ -n "${protected[$pid]:-}" ]; then skip 'protected descendant cwd'; continue; fi
    if [ "$kind" = daemon ]; then
      bin="${cmd%% *}"
      # The target may have a different PATH; a bare name cannot prove its binary.
      if [[ "$bin" != */* ]]; then skip 'executable path unavailable'; continue; fi
      [ "$bin" != "$KIN_BIN" ] || { skip 'live node binary'; continue; }
      resolved="$(python3 -c 'import os,sys; print(os.path.realpath(os.path.join(sys.argv[1], sys.argv[2])))' "$cwd" "$bin")" \
        || { echo 'reap-orphans: no verdict (binary resolution failed)' >&2; return 1; }
      if under "$resolved" "$node_root"; then skip 'live node binary root'; continue; fi
    fi
    if [ "$DRY_RUN" -eq 1 ]; then
      printf 'would kill %s %s %s %s\n' "$pid" "$kind" "$etime" "$cwd"
      continue
    fi
    # Leave headroom for the STOP/TERM/KILL walk before the outer watchdog.
    if [ "$((SECONDS - started))" -ge 23 ]; then
      echo 'reap-orphans: no verdict (kill budget exhausted)' >&2; return 1
    fi
    rsi_kill_tree "$pid"
    killed=$((killed + 1))
    if [ "$kind" = caffeinate ]; then caffeinate=$((caffeinate + 1)); else daemons=$((daemons + 1)); fi
  done < "$T/candidates"
  echo "reap-orphans: killed $killed (caffeinate $caffeinate, daemons $daemons)" >&2
}
# The outer watchdog bounds the two inspections plus all tree kills as one operation.
# An inspection with no verdict never reaches the kill loop.
bounded_run 28 sweep
rc=$?
if [ "$rc" -eq 124 ]; then echo 'reap-orphans: no verdict (whole sweep timed out)' >&2; rc=1; fi
exit "$rc"
