import { describe, expect, it } from "vitest";
import { Parser } from "youtubei.js";

import { homeFrom } from "./browse.ts";

// YouTube's own renderer JSON, trimmed to what is read, through youtubei.js's
// parser as the engine gets it. The song and video cards are signed-in only
// ("Listen again"), so they are written to the shape and not recorded.

const link = (text: string, id: string) => ({
  text,
  navigationEndpoint: { browseEndpoint: { browseId: id } },
});

const picture = (width: number, height: number) => ({
  musicThumbnailRenderer: {
    thumbnail: {
      thumbnails: [{ url: "https://i.ytimg.com/vi/x/hq720.jpg", width, height }],
    },
  },
});

const pageCard = (title: string, browseId: string, pageType: string) => ({
  musicTwoRowItemRenderer: {
    title: { runs: [{ text: title }] },
    subtitle: { runs: [{ text: "Playlist" }, { text: " • " }, { text: "YouTube Music" }] },
    navigationEndpoint: {
      browseEndpoint: {
        browseId,
        browseEndpointContextSupportedConfigs: {
          browseEndpointContextMusicConfig: { pageType },
        },
      },
    },
    thumbnailRenderer: picture(226, 226),
  },
});

const playCard = (title: string, videoId: string, subtitle: object[], width = 226) => ({
  musicTwoRowItemRenderer: {
    title: { runs: [{ text: title }] },
    subtitle: { runs: subtitle },
    navigationEndpoint: { watchEndpoint: { videoId, playlistId: `RDAMVM${videoId}` } },
    thumbnailRenderer: picture(width, 226),
  },
});

const songRow = (title: string, videoId: string) => ({
  musicResponsiveListItemRenderer: {
    playlistItemData: { videoId },
    flexColumns: [
      {
        musicResponsiveListItemFlexColumnRenderer: {
          text: {
            runs: [
              {
                text: title,
                navigationEndpoint: {
                  watchEndpoint: {
                    videoId,
                    watchEndpointMusicSupportedConfigs: {
                      watchEndpointMusicConfig: { musicVideoType: "MUSIC_VIDEO_TYPE_ATV" },
                    },
                  },
                },
              },
            ],
          },
        },
      },
      {
        musicResponsiveListItemFlexColumnRenderer: {
          text: { runs: [link("Boards of Canada", "UCidyEq0ZC6rcqZmwKt_g_2g")] },
        },
      },
    ],
    thumbnail: picture(120, 120),
  },
});

function carousel(
  title: string,
  contents: object[],
  { more, ...header }: { more?: object; strapline?: object } = {},
  rows?: number,
) {
  return {
    musicCarouselShelfRenderer: {
      header: {
        musicCarouselShelfBasicHeaderRenderer: {
          title: { runs: [{ text: title }] },
          ...header,
          ...(more && {
            moreContentButton: { buttonRenderer: { text: { simpleText: "More" }, ...more } },
          }),
        },
      },
      contents,
      ...(rows && { numItemsPerColumn: String(rows) }),
    },
  };
}

const parse = (shelves: object[]) =>
  homeFrom({ contents: Parser.parseArray(shelves as never) as readonly unknown[] });

