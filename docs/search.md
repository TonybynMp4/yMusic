# Search

One box searches YouTube Music and the local library together. The local half is the library's own index; this page is about the YouTube Music half, which lives in `packages/youtube/src/search.ts` (the request and the parser) and `apps/desktop/src/Search.tsx` (the results). Recent searches are in [The data engine](engine.md#search-history).

## YouTube Music, not YouTube

Both search on `/youtubei/v1/search`. They differ only by the client in the request body, `WEB_REMIX` against `WEB`. Plain YouTube returns videos with no albums and no artist channels, so asking the wrong one still works, it just gives worse results. `live.test.ts` asserts the client that goes on the wire.

## What YouTube Music sends back

An unfiltered search is not a set of shelves. The answer is a notice section, then a `MusicCardShelf` for the top result (the card and up to three of its songs), then one `ItemSection` per row. Rows of every kind come mixed in YouTube's ranking: a song, then an album, then a video, then a playlist. The answer has no shelf titles, no "Show all" links and no continuation. The header carries the chips: Songs, Videos, Albums, Featured playlists, Community playlists, Artists, and some the app has no use for (profiles, podcasts, episodes).

A filtered search, what a chip sends, answers with one `MusicShelf` of 20 rows and a continuation for more. Posting that token back to `/search` returns a `musicShelfContinuation` with the next 20 and the next token. Featured playlists usually fit in one page and have no token.

The filter is a `params` string. The parser reads which chips YouTube offered by the start of each chip's params, because the chips append a suffix that changes with the query. youtubei.js has no filter value for featured playlists, so `FILTERS` in `search.ts` spells every filter's params out rather than encoding them through the library.

youtubei.js's `YTMusic.Search` parses the answer into classes, and the app reads those structurally. A few things in there are easy to get wrong:

- Videos name their uploader in `authors`, songs in `artists`.
- An official upload that is neither song nor music video (`MUSIC_VIDEO_TYPE_OFFICIAL_SOURCE_MUSIC`, a trailer for example) comes back as `item_type: "unknown"`. Its video id is only on the title's play link.
- `thumbnails` is a getter on the row's class. Spreading a row into a plain object loses it, so `songOf` copies fields by name.
- Artist rows whose page type is `MUSIC_PAGE_TYPE_USER_CHANNEL` are profiles, not artists.
- Featured playlists are YouTube Music's own, and their ids start with `RDCLAK`.

## One request, then one per chip

Opening a search costs one unfiltered request. Selecting a chip costs one filtered request for that chip, and each further page of it one more. The hook (`useYouTubeSearch.ts`) keeps every answer for the current query, each chip an infinite query in the Query client whose page parameter is the engine's continuation handle, so going back to All or to a chip already opened makes no request. A new query clears the kept answers and puts the chips back on All. With search history kept on the account, pressing Enter or picking a past search costs one more: the same search signed in, which records it and replaces the results with personalised ones. Searches while typing go out signed out, since YouTube records every signed-in search (see [Settings](settings.md)).

The other way would be one filtered request per kind for every query, six at once, then cutting each to a few rows for the All view. I did not do that. It is six times the requests for every keystroke that survives the 350ms debounce, which is a quick way to get rate limited. It also throws away YouTube's ranking across kinds: the unfiltered answer says the album beats the songs for "boards of canada" and the artist leads for "daft punk", and six separate lists cannot say that. The cost of the single request is that the All view gets only what YouTube ranked into it, usually a handful of each kind, which is also what YouTube Music shows there.

The debounce is 350ms for typing and none for a chip, since a chip is one click.

## Layout

This follows YouTube Music's search page:

- The chips sit on top. All is first and selected for a new query.
- Under All: the top result, the card beside its songs (or the song itself first when the top result is a song or video). Then a shelf per kind, each with "Show all", which selects that kind's chip. Shelves come in the order of each kind's best-ranked row, so the order changes with the query, as it does on YouTube Music.
- Songs and videos are track lists. Albums, playlists and artists are cards, the same `Card` and `Shelf` the home and artist pages use, with the same menus.
- Under a chip: a list for songs and videos, a grid of cards for the rest. Scrolling to within a screen of the end loads the next 20, as YouTube Music does, with no button. A chip stops after ten pages: YouTube keeps offering more long after the rows stop matching the query.
- Local files only show under All, as their own section with its own "Show all".

## What a result does

