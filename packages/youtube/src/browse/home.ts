import { HomeChip, type HomePage, HomeShelf, type Track, type TrackOrCard } from "@ymusic/core";
import { YTNodes, type Innertube } from "youtubei.js";

import { callMusicParsed } from "../innertube.ts";
import { toTrack, type RawSong } from "../parse.ts";
import { rowsAfter, type RawList } from "./lists.ts";
import { browseId, type RawEndpoint, type RawSection, type RawText, text, toCard } from "./page.ts";

const HOME = "FEmusic_home";

/**
 * YouTube Music's Home: its chips and first few shelves. With `params`, one
 * of the chips. Signed out, YouTube fills it with its own playlists, charts
 * and new releases instead of the account's.
 */
export async function getHome(youtube: Innertube, params: string | null): Promise<HomePage> {
  const page = await callMusicParsed(youtube, "/browse", { browseId: HOME, ...asked(params) });
  const memo = page.contents_memo;
  return homeFrom(
    memo?.getType(YTNodes.SectionList)[0] as RawSections | undefined,
    memo?.getType(YTNodes.ChipCloudChip) as readonly RawChip[] | undefined,
  );
}

/** The shelves after a page, from its continuation token. */
export async function getHomeMore(youtube: Innertube, more: string): Promise<HomePage> {
  const page = await callMusicParsed(youtube, "/browse", { continuation: more });
  return homeFrom(page.continuation_contents as RawSections | undefined);
}

/**
 * What a shelf's "More" opens: every item of the page's grids and lists.
 * Bounded like the library lists.
 */
export async function getShelfPage(
  youtube: Innertube,
  id: string,
  params: string | null,
): Promise<TrackOrCard[]> {
  const page = await callMusicParsed(youtube, "/browse", { browseId: id, ...asked(params) });
  const lists = page.contents_memo?.getType(YTNodes.Grid, YTNodes.MusicShelf) ?? [];
  const rows: unknown[] = [];
  for (const list of lists) rows.push(...(await rowsAfter(youtube, list as unknown as RawList)));
  return itemsOf(rows);
}

/** YouTube percent-encodes the params it hands out, and wants them back decoded. */
function asked(params: string | null): { params?: string } {
  return params ? { params: decodeURIComponent(params) } : {};
}

interface RawSections {
  contents?: readonly unknown[] | null;
  continuation?: string | null;
}

interface RawChip {
  text?: unknown;
  endpoint?: RawEndpoint | null;
}

export function homeFrom(
  sections: RawSections | undefined,
  chips: readonly RawChip[] = [],
): HomePage {
  return {
    shelves: (sections?.contents ?? [])
      .map((section) => homeShelf(section as RawHomeSection))
      .filter((shelf): shelf is HomeShelf => shelf !== null),
    chips: chips.flatMap((chip) => {
      const parsed = HomeChip.safeParse({
        title: chip.text,
        params: chip.endpoint?.payload?.params,
      });
      return parsed.success && parsed.data.title !== PODCASTS ? [parsed.data] : [];
    }),
    more: sections?.continuation || null,
  };
}

/**
 * The chip whose shelves are all shows and episodes, which nothing in the app
 * opens yet. Its params are opaque, so its title tells it apart: the app asks
 * YouTube for English.
 */
const PODCASTS = "Podcasts";

type RawHomeSection = RawSection & {
  header?: { strapline?: RawText | null } | null;
  /** Set on a shelf laid out in columns of this many rows. */
  num_items_per_column?: unknown;
};

/** Null for a section that is not a shelf, or holds nothing the app can play or open. */
function homeShelf(section: RawHomeSection): HomeShelf | null {
  if (section.type !== "MusicCarouselShelf") return null;
  const items = itemsOf(section.contents ?? []);
  const endpoint = section.header?.more_content?.endpoint;
  const shelf = HomeShelf.safeParse({
    title: text(section.header?.title) ?? "",
    strapline: text(section.header?.strapline),
    layout: layoutOf(section, items),
    items,
    more: moreOf(endpoint),
    playAll: endpoint?.name === "watchEndpoint",
  });
  return shelf.success ? shelf.data : null;
}

/**
 * YouTube Music's apps show this shelf as large cards. youtubei.js drops the
 * shelf's `itemSize`, so its title tells it apart, in English as with Podcasts.
 */
const DAILY_DISCOVER = "Your daily discover";

function layoutOf(section: RawHomeSection, items: readonly TrackOrCard[]): HomeShelf["layout"] {
  // Before looking at the items: it ends with a playlist, Discover Mix.
  if (text(section.header?.title) === DAILY_DISCOVER) return "large";
  if (!items.every((item) => item.kind === "track")) return "cards";
  return section.num_items_per_column !== undefined ? "songs" : "cards";
}

/** Explore's page of moods and genres: buttons rather than anything to play or open. */
const MOODS_AND_GENRES = "FEmusic_moods_and_genres";

function moreOf(endpoint: RawEndpoint | null | undefined): HomeShelf["more"] {
  const id = browseId(endpoint);
  if (!id?.startsWith("FEmusic_") || id === MOODS_AND_GENRES) return null;
  const params = endpoint?.payload?.params;
  return { browseId: id, params: typeof params === "string" && params ? params : null };
}

function itemsOf(rows: readonly unknown[]): TrackOrCard[] {
  return rows.flatMap((row): TrackOrCard[] => {
    const raw = row as RawItem;
    const track =
      raw.type === "MusicTwoRowItem"
        ? cardTrack(row as YTNodes.MusicTwoRowItem)
        : toTrack(raw as RawSong);
    // An album's or artist's list row has an id and a title too, so what a
    // row opens decides first.
    if (track !== null && browseId(raw.endpoint) === null) return [{ kind: "track", track }];
    const card = toCard(raw as Parameters<typeof toCard>[0]);
    return card ? [{ kind: "card", card }] : [];
  });
}

interface RawItem {
  type?: unknown;
  endpoint?: RawEndpoint | null;
}

/**
 * A song or video drawn as a card. youtubei.js tells the two apart by the
 * English subtitle and counts a channel as a video, so only a card that plays
 * a video id is one.
 */
function cardTrack(raw: YTNodes.MusicTwoRowItem): Track | null {
  return toTrack({
    id: raw.endpoint.payload?.videoId,
    title: text(raw.title),
    artists: cardArtists(raw.subtitle),
    thumbnails: raw.thumbnail,
    // Wrapped here, where a song row has a plain array.
    badges: raw.badges?.is_array ? raw.badges.array().filterType(YTNodes.MusicInlineBadge) : null,
    menu: raw.menu,
  });
}

/**
 * The artists in "Song • Artist" or "Artist • 12M views": the runs that link
 * to a channel. An artist with no channel is the first run that is neither
 * the kind nor a count.
 */
function cardArtists(
  subtitle: RawText | null | undefined,
): { name?: unknown; channel_id?: unknown }[] {
  const runs = (subtitle?.runs ?? []).map((run) => ({
    name: run.text,
    channel_id: browseId(run.endpoint),
  }));
  const linked = runs.filter((run) => run.channel_id?.startsWith("UC"));
  if (linked.length > 0) return linked;
  const plain = runs.find(
    ({ name }) =>
      typeof name === "string" &&
      !/^(\s*[•&,]\s*|song|video|[\d.,]+[KMB]? (views|plays))$/i.test(name),
  );
  return plain ? [plain] : [];
}
