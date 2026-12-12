#!/usr/bin/env bash
#
# Fails when a tracked file names mempool.space outside an explicit allowlist.
#
# HQ CLAUDE.md, rules "Never call mempool.space from shipping code" and "No
# mainnet dependency on mempool.space, in any of our products". Every repo of
# the family carries this script verbatim (canonical copy:
# ordpool HQ scripts/check-mempool-space.sh) plus its own allowlist and runs
# both in CI. A repo never edits its copy; a change goes to the canonical copy
# first and is then copied to every repo.
#
# Allowlist: scripts/mempool-space-allowlist.txt, one entry per line,
#   <path>|<the exact line, leading and trailing whitespace trimmed>|<reason>
# Lines starting with # and empty lines are ignored. An entry names one line
# of one file, never a directory, a glob or a pattern, so a new hit always
# fails, even in a file that already has entries. Line numbers are not part of
# an entry: an edit elsewhere in the file does not move it. One entry covers
# every identical line of its file. The workflow that runs this script names
# the host in other words, so it does not match itself.
#
# The script also fails when an entry no longer matches any hit (stale entry).
#
# The host Leather's enterprise instance runs on is never permitted by the
# allowlist above. A line naming it passes only through a separate file,
# scripts/mempool-space-enterprise-allowlist.txt, same format, whose reason
# starts with "shield:" (a test route shield that keeps a wallet extension's
# own vendor calls away from that host) or "deny list:" (a check that fails
# anything naming it). Every other line naming it fails.
#
# Usage: scripts/check-mempool-space.sh [repo-root]   (default: this repo)
#        scripts/check-mempool-space.sh --self-test
# Exit: 0 clean, 1 violation, 2 usage or tool error.

set -euo pipefail

SELF_NAME="check-mempool-space.sh"
ALLOW_REL="scripts/mempool-space-allowlist.txt"
ENT_REL="scripts/mempool-space-enterprise-allowlist.txt"
# Assembled from parts so this script does not match itself.
HOST_RE='mempool[.]space'
ENTERPRISE="leather.""mempool.space"

trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

check() {
  local root="$1"
  local allow="$root/$ALLOW_REL"
  local status=0 rc hits

  set +e
  # -z ends the path and the line number with NUL, so a path that contains
  # a colon (a workflow named repo:check.yml) still splits correctly; NUL
  # becomes the unit separator (\037) because a shell variable cannot hold NUL.
  hits="$(git -C "$root" grep -n -z -I -i -E -e "$HOST_RE" -- . \
    ":(exclude)scripts/$SELF_NAME" ":(exclude)$ALLOW_REL" ":(exclude)$ENT_REL" 2>&1 | tr '\000' '\037')"
  rc=$?
  set -e
  if [ "$rc" -gt 1 ]; then
    echo "git grep failed ($rc): $hits" >&2
    return 2
  fi

  # Both allowlists into parallel arrays: key "path|line", kind (0 normal,
  # 1 enterprise), source file, used flag.
  local -a keys=() kinds=() srcs=() used=()
  local rel kind entry path line reason n
  for kind in 0 1; do
    if [ "$kind" -eq 0 ]; then rel="$ALLOW_REL"; else rel="$ENT_REL"; fi
    [ -f "$root/$rel" ] || continue
    n=0
    while IFS= read -r entry || [ -n "$entry" ]; do
      n=$((n + 1))
      case "$entry" in ''|'#'*) continue ;; esac
      path="${entry%%|*}"
      reason="${entry##*|}"
      line="${entry#*|}"
      line="${line%|*}"
      if [ -z "$path" ] || [ -z "$line" ] || [ -z "$reason" ] || [ "$path" = "$entry" ] || [ "$line" = "$reason" ]; then
        echo "$rel:$n: needs <path>|<line>|<reason>: $entry" >&2
        status=1
        continue
      fi
      if [ "$kind" -eq 1 ]; then
        case "$reason" in
          'shield:'*|'deny list:'*) ;;
          *) echo "$rel:$n: reason must start with \"shield:\" or \"deny list:\": $entry" >&2
             status=1
             continue ;;
        esac
      fi
      keys+=("$path|$(trim "$line")")
      kinds+=("$kind")
      srcs+=("$rel")
      used+=(0)
    done < "$root/$rel"
  done

  if [ "$rc" -eq 0 ]; then
    local hit file rest text key i found want where
    while IFS= read -r hit; do
      file="${hit%%$'\037'*}"
      rest="${hit#*$'\037'}"
      text="$(trim "${rest#*$'\037'}")"
      hit="$file:${rest%%$'\037'*}:${rest#*$'\037'}"
      want=0
      where="$ALLOW_REL"
      if printf '%s' "$text" | grep -qiF -e "$ENTERPRISE"; then
        want=1
        where="$ENT_REL (enterprise host, shield or deny list only)"
      fi
      key="$file|$text"
      found=0
      for i in "${!keys[@]}"; do
        if [ "${kinds[$i]}" -eq "$want" ] && [ "${keys[$i]}" = "$key" ]; then
          used[$i]=1
          found=1
        fi
      done
      if [ "$found" -eq 0 ]; then
        echo "not in $where: $hit" >&2
        status=1
      fi
    done <<< "$hits"
  fi

  local i
  for i in "${!keys[@]}"; do
    if [ "${used[$i]}" -eq 0 ]; then
      echo "stale entry in ${srcs[$i]} (matches no line): ${keys[$i]}" >&2
      status=1
    fi
  done

  if [ "$status" -eq 0 ]; then
    echo "mempool.space: every hit is allowlisted (${#keys[@]} entries)."
  fi
  return "$status"
}

