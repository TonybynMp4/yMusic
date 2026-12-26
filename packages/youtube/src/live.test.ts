import { expect, it } from "vitest";
import { defaultTuning, radioId, type VideoId } from "@ymusic/core";

import { getAlbum, getArtist, getHome, getHomeMore, getPlaylist, getShelfPage } from "./browse.ts";
import { createPlayer, createYouTube } from "./client.ts";
import { fetchSignatureTimestamp, getPlaybackTracking } from "./history.ts";
import { getMix, getRadio, getSongYear, openMix } from "./radio.ts";
import { ratingFrom, type RawNext } from "./rating.ts";
import { searchMusic, searchSongs } from "./search.ts";
import { live, unlessBotChecked } from "./live.ts";
import { NotPlayableError } from "./not-playable.ts";
import { resolveStream } from "./stream.ts";
import { getRadioArtist, getRadioChips, getRadioCover } from "./tuned-radio.ts";

// The half the offline tests cannot cover: that InnerTube still answers, and
// that what it sends still fits the shapes `parse.ts` describes.

live("search against the real InnerTube", () => {
  it("finds songs and fills in the fields the UI renders", { timeout: 30_000 }, async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const tracks = await searchSongs(youtube, "boards of canada roygbiv");

    expect(tracks.length).toBeGreaterThan(0);
    for (const track of tracks) {
      expect(track.id).toMatch(/^yt:.+/);
      expect(track.title.length).toBeGreaterThan(0);
    }

    // Not just "some rows parsed": the fields that would quietly become null if
    // youtubei.js changed its field names have to be populated on most rows.
    const withArtist = tracks.filter((t) => t.artists.length > 0);
    const withDuration = tracks.filter((t) => t.durationMs !== null);
    const withArt = tracks.filter((t) => t.thumbnails.length > 0);
    expect(withArtist.length).toBeGreaterThan(tracks.length / 2);
    expect(withDuration.length).toBeGreaterThan(tracks.length / 2);
    expect(withArt.length).toBeGreaterThan(tracks.length / 2);
  });

  it(
    "sorts an unfiltered search into kinds and offers its chips",
    { timeout: 30_000 },
    async () => {
      const youtube = await createYouTube({ fetch: globalThis.fetch });
      const { results } = await searchMusic(youtube, "daft punk");
      // The rows come mixed, one per section; if YouTube regroups them into
      // shelves again, or youtubei.js renames a kind, this is where it shows.
      // Which kinds make it in varies: some answers for this query hold only
      // albums and songs, so videos and playlists are left to the fixtures.
      const kinds = results.shelves.map((shelf) => shelf.filter);
      expect(kinds).toEqual(expect.arrayContaining(["songs", "albums"]));
      expect(results.filters).toEqual(
        expect.arrayContaining(["songs", "videos", "albums", "artists"]),
      );
      expect(results.top).not.toBeNull();
    },
  );

  it(
    "finds YouTube Music's own playlists apart from the community's",
    { timeout: 30_000 },
    async () => {
      const youtube = await createYouTube({ fetch: globalThis.fetch });
      const { results: featured } = await searchMusic(youtube, "daft punk", "featured-playlists");
      const [shelf] = featured.shelves;
      expect(shelf?.filter).toBe("featured-playlists");
      expect(shelf?.kind === "cards" && shelf.cards.length).toBeGreaterThan(0);
    },
  );

  it("loads a chip's next page", { timeout: 30_000 }, async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const { more } = await searchMusic(youtube, "daft punk", "videos");
    if (!more) throw new Error("the videos chip offered no second page");
    const next = await more();
    const [shelf] = next.results.shelves;
    expect(shelf?.filter).toBe("videos");
    expect(shelf?.kind === "tracks" && shelf.tracks.length).toBeGreaterThan(0);
  });

  it("returns nothing for a blank query without calling out", async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    expect(await searchSongs(youtube, "   ")).toEqual([]);
  });

  it("searches YouTube Music, not YouTube", async () => {
    // YouTube Music and plain YouTube share the `/youtubei/v1/search`
    // endpoint and differ only by the client context in the request body, so
    // the two are indistinguishable from the outside. Without this, swapping
    // `music.search` for `search` would still compile and still return
    // plausible-looking rows, just video results instead of songs.
    const clients: string[] = [];
    const watching: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : ((input as Request).url ?? String(input));
      if (url.includes("/youtubei/v1/search")) {
        const body = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
        const text = typeof body === "string" ? body : await new Response(body).text();
        clients.push(JSON.parse(text).context?.client?.clientName);
      }
      return globalThis.fetch(input as RequestInfo, init);
    };

    const youtube = await createYouTube({ fetch: watching });
    const tracks = await searchSongs(youtube, "boards of canada roygbiv");

    expect(clients).toContain("WEB_REMIX");
    expect(clients).not.toContain("WEB");

    // The behavioural half of the same check: album is a YouTube Music
    // concept, and a plain video search would never populate it.
    expect(tracks.filter((t) => t.album !== null).length).toBeGreaterThan(0);
  }, 30_000);
});

