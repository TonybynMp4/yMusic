/**
 * The dev server's half of recording and replay (see docs/replay.md).
 *
 * `vite --mode record` (or `record-browser`) loads `record.ts` before the app
 * and writes what it sends to the cassette. `vite --mode replay` loads
 * `replay.ts` instead and serves the cassette to it. `YMUSIC_RECORD` and
 * `YMUSIC_REPLAY` pick the cassette by name, a folder under
 * `$XDG_DATA_HOME/ymusic-dev/cassettes`, shared by every worktree.
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, sep } from "node:path";

import { normalizePath, type Plugin } from "vite";

import type { WireRequest, WireResponse } from "./browser.ts";
import type { Entry } from "./cassette.ts";

/**
 * The stand-in for `@tauri-apps/api/core`, which hooks `invoke`. With forward
 * slashes on Windows too, as Vite gives an importer.
 */
const CORE = normalizePath(join(dirname(fileURLToPath(import.meta.url)), "core.ts"));

const ENTRY = /^\d{5}-.*\.json$/;

const CASSETTES = resolve(
  process.env["XDG_DATA_HOME"] || join(homedir(), ".local", "share"),
  "ymusic-dev",
  "cassettes",
);

/** `file` in `dir`, refusing anything that would land outside it. */
function inside(dir: string, file: string): string {
  const path = resolve(dir, file);
  if (!path.startsWith(dir + sep)) throw new Error(`${file} is not inside ${dir}`);
  return path;
}

function cassetteDir(name: string): string {
  if (!/^[\w-]+$/.test(name))
    throw new Error(`a cassette name is letters, digits, _ and -: ${name}`);
  return inside(CASSETTES, name);
}

/** The cassette each mode uses unless the environment names another. */
const MODES: Record<string, { recording: boolean; name: string }> = {
  replay: { recording: false, name: process.env["YMUSIC_REPLAY"] || "default" },
  record: { recording: true, name: process.env["YMUSIC_RECORD"] || "default" },
  "record-browser": { recording: true, name: process.env["YMUSIC_RECORD"] || "signed-out" },
};

/**
 * How many calls this process has recorded. Kept on `globalThis` because
 * Vite evaluates this module again when it restarts, which an edit to the
 * config causes, and the recording has to carry on through that.
 */
const run = ((globalThis as { __ymusicRecording?: { seq: number } }).__ymusicRecording ??= {
  seq: 0,
});

export function replayPlugin(mode: string): Plugin | null {
  const picked = MODES[mode];
  if (picked === undefined) return null;
  const { recording, name } = picked;
  const replaying = !recording;
  const dir = cassetteDir(name);
  const entry = recording ? "/src/replay/record.ts" : "/src/replay/replay.ts";

  return {
    name: "ymusic-replay",
    apply: "serve",
    enforce: "pre",
    // Every import of Tauri's core gets the hooked copy, except the copy's own.
    resolveId(source, importer) {
      if (source === "@tauri-apps/api/core" && importer !== CORE) return CORE;
      return null;
    },
    transformIndexHtml: () => [
      { tag: "script", attrs: { type: "module", src: entry }, injectTo: "head-prepend" },
    ],
    configureServer(server) {
      const log = (line: string) => server.config.logger.info(line, { timestamp: true });
      log(`${recording ? "recording into" : "replaying"} ${dir}`);
      const missed = new Set<string>();

      server.middlewares.use("/__replay", (req, res, next) => {
        void (async () => {
          if (recording && req.method === "POST" && req.url === "/record") {
            const call = JSON.parse(await text(req)) as Omit<Entry, "seq">;
            // The first call replaces the old cassette, so an app that never
            // started leaves it alone and replay never mixes two of them.
            if (run.seq === 0) emptyCassette(dir);
            // Numbered after the body has arrived: calls overlap.
            const saved = { seq: ++run.seq, ...call };
            const number = String(saved.seq).padStart(5, "0");
            const slug = saved.cmd.replace(/[^a-z0-9]+/gi, "_");
            writeFileSync(inside(dir, `${number}-${slug}.json`), json(saved));
            log(`[record] ${number} ${clip(saved.key)}`);
            return send(res, 204, "");
          }
          if (recording && req.method === "POST" && req.url === "/fetch") {
            return send(res, 200, JSON.stringify(await live(JSON.parse(await text(req)))));
          }
          if (req.method === "GET" && req.url === "/mode") {
            return send(res, 200, JSON.stringify(recording ? "record" : "replay"));
          }
          if (replaying && req.method === "GET" && req.url === "/cassette") {
            return send(res, 200, JSON.stringify(readCassette(dir)));
          }
          if (replaying && req.method === "POST" && req.url === "/miss") {
            const key = await text(req);
            if (!missed.has(key)) server.config.logger.warn(`[replay] not recorded: ${clip(key)}`);
            missed.add(key);
            return send(res, 204, "");
          }
          next();
        })().catch((error: unknown) => send(res, 500, String(error)));
      });
    },
  };
}

function emptyCassette(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const file of readdirSync(dir)) if (ENTRY.test(file)) rmSync(inside(dir, file));
}

function readCassette(dir: string): Entry[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => ENTRY.test(file));
  } catch {
    throw new Error(`no cassette at ${dir}: record one first (docs/replay.md)`);
  }
  return files.map((file) => {
    const entry = JSON.parse(readFileSync(inside(dir, file), "utf8")) as Entry;
    const http = entry.http as (Entry["http"] & { json?: unknown }) | undefined;
    if (http && "json" in http) {
      const { json: parsed, ...rest } = http;
      entry.http = { ...rest, body: JSON.stringify(parsed) };
    }
    return entry;
  });
}

/**
 * Sends a request the way `http_fetch` does, for a browser recording signed
 * out. The browser has already set the headers `appFetch` sets; an empty
 * Origin means none, as `http_fetch` takes it.
 */
async function live(request: WireRequest): Promise<WireResponse> {
  const host = new URL(request.url).hostname;
  if (!/(^|\.)(youtube\.com|googlevideo\.com|google\.com|googleapis\.com)$/.test(host)) {
    throw new Error(`not a YouTube host: ${host}`);
  }
  const headers = new Headers(request.headers.filter(([, value]) => value !== ""));
  const body = Buffer.from(request.body, "base64");
  const response = await fetch(request.url, {
    method: request.method,
    headers,
    ...(body.length > 0 ? { body } : {}),
  });
  return {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    headers: [...response.headers],
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
  };
}

async function text(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function send(res: ServerResponse, status: number, body: string): void {
  res.statusCode = status;
  if (body !== "") res.setHeader("content-type", "application/json");
  res.end(body);
}

/** Pretty-printed when the body is JSON, so a cassette reads in a diff. */
function json(entry: Entry): string {
  if (entry.http?.encoding === "utf8") {
    try {
      const parsed = JSON.parse(entry.http.body) as unknown;
      return `${JSON.stringify({ ...entry, http: { ...entry.http, body: undefined, json: parsed } }, null, 2)}\n`;
    } catch {
      // Not JSON: kept as text.
    }
  }
  return `${JSON.stringify(entry, null, 2)}\n`;
}

function clip(line: string): string {
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}
