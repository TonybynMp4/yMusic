type Chip = "playlists" | "songs" | "albums" | "artists" | "local";
export type AccountChip = Exclude<Chip, "local">;
export type Sort = "added" | "played" | "title";
export type Layout = "grid" | "list";

export const CHIPS: { value: Chip; label: string; account: boolean }[] = [
  { value: "playlists", label: "Playlists", account: true },
  { value: "songs", label: "Songs", account: true },
  { value: "albums", label: "Albums", account: true },
  { value: "artists", label: "Artists", account: true },
  { value: "local", label: "Local files", account: false },
];

/** Local files' sorts. The account's lists take the sorts YouTube offers for each. */
export const SORTS: { value: Sort; label: string }[] = [
  { value: "added", label: "Recently added" },
  { value: "played", label: "Recently played" },
  { value: "title", label: "A to Z" },
];

export const PREFS_KEY = "ymusic.library-page";

export interface Prefs {
  chip: Chip;
  /** Local files' sort. */
  sort: Sort;
  /** Each account list's sort, as YouTube words it; missing for its default. */
  sorts: Partial<Record<AccountChip, string>>;
  layout: Layout;
}

export function readPrefs(): Prefs {
  const fallback: Prefs = { chip: "playlists", sort: "added", sorts: {}, layout: "grid" };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    const sorts = Object.fromEntries(
      Object.entries(saved.sorts ?? {}).filter(([, value]) => typeof value === "string"),
    );
    return {
      chip: CHIPS.some((c) => c.value === saved.chip) ? saved.chip! : fallback.chip,
      sort: SORTS.some((s) => s.value === saved.sort) ? saved.sort! : fallback.sort,
      sorts,
      layout: saved.layout === "list" ? "list" : "grid",
    };
  } catch {
    return fallback;
  }
}
