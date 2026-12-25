#!/usr/bin/env bash
# Decides which CI jobs a change needs. Reads the changed paths, one per line,
# on stdin and prints six lines:
#
#   web=true|false      the web job: oxlint, oxfmt, knip, typecheck, tests, build
#   format=true|false   the format job: the oxfmt check alone, for a change
#                       that needs nothing else from web; false when web runs
#   rust=true|false     the rust job
#   github=true|false   the github job: actionlint, shellcheck, the test of
#                       this script
#   package=true|false  the package job: the release build of the .deb, and
#                       installing it in a bare Debian (package.yml)
#   android=true|false  the android job: tests, lint and debug builds of the
#                       phone and TV apps
#
# With --full, or with no paths at all, every job but format and package
# runs. package takes ten minutes, so it runs only for a change to how the
# package builds, and the Release workflow runs it on what it publishes. A path
# that no rule below names runs web and rust, so a new kind of file is checked
# until someone decides otherwise.
#
# NPM_TAURI_CHANGED=false says the npm manifests and lockfile changed without
# moving a Tauri package, so they don't need the package job. ci.yml works it
# out from the diff; unset, they do.
#
# Try it on a branch with:
#   git diff --name-only --no-renames origin/main... | .github/scripts/ci-changes.sh
# and check the rules with .github/scripts/ci-changes.test.sh.
set -euo pipefail

format=false
web=false
rust=false
github=false
package=false
android=false

# What one changed path needs. package comes first and on its own, since
# these paths need their usual jobs too. Below it, the first rule that
# matches wins.
classify() {
  case $1 in
    # What decides whether `tauri build` and the repack succeed: the crate's
    # manifest and lockfile, the bundle config and files, and the build itself.
    apps/desktop/src-tauri/Cargo.toml | apps/desktop/src-tauri/Cargo.lock | \
      apps/desktop/src-tauri/build.rs | apps/desktop/src-tauri/tauri.conf.json | \
      apps/desktop/src-tauri/packaging/* | apps/desktop/src-tauri/icons/* | \
      .github/workflows/package.yml | .github/actions/setup-linux/*)
      package=true
      ;;
    # The Tauri CLI refuses to build when its npm packages and the crate
    # differ by a minor version. The web and rust jobs run the same Vite
    # build, so nothing else in these files needs the package job.
    package.json | apps/desktop/package.json | pnpm-lock.yaml | pnpm-workspace.yaml)
      if [[ ${NPM_TAURI_CHANGED-true} != false ]]; then package=true; fi
      ;;
  esac
  case $1 in
    # The workflow that defines the jobs, so a change to it runs them all.
    .github/workflows/ci.yml)
      web=true
      rust=true
      android=true
      github=true
      ;;
    # What the rust job (and the release build) installs with.
    .github/actions/setup-linux/*)
      rust=true
      github=true
      ;;
    # What the android job (and the Android release build) installs with.
    .github/actions/setup-android/*)
      android=true
      github=true
      ;;
    # Markdown is only ever formatted, never compiled, linted or tested, so
    # docs need oxfmt alone. This comes before the rest of .github so the pull
    # request template counts as docs.
    docs/* | *.md)
      format=true
      ;;
    # The other workflows, dependabot.yml, and the shell scripts: the kinds
    # the github job checks, and that the web and rust jobs never read. Any
    # other file under .github, such as a new action or a script in another
    # language, falls through to the default.
    .github/workflows/*.yml | .github/dependabot.yml | .github/scripts/*.sh)
      github=true
      ;;
    # Anything else under .github, such as a new action or a script in
    # another language: every job, until a rule above names it.
    .github/*)
      web=true
      rust=true
      android=true
      github=true
      ;;
    # The Gradle project. The pnpm workspace and the crate don't read it,
    # oxfmt ignores it, and it reads nothing outside itself.
    apps/android/*)
      android=true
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
      web=true
      ;;
    *)
      web=true
      rust=true
      ;;
  esac
}

if (($# > 1)) || [[ $# == 1 && $1 != --full ]]; then
  echo "Usage: $0 [--full] < paths" >&2
  exit 2
fi

if [[ ${1-} == --full ]]; then
  web=true
  rust=true
  github=true
  android=true
else
  count=0
  # The || keeps a last line that has no trailing newline.
  while IFS= read -r path || [[ -n $path ]]; do
    [[ -z $path ]] && continue
    count=$((count + 1))
    classify "$path"
  done
  if ((count == 0)); then
    echo "No changed paths, so running every job but package." >&2
    web=true
    rust=true
    github=true
    android=true
  fi
fi

# The web job runs oxfmt too.
if [[ $web == true ]]; then format=false; fi

echo "web=$web"
echo "format=$format"
echo "rust=$rust"
echo "github=$github"
echo "package=$package"
echo "android=$android"
