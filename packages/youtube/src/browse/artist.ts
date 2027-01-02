import { ArtistPage, BrowseCard, type CardShelf, type Track } from "@ymusic/core";
import { YTNodes, type Innertube } from "youtubei.js";

import { callMusicParsed } from "../innertube.ts";
import { toTrack, type RawSong } from "../parse.ts";
import { squareCrop, toThumbnails } from "../thumbnails.ts";
import { rowsAfter, listIn } from "./lists.ts";
import {
  type RawButton,
  type RawHeader,
  type RawSection,
  playlistIdFromBrowseId,
  shelfOf,
  cardsOf,
  LIBRARY_ARTIST_PREFIX,
  text,
  browseId,
  playlistOf,
  headerPin,
  descriptionOf,
  headerThumbnails,
} from "./page.ts";

export async function getArtist(youtube: Innertube, id: string): Promise<ArtistPage> {
  const raw = (await youtube.music.getArtist(id)) as unknown as {
    header?: RawHeader | null;
    sections?: readonly RawSection[] | null;
  };
  return artistFrom(id, raw);
}

export function artistFrom(
  id: string,
  raw: { header?: RawHeader | null; sections?: readonly RawSection[] | null },
): ArtistPage {
  const header = raw.header ?? {};
  let topSongs: Track[] = [];
  let topSongsPlaylistId: string | null = null;
  const shelves: CardShelf[] = [];
  let library: BrowseCard[] = [];

  for (const section of raw.sections ?? []) {
    if (section.type === "MusicShelf" && topSongs.length === 0) {
      topSongs = (section.contents ?? [])
        .map((row) => toTrack(row as RawSong))
        .filter((track): track is Track => track !== null);
      const more = browseId(section.endpoint);
      topSongsPlaylistId = more ? playlistIdFromBrowseId(more) : null;
      continue;
    }
    const shelf = shelfOf(section);
    if (shelf === null) continue;
    if (isLibraryShelf(section, shelf)) library = shelf.cards;
    else shelves.push(shelf);
  }

  const thumbnails = headerThumbnails(header);
  const foreground = toThumbnails(header.foreground_thumbnail?.contents ?? undefined);
  return ArtistPage.parse({
    id,
    name: text(header.title) ?? "",
    description: descriptionOf(header),
    thumbnails,
    avatar: foreground.length > 0 ? foreground : squareCrop(thumbnails),
    topSongs,
    topSongsPlaylistId,
    mix: mixOf(header.start_radio_button),
    subscribed:
      typeof header.subscription_button?.subscribed === "boolean"
        ? header.subscription_button.subscribed
        : null,
    shelves,
    library,
    pin: headerPin(header),
  });
}

/**
 * YouTube's "From your library" shelf, which "In your library" takes in. Its
 * "More" opens the library-only artist page; the title is the fallback for
 * when it has none.
 */
function isLibraryShelf(section: RawSection, shelf: CardShelf): boolean {
  const more = browseId(section.header?.more_content?.endpoint);
  if (more?.startsWith(`${LIBRARY_ARTIST_PREFIX}UC`)) return true;
  return shelf.title.toLowerCase() === "from your library";
}

function mixOf(raw: RawButton | null | undefined): ArtistPage["mix"] {
  const playlistId = playlistOf(raw);
  if (playlistId === null) return null;
  const videoId = raw?.endpoint?.payload?.videoId;
  return { playlistId, videoId: typeof videoId === "string" ? videoId : null };
}

/**
 * An artist's releases as their discography page lists them: what a shelf's
 * "More" opens, every album or every single, newest first. `params` picks
 * which; with none, both. Bounded like the library lists.
 */
export async function getDiscography(
  youtube: Innertube,
  id: string,
  params: string | null,
): Promise<BrowseCard[]> {
  const first = await callMusicParsed(youtube, "/browse", {
    browseId: id,
    ...(params ? { params: decodeURIComponent(params) } : {}),
  });
  const list = listIn(first.contents_memo?.getType(YTNodes.Grid, YTNodes.MusicShelf));
  return cardsOf(await rowsAfter(youtube, list), "album");
}