live("song radio against the real InnerTube", () => {
  it("suggests songs to follow a seed, without the seed", async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const tracks = await getRadio(youtube, "SM4tQcUt_mQ" as VideoId);

    expect(tracks.length).toBeGreaterThan(10);
    expect(tracks.some((t) => t.id === "yt:SM4tQcUt_mQ")).toBe(false);
    expect(tracks.filter((t) => t.artists.length > 0).length).toBeGreaterThan(0);
  }, 30_000);
});

live("tuned radio against the real InnerTube", () => {
  it("keeps giving a mix new songs", { timeout: 30_000 }, async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const first = await openMix(youtube, "RDATpYvSM4tQcUt_mQ");
    const second = await first.more!();
    const known = new Set(first.tracks.map((t) => t.id));
    expect(first.tracks.length).toBeGreaterThan(10);
    expect(second.tracks.filter((t) => !known.has(t.id)).length).toBeGreaterThan(10);
    expect(second.more).not.toBeNull();
  });

  it("finds an artist's seed from its mix, and plays and draws a tuned radio of it", async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const artist = await getArtist(youtube, "UCDPM_n1atn2ijUwHd0NNRQw"); // Coldplay
    expect(artist.mix).not.toBeNull();
    const seed = await getRadioArtist(youtube, artist.mix!.playlistId);
    expect(seed).toBe("0kr_t");

    const id = radioId({
      ...defaultTuning,
      artists: [seed!],
      songs: ["SM4tQcUt_mQ" as VideoId],
      discovery: "discover",
    })!;
    const tracks = await getMix(youtube, id, null);
    expect(tracks.length).toBeGreaterThan(10);
    const cover = await getRadioCover(youtube, id);
    // "Roygbiv Mix • Like Coldplay • Discover"
    expect(cover?.title).toMatch(/Mix/);
    expect(cover?.thumbnails[0]?.url).toMatch(/^https:\/\/music\.youtube\.com\/image\/radioart\?/);
  }, 30_000);

  it("reads the tuning chips above a song radio's queue", async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const chips = await getRadioChips(youtube, "RDAMVMSM4tQcUt_mQ");
    expect(chips[0]).toEqual({ title: "All", playlistId: "RDAMVMSM4tQcUt_mQ" });
    expect(chips).toContainEqual({ title: "Popular", playlistId: "RDATpYvSM4tQcUt_mQ" });
  }, 30_000);
});

live("song rating against the real InnerTube", () => {
  // Signed out every song is unrated, so this pins where the like button
  // sits, not what it says: a moved button would read as "none" forever.
  it("finds the like button in the player overlay", async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    // The call `setServerQueue` makes, which is where the rating is read.
    const response = await youtube.actions.execute("/next", {
      videoId: "SM4tQcUt_mQ",
      enablePersistentPlaylistPanel: true,
      tunerSettingValue: "AUTOMIX_SETTING_NORMAL",
      isAudioOnly: true,
      queueContextParams: "",
      client: "YTMUSIC",
    });
    expect(JSON.stringify(response.data)).toContain('"likeStatus":"INDIFFERENT"');
    expect(ratingFrom(response.data as RawNext)).toBe("none");
  }, 30_000);
});

live("a song's release year against the real InnerTube", () => {
  it("reads the year off the song's own up-next row", async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    // Roygbiv, from Music Has The Right To Children (1998).
    expect(await getSongYear(youtube, "SM4tQcUt_mQ" as VideoId)).toBe(1998);
  }, 30_000);
});

