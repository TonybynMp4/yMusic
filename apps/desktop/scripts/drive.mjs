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
// `pnpm app:replay`. Exits with 1 when a command fails, so a script stops
// before it takes a screenshot of the wrong screen.

import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DRIVER = "http://127.0.0.1:4444";
const PAGE = "http://localhost:1420";
// Beside the build, so one worktree never stops another's session.
const TARGET = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri/target");
const STATE = join(TARGET, "drive.json");
const LOG = join(TARGET, "drive.log");
const APP = join(TARGET, "debug", "ymusic");
/** Matches `src-tauri/tauri.replay.conf.json`; Tauri compiles it into the app. */
const REPLAY_IDENTIFIER = "dev.tony.ymusic.replay";
const ENTER = "";

const [command, ...args] = process.argv.slice(2);

async function call(method, path, body) {
  const response = await fetch(`${DRIVER}${path}`, {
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

function session() {
  if (!existsSync(STATE)) throw new Error("no session: run `drive.mjs start` first");
  const state = JSON.parse(readFileSync(STATE, "utf8"));
  return { id: webdriverId(state.id), driver: state.driver };
}

async function run(script) {
  const { id } = session();
  const { error, value } = await call("POST", `/session/${id}/execute/async`, {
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
  const { id } = session();
  const found = await call("POST", `/session/${id}/element`, {
    using: "css selector",
    value: css,
  });
  return webdriverId(Object.values(found)[0]);
}

async function driverAnswers() {
  try {
    await call("GET", "/status");
    return true;
  } catch {
    return false;
  }
}

async function waitForDriver() {
  for (let tries = 0; tries < 50; tries++) {
    if (await driverAnswers()) return;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`tauri-driver did not start: see ${LOG}`);
}

/** Stops before launching a build that would show a broken or the wrong page. */
async function checkReady() {
  if (!existsSync(APP)) throw new Error(`no app at ${APP}: run \`pnpm app:replay\` once`);
  if (await driverAnswers()) {
    throw new Error(
      existsSync(STATE)
        ? "already started: run `drive.mjs stop` first"
        : `another tauri-driver answers at ${DRIVER}, perhaps another worktree's`,
    );
  }
  const mode = await fetch(`${PAGE}/__replay/mode`)
    .then((response) => response.json())
    .catch(() => null);
  if (mode === null) throw new Error(`no recording served at ${PAGE}: run \`pnpm dev:replay\``);
  // `pnpm record` and `pnpm dev:app` build to the same path, under the
  // installed app's identifier and so on its data.
  if (mode === "replay" && !readFileSync(APP).includes(REPLAY_IDENTIFIER)) {
    throw new Error("the last build was not a replay build: run `pnpm app:replay` again");
  }
}

switch (command) {
  case "start": {
    await checkReady();
    const log = openSync(LOG, "w");
    const driverBin = join(homedir(), ".cargo", "bin", "tauri-driver");
    const driver = spawn(existsSync(driverBin) ? driverBin : "tauri-driver", [], {
      detached: true,
      stdio: ["ignore", log, log],
    });
    driver.unref();
    let sessionId;
    try {
      await waitForDriver();
      ({ sessionId } = await call("POST", "/session", {
        capabilities: { alwaysMatch: { "tauri:options": { application: APP } } },
      }));
    } catch (error) {
      driver.kill();
      throw error;
    }
    writeFileSync(STATE, JSON.stringify({ id: sessionId, driver: driver.pid }));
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
    const { id } = session();
    const text = args[1].endsWith("\\n") ? `${args[1].slice(0, -2)}${ENTER}` : args[1];
    await call("POST", `/session/${id}/element/${await element(args[0])}/value`, { text });
    break;
  }
  case "shot": {
    const { id } = session();
    const path = args[1]
      ? `/session/${id}/element/${await element(args[1])}/screenshot`
      : `/session/${id}/screenshot`;
    writeFileSync(args[0], Buffer.from(await call("GET", path), "base64"));
    console.log(resolve(args[0]));
    break;
  }
  case "stop": {
    const { id, driver } = session();
    // With no driver answering, its pid may belong to something else by now.
    if (await driverAnswers()) {
      await call("DELETE", `/session/${id}`).catch(() => {});
      try {
        process.kill(driver);
      } catch {
        // Already gone.
      }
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
