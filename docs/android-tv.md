# The Android TV app

The TV client is `apps/android/app-tv`. The modules it shares with the phone, and how a phone signs it in, are in [android.md](android.md).

`TvApp` has two levels of navigation. The outer one switches between the main pane and Now Playing, so the player can cover the rail. The inner one, inside the main pane, holds the five tabs and the pages opened from them, and Back closes those pages one at a time. Choosing a tab in the rail always shows the tab's own page, with its scroll position kept, and closes whatever was open on top.

## Focus

A remote only works if something always has focus, so `Focus.kt` owns it instead of leaving it to Compose:

- `FocusPane` wraps every screen. An invisible anchor holds focus while a page loads. Once it has loaded, focus goes to the item that last had it, or to the page's default. If the viewer went to the rail while waiting, focus stays there.
- `Modifier.focusKey("shelf/0/2")` names an item. The last name is saved with the screen, which is how Back returns to the card that opened a page.
- Right from the rail goes to the last focused item, not to whatever is level with the rail.
- Left from the content goes to the current tab in the rail, for the same reason.
- Back goes from a tab's page to the rail, then to Home, then out of the app. Deeper pages close first.

Holding Select on a song, pressing Menu, or the button on the right of the row opens its other actions. The menu ignores Select until it is pressed again, because the release of the hold lands in the menu's window and would choose its first entry.

The search box is a button that turns into a text field when pressed. A plain text field opens the on-screen keyboard whenever focus passes over it.

Choosing a filter or retrying a page removes the focused item, and Android then moves focus to the rail. `FocusPane` therefore reads whether the viewer is on the rail before the old content goes.

## Playback

`PlayerActions` is the one place screens and media keys go through. Choosing a song from Home or Search plays it and then queues its radio, as YouTube Music does. Choosing one from an album, playlist or artist plays that list from there. Near the end of the queue, autoplay adds the radio of the last song unless repeat is on. The filters above Up next, such as "Deep cuts", replace what comes after the current song.

Changing the audio quality reopens the current song at the same position. The audio cache keeps each quality under its own key, since continuing one file with bytes from another breaks playback.

The controls hide after 5 seconds over a video and 15 over artwork, or when pressing Up on the seek bar. The next press only brings them back, because the viewer couldn't see what it was aimed at. They stay while a screen reader is on.

"Stats for nerds" in the settings puts the format, bitrate and InnerTube client under the song. It is off by default.

## Video

The video button is a setting, not a choice per song: once on, every song with a music video shows it. The video of a song comes from the `/next` answer when that names one. Otherwise the app searches for an official video with the same title and artist, and plays the song alone if there is none.

`VideoPlayback` in `core-playback` merges two streams, the sound and the picture of the same video. The sound of the album version can't be used, since videos often have an intro or a different cut. Turning video on keeps the position in seconds.

YouTube slows a request without an end down to about the speed of playback. ExoPlayer lets whichever stream is behind load first, and only decides again after 1 MB, which is about a minute of sound. A video could therefore sit on "Loading" for half a minute while the sound trickled in. `ChunkedDataSource` asks for 2 MB at a time, which YouTube sends at full speed, and the sound checks in every 64 KB.

The app takes the tallest picture the setting allows, in H.264 where YouTube has it because every TV decodes that. YouTube only sends VP9 above 1080p. While the player is not on screen, the picture stops downloading and the sound goes on.

## Lyrics

Only the Android client of YouTube Music (`ANDROID_MUSIC`) gets timings, and it is asked without cookies. Songs it has no timings for fall back to the plain text of `WEB_REMIX`. When the video and the song differ by more than two seconds, the lines stop following, because the timings belong to the album version.

A song without lyrics disables the button, and the video button does the same once the app has looked for a video and found none. A disabled button can still take focus, which would otherwise jump away when the song changes.

## Watch history

While signed in, the app reports plays to YouTube the way the web player does, so they show in the history and shape recommendations. `ListenedSegments` works out which parts were heard, so seeking past a part doesn't count as listening to it. The setting is on by default, except in debug builds.

A Google account can have its YouTube history turned off. YouTube then accepts the reports and drops them, and the History page stays empty, so the empty page says where to check.

## Pairing

`PairingViewModel` makes a new `TvPairingServer` for each code. `awaitSession()` stops its server when cancelled, so reusing one would close the socket of the code that replaced it. The server follows the screen instead of the view model, which outlives the screen when the viewer leaves through the rail.

## Icons

Tabler icons are vector drawables in `app-tv/src/main/res/drawable`, copied from the path data of `@tabler/icons-react`.

## Tests

`RemoteNavigationTest` runs the whole app under Robolectric with canned InnerTube answers. It sends real key events and checks which item has focus. The media service doesn't run there, so it covers the queue and not the sound. Run it with `./gradlew :app-tv:testDebugUnitTest`, and check playback on a TV emulator.
