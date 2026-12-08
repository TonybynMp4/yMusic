import type { PlatformSummary, Update } from "./bindings.ts";
import { call } from "./tauri.ts";

export type { Install, InstallFlavor, PlatformSummary, Update } from "./bindings.ts";

/**
 * Where the app runs. `supportsInAppUpdate` is false when the build cannot
 * install an update itself (a hand-run binary, or a `.deb` on a desktop with
 * no polkit), so the UI links to a download instead of offering a button that
 * cannot work. `hasTray` is false on Linux without libayatana-appindicator,
 * where "keep playing in the tray" would quit on close anyway.
 */
export async function platformSummary(): Promise<PlatformSummary> {
  return call("platformSummary");
}

/**
 * A release newer than this build, or null. Prereleases count when the
 * settings say so. `url` is the release page on GitHub. `install` says
 * whether `updateInstall` can install it, or why the user has to.
 */
export async function updateCheck(): Promise<Update | null> {
  return call("updateCheck");
}

/**
 * Installs the update the last `updateCheck` found, when its `install` was
 * `in-app`, then quits; the new version starts by itself. Rejects with a
 * message to show, a dismissed password prompt included.
 */
export async function updateInstall(): Promise<void> {
  await call("updateInstall");
}

export async function openLogsFolder(): Promise<void> {
  await call("openLogsFolder");
}

/** How many bytes the artwork cache takes on disk, the only cache with a size to show. */
export async function cacheSize(): Promise<number> {
  return call("cacheSize");
}

/**
 * Deletes the cached artwork and empties the webview's memory and disk caches.
 * Cookies, storage, settings and the account stay.
 */
export async function cacheClear(): Promise<void> {
  await call("cacheClear");
}

/**
 * Whether the app opens when the user logs in. The desktop's own login entry
 * is the setting, so turning it off in the system's startup list counts.
 */
export async function autostartGet(): Promise<boolean> {
  return call("autostartGet");
}

/** Adds or removes the login entry, and returns whether it is there after. */
export async function autostartSet(on: boolean): Promise<boolean> {
  return call("autostartSet", on);
}
