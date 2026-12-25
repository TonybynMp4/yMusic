import type { Track } from "@ymusic/core";
import { YTNodes, type Innertube } from "youtubei.js";

import { toTrack, type RawSong } from "../parse.ts";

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

/** The rest of a long list of songs, a page of rows at a time. */
export type PlaylistMore = () => Promise<{
  tracks: Track[];
  itemIds: (string | null)[];
  more: PlaylistMore | null;
}>;

/** How many pages of songs a playlist or the library fetches at most. */
export const MAX_PLAYLIST_PAGES = 100;

/** The rows that are songs, each with its id within the playlist. */
export function rowsFrom(rows: readonly unknown[]): {
  tracks: Track[];
  itemIds: (string | null)[];
} {
  const tracks: Track[] = [];
  const itemIds: (string | null)[] = [];
  for (const row of rows) {
    const track = toTrack(row as RawSong);
    if (track === null) continue;
    tracks.push(track);
    itemIds.push(itemIdOf(row as RawRow));
  }
  return { tracks, itemIds };
}

interface RawRow {
  menu?: {
    items?:
      | readonly {
          endpoint?: { payload?: { actions?: readonly RawEditAction[] | null } | null } | null;
        }[]
      | null;
  } | null;
}

interface RawEditAction {
  action?: unknown;
  setVideoId?: unknown;
}

/**
 * A row's `setVideoId`. youtubei.js reads it off the row and drops it, but the
 * row's "Remove from playlist" item, there only on your own playlists, names
 * it in the edit it sends. ytmusicapi reads it from the same place.
 */
export function itemIdOf(row: RawRow): string | null {
  for (const item of row.menu?.items ?? []) {
    for (const action of item?.endpoint?.payload?.actions ?? []) {
      const id = action?.setVideoId;
      if (action?.action === "ACTION_REMOVE_VIDEO" && typeof id === "string" && id.length > 0) {
        return id;
      }
    }
  }
  return null;
}
