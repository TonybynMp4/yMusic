import { AlbumPage, type Track } from "@ymusic/core";
import type { Innertube } from "youtubei.js";

import { toTrack, yearFrom, type RawSong } from "../parse.ts";
import {
  type RawHeader,
  type RawSection,
  shelfOf,
  text,
  artistsFromRuns,
  savedIn,
  headerPin,
  playlistOf,
  headerThumbnails,
} from "./page.ts";

export async function getAlbum(youtube: Innertube, id: string): Promise<AlbumPage> {
  const raw = (await youtube.music.getAlbum(id)) as unknown as {
    header?: RawHeader | null;
    contents?: readonly unknown[] | null;
    sections?: readonly RawSection[] | null;
  };
  return albumFrom(id, raw);
}

/**
 * Album rows carry only the title, duration and id: YouTube leaves the album,
 * artists and artwork to the header, so they are filled in from there. Without
 * that, queueing a track off an album page would put a coverless, artistless
 * row into the now-playing bar.
 */
export function albumFrom(
  id: string,
  raw: {
    header?: RawHeader | null;
    contents?: readonly unknown[] | null;
    sections?: readonly RawSection[] | null;
  },
): AlbumPage {
  const header = raw.header ?? {};
  const title = text(header.title) ?? "";
  const artists = artistsFromRuns(header.strapline_text_one);
  const thumbnails = headerThumbnails(header);
  const year = yearFrom(text(header.subtitle));
  const tracks: Track[] = [];
  for (const row of raw.contents ?? []) {
    const track = toTrack(row as RawSong);
    if (track === null) continue;
    tracks.push({
      ...track,
      year: track.year ?? year,
      artists: track.artists.length > 0 ? track.artists : artists,
      album: track.album ?? title,
      albumId: track.albumId ?? id,
      thumbnails: track.thumbnails.length > 0 ? track.thumbnails : thumbnails,
    });
  }
  return AlbumPage.parse({
    id,
    title,
    subtitle: joinSubtitles(header),
    artists,
    thumbnails,
    tracks,
    audioPlaylistId: playlistOf(header.buttons?.find((b) => b.type === "MusicPlayButton")),
    saved: savedIn(header),
    pin: headerPin(header),
    shelves: (raw.sections ?? []).flatMap((section) => shelfOf(section) ?? []),
  });
}

function joinSubtitles(header: RawHeader): string | null {
  const parts = [text(header.subtitle), text(header.second_subtitle)].filter(
    (part): part is string => part !== null,
  );
  return parts.length > 0 ? parts.join(" • ") : null;
}
