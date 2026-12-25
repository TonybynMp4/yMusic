#!/usr/bin/env bash
# Checks ci-changes.sh against a table of changes and the jobs each needs.
# Run it from anywhere; CI runs it in the github job.
set -uo pipefail

script="$(dirname "$0")/ci-changes.sh"
failures=0

# Runs the script with `args` on `paths` and compares the six values it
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
    echo "  want web format rust github package android = $want"
    echo "  got                                         = $got (exit $status)"
    sed 's/^/  stderr: /' "$err"
    failures=$((failures + 1))
  fi
  rm -f "$err"
}

# expect "<paths, one per line>" "<web> <format> <rust> <github> <package> <android>"
expect() {
  check "$(printf '%s' "$1" | paste -sd,)" "$1" "$2"
}

#      paths                                           web   format rust  github package android
expect "PLAN.md"                                      "false true false false false false"
expect $'docs/browse.md\nPROGRESS.md'                 "false true false false false false"
expect ".github/pull_request_template.md"             "false true false false false false"
expect ".github/dependabot.yml"                       "false false false true false false"
expect ".github/workflows/release.yml"                "false false false true false false"
expect ".github/scripts/ci-changes.sh"                "false false false true false false"
expect ".github/workflows/ci.yml"                     "true false true true false true"
expect ".github/actions/setup-linux/action.yml"       "false false true true true false"
expect ".github/actions/setup-web/action.yml"         "true false true true false true"
expect ".github/scripts/release-notes.py"             "true false true true false true"
expect $'.github/dependabot.yml\nREADME.md'           "false true false true false false"
expect "apps/desktop/src-tauri/src/lib.rs"            "false false true false false false"
expect "apps/desktop/src/Browse.tsx"                  "true false false false false false"
expect $'apps/desktop/src/Browse.tsx\ndocs/browse.md' "true false false false false false"
expect "packages/ipc/src/bindings.ts"                 "true false true false false false"
expect "pnpm-lock.yaml"                               "true false true false true false"
expect "apps/desktop/src-tauri/Cargo.lock"            "false false true false true false"
expect "apps/desktop/src-tauri/tauri.conf.json"       "false false true false true false"
expect "apps/desktop/src-tauri/packaging/ymusic.desktop" "false false true false true false"
expect "apps/desktop/package.json"                    "true false true false true false"
expect ".github/workflows/package.yml"                "false false false true true false"
NPM_TAURI_CHANGED=false expect "pnpm-lock.yaml"       "true false true false false false"
NPM_TAURI_CHANGED=false expect $'pnpm-lock.yaml\napps/desktop/src-tauri/Cargo.lock' "true false true false true false"
expect ".github/actions/setup-android/action.yml"     "false false false true false true"
expect ".github/workflows/android-release.yml"        "false false false true false false"
expect "apps/android/app-tv/build.gradle.kts"         "false false false false false true"
expect $'apps/android/settings.gradle.kts\ndocs/android.md' "false true false false false true"
expect $'apps/android/settings.gradle.kts\napps/desktop/src/Browse.tsx' "true false false false false true"
expect "apps/something-new/main.go"                   "true false true false false false"
expect ""                                             "true false true true false true"
check "--full" "" "true false true true false true" --full

if ((failures > 0)); then
  echo "$failures case(s) failed"
  exit 1
fi
echo "All cases pass."
