package dev.tony.ymusic.tv

import android.view.KeyEvent
import dev.tony.ymusic.domain.AudioCodec
import dev.tony.ymusic.domain.Availability
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Thumbnail
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import dev.tony.ymusic.tv.data.accountKey
import dev.tony.ymusic.tv.playback.MediaKey
import dev.tony.ymusic.tv.playback.mediaKeyFor
import dev.tony.ymusic.tv.playback.playableIndex
import dev.tony.ymusic.tv.ui.artworkUrl
import dev.tony.ymusic.tv.ui.leaseSummary
import dev.tony.ymusic.youtube.YouTubeSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FormatTest {
    private fun track(id: String, availability: Availability = Availability.AVAILABLE) =
        Track(TrackId.forYouTube(id), id, emptyList(), availability = availability)

    @Test
    fun `asks Google's image host for a television-sized image`() {
        val small = listOf(
            Thumbnail("https://lh3.googleusercontent.com/abc=w60-h60-l90-rj", 60, 60),
            Thumbnail("https://lh3.googleusercontent.com/abc=w120-h120-l90-rj", 120, 120),
        )
        assertEquals("https://lh3.googleusercontent.com/abc=w1080-h1080-l90-rj", artworkUrl(small, 1080))
    }

    @Test
    fun `leaves other image hosts alone`() {
        val url = "https://i.ytimg.com/vi/x/hq720.jpg?w=60"
        assertEquals(url, artworkUrl(listOf(Thumbnail(url, 400, 225)), 1080))
        assertNull(artworkUrl(emptyList(), 1080))
    }

    @Test
    fun `keeps the shape of wide images`() {
        val wide = listOf(Thumbnail("https://lh3.googleusercontent.com/a=w400-h200-p", 400, 200))
        assertEquals("https://lh3.googleusercontent.com/a=w800-h400-p", artworkUrl(wide, 800))
    }

    @Test
    fun `a song keeps its place once unplayable ones are dropped`() {
        val tracks = listOf(track("a", Availability.UNAVAILABLE), track("b"), track("c", Availability.PREMIUM), track("d"))
        assertEquals(0, playableIndex(tracks, 1))
        assertEquals(1, playableIndex(tracks, 3))
        assertNull(playableIndex(tracks, 0))
        assertNull(playableIndex(tracks, -1))
    }

    @Test
    fun `describes the format that is playing`() {
        val lease = StreamLease(TrackId.forYouTube("a"), "https://x", codec = AudioCodec.OPUS, bitrate = 255_600, playerClient = "VISIONOS")
        assertEquals("Opus 256 kbps, VISIONOS", leaseSummary(lease))
        assertEquals("", leaseSummary(StreamLease(TrackId.forYouTube("a"), "https://x")))
    }

    @Test
    fun `rotating cookies does not look like another account`() {
        val before = YouTubeSession("SAPISID=one; __Secure-1PSIDTS=old")
        assertEquals(accountKey(before), accountKey(before.copy(cookieHeader = "SAPISID=one; __Secure-1PSIDTS=new")))
        assertNotEquals(accountKey(before), accountKey(before.copy(cookieHeader = "SAPISID=two")))
        assertNotEquals(accountKey(before), accountKey(before.copy(pageId = "brand")))
        assertNull(accountKey(null))
    }

    @Test
    fun `maps the remote's media keys`() {
        assertEquals(MediaKey.PLAY_PAUSE, mediaKeyFor(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE))
        assertEquals(MediaKey.NEXT, mediaKeyFor(KeyEvent.KEYCODE_MEDIA_NEXT))
        assertEquals(MediaKey.PREVIOUS, mediaKeyFor(KeyEvent.KEYCODE_MEDIA_PREVIOUS))
        assertNull(mediaKeyFor(KeyEvent.KEYCODE_DPAD_CENTER))
    }
}
