#!/usr/bin/env node
// `tauri dev` for a replay (docs/replay.md), on this worktree's own port.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { replayPort } from "../src/replay/port.ts";

const tauri = fileURLToPath(import.meta.resolve("@tauri-apps/cli/tauri.js"));
const page = JSON.stringify({ build: { devUrl: `http://localhost:${replayPort()}` } });
const { status } = spawnSync(
  process.execPath,
  [
    tauri,
    "dev",
    "--config",
    "src-tauri/tauri.replay.conf.json",
    "--config",
    page,
    ...process.argv.slice(2),
  ],
  { stdio: "inherit" },
);
process.exit(status ?? 1);
