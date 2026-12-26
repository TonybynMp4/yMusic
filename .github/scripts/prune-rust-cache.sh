#!/usr/bin/env bash
# Deletes the Rust build output that the current build doesn't use, before
# rust-cache saves it. rust-cache cleans dependencies by crate name, so every
# Cargo.lock change left the old builds behind and the cache grew to 13 GB.
#
# Reads the JSON messages of the cargo commands to keep the output of, which
# name each build by its hash, and prunes target/debug. Run it from the crate:
#   cargo clippy --locked --message-format=json | prune-rust-cache.sh
set -euo pipefail

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Without a single hash, grep fails and nothing is deleted.
grep -oE -- '-[0-9a-f]{16}' | cut -c2- | sort -u > "$work/live"

find target/debug/deps target/debug/build target/debug/.fingerprint -mindepth 1 -maxdepth 1 |
  awk 'NR == FNR { live[$0]; next }
    match($0, /-[0-9a-f]{16}(\.[a-z]+)*$/) && !(substr($0, RSTART + 1, 16) in live)' \
    "$work/live" - > "$work/stale"
echo "Deleting $(wc -l < "$work/stale") stale entries."
xargs -r rm -rf < "$work/stale"
