/**
 * `@tauri-apps/api/core` with a hook in `invoke`. While recording or
 * replaying, the dev server hands this module to every import of the real
 * one except its own (see vite.ts).
 *
 * The hook has to live here rather than on `window.__TAURI_INTERNALS__`:
 * inside the app Tauri defines `invoke` there as read-only.
 */

import * as tauri from "@tauri-apps/api/core";

export * from "@tauri-apps/api/core";

type Invoke = typeof tauri.invoke;
type Hook = (cmd: string, args: tauri.InvokeArgs | undefined, next: Invoke) => Promise<unknown>;

let hook: Hook | null = null;

/** Puts `wrap` in front of every IPC call. `next` is the call as it would have been. */
export function hookInvoke(wrap: Hook): void {
  hook = wrap;
}

/**
 * Imported as `@tauri-apps/api/core`'s own, through the dev server's
 * redirect, which knip can't see.
 *
 * @public
 */
export const invoke: Invoke = <T>(
  cmd: string,
  args?: tauri.InvokeArgs,
  options?: tauri.InvokeOptions,
): Promise<T> => {
  const next: Invoke = (nextCmd, nextArgs) => tauri.invoke(nextCmd, nextArgs, options);
  return (hook ? hook(cmd, args, next) : tauri.invoke(cmd, args, options)) as Promise<T>;
};
