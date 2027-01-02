import { useEffect, useEffectEvent } from "react";
import { defaultSettings, isTauri, type Zoom } from "@ymusic/ipc";

import type { SettingsState } from "./useSettings.ts";

/** The levels a browser steps through, in percent, over the range Rust takes. */
const LEVELS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];

/** The level one step up or down from `zoom`, or `zoom` at the end. */
export function zoomStep(zoom: Zoom, direction: 1 | -1): Zoom {
  const next =
    direction === 1
      ? LEVELS.find((level) => level > zoom)
      : LEVELS.findLast((level) => level < zoom);
  return next ?? zoom;
}

/** The menu's levels, with a saved one between them (from a hand edit) added. */
export function zoomOptions(zoom: Zoom): { value: string; label: string }[] {
  return [...new Set([...LEVELS, zoom])]
    .sort((a, b) => a - b)
    .map((level) => ({ value: String(level), label: `${level}%` }));
}

type Press = Pick<KeyboardEvent, "ctrlKey" | "altKey" | "metaKey" | "key" | "code">;

/** The zoom a key press asks for, or null when it is not a zoom shortcut. */
export function zoomForKey(press: Press, zoom: Zoom): Zoom | null {
  // AltGr reads as Ctrl and Alt on Windows, where it types characters.
  if (!press.ctrlKey || press.altKey || press.metaKey) return null;
  // "=" is the + key without Shift on many layouts.
  if (press.key === "+" || press.key === "=") return zoomStep(zoom, 1);
  if (press.key === "-") return zoomStep(zoom, -1);
  // By position too: on AZERTY the 0 key types "à" without Shift.
  if (press.key === "0" || press.code === "Digit0") return defaultSettings.zoom;
  return null;
}

/**
 * Ctrl with + and - zoom the app and Ctrl with 0 resets it. The cover cropper
 * uses the same keys while it has focus, and takes them first. A plain browser
 * keeps its own zoom.
 */
export function useZoomKeys({ settings, update }: SettingsState): void {
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const zoom = zoomForKey(event, settings.zoom);
    if (zoom === null) return;
    event.preventDefault();
    if (zoom !== settings.zoom) update({ zoom });
  });
  useEffect(() => {
    if (!isTauri) return;
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}
