#!/usr/bin/env node
// Works out an Android release: `node scripts/android-version.mjs <mobile|tv> <patch|minor|major|x.y.z|x.y.z-beta.n>`.
//
// Prints the version, its versionCode and the tag as `key=value` lines. Each
// app counts from its own tags (android-mobile-v0.1.0, android-tv-v0.1.0), so
// no file holds the version. Android refuses to install a lower versionCode
// over a higher one, so a version at or below the app's newest is an error.

import { execFileSync } from "node:child_process";

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const [app, input] = process.argv.slice(2);
if (!["mobile", "tv"].includes(app) || !input) {
  fail(
    "Usage: node scripts/android-version.mjs <mobile|tv> <patch|minor|major|x.y.z|x.y.z-beta.n>",
  );
}

// Two digits each for the minor, the patch and the beta. A stable version
// takes 99, above every beta of it.
const parse = (version) => {
  const match = version.match(VERSION);
  if (!match) return null;
  const [major, minor, patch] = match.slice(1, 4).map(Number);
  const beta = match[4] === undefined ? 99 : Number(match[4]);
  const stable = match[4] === undefined;
  if (major > 2000 || minor > 99 || patch > 99 || beta < 1 || (!stable && beta > 98)) return null;
  const code = major * 1_000_000 + minor * 10_000 + patch * 100 + beta;
  return { version, major, minor, patch, stable, code };
};

const prefix = `android-${app}-v`;
const released = execFileSync("git", ["tag", "--list", `${prefix}*`], { encoding: "utf8" })
  .split("\n")
  .map((tag) => parse(tag.slice(prefix.length)))
  .filter(Boolean)
  .sort((a, b) => b.code - a.code);

const { major, minor, patch } = released.find((r) => r.stable) ?? { major: 0, minor: 0, patch: 0 };
const version =
  {
    major: `${major + 1}.0.0`,
    minor: `${major}.${minor + 1}.0`,
    patch: `${major}.${minor}.${patch + 1}`,
  }[input] ?? input.replace(/^v/, "");

const next = parse(version);
if (!next) fail(`Not a version this can release: ${version}`);
if (released[0] && next.code <= released[0].code) {
  fail(`${version} is not above ${released[0].version}, the newest ${app} release`);
}
console.log(`version=${next.version}\nversion_code=${next.code}\ntag=${prefix}${next.version}`);
