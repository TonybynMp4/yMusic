# Android and Android TV

The Android phone and Android TV clients live in `apps/android/` as one native Kotlin Gradle project that builds two separate APKs: `app-mobile` (`dev.tony.ymusic.mobile`) and `app-tv` (`dev.tony.ymusic.tv`). Both share the domain, YouTube, auth, playback, and design modules and keep their UIs separate for touch versus 10-foot D-pad navigation.

## Modules

- `core-domain`: Pure Kotlin/JVM models matching `packages/core` (`Track`, `TrackId`, `StreamLease`, `QueueState`, `QueueReducer`, browse and search types).
- `core-youtube`: Pure Kotlin/JVM InnerTube client (`WEB_REMIX` for browsing and signed-in playback, `VISIONOS`, `ANDROID_VR`, and `TV_SIMPLY` as player client fallbacks), `SAPISIDHASH` request signing, `accounts.youtube.com/RotateCookies`, stream format selection (including Premium itags 774 and 141), and response parsers.
- `core-auth`: Android Keystore AES-256-GCM `SessionStore`, periodic `SessionRotationScheduler`, Android `WebView` + `CookieManager` extraction (including Brand Account `X-Goog-PageId`), and the LAN TV pairing protocol (`TvPairingServer`, `TvPairingClient`, `PairingOffer`, `PairingCrypto`).
- `core-playback`: AndroidX Media3 (`ExoPlayer` + `MediaLibraryService`), `ResolvingDataSource` resolving virtual `ymusic://track/<videoId>` URIs on demand behind a 256 MB `SimpleCache`, and `PlaybackController` exposing `PlaybackState` as a `StateFlow`.
- `core-design`: YouTube Music dark palette (`#030303`, `#0F0F0F`, `#212121`, `#2A2A2A`, `#FF0000`), duration and thumbnail helpers, and QR bitmap generation.
- `app-mobile`: Compose mobile app (touch UI, WebView sign-in, and QR scanner to mint a dedicated TV session).
- `app-tv`: Compose for TV app (`LEANBACK_LAUNCHER`, D-pad 10-foot UI, and QR pairing sign-in screen).

## Dedicated TV session from the phone

Because two devices rotating the same cookie session invalidate each other, the TV gets its own independent YouTube session minted on the phone:

1. `app-tv` starts `TvPairingServer` on an ephemeral LAN port, generates a 256-bit AES-GCM key and a 6-character verification code, and renders `PairingOffer.toUri()` (`ymusic-pair://v1?...`) as a QR code.
2. `app-mobile` scans the QR code, clears `CookieManager` (its own session lives in `SessionStore`, so mobile playback is untouched), optionally pre-seeds remembered `accounts.google.com` device cookies, and opens Google sign-in in a WebView.
3. Once signed in on `music.youtube.com`, `app-mobile` extracts the brand-new `YouTubeSession`, clears `CookieManager` again, encrypts the session with AES-256-GCM (binding the verification code as AAD), and POSTs it to `POST /session` on the TV.
4. `app-tv` decrypts and seals the session in its own `KeystoreSessionStore`, stops `TvPairingServer`, and rotates its own cookies independently via `SessionRotationScheduler`.

## Building and testing

From `apps/android/`:

```bash
JAVA_HOME=/home/tony/.local/jdk-21 ANDROID_HOME=/home/tony/Android/Sdk \
  ./gradlew :core-domain:test :core-youtube:test :core-auth:testDebugUnitTest \
  :app-mobile:assembleDebug :app-tv:assembleDebug
```
