import { YTNodes, type Innertube } from "youtubei.js";

/** Lists that arrive a page at a time: a grid of cards or a shelf of rows. */

/** A grid or its continuation has `items`; a shelf or its continuation, `contents`. */
export type RawList = {
  items?: readonly unknown[] | null;
  contents?: readonly unknown[] | null;
  continuation?: string | null;
};

/** The first grid or shelf among `nodes`. */
export function listIn(nodes: readonly unknown[] | null | undefined): RawList | undefined {
  return nodes?.find((n) => n instanceof YTNodes.Grid || n instanceof YTNodes.MusicShelf) as
    | RawList
    | undefined;
}

export function rowsOf(list: RawList | undefined): readonly unknown[] {
  return list?.items ?? list?.contents ?? [];
}

const MAX_LIBRARY_PAGES = 20;

/** The rows of `list` and of every page after it, up to `MAX_LIBRARY_PAGES`. */
export async function rowsAfter(youtube: Innertube, list: RawList | undefined): Promise<unknown[]> {
  const items = [...rowsOf(list)];
  let token = list?.continuation ?? null;
  for (let pages = 1; token && pages < MAX_LIBRARY_PAGES; pages++) {
    const next = await youtube.actions.execute("/browse", {
      continuation: token,
      client: "YTMUSIC",
      parse: true,
    });
    const more = next.continuation_contents as RawList | undefined;
    items.push(...rowsOf(more));
    token = more?.continuation ?? null;
  }
  return items;
}