live("stream resolution against the real player endpoint", () => {
  // Boards of Canada, "Roygbiv". A fixed id rather than a search result, so a
  // failure here means resolution broke and not that search returned something
  // different today.
  const VIDEO_ID = "SM4tQcUt_mQ" as VideoId;

  it("resolves a video id to a lease that names real audio", async (context) => {
    const youtube = await createPlayer({ fetch: globalThis.fetch });
    const lease = await unlessBotChecked(context, resolveStream(youtube, VIDEO_ID));

    expect(lease.trackId).toBe(`yt:${VIDEO_ID}`);
    expect(lease.url).toMatch(/^https:\/\/[^/]*googlevideo\.com\//);
    expect(lease.codec).not.toBe("unknown");
    expect(lease.bitrate).toBeGreaterThan(0);
    // Six hours when measured. Asserting only that it is in the future keeps
    // the test about the lease being usable rather than about YouTube's TTL.
    expect(lease.expiresAt).toBeGreaterThan(Date.now());
  }, 60_000);

  /**
   * The check the offline tests structurally cannot make, and the one that
   * actually decides whether a track plays.
   *
   * mpv opens a stream with an open-ended range and re-asks the same way on
   * every seek. Most InnerTube clients hand back URLs that answer those with
   * 403 while still serving a bounded range perfectly, so a lease can look
   * completely correct, pass every test above, and produce a player that sits
   * at zero seconds with no error. This asserts the two requests mpv really
   * makes, against the URL we really hand it.
   */
  it("hands back a URL that answers the requests mpv makes", async (context) => {
    const youtube = await createPlayer({ fetch: globalThis.fetch });
    const lease = await unlessBotChecked(context, resolveStream(youtube, VIDEO_ID));

    const opening = await globalThis.fetch(lease.url, { headers: { Range: "bytes=0-" } });
    opening.body?.cancel();
    expect(opening.status).toBe(206);

    const seek = await globalThis.fetch(lease.url, { headers: { Range: "bytes=500000-" } });
    seek.body?.cancel();
    expect(seek.status).toBe(206);
  }, 60_000);

  it("reports why a track cannot be played instead of failing obscurely", async () => {
    const youtube = await createPlayer({ fetch: globalThis.fetch });

    await expect(resolveStream(youtube, "aaaaaaaaaaa" as VideoId)).rejects.toThrow(
      NotPlayableError,
    );
  }, 60_000);
});

live("browse pages against the real InnerTube", () => {
  // Boards of Canada, and "Music Has The Right To Children": long-lived ids.
  const artistId = "UCidyEq0ZC6rcqZmwKt_g_2g";

  it(
    "opens an artist, one of its albums, and its top-songs playlist",
    { timeout: 60_000 },
    async () => {
      const youtube = await createYouTube({ fetch: globalThis.fetch });

      const artist = await getArtist(youtube, artistId);
      expect(artist.name).toBe("Boards of Canada");
      expect(artist.thumbnails.length).toBeGreaterThan(0);
      expect(artist.topSongs.length).toBeGreaterThan(0);
      const albums = artist.shelves
        .flatMap((shelf) => shelf.cards)
        .filter((c) => c.kind === "album");
      expect(albums.length).toBeGreaterThan(0);
      expect(albums[0]!.id).toMatch(/^MPREb_/);

      const album = await getAlbum(youtube, albums[0]!.id);
      expect(album.title.length).toBeGreaterThan(0);
      expect(album.artists.map((a) => a.channelId)).toContain(artistId);
      expect(album.tracks.length).toBeGreaterThan(0);
      for (const track of album.tracks) {
        // Filled in from the header, which is the whole point of `albumFrom`.
        expect(track.thumbnails.length).toBeGreaterThan(0);
        expect(track.artists.length).toBeGreaterThan(0);
        expect(track.albumId).toBe(album.id);
      }

      expect(artist.topSongsPlaylistId).not.toBeNull();
      const playlist = await getPlaylist(youtube, artist.topSongsPlaylistId!);
      expect(playlist.title.length).toBeGreaterThan(0);
      expect(playlist.tracks.length).toBeGreaterThan(artist.topSongs.length);
    },
  );

  it("links search results to their album", { timeout: 30_000 }, async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const tracks = await searchSongs(youtube, "boards of canada roygbiv");
    expect(tracks.filter((t) => t.albumId?.startsWith("MPREb_")).length).toBeGreaterThan(0);
  });
});

live("playback reporting against the real InnerTube", () => {
  it(
    "gets the tracking URLs history and watch time go to",
    { timeout: 60_000 },
    async (context) => {
      const [youtube, player, signatureTimestamp] = await Promise.all([
        createYouTube({ fetch: globalThis.fetch }),
        createPlayer({ fetch: globalThis.fetch }),
        fetchSignatureTimestamp(globalThis.fetch),
      ]);
      const tracking = await getPlaybackTracking(
        youtube,
        "lYBUbBu4W08" as VideoId,
        signatureTimestamp,
      );
      // No tracking comes back from a bot check either. Resolving the same video
      // tells that apart from YouTube having moved the URLs.
      if (!tracking)
        await unlessBotChecked(context, resolveStream(player, "lYBUbBu4W08" as VideoId));
      expect(tracking?.playbackUrl).toMatch(/\/api\/stats\/playback\?/);
      expect(tracking?.watchtimeUrl).toMatch(/\/api\/stats\/watchtime\?/);
    },
  );
});

live("Home against the real InnerTube", () => {
  it(
    "loads signed out, page after page, with chips that narrow it",
    { timeout: 30_000 },
    async () => {
      const youtube = await createYouTube({ fetch: globalThis.fetch });
      const first = await getHome(youtube, null);
      expect(first.shelves.length).toBeGreaterThan(0);
      expect(first.chips.length).toBeGreaterThan(0);
      if (!first.more) throw new Error("Home offered no second page");
      const next = await getHomeMore(youtube, first.more);
      expect(next.shelves.length).toBeGreaterThan(0);

      const chip = await getHome(youtube, first.chips[0]!.params);
      expect(chip.shelves.length).toBeGreaterThan(0);
      expect(chip.shelves[0]!.title).not.toBe(first.shelves[0]!.title);
    },
  );

  it("opens what New releases' More leads to", { timeout: 30_000 }, async () => {
    const youtube = await createYouTube({ fetch: globalThis.fetch });
    const items = await getShelfPage(youtube, "FEmusic_new_releases_albums", null);
    expect(items.length).toBeGreaterThan(10);
  });
});