- A song or video plays and starts its radio, as YouTube Music does. Videos are tracks like songs; the queue and player do not tell them apart.
- An album, playlist or artist opens its page. Featured and community playlists both open the playlist page.
- Playing or opening a result records the query in recent searches.

Profiles, podcasts and episodes are dropped, since the app has no page for them. Podcasts are in the [plan](../PLAN.md).

## Pages past the first

The continuation is a youtubei.js closure, which cannot cross from the worker to the UI. The engine keeps it under a handle in a search-only pool, separate from playlists and library lists so paging a large library cannot evict an open search chip or vice versa. `engine.searchMore(handle)` fetches that page and hands back the next handle. The hook appends each page to the chip's cached answer, so a chip that was scrolled keeps its rows when you come back to it. A page that arrives after the query or chip changed still goes into the cache, but is not shown.

## Library and Liked Music prioritization

While signed in, search prioritizes songs from the account's Liked Music (`LM`) and library (saved songs in `FEmusic_liked_videos` and songs whose album is in `FEmusic_liked_albums`) and marks each row with a subtle badge and tooltip: a filled thumbs-up for songs in Liked Music, a library icon for songs in your library, and an empty aligned slot for neither. Disliked songs are never boosted. Signed out, search leaves YouTube's order alone and hides the badge column.

Search results never wait on the library. `useSearchLibrary` reads the shared Query client caches for library songs, saved albums and `LM`, which load in the background on the first signed-in search of a run and are kept for the run. Badges update as each page arrives. Loaded `LM` tracks sync into `RatingStore` in memory (see [Liking and disliking](interactions.md#liking-and-disliking)), so a liked badge and the song's menu agree.

A like or unlike does not download Liked Music or the library's songs again, which would take a request for every page. The change goes into the loaded Liked Music, and an unliked song leaves the loaded library songs. The library page's Songs chip still fetches its list again after a like: at once if it is open, otherwise when it next opens. Refresh fetches everything.

Rows do not move while you look at them. Each answer is sorted when it first shows, with whatever of the library has loaded by then, and sorted once more when the whole library is in. After that its order is fixed: liking a song in the results changes its badge but not its place. A large library takes up to half a minute to load, and a row moving four times a second could slide under the pointer just as you click it.

If Liked Music stops short (a page failed), search counts it as loaded with what it has, and the next search resumes it from where it stopped. It does not retry on the search it failed on, which would loop. Signed out, nothing loads and nothing takes a slot in the browse cache.

Only a liked or library song that matches the query moves. YouTube Music pads the lower half of a search page with loosely related songs from the same genre, so boosting every liked song would put unrelated favourites above the real match: searching "Bad Omens - What do you want from me?" once lifted six liked Sleep Token and Bring Me The Horizon songs over it. A song matches when it shares a word of three or more characters with the query, in its title, artists or album, leaving out common words such as "you" and "what". A query word may be the start of a longer one, since the search trails what is typed, and accents and case are ignored. Scripts written without spaces, such as Japanese and Chinese, match as substrings. A liked or library song passes songs that match fewer of the query's words, and songs that match as many but rank lower. So for "muse hush", a liked Muse song that matches "muse" alone stays below "Hush". Songs that do not match keep YouTube's place and still show their badge. The songs YouTube lists under the top result come without artists, so when the top result itself matches (an artist card for "boston manor"), every song under it counts as an equal match.

To keep YouTube Music's layout intact and avoid hiding an obvious non-library hit:

- The top result card (or top result track) stays first, while the related songs listed under it (`top.tracks`) are ordered liked first, then library, then the rest.
- Shelves stay in YouTube's cross-kind ranking order; inside the Songs and Videos shelves, matching liked songs move up first, then library songs, and the rest keep YouTube's order.
- Under a filtered chip, each fetched page is prioritized on its own so scrolling to page 2 never jumps newly loaded matches above the viewport.

`searchLibrary.test.ts` covers the ordering and the query match, `useSearchLibrary.test.tsx` the background loads (resuming a stopped Liked Music, and a like or unlike that downloads neither list again), and `Search.test.tsx` the rendered rows: results before the library, one reorder when it is in, none after a like, and no badges signed out.

## Tests

`search.test.ts` parses recorded answers in `packages/youtube/src/fixtures/search-*.json`: two unfiltered searches, one per filter, and a second page of videos. They are real responses with tracking, menus and overlays pruned out, and filtered shelves cut to three rows, so a change in YouTube's shape fails against a known answer. The network tests in `live.test.ts` run an unfiltered and a featured-playlists search against YouTube.
