import { useSyncExternalStore } from "react";

/**
 * The Recap designs to compare, picked under Settings, Recap preview. This is
 * a temporary showcase: once one layout and one loading style are chosen, the
 * others and this store go away. It lives in `localStorage` rather than
 * `settings.json` so that removing it leaves nothing behind in Rust.
 */
export const RECAP_LAYOUTS = [
  { value: "classic", label: "Classic" },
  { value: "spotlight", label: "Spotlight" },
  { value: "grid", label: "Grid" },
  { value: "story", label: "Story" },
] as const;

export const RECAP_LOADINGS = [
  { value: "fade", label: "Fade" },
  { value: "skeleton", label: "Skeleton" },
  { value: "chip", label: "Chip spinner" },
  { value: "bar", label: "Progress bar" },
  { value: "none", label: "None" },
] as const;

export type RecapLayout = (typeof RECAP_LAYOUTS)[number]["value"];
type RecapLoading = (typeof RECAP_LOADINGS)[number]["value"];

export interface RecapPreview {
  layout: RecapLayout;
  loading: RecapLoading;
}

const KEY = "recapPreview";
const DEFAULT: RecapPreview = { layout: "classic", loading: "fade" };
const listeners = new Set<() => void>();
let cached: RecapPreview | null = null;

function read(): RecapPreview {
  if (cached) return cached;
  let saved: Partial<RecapPreview> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<RecapPreview>;
  } catch {
    // A broken value falls back to the defaults.
  }
  cached = {
    layout: RECAP_LAYOUTS.some((o) => o.value === saved.layout)
      ? (saved.layout as RecapLayout)
      : DEFAULT.layout,
    loading: RECAP_LOADINGS.some((o) => o.value === saved.loading)
      ? (saved.loading as RecapLoading)
      : DEFAULT.loading,
  };
  return cached;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setRecapPreview(patch: Partial<RecapPreview>): void {
  cached = { ...read(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(cached));
  for (const listener of listeners) listener();
}

export function useRecapPreview(): RecapPreview {
  return useSyncExternalStore(subscribe, read, () => DEFAULT);
}
