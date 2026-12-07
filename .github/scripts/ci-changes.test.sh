#!/usr/bin/env bash
# Checks ci-changes.sh against a table of changes and the jobs each needs.
# Run it from anywhere; CI runs it in the github job.
set -uo pipefail

script="$(dirname "$0")/ci-changes.sh"
failures=0

# Runs the script with `args` on `paths` and compares the four values it
# prints with `want`. A crash counts as a failure, shown with its stderr.
check() {
  local name=$1 paths=$2 want=$3 out err status got
  shift 3
  err=$(mktemp)
  out=$(printf '%s' "$paths" | "$script" "$@" 2>"$err")
  status=$?
  got=$(printf '%s\n' "$out" | cut -d= -f2 | paste -sd' ')
  if ((status != 0)) || [[ $got != "$want" ]]; then
    echo "FAIL: $name"
    echo "  want web format rust github = $want"
    echo "  got                         = $got (exit $status)"
    sed 's/^/  stderr: /' "$err"
    failures=$((failures + 1))
  fi
  rm -f "$err"
}

# expect "<paths, one per line>" "<web> <format> <rust> <github>"
expect() {
  check "$(printf '%s' "$1" | paste -sd,)" "$1" "$2"
}

#      paths                                           web   format rust  github
expect "PLAN.md"                                      "false true false false"
expect $'docs/browse.md\nPROGRESS.md'                 "false true false false"
expect ".github/pull_request_template.md"             "false true false false"
expect ".github/dependabot.yml"                       "false false false true"
expect ".github/workflows/release.yml"                "false false false true"
expect ".github/scripts/ci-changes.sh"                "false false false true"
expect ".github/workflows/ci.yml"                     "true false true true"
expect ".github/actions/setup-linux/action.yml"       "false false true true"
expect ".github/actions/setup-web/action.yml"         "true false true true"
expect ".github/scripts/release-notes.py"             "true false true true"
expect $'.github/dependabot.yml\nREADME.md'           "false true false true"
expect "apps/desktop/src-tauri/src/lib.rs"            "false false true false"
expect "apps/desktop/src/Browse.tsx"                  "true false false false"
expect $'apps/desktop/src/Browse.tsx\ndocs/browse.md' "true false false false"
expect "packages/ipc/src/bindings.ts"                 "true false true false"
expect "pnpm-lock.yaml"                               "true false true false"
expect ""                                             "true false true true"
check "--full" "" "true false true true" --full

if ((failures > 0)); then
  echo "$failures case(s) failed"
  exit 1
fi
echo "All cases pass."
