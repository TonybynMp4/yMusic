#!/usr/bin/env node
// Drives the real app over WebDriver, for agents taking screenshots of a
// replay (docs/replay.md). One command per run; the session lives between
// runs in a state file.
//
//   node scripts/drive.mjs start             launch the app under tauri-driver
//   node scripts/drive.mjs eval '<js>'       run an async function body, print what it returns
//   node scripts/drive.mjs click '<text>'    click the innermost element with exactly this text,
//                                            or the first match if the argument is a CSS selector
//   node scripts/drive.mjs type '<css>' '<text>'   type into an element; a trailing \n presses Enter
//   node scripts/drive.mjs shot <file.png> [css]   the window, or one element
//   node scripts/drive.mjs stop              close the app and tauri-driver
//
// Needs `pnpm dev:replay` serving the page, and a binary built once by
// `pnpm app:replay`. A replay runs on a display, a D-Bus session and a profile
// of its own, so it opens no window here and starts the same every time. A
// `pnpm record` build runs as itself, to record the account it is signed in to.
//
// Exits with 1 when a command fails, so a script stops
// before it takes a screenshot of the wrong screen.

import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { replayPort } from "../src/replay/port.ts";

// Beside the build, so one worktree never stops another's session.
const TARGET = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri/target");
const STATE = join(TARGET, "drive.json");
const LOG = join(TARGET, "drive.log");
const PROFILE = join(TARGET, "drive-profile");
const APP = join(TARGET, "debug", "ymusic");
/** Matches `src-tauri/tauri.replay.conf.json`; Tauri compiles it into the app. */
const REPLAY_IDENTIFIER = "dev.tony.ymusic.replay";
const ENTER = "\uE007";

const [command, ...args] = process.argv.slice(2);

async function call(port, method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${value.error}: ${value.message}`);
  return value;
}

/** A WebDriver id, checked before it goes into a URL path. */
function webdriverId(value) {
  if (typeof value !== "string" || !/^[\w-]+$/.test(value))
    throw new Error(`not a WebDriver id: ${value}`);
  return value;
}

/** A port, checked before it goes into a URL. */
function localPort(value) {
  const port = String(value);
  if (!/^\d{4,5}$/.test(port)) throw new Error(`not a port: ${port}`);
  return port;
}

function session() {
  if (!existsSync(STATE)) throw new Error("no session: run `drive.mjs start` first");
  const { id, port, driver } = JSON.parse(readFileSync(STATE, "utf8"));
  // `stop` signals this process group, and group 1 would be everything.
  if (!Number.isInteger(driver) || driver <= 1) throw new Error(`bad driver in ${STATE}`);
  return { id: webdriverId(id), port: localPort(port), driver };
}

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function run(script) {
  const { id, port } = session();
  const { error, value } = await call(port, "POST", `/session/${id}/execute/async`, {
    script: `const done = arguments[arguments.length - 1];
      (async () => { ${script} })().then(
        (value) => done({ value: value === undefined ? null : value }),
        (error) => done({ error: String(error) }));`,
    args: [],
  });
  if (error !== undefined) throw new Error(error);
  return value;
}

async function element(css) {
  const { id, port } = session();
  const found = await call(port, "POST", `/session/${id}/element`, {
    using: "css selector",
    value: css,
  });
  return webdriverId(Object.values(found)[0]);
}

async function driverAnswers(port) {
  try {
    await call(port, "GET", "/status");
    return true;
  } catch {
    return false;
  }
}

async function waitForDriver(port) {
  for (let tries = 0; tries < 100; tries++) {
    if (await driverAnswers(port)) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`tauri-driver did not start: see ${LOG}`);
}

/**
 * Stops before launching a build that would show a broken or the wrong page.
 * Returns whether the build is a replay, or else one from `pnpm record`.
 */
async function checkReady() {
  if (!existsSync(APP)) throw new Error(`no app at ${APP}: run \`pnpm app:replay\` once`);
  if (existsSync(STATE) && (await driverAnswers(session().port))) {
    throw new Error("already started: run `drive.mjs stop` first");
  }
  // Every `tauri dev` builds to the same path, and any but a replay build
  // runs on the installed app's data.
  const app = readFileSync(APP);
  const replay = app.includes(REPLAY_IDENTIFIER);
  const page = `http://localhost:${replay ? replayPort() : 1420}`;
  const mode = await fetch(`${page}/__replay/mode`)
    .then((response) => response.json())
    .catch(() => null);
  if (replay && !app.includes(page)) {
    throw new Error(`the last build does not load ${page}: run \`pnpm app:replay\` again`);
  }
  if (replay && mode !== "replay") {
    throw new Error(`no replay served at ${page}: run \`pnpm dev:replay\``);
  }
  if (!replay && mode !== "record") {
    throw new Error("the last build was not a replay build: run `pnpm app:replay` again");
  }
  return replay;
}

