package dev.tony.ymusic.tv.playback

import android.view.KeyEvent

enum class MediaKey { PLAY_PAUSE, PLAY, PAUSE, NEXT, PREVIOUS, FAST_FORWARD, REWIND }

fun mediaKeyFor(keyCode: Int): MediaKey? = when (keyCode) {
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> MediaKey.PLAY_PAUSE
    KeyEvent.KEYCODE_MEDIA_PLAY -> MediaKey.PLAY
    KeyEvent.KEYCODE_MEDIA_PAUSE, KeyEvent.KEYCODE_MEDIA_STOP -> MediaKey.PAUSE
    KeyEvent.KEYCODE_MEDIA_NEXT -> MediaKey.NEXT
    KeyEvent.KEYCODE_MEDIA_PREVIOUS -> MediaKey.PREVIOUS
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> MediaKey.FAST_FORWARD
    KeyEvent.KEYCODE_MEDIA_REWIND -> MediaKey.REWIND
    else -> null
}

/**
 * Handles the remote's media keys while the app is on screen. In the background the media
 * session gets them instead. Holding a key repeats seeking and nothing else.
 */
fun PlayerActions.handleMediaKey(event: KeyEvent): Boolean {
    val key = mediaKeyFor(event.keyCode) ?: return false
    if (event.action != KeyEvent.ACTION_DOWN) return true
    val repeats = key == MediaKey.FAST_FORWARD || key == MediaKey.REWIND
    if (event.repeatCount > 0 && !repeats) return true
    when (key) {
        MediaKey.PLAY_PAUSE -> togglePlayPause()
        MediaKey.PLAY -> play()
        MediaKey.PAUSE -> pause()
        MediaKey.NEXT -> next()
        MediaKey.PREVIOUS -> previous()
        MediaKey.FAST_FORWARD -> seekBy(SEEK_STEP_MS)
        MediaKey.REWIND -> seekBy(-SEEK_STEP_MS)
    }
    return true
}
