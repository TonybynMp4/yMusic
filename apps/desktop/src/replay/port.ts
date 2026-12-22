import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

/**
 * The port a replay is served on, the same every time in one worktree and
 * different in another, so two of them can replay at once. It can't be any
 * free port: Tauri compiles the page's address into the app.
 */
export function replayPort(): number {
  const worktree = fileURLToPath(new URL("../..", import.meta.url));
  // 20000 to 29999, below the ports Linux hands out by itself.
  return 20000 + (createHash("sha256").update(worktree).digest().readUInt32BE() % 10000);
}