self_test() {
  local tmp script fails=0
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  script="$(cd "$(dirname "$0")" && pwd)/$SELF_NAME"

  run_case() {
    local name="$1" want="$2" got
    set +e
    "$script" "$tmp/repo" >/dev/null 2>&1
    got=$?
    set -e
    if [ "$got" -ne "$want" ]; then
      echo "self-test FAIL: $name: exit $got, want $want" >&2
      fails=$((fails + 1))
    else
      echo "self-test ok: $name"
    fi
  }

  mkdir -p "$tmp/repo/scripts" "$tmp/repo/src"
  git -C "$tmp/repo" init -q
  printf 'const a = 1;\n' > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "no hit" 0

  printf 'const url = "https://mempool.space/api";\n' > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "new hit without entry" 1

  printf 'src/a.ts|const url = "https://mempool.space/api";|fixture provenance\n' > "$tmp/repo/$ALLOW_REL"
  git -C "$tmp/repo" add -A
  run_case "hit with exact entry" 0

  printf 'const url = "https://mempool.space/api";\nconst b = "https://MEMPOOL.SPACE/x";\n' > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "second hit in an allowlisted file, case-insensitive" 1

  printf 'const a = 1;\n' > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "stale entry" 1

  printf 'src/a.ts|const url = "https://mempool.space/api";\n' > "$tmp/repo/$ALLOW_REL"
  printf 'const url = "https://mempool.space/api";\n' > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "entry without reason" 1

  printf 'src/a.ts|const u = "https://%s/api";|fixture provenance\n' "$ENTERPRISE" > "$tmp/repo/$ALLOW_REL"
  printf 'const u = "https://%s/api";\n' "$ENTERPRISE" > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "enterprise host in the normal allowlist" 1

  rm -f "$tmp/repo/$ALLOW_REL"
  printf 'src/a.ts|const u = "https://%s/api";|fixture provenance\n' "$ENTERPRISE" > "$tmp/repo/$ENT_REL"
  git -C "$tmp/repo" add -A
  run_case "enterprise host with a reason that is no shield or deny list" 1

  printf 'src/a.ts|const u = "https://%s/api";|shield: wallet extension vendor calls\n' "$ENTERPRISE" > "$tmp/repo/$ENT_REL"
  git -C "$tmp/repo" add -A
  run_case "enterprise host as a shield entry" 0

  printf 'const u = "https://%s/api";\nconst v = "https://%s/other";\n' "$ENTERPRISE" "$ENTERPRISE" > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "second enterprise line in a shielded file" 1

  printf 'x\n' > "$tmp/repo/src/a.ts"
  git -C "$tmp/repo" add -A
  run_case "stale enterprise entry" 1
  rm -f "$tmp/repo/$ENT_REL"

  mkdir -p "$tmp/repo/.github/workflows"
  printf '# see mempool.space for the API\n' > "$tmp/repo/.github/workflows/repo:check.yml"
  printf '.github/workflows/repo:check.yml|# see mempool.space for the API|Markdown-style reference\n' > "$tmp/repo/$ALLOW_REL"
  git -C "$tmp/repo" add -A
  run_case "path with a colon, allowlisted" 0
  git -C "$tmp/repo" rm -q -f ".github/workflows/repo:check.yml"
  rm -f "$tmp/repo/$ALLOW_REL"
  git -C "$tmp/repo" add -A

  rm -f "$tmp/repo/$ALLOW_REL"
  printf 'x\n' > "$tmp/repo/src/a.ts"
  printf 'see mempool.space\n' > "$tmp/repo/untracked.md"
  run_case "untracked file is ignored" 0

  [ "$fails" -eq 0 ]
}

case "${1:-}" in
  --self-test) self_test ;;
  -*) echo "usage: $0 [repo-root] | --self-test" >&2; exit 2 ;;
  *) check "${1:-$(cd "$(dirname "$0")/.." && pwd)}" ;;
esac