describe("homeFrom", () => {
  it("reads a shelf of playlists with its strapline", () => {
    const { shelves } = parse([
      carousel(
        "A sweet winter",
        [pageCard("Snowed in", "VLRDCLAK5uy_x", "MUSIC_PAGE_TYPE_PLAYLIST")],
        {
          strapline: { runs: [{ text: "GET COSY" }] },
        },
      ),
    ]);
    expect(shelves).toMatchObject([
      {
        title: "A sweet winter",
        strapline: "GET COSY",
        layout: "cards",
        more: null,
        playAll: false,
        items: [
          { kind: "card", card: { kind: "playlist", id: "RDCLAK5uy_x", title: "Snowed in" } },
        ],
      },
    ]);
  });

  it("reads columns of songs, with Play all", () => {
    const { shelves } = parse([
      carousel(
        "Quick picks",
        [songRow("Roygbiv", "SM4tQcUt_mQ")],
        { more: { navigationEndpoint: { watchEndpoint: { videoId: "SM4tQcUt_mQ" } } } },
        4,
      ),
    ]);
    expect(shelves).toMatchObject([
      {
        layout: "songs",
        playAll: true,
        more: null,
        items: [
          {
            kind: "track",
            track: { id: "yt:SM4tQcUt_mQ", artists: [{ name: "Boards of Canada" }] },
          },
        ],
      },
    ]);
  });

  it("keeps songs, videos and pages in one shelf in order", () => {
    const { shelves } = parse([
      carousel("Listen again", [
        playCard("Roygbiv", "SM4tQcUt_mQ", [
          { text: "Song" },
          { text: " • " },
          link("Boards of Canada", "UCidyEq0ZC6rcqZmwKt_g_2g"),
        ]),
        pageCard("Geogaddi", "MPREb_x", "MUSIC_PAGE_TYPE_ALBUM"),
        playCard(
          "Live set",
          "abcdefghijk",
          [{ text: "Some uploader" }, { text: " • " }, { text: "12M views" }],
          400,
        ),
      ]),
    ]);
    expect(shelves[0]?.items).toMatchObject([
      { kind: "track", track: { artists: [{ channelId: "UCidyEq0ZC6rcqZmwKt_g_2g" }] } },
      { kind: "card", card: { kind: "album", id: "MPREb_x" } },
      { kind: "track", track: { artists: [{ name: "Some uploader", channelId: null }] } },
    ]);
  });

  it("lays out Your daily discover as large cards", () => {
    const songs = [playCard("Covert", "tvTRZJ-4EyI", [{ text: "Royal Sorrow" }])];
    const { shelves } = parse([
      carousel("Your daily discover", [
        ...songs,
        pageCard("Discover Mix", "VLRDTMAK5uy_x", "MUSIC_PAGE_TYPE_PLAYLIST"),
      ]),
      carousel("Listen again", songs),
    ]);
    expect(shelves.map((shelf) => shelf.layout)).toEqual(["large", "cards"]);
  });

  it("reads the explicit badge of a song card", () => {
    const card = playCard("Humble", "tvTRZJ-4EyI", [{ text: "Song" }]);
    const badge = {
      musicInlineBadgeRenderer: {
        icon: { iconType: "MUSIC_EXPLICIT_BADGE" },
        accessibilityData: { accessibilityData: { label: "Explicit" } },
      },
    };
    const { shelves } = parse([
      carousel("Listen again", [
        { musicTwoRowItemRenderer: { ...card.musicTwoRowItemRenderer, subtitleBadges: [badge] } },
        card,
      ]),
    ]);
    expect(shelves[0]?.items).toMatchObject([
      { kind: "track", track: { isExplicit: true } },
      { kind: "track", track: { isExplicit: false } },
    ]);
  });

  it("drops a shelf of podcasts and a section that is not a shelf", () => {
    const { shelves } = parse([
      carousel("Popular shows", [
        pageCard("A show", "MPSPPLx", "MUSIC_PAGE_TYPE_PODCAST_SHOW_DETAIL_PAGE"),
      ]),
      { musicDescriptionShelfRenderer: { description: { runs: [{ text: "Hello" }] } } },
    ]);
    expect(shelves).toEqual([]);
  });

  it("keeps a More that opens a list, not Explore's moods and genres", () => {
    const card = pageCard("Mix", "VLRDTMAK5uy_x", "MUSIC_PAGE_TYPE_PLAYLIST");
    const more = (browseId: string) => ({
      more: { navigationEndpoint: { browseEndpoint: { browseId, params: "ggM%3D" } } },
    });
    const { shelves } = parse([
      carousel("New releases", [card], more("FEmusic_new_releases_albums")),
      carousel("Featured playlists", [card], more("FEmusic_moods_and_genres")),
    ]);
    expect(shelves.map((shelf) => shelf.more)).toEqual([
      { browseId: "FEmusic_new_releases_albums", params: "ggM%3D" },
      null,
    ]);
  });

  it("offers the chips but Podcasts, and the token for more", () => {
    const chip = (text: string) => ({ text, endpoint: { payload: { params: `p-${text}` } } });
    const page = homeFrom({ contents: [], continuation: "next" }, [
      chip("Podcasts"),
      chip("Relax"),
    ]);
    expect(page).toEqual({
      shelves: [],
      chips: [{ title: "Relax", params: "p-Relax" }],
      more: "next",
    });
  });
});
