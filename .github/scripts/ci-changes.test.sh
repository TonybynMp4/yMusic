#!/usr/bin/env bash
# Checks ci-changes.sh against a table of changes and the jobs each needs.
# Run it from anywhere; CI runs it in the github job.
set -euo pipefail

script="$(dirname "$0")/ci-changes.sh"
failures=0

# expect "<paths, one per line>" "<web> <web_full> <rust> <github>"
expect() {
  local paths=$1 want=$2 got
  got=$(printf '%s' "$paths" | "$script" 2>/dev/null | cut -d= -f2 | paste -sd' ')
  if [[ $got != "$want" ]]; then
    echo "FAIL: $(printf '%s' "$paths" | paste -sd,)"
    echo "  want web web_full rust github = $want"
    echo "  got                           = $got"
    failures=$((failures + 1))
  fi
}

#      paths                                           web   full  rust  github
expect "PLAN.md"                                      "true false false false"
expect $'docs/browse.md\nPROGRESS.md'                 "true false false false"
expect ".github/pull_request_template.md"             "true false false false"
expect ".github/dependabot.yml"                       "false false false true"
expect ".github/workflows/release.yml"                "false false false true"
expect ".github/scripts/ci-changes.sh"                "false false false true"
expect ".github/workflows/ci.yml"                     "true true true true"
expect ".github/actions/setup-linux/action.yml"       "false false true true"
expect $'.github/dependabot.yml\nREADME.md'           "true false false true"
expect "apps/desktop/src-tauri/src/lib.rs"            "false false true false"
expect "apps/desktop/src/Browse.tsx"                  "true true false false"
expect $'apps/desktop/src/Browse.tsx\ndocs/browse.md' "true true false false"
expect "packages/ipc/src/bindings.ts"                 "true true true false"
expect "pnpm-lock.yaml"                               "true true true false"
expect ""                                             "true true true true"

full=$("$script" --full | cut -d= -f2 | paste -sd' ')
if [[ $full != "true true true true" ]]; then
  echo "FAIL: --full gave $full"
  failures=$((failures + 1))
fi

if ((failures > 0)); then
  echo "$failures case(s) failed"
  exit 1
fi
echo "All cases pass."
