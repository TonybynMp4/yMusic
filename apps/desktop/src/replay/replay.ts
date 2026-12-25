/**
 * Answers IPC calls from a cassette.
 *
 * In a plain browser (`pnpm dev:replay`) it answers every call, so the app
 * runs with no core, no account and no network. In the app (`pnpm
 * app:replay`) the real core answers, except for YouTube's requests and the
 * commands `fromCassette` names, which would reach the user's own session or
 * desktop.
 *
 * A YouTube request that was never recorded fails, and is reported to the
 * dev server's terminal and kept in `window.__replayMisses`, so an agent
 * can tell a missing recording from a broken page.
 */

// Must stay the first import: see internals.ts.
import { handleIpc, mocked } from "./internals.ts";

import { decodeFrame, encodeFrame } from "@ymusic/ipc";

import type { Settings } from "@ymusic/ipc";

import { browserAnswer, seedSettings } from "./browser.ts";
import { hookInvoke } from "./core.ts";
import { commandKey, decodeBody, httpKey, plainArgs, Timeline, type Entry } from "./cassette.ts";

declare global {
  interface Window {
    __replayMisses: string[];
  }
}

/** Matches `src-tauri/tauri.replay.conf.json`. */
const REPLAY_IDENTIFIER = "dev.tony.ymusic.replay";

/**
 * What the app never sends to its core while replaying. The account
 * commands read and write the OS keyring, which every copy of the app
 * shares, so signing out here would sign the user's own app out. The login
 * entry is the desktop's, and the update commands would reach GitHub and
 * install a package over the user's own app.
 */
function fromCassette(cmd: string): boolean {
  return cmd.startsWith("account_") || cmd.startsWith("autostart_") || cmd.startsWith("update_");
}

window.__replayMisses = [];
const timeline = fetch("/__replay/cassette")
  .then(async (response) => {
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()) as Entry[];
  })
  .then((entries) => {
    console.info(`replaying ${entries.length} recorded calls`);
    // Settings stay live in the tab, starting from the recorded ones, so a
    // toggle changes what the page shows as it would in the app.
    const settings = entries.findLast((entry) => entry.cmd === "settings_get");
    if (settings?.result) seedSettings(settings.result as Settings);
    return new Timeline(entries);
  });

async function answer(cmd: string, args: unknown): Promise<unknown> {
  const recorded = await timeline;
  if (cmd === "http_fetch") {
    const { head, body } = decodeFrame<{ method: string; url: string }>(
      new Uint8Array(args as ArrayBuffer),
    );
    const key = httpKey(head.method, head.url, body);
    const entry = recorded.find(key);
    if (entry === undefined) return miss(key);
    if (entry.http === undefined) throw new Error(String(entry.error));
    const { http } = entry;
    return encodeFrame(
      {
        status: http.status,
        statusText: http.statusText,
        url: http.finalUrl,
        headers: http.headers,
      },
      decodeBody(http),
    ).buffer;
  }
  if (cmd === "settings_get" || cmd === "settings_set") return browserAnswer(cmd, args);
  const plain = plainArgs(cmd, args);
  const entry = recorded.find(commandKey(cmd, plain));
  if (entry === undefined) return browserAnswer(cmd, args);
  if ("error" in entry) throw new Error(String(entry.error));
  return entry.result;
}

if (mocked) {
  handleIpc(answer);
} else {
  // A build under the app's own identifier would write the replay's
  // settings, queue and library over the user's. `pnpm app:replay` builds
  // under REPLAY_IDENTIFIER; anything else is refused before reaching Rust.
  let checked: Promise<void> | null = null;
  hookInvoke(async (cmd, args, next) => {
    checked ??= (next("plugin:app|identifier") as Promise<string>).then((identifier) => {
      if (identifier !== REPLAY_IDENTIFIER) {
        throw new Error(`replay needs a build from \`pnpm app:replay\`, not ${identifier}`);
      }
    });
    await checked;
    return cmd === "http_fetch" || fromCassette(cmd) ? answer(cmd, args) : next(cmd, args);
  });
}

function miss(key: string): never {
  window.__replayMisses.push(key);
  void fetch("/__replay/miss", { method: "POST", body: key });
  throw new Error(`replay: nothing recorded for ${key}`);
}
