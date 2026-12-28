# Home

The app opens on Home, and it is the first item in the sidebar. It shows what YouTube Music's Home shows, in YouTube's order: a row of chips, then shelves, with more shelves loading as you scroll (`Home.tsx`, `useHome.ts`, `browse/home.ts` in the engine).

Signed in, YouTube fills it for the account. Signed out, it holds YouTube's own playlists, charts and new releases, so the page works without an account.

## What YouTube sends

Checked signed out on 26 December 2026. Home is one browse page, `FEmusic_home`, with about three shelves in the first answer and three more per continuation, four pages in all. The continuation is a plain token, so unlike a playlist's it leaves the worker and is the page parameter of an infinite query.

Each chip is the same browse id with `params` that pick it. The answer to a chip has the same shape as Home.

A shelf is one of three layouts:

- A row of cards. Most open a playlist, album or artist. A card that plays a video id is a song or video, and clicking it plays it and starts its radio. A video keeps its wide picture.
- Columns of four song rows (YouTube sends `numItemsPerColumn`). Playing a row starts its radio. YouTube sends no durations here, so the rows leave that column out.

- Your daily discover, as large square cards with the title over the picture, as in YouTube Music's phone apps. youtubei.js drops the shelf's `itemSize`, so its title tells it apart, in English. Its last card is a playlist, Discover Mix. The phone apps also give a reason for each song. The web player is not sent it (checked signed in on 28 December 2026), so it isn't shown.

Above a shelf's title there can be a small line, such as "GET COSY".

A shelf's "More" is one of two things, and YouTube's endpoint says which. One that plays becomes Play all, which queues the songs of the shelf. One that opens a page becomes Show all, which opens that page's items as a grid. Show all on New releases had 172.

## What is left out

- The Podcasts chip. Nothing in the app opens a show or an episode. The params are opaque, so the chip is told apart by its title. That works because the app asks YouTube for English.
- A shelf with nothing the app can play or open.
- "More" on moods and genres. It opens a page of buttons that belongs to Explore, which isn't built.

## Pinning

"Pin" in the menu of a song, album, playlist, mix or artist is YouTube Music's own pin to Listen again: the account keeps it, so it shows on every device and in YouTube's apps. Here it puts the item in Home's Listen again shelf and, when it opens a page, in the sidebar. A song has no page, so it is on Home alone. Signed out there is no such item, as with everything that writes to the account.

YouTube has no endpoint that takes an id. Each item's menu carries a toggle with two feedback tokens, one to pin and one to unpin (`packages/youtube/src/pins.ts`), and posting a token to `/feedback` does it (`feedback.ts`). The toggle's icon, `KEEP` or `KEEP_OFF`, says whether the item is pinned already. So the tokens travel with the item, as `pin` on `Track`, `BrowseCard` and the album, playlist and artist pages, and something YouTube sent without a toggle has no menu item. A menu opened from a card uses the card's, and otherwise the page's. The saved queue leaves them out, because they go stale and belong to one account.

The same song can be in many lists already loaded, so `usePins` goes by the latest word on it: a change made in this run, or a Home asked for since. An item with neither goes by its own list. A pin made here that a newer Home leaves out altogether stays until the app restarts.

In the sidebar the pins come right after Liked Music and My Supermix, the latest first. A pinned playlist moves up there rather than being listed twice. YouTube has no list of pins, only the ones it marks on Home, so those made on another device show once the shelf that has them has loaded. The app opens on Home, so that is soon after it starts.

A pinned card or sidebar row has a small pin before its second line. YouTube Music's web player marks nothing, so the icon is ours. Song rows leave it out: only their menu says.

A new pin goes to the front of Listen again at once. Home is fetched the next time it opens rather than then, since YouTube makes up a new one each time and the page would change under the pointer.

The toggles on mixes, albums and song rows, and a pinned mix's, were seen in a recording of a signed-in Home on 28 December 2026. Those on artists and on a page's own header are read from the same shape but were not seen, nor was the answer to a pin.

## Caching

Home is one query per account and chip, under `["home", account, params]`. YouTube says how long its answer lasts (`maxAgeStoreSeconds`, 9316 seconds when checked), so Home stays as it is for two hours and the next visit after that fetches it again. At most ten are kept, and the first opened goes first. Signing in or out opens a different key, and nothing loads until it is settled who is signed in, so a signed-in start never flashes the signed-out page.

The pages behind Show all keep to the same two hours. Refresh in the sidebar marks them and Home stale. An account's Home is then fetched at once even when it is not on screen, because the sidebar takes its pins from it. Clearing the cache in Settings drops the Show all pages, and has Home fetched on the next visit.

If the first page fails, Home says why and offers Retry. If a later page fails, the shelves already there stay, and Retry at the end asks for that page again.

## Navigation

`App.tsx` holds the selected chip, so opening a playlist from Relax and going back returns to Relax. Clicking the selected chip clears it. Clicking Home in the sidebar clears it too and scrolls to the top.

## Not checked

No recording of the signed-in page is kept for the tests. The song and video cards of Listen again are parsed from their known shape, and their tests use JSON written by hand. If a shelf is missing when signed in, look at `itemsOf` and `cardTrack` in `browse/home.ts` first.
