# The Android TV app

The TV client is `apps/android/app-tv`. The modules it shares with the phone, and how a phone signs it in, are in [android.md](android.md).

`TvApp` has two levels of navigation. The outer one switches between the main pane and Now Playing, so the player can cover the rail. The inner one, inside the main pane, holds the four tabs and the pages opened from them, and each tab keeps its own back stack.

## Focus

A remote only works if something always has focus, so `Focus.kt` owns it instead of leaving it to Compose:

- `FocusPane` wraps every screen. An invisible anchor holds focus while a page loads. Once it has loaded, focus goes to the item that last had it, or to the page's default. If the viewer went to the rail while waiting, focus stays there.
- `Modifier.focusKey("shelf/0/2")` names an item. The last name is saved with the screen, which is how Back returns to the card that opened a page.
- Right from the rail goes to the last focused item, not to whatever is level with the rail.
- Left from the content goes to the current tab in the rail, for the same reason.
- Back goes from a tab's page to the rail, then to Home, then out of the app. Deeper pages close first.

Holding Select on a song, pressing Menu, or the button on the right of the row opens its other actions. The menu ignores Select until it is pressed again, because the release of the hold lands in the menu's window and would choose its first entry.

The search box is a button that turns into a text field when pressed. A plain text field opens the on-screen keyboard whenever focus passes over it.

## Playback

`PlayerActions` is the one place screens and media keys go through. Choosing a song from Home or Search plays it and then queues its radio, as YouTube Music does. Choosing one from an album, playlist or artist plays that list from there. Now Playing keeps the stream lease of each song, because the player also reports the next song's lease when it preloads it.

Changing the audio quality reopens the current song at the same position. The audio cache keeps each quality under its own key, since continuing one file with bytes from another breaks playback.

## Pairing

`PairingViewModel` makes a new `TvPairingServer` for each code. `awaitSession()` stops its server when cancelled, so reusing one would close the socket of the code that replaced it. The server follows the screen instead of the view model, which outlives the screen when the viewer leaves through the rail.

## Icons

Tabler icons are vector drawables in `app-tv/src/main/res/drawable`, copied from the path data of `@tabler/icons-react`.

## Tests

`RemoteNavigationTest` runs the whole app under Robolectric with canned InnerTube answers. It sends real key events and checks which item has focus. The media service doesn't run there, so it covers the queue and not the sound. Run it with `./gradlew :app-tv:testDebugUnitTest`, and check playback on a TV emulator.

## Known gaps

- Playlists show the first page YouTube sends, about 100 songs. `YouTubeRepository` has no call for the rest yet.
- Like and dislike start blank for songs rated elsewhere, because the parsers don't read a song's rating.
