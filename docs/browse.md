# Browse pages and long lists

Album, artist and playlist pages load through `useBrowse.ts`, which keeps the pages opened this run, so going back is instant and a long playlist keeps loading while you look at something else. A page that failed to open is fetched again the next time it is opened.

## The cache

Pages live in the app's TanStack Query client (`query.ts`), one query per page under `["browse", kind, id]`, and each query calls the engine worker. The queue and the menus read the same queries from outside React (`browseState`, `followPlaylist`, `settledPage`), so a page is fetched once whoever asks for it.

- **Fresh for the run.** A page fetched this run is not fetched again unless something marks it stale: an edit YouTube refused, songs saved to a playlist when their place in it is unclear or its song count does not add up, or Refresh (`refreshPage`). A stale page keeps showing while its new copy loads, and only a page on screen, followed by the queue or still loading refetches at once; any other waits for the next look.
- **Playlists are checked for changes.** They change on other devices, so when a playlist's page opens, or the window gets focus back while it shows, `checkPlaylist` fetches its first page, unless the copy was loaded, checked or edited in the last 30 seconds. If the rows and the song count match, only the title, cover, description and so on are updated, and a playlist of two thousand songs costs one request. If they differ, the playlist reloads from the page just fetched. The check runs beside the query, so rows stay movable and a failed check changes nothing on screen. For a few seconds after an edit YouTube can answer with the playlist from before it, so a reload keeps a title, cover, description or privacy changed here in the 30 seconds before it. It cannot see changes past the first hundred that leave the count the same: songs reordered, or as many added as removed. The sidebar's Refresh fetches the playlist on screen in full and marks the others stale (`refreshPlaylists`), which does. Mixes (`isMix`) are left out, since YouTube answers one with other songs each time: they keep theirs until Refresh. Albums and artists are not checked.
- **Ten pages.** The cache keeps the 10 most recently opened pages (`capQueries` in `query.ts`, see [Memory](memory.md#the-browse-page-cache)). Query's own garbage collection is by time, so it is off for pages (`gcTime: Infinity`) and the cap counts instead.
- **A seam for a persister.** Data stamped before this run started counts as stale, so a page a persister restores shows at once and is fetched again in the background. That is how the SQLite page cache in [the plan](../PLAN.md) would plug in: restore into the client, and the rest already works.

## Shelves and the discography

Album and artist pages show YouTube's rows of cards in its order: on an artist, Albums, Singles & EPs, Featured on and Fans might also like; on an album, Other versions (where a deluxe edition lives) and Releases for you. A shelf of videos drops out, as no card kind opens one.

YouTube cuts a shelf short and adds a "More" that opens the artist's discography (`MPAD` plus the channel id, with params that pick albums or singles). A shelf keeps that link, and its Show all opens the discography as a grid of cards, every page of it. A shelf with no "More" is already whole, which is the usual case for Albums. The grid is a view of its own rather than a browse route: it has no menu, no play buttons and nothing to save. Discographies are cached like pages, ten at most (`discographyOptions` in `useBrowse.ts`), and clearing the cache in Settings drops them too. An empty answer says so rather than leaving the page blank, as it is what a change in YouTube's layout would look like.

## In your library

An artist page's "In your library" holds the albums and playlists of YouTube's own "From your library" shelf, then the account's songs by the artist and the local files tagged with the artist's name (`useArtistLibrary.ts`). When both cards and songs show, each part has a small heading.

The section sits after the artist's own releases (the leading shelves of albums: Albums, Singles & EPs) and before Featured on. It is hidden when all are empty and shows five song rows.

YouTube's "From your library" shelf is taken out of the shelves, so the library shows once. That shelf is told apart by its "More", which opens the library-only artist page, or failing that by its English title. Its cards come with the artist page, so saving or removing an album or playlist, and Refresh, mark the artist pages stale as well (`forgetSaved`).

Show all opens the rest on a page of its own (`ArtistLibraryPage`), with Play and Shuffle, the albums and playlists, then every song. It takes the cards from the artist page already cached. Play in either place queues every song, not only the rows shown.

- _The account's songs_ come from the library-only artist page YouTube Music opens from its Artists chip (`MPLAUC…`), in YouTube's order. Signed out, only local files show. The query sits under the library page's keys, so saving or removing anything, liking or unliking a song, and Refresh drop it with the library's lists.
- _Local files_ match on the artist or album artist tag, ignoring case and accents (`artistLibrary.ts`). A tag that credits several artists ("A, B", "A & B", "A feat. B") counts for each of them and for the whole, so "Simon & Garfunkel" still matches its own page. A slash splits too, as ID3 joins several artists with one. The cost is a group whose name holds one of these: "AC/DC" also shows on a page named "AC", and "Earth, Wind & Fire" on one named "Fire". Collaborations tagged this way are far more common than a page for one of those fragments, so the split stays. They are ordered by album, then album artist (two albums can share a name), disc and track, with songs that have no album last. Nothing links a local file to a YouTube song yet, so one song can show from both.
- Nothing shows until there is something to show. Most artists have nothing in the library, and a heading over placeholders that then went away would move the shelves under the pointer. When local files match, the section shows placeholders until the account's songs are in, since those go above the local rows. Library cards with no local files wait for the account's songs as well, since songs arriving would add the subheadings above the cards.
- A failed load of the account's songs is logged and the section shows the local files alone. The failure is kept as a failure, not as an empty list, so the next visit to the artist asks again.

## Long playlists

YouTube serves a playlist a hundred rows at a time, each page a round trip, so a liked-songs list of two thousand songs takes twenty requests. The engine returns the first page with a handle for the next (a youtubei.js continuation is a closure, so it stays in the worker), and the page shows as soon as the first hundred rows arrive.

A playlist is one query whose fetch streams: it writes the rows gathered so far into the cache as it goes, and settles when the last page lands or a page fails. `useInfiniteQuery` would render once per page, and its refetch rebuilds every page from the start, dropping edits made meanwhile and blanking the rows already shown. Search, which pages only when you scroll, does use it.

- **The first page** is tried twice, half a second apart, before the page shows an error. A long playlist's first request is the slow one, and one that timed out often works straight after.
- **The rest** arrives in the background. Rows are gathered and shown at most every 250 ms, and at once when the last page lands, rather than once per page: each showing re-renders the page and updates a queue playing the playlist.
- **A failed page** leaves the rows so far in place, and the end of the list says "Couldn't load the rest of this playlist" with a Retry button. Retry asks for the page that failed again: the engine drops a handle only once its page has arrived. If the handle is gone anyway (the engine keeps only the newest sixteen), Retry reloads the playlist from the start, and the rows already showing stay until as many have arrived again.
- **A refresh that fails** before it has caught up with the rows on screen leaves them there, with the same Retry, which reloads.
- **The queue** follows a playlist as it loads (`followPlaylist`), so playing a long playlist queues all of it. It stops following when loading stops, a failed page included, so rows a Retry brings in later are not added to a queue already playing.

## Track lists

`TrackList` renders rows of a fixed 48 px. From 60 rows on it is virtualized with `@tanstack/react-virtual` (`components/VirtualList.tsx`), with 25 rows drawn past each edge of the viewport, about two screenfuls, so a quick scroll lands on rows already drawn.

The main area, the queue and the sidebar scroll natively, with a thumb of our own drawn beside the scrolled element (`components/ui/scroll-area.tsx`). WebKitGTK's scrollbar vanished during a fast scroll, styled through CSS or not. Base UI's scroll area set CSS variables on the scrolled element on every scroll event, which restyled every row inside it. A fast scroll through 2000 songs drew about 7 frames a second with it and 20 or more without. The queue's rows are memoized and drawn 25 past the viewport, as playlist rows are. Rows are CSS-contained, so mounting one lays out only the list, and the virtualizer lets React schedule the render that adds rows instead of forcing it inside the scroll event.

- **Rows are memoized.** The list hands each row handlers that never change (they read the latest props when called) and only that row's own state: whether it is the current song, and whether it is playing. So more rows arriving re-renders no row already shown, a new current song re-renders only the old and new current rows, and play or pause re-renders only the current row.
- **Covers load eagerly.** A row only exists near the viewport, so the browser's `loading="lazy"` would only add WebKit's own deferral on top. Covers load through the `img` scheme (`src-tauri/src/images.rs`), which caches them on disk.