function kill(driver) {
  try {
    // The whole group: the display and the D-Bus session go with it.
    process.kill(-driver);
  } catch {
    // Already gone.
  }
}

switch (command) {
  case "start": {
    const replay = await checkReady();
    const port = await freePort();
    const driverBin = join(homedir(), ".cargo", "bin", "tauri-driver");
    let line = [
      existsSync(driverBin) ? driverBin : "tauri-driver",
      "--port",
      String(port),
      "--native-port",
      String(await freePort()),
    ];
    let env = process.env;
    if (replay) {
      const screen = ["xvfb-run", "-a", "-s", "-screen 0 1440x900x24"];
      line = ["dbus-run-session", "--", ...screen, ...line];
      rmSync(PROFILE, { recursive: true, force: true });
      env = {
        ...env,
        GDK_BACKEND: "x11",
        XDG_DATA_HOME: join(PROFILE, "data"),
        XDG_CONFIG_HOME: join(PROFILE, "config"),
        XDG_CACHE_HOME: join(PROFILE, "cache"),
      };
    }
    const log = openSync(LOG, "w");
    const driver = spawn(line[0], line.slice(1), {
      detached: true,
      stdio: ["ignore", log, log],
      env,
    });
    driver.unref();
    let sessionId;
    try {
      await waitForDriver(port);
      ({ sessionId } = await call(port, "POST", "/session", {
        capabilities: { alwaysMatch: { "tauri:options": { application: APP } } },
      }));
    } catch (error) {
      kill(driver.pid);
      throw error;
    }
    writeFileSync(STATE, JSON.stringify({ id: sessionId, port, driver: driver.pid }));
    console.log(`started session ${sessionId}`);
    break;
  }
  case "eval":
    console.log(JSON.stringify(await run(args[0]), null, 2));
    break;
  case "click": {
    const target = JSON.stringify(args[0]);
    const result = await run(`
      const all = [...document.querySelectorAll("body *")];
      const byText = all.filter((el) => el.textContent.trim() === ${target})
        .find((el) => ![...el.children].some((child) => child.textContent.trim() === ${target}));
      let el = byText;
      if (!el) { try { el = document.querySelector(${target}); } catch {} }
      if (!el) throw new Error("nothing matches " + ${target});
      el.scrollIntoView({ block: "center" });
      el.click();
      return { clicked: el.tagName.toLowerCase() };`);
    console.log(JSON.stringify(result));
    break;
  }
  case "type": {
    const { id, port } = session();
    const text = args[1].endsWith("\\n") ? `${args[1].slice(0, -2)}${ENTER}` : args[1];
    await call(port, "POST", `/session/${id}/element/${await element(args[0])}/value`, { text });
    break;
  }
  case "shot": {
    const { id, port } = session();
    const path = args[1]
      ? `/session/${id}/element/${await element(args[1])}/screenshot`
      : `/session/${id}/screenshot`;
    writeFileSync(args[0], Buffer.from(await call(port, "GET", path), "base64"));
    console.log(resolve(args[0]));
    break;
  }
  case "stop": {
    const { id, port, driver } = session();
    // With no driver answering, its pid may belong to something else by now.
    if (await driverAnswers(port)) {
      await call(port, "DELETE", `/session/${id}`).catch(() => {});
      kill(driver);
    }
    rmSync(STATE);
    break;
  }
  default:
    console.error(
      "usage: drive.mjs start | eval <js> | click <text> | type <css> <text> | shot <file> [css] | stop",
    );
    process.exit(1);
}
