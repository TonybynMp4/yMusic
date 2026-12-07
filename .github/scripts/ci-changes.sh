#!/usr/bin/env bash
# Decides which CI jobs a change needs. Reads the changed paths, one per line,
# on stdin and prints four lines:
#
#   web=true|false        the web job runs
#   web_full=true|false   all of it; false runs only the oxfmt check
#   rust=true|false       the rust job runs
#   github=true|false     the github job (actionlint) runs
#
# With --full, or with no paths at all, every job runs in full. A path that no
# rule below names runs web and rust in full, so a new kind of file is checked
# until someone decides otherwise.
#
# Try it on a branch with:
#   git diff --name-only --no-renames origin/main... | .github/scripts/ci-changes.sh
# and check the rules with .github/scripts/ci-changes.test.sh.
set -euo pipefail

web_format=false
web_full=false
rust=false
github=false

# What one changed path needs. The first rule that matches wins.
classify() {
  case $1 in
    # The workflow that defines the jobs, so a change to it runs them all.
    .github/workflows/ci.yml)
      web_full=true
      rust=true
      github=true
      ;;
    # What the rust job (and the release build) installs with.
    .github/actions/setup-linux/*)
      rust=true
      github=true
      ;;
    # Markdown is only ever formatted, never compiled, linted or tested, so
    # docs need oxfmt alone. This comes before the rest of .github so the pull
    # request template counts as docs.
    docs/* | *.md)
      web_format=true
      ;;
    # The other workflows, dependabot.yml, and the scripts. None is read by
    # the web or rust job; actionlint checks the workflows and their shell,
    # and the github job tests this script.
    .github/*)
      github=true
      ;;
    # oxlint and oxfmt ignore src-tauri, and the TypeScript projects and the
    # Vite build don't reach into it. A Rust change that moves the IPC types
    # also has to change packages/ipc/src/bindings.ts, which runs web.
    apps/desktop/src-tauri/*)
      rust=true
      ;;
    # Frontend source only reaches the crate as the built assets in
    # apps/desktop/dist, which generate_context! embeds but no Rust test
    # reads, and a change that breaks the Vite build fails the web job. Not
    # listed here, so they run rust as well:
    # - packages/ipc: the bindings test compares packages/ipc/src/bindings.ts
    #   with what the Rust commands export.
    # - packages/youtube/botguard: botguard.rs embeds it with include_str!.
    # - index.html, vite.config.ts, package.json files, pnpm-lock.yaml and
    #   tsconfigs: they decide whether the dist build the rust job runs
    #   succeeds.
    apps/desktop/src/*.ts | apps/desktop/src/*.tsx | apps/desktop/src/*.css | \
      packages/core/src/* | packages/youtube/src/*)
      web_full=true
      ;;
    *)
      web_full=true
      rust=true
      ;;
  esac
}

if (($# > 1)) || [[ $# == 1 && $1 != --full ]]; then
  echo "Usage: $0 [--full] < paths" >&2
  exit 2
fi

if [[ ${1-} == --full ]]; then
  web_full=true
  rust=true
  github=true
else
  count=0
  # The || keeps a last line that has no trailing newline.
  while IFS= read -r path || [[ -n $path ]]; do
    [[ -z $path ]] && continue
    count=$((count + 1))
    classify "$path"
  done
  if ((count == 0)); then
    echo "No changed paths, so running every job." >&2
    web_full=true
    rust=true
    github=true
  fi
fi

web=false
if [[ $web_full == true || $web_format == true ]]; then web=true; fi

echo "web=$web"
echo "web_full=$web_full"
echo "rust=$rust"
echo "github=$github"
