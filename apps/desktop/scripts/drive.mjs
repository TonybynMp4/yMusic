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
// `pnpm app:replay`.

import { spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DRIVER = "http://127.0.0.1:4444";
const STATE = join(tmpdir(), "ymusic-drive.json");
const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri/target/debug/ymusic");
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
  return call("POST", `/session/${id}/execute/async`, {
    script: `const done = arguments[arguments.length - 1];
      (async () => { ${script} })().then(done, (error) => done({ error: String(error) }));`,
    args: [],
  });
}

async function element(css) {
  const { id } = session();
  const found = await call("POST", `/session/${id}/element`, {
    using: "css selector",
    value: css,
  });
  return webdriverId(Object.values(found)[0]);
}

async function waitForDriver() {
  for (let tries = 0; tries < 50; tries++) {
    try {
      await call("GET", "/status");
      return;
    } catch {
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  throw new Error("tauri-driver did not start");
}

switch (command) {
  case "start": {
    if (!existsSync(APP)) throw new Error(`no app at ${APP}: run \`pnpm app:replay\` once`);
    const log = openSync(join(tmpdir(), "ymusic-drive.log"), "w");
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
      if (!el) return { error: "nothing matches " + ${target} };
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
    await call("DELETE", `/session/${id}`).catch(() => {});
    try {
      process.kill(driver);
    } catch {
      // Already gone.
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
