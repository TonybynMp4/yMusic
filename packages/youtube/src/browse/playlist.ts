import { PlaylistPage, PlaylistPrivacy, type Track } from "@ymusic/core";
import { YTNodes, type Innertube } from "youtubei.js";

import { toTrack, type RawSong } from "../parse.ts";
import {
  type RawText,
  type RawHeader,
  playlistIdFromBrowseId,
  text,
  artistsFromRuns,
  savedIn,
  descriptionOf,
  headerThumbnails,
} from "./page.ts";

/** The rest of a long playlist, a page of rows at a time. */
export type PlaylistMore = () => Promise<{
  tracks: Track[];
  itemIds: (string | null)[];
  more: PlaylistMore | null;
}>;

/**
 * The header and the first page of rows, with a way to fetch the rest.
 *
 * Long playlists (a liked-songs list, say) arrive a hundred rows at a time,
 * and each page is a round trip, so fetching them all before showing anything
 * leaves a large library blank for half a minute.
 */
export async function openPlaylist(
  youtube: Innertube,
  id: string,
): Promise<{ page: PlaylistPage; more: PlaylistMore | null }> {
  const playlistId = playlistIdFromBrowseId(id);
  const first = (await youtube.music.getPlaylist(playlistId)) as unknown as RawPlaylist;
  // Your own playlist's header wraps the usual one with an edit form, which
  // youtubei.js leaves out of `header`. The form is what says it is yours.
  const edit = first.page?.contents_memo?.getType(YTNodes.MusicPlaylistEditHeader)[0] as
    | RawEditHeader
    | undefined;
  return {
    page: playlistFrom(playlistId, first.header ?? {}, first.items ?? [], edit ?? null),
    more: continuing(first, 1),
  };
}

type RawPlaylist = {
  header?: RawHeader | null;
  items?: readonly unknown[] | null;
  has_continuation?: boolean;
  page?: { contents_memo?: { getType(type: unknown): readonly unknown[] } | null } | null;
  getContinuation(): Promise<RawPlaylist>;
};

/** The edit form on your own playlist's header. */
interface RawEditHeader {
  privacy?: unknown;
}

/** Bounded, so a runaway continuation cannot keep fetching forever. */
function continuing(page: RawPlaylist, pages: number): PlaylistMore | null {
  if (!page.has_continuation || pages >= MAX_PLAYLIST_PAGES) return null;
  return async () => {
    const next = await page.getContinuation();
    return { ...rowsFrom(next.items ?? []), more: continuing(next, pages + 1) };
  };
}

/** The whole playlist in one go, for callers that need every row. */
export async function getPlaylist(youtube: Innertube, id: string): Promise<PlaylistPage> {
  const { page, more } = await openPlaylist(youtube, id);
  const tracks = [...page.tracks];
  const itemIds = [...page.itemIds];
  for (let next = more; next;) {
    const chunk = await next();
    tracks.push(...chunk.tracks);
    itemIds.push(...chunk.itemIds);
    next = chunk.more;
  }
  return { ...page, tracks, itemIds };
}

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

export function playlistFrom(
  id: string,
  header: RawHeader,
  rows: readonly unknown[],
  edit: RawEditHeader | null = null,
): PlaylistPage {
  const privacy = PlaylistPrivacy.safeParse(edit?.privacy);
  const counts = countsFrom(text(header.second_subtitle));
  return PlaylistPage.parse({
    id,
    title: text(header.title) ?? "",
    subtitle: text(header.subtitle),
    thumbnails: headerThumbnails(header),
    ...rowsFrom(rows),
    saved: savedIn(header),
    owner: artistsFromRuns(header.strapline_text_one)[0] ?? null,
    description: descriptionOf(header),
    privacy: privacy.success ? privacy.data : null,
    trackCount: counts.tracks,
    length: counts.length,
    editable: edit !== null,
  });
}

/**
 * A playlist header's second line, "1.2K views • 120 tracks • 7+ hours", read
 * for the count and the length. The views, on someone else's playlist, are
 * left out.
 */
export function countsFrom(line: string | null): { tracks: number | null; length: string | null } {
  let tracks: number | null = null;
  let length: string | null = null;
  for (const part of line?.split("•") ?? []) {
    const value = part.trim();
    const count = /^([\d,]+)\s+(?:tracks?|songs?|episodes?)$/i.exec(value);
    if (count) tracks = Number(count[1]!.replaceAll(",", ""));
    else if (/\b(?:hours?|minutes?|seconds?)$/i.test(value)) length = value;
  }
  return { tracks, length };
}

/** One of your playlists, as "Save to playlist" lists them. */
export interface PlaylistTarget {
  id: string;
  title: string;
}

/**
 * The playlists `videoId` can be added to: the ones you own, newest edited
 * first, as YouTube Music's own "Save to playlist" dialog lists them.
 */
export async function getPlaylistTargets(
  youtube: Innertube,
  videoId: string,
): Promise<PlaylistTarget[]> {
  const response = await youtube.actions.execute("/playlist/get_add_to_playlist", {
    videoIds: [videoId],
    excludeWatchLater: true,
    client: "YTMUSIC",
    parse: true,
  });
  const options = response.contents_memo?.getType(YTNodes.PlaylistAddToOption) ?? [];
  return targetsFrom(options as unknown as readonly RawTarget[]);
}

/** What YouTube Music's "New playlist" dialog asks for. */
export interface NewPlaylist {
  title: string;
  description: string;
  privacy: "PUBLIC" | "UNLISTED" | "PRIVATE";
}

export async function createPlaylist(
  youtube: Innertube,
  playlist: NewPlaylist,
  videoIds: readonly string[],
): Promise<string> {
  const response = await youtube.actions.execute("/playlist/create", {
    title: playlist.title,
    description: playlist.description,
    privacyStatus: playlist.privacy,
    videoIds: [...videoIds],
    client: "YTMUSIC",
  });
  const id = (response.data as { playlistId?: unknown } | undefined)?.playlistId;
  if (typeof id !== "string") throw new Error("YouTube did not create the playlist");
  return id;
}

interface RawTarget {
  playlist_id?: unknown;
  title?: RawText | null;
}

export function targetsFrom(options: readonly RawTarget[]): PlaylistTarget[] {
  const targets: PlaylistTarget[] = [];
  for (const option of options) {
    const title = text(option.title);
    if (typeof option.playlist_id !== "string" || !title) continue;
    targets.push({ id: option.playlist_id, title });
  }
  return targets;
}
