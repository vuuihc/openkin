# shellcheck shell=bash
# node-stamp.sh — one answer to whether this package owns an install matching its inputs.
# Lockfile packages are stamped node_modules/.kin-lock-sha with their lockfile's SHA256;
# manifest-only packages are stamped node_modules/.kin-pkg-sha with the gate's Git blob hash.
# A symlink is never ours to read or write through, including when its donor disappears.
# Sourced, never executed. No common.sh dependency, no side effects at source time.
#
#   node_stamp_state  <pkg-dir>   absent | symlink | stale | fresh
#   node_stamp_mark   <pkg-dir>   record a successful private install
#   node_stamp_ensure <pkg-dir>   repair with npm ci or npm install --no-package-lock

node_stamp_mode() { # <pkg-dir> -> lock | pkg; the lockfile takes precedence
  if [ -f "$1/package-lock.json" ]; then echo lock
  elif [ -f "$1/package.json" ]; then echo pkg
  else return 1
  fi
}

node_stamp_lock_sha() { # <pkg-dir> -> sha256 of its package-lock.json (empty when unreadable)
  shasum -a 256 "$1/package-lock.json" 2>/dev/null | cut -d' ' -f1
}

node_stamp_sha() { # <pkg-dir> -> hash in the selected mode's existing stamp format
  local mode
  mode="$(node_stamp_mode "$1")" || return 1
  if [ "$mode" = lock ]; then node_stamp_lock_sha "$1"
  else git hash-object "$1/package.json"
  fi
}

node_stamp_state() { # <pkg-dir> -> absent | symlink | stale | fresh
  local dir="${1%/}" nm mode want got
  nm="$dir/node_modules"
  # Test the link first: `-e` is false for a dangling link, and a link is never ours to use or
  # write through even when it resolves.
  if [ -L "$nm" ]; then echo symlink; return 0; fi
  if [ ! -e "$nm" ]; then echo absent; return 0; fi
  mode="$(node_stamp_mode "$dir")" || { echo stale; return 0; }
  if [ ! -d "$nm" ] || [ ! -f "$nm/.kin-$mode-sha" ]; then
    echo stale; return 0
  fi
  want="$(node_stamp_sha "$dir")"
  got="$(tr -d '[:space:]' < "$nm/.kin-$mode-sha" 2>/dev/null)"
  # Empty, garbage or old marker contents are stale, never fresh.
  if [ -n "$want" ] && [ "$want" = "$got" ]; then echo fresh; else echo stale; fi
}

node_stamp_mark() { # <pkg-dir> — call only after a successful install in that dir
  local dir="${1%/}" mode sha
  [ -d "$dir/node_modules" ] && [ ! -L "$dir/node_modules" ] || return 1
  mode="$(node_stamp_mode "$dir")" || return 1
  sha="$(node_stamp_sha "$dir")" || return 1
  [ -n "$sha" ] || return 1
  printf '%s\n' "$sha" > "$dir/node_modules/.kin-$mode-sha"
}

node_stamp_ensure() { # <pkg-dir> — fresh, or install once; echoes what it did
  local dir="${1%/}" state mode
  local -a install_args
  state="$(node_stamp_state "$dir")"
  [ "$state" = fresh ] && return 0
  mode="$(node_stamp_mode "$dir")" || return 1
  if [ "$mode" = lock ]; then install_args=(ci)
  else install_args=(install --no-package-lock)
  fi
  echo "node-stamp: $dir/node_modules is $state; installing with ${RSI_NPM:-npm} ${install_args[*]}"
  if [ "$state" = symlink ]; then
    # Remove the link, never the directory it points at; refuse to install if it is still there.
    rm -f "$dir/node_modules" || return 1
    [ -L "$dir/node_modules" ] && return 1
  fi
  ( cd "$dir" && "${RSI_NPM:-npm}" "${install_args[@]}" --no-audit --no-fund ) || return 1
  node_stamp_mark "$dir"
}
