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

From `apps/android/`, the same tasks CI runs:

```bash
JAVA_HOME=/home/tony/.local/jdk-21 ANDROID_HOME=/home/tony/Android/Sdk \
  ./gradlew --continue :core-domain:test :core-youtube:test testDebugUnitTest \
  lintDebug assembleDebug
```

Plain `test` also runs every Android module's tests a second time for the release variant, which finds nothing new.

Tests that use Robolectric pin `@Config(sdk = [34])`. Without it, a library module's tests run on Android 5.0, which is older than the apps support. Each version is also another download of 60 MB or more.

## CI

The `android` job runs those tasks for both apps, because a change to a `core-*` module can break either. A change to `apps/android` alone runs only that job. The `setup-android` action checks `gradle-wrapper.jar` against Gradle's published checksums, then sets up JDK 21 and the caches. Only `main` saves a cache. See [Versions and releases](releases.md) for how CI picks its jobs.

Dependabot opens weekly PRs for the version catalog and the Gradle wrapper. The Compose BOM uses dates as versions, so each new year of it counts as a major version and gets its own PR.

## Releases

The phone and TV apps are released separately, each with its own version, from the Android release workflow. Run it by hand from the Actions tab on `main`, and choose the app and the version.

- The tags `android-mobile-v0.1.0` and `android-tv-v0.1.0` are the only record of a version. `scripts/android-version.mjs` counts up from the app's newest tag, so nothing is committed to `main`. A build outside the workflow is `0.0.0-dev`.
- `versionCode` is `major * 1000000 + minor * 10000 + patch * 100 + n`, where `n` is the beta number, or 99 for a stable version. Android won't install a lower one over a higher one, so the script refuses a version at or below the app's newest.
- `0.1.0-beta.1` is a prerelease. A dry run stops at a signed draft, with no tag.
- The desktop app keeps GitHub's "Latest" label, and its updater skips these tags because they are not versions.

A fix in a `core-*` module reaches users only once both apps are released. The two apps also have to pair when their versions differ, so a breaking change to pairing needs a new `ymusic-pair://` version, with the old one still accepted.

### Signing

The `build` job makes an unsigned APK. The `sign` job signs it with the SDK's `apksigner` and runs nothing from the repository. It reads two secrets of the `release` environment, which only `main` can deploy to:

- `ANDROID_KEYSTORE`, a PKCS12 keystore holding one key, in base64
- `ANDROID_KEYSTORE_PASSWORD`, its password

Both apps use the same key. Android only updates an app with one signed by the same key, so losing it means every user has to uninstall first. Keep the keystore and its password in a password manager. To make one:

```bash
keytool -genkeypair -keystore ymusic-android.p12 -storetype PKCS12 \
  -alias ymusic -keyalg RSA -keysize 4096 -validity 10000 -dname CN=yMusic
base64 -w0 ymusic-android.p12 | gh secret set ANDROID_KEYSTORE --env release
gh secret set ANDROID_KEYSTORE_PASSWORD --env release
```
