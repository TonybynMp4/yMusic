package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.AudioCodec
import dev.tony.ymusic.domain.AudioQuality
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class YouTubeCoreTest {
    @Test
    fun sapisidHashMatchesStandardFormat() {
        val header = SapisidAuth.authorizationHeader(
            cookieHeader = "SAPISID=abc123; __Secure-1PAPISID=one; __Secure-3PAPISID=three",
            origin = "https://music.youtube.com",
            nowEpochSeconds = 1_700_000_000L,
        )
        assertNotNull(header)
        assertTrue(header!!.contains("SAPISIDHASH 1700000000_"))
        assertTrue(header.contains("SAPISID1PHASH 1700000000_"))
        assertTrue(header.contains("SAPISID3PHASH 1700000000_"))
    }

    @Test
    fun mergeSetCookiesReplacesRotatedValuesAndPreservesOthers() {
        val merged = mergeSetCookies(
            existingHeader = "SAPISID=keep; __Secure-1PSIDTS=old; SIDCC=oldcc",
            setCookieHeaders = listOf(
                "__Secure-1PSIDTS=newtoken; Path=/; Domain=.youtube.com; Secure",
                "SIDCC=newcc; Path=/",
            ),
        )
        val parsed = parseCookieHeader(merged)
        assertEquals("keep", parsed["SAPISID"])
        assertEquals("newtoken", parsed["__Secure-1PSIDTS"])
        assertEquals("newcc", parsed["SIDCC"])
    }

    @Test
    fun cookieRotatorHandlesSuccessAnd429() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(
                MockResponse()
                    .setResponseCode(200)
                    .addHeader("Set-Cookie", "__Secure-1PSIDTS=fresh; Path=/; Secure"),
            )
            server.enqueue(MockResponse().setResponseCode(429))

            val rotator = CookieRotator(defaultYMusicOkHttpClient(preferIpv4 = false), server.url("/RotateCookies").toString())
            val session = YouTubeSession(cookieHeader = "SAPISID=abc; __Secure-1PSIDTS=stale")

            val first = rotator.rotate(session)
            assertTrue(first is RotateResult.Rotated)
            val rotated = (first as RotateResult.Rotated).session
            assertEquals("fresh", parseCookieHeader(rotated.cookieHeader)["__Secure-1PSIDTS"])

            val second = rotator.rotate(rotated)
            assertEquals(RotateResult.TooSoon, second)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun bestAudioFormatPrefersPremiumOpusOverAacAndSkipsDrc() {
        val formats = listOf(
            RawAudioFormat(251, """audio/webm; codecs="opus"""", 160_000, "https://a", null, false, -2.0),
            RawAudioFormat(774, """audio/webm; codecs="opus"""", 256_000, "https://b", null, false, -2.0),
            RawAudioFormat(141, """audio/mp4; codecs="mp4a.40.2"""", 258_000, "https://c", null, false, -2.0),
            RawAudioFormat(999, """audio/webm; codecs="opus"""", 500_000, "https://d", null, true, -2.0),
        )
        assertEquals(774, StreamResolver.bestAudioFormat(formats, AudioQuality.HIGH)?.itag)
        assertEquals(251, StreamResolver.bestAudioFormat(formats, AudioQuality.NORMAL)?.itag)
        assertEquals(251, StreamResolver.bestAudioFormat(formats, AudioQuality.LOW)?.itag)
        assertEquals(AudioCodec.OPUS, StreamResolver.codecFromMimeType("""audio/webm; codecs="opus""""))
        assertEquals(1_700_000_000_000L, StreamResolver.expiryFromUrl("https://rr.googlevideo.com/videoplayback?expire=1700000000&id=1"))
    }

    @Test
    fun parseDurationHandlesMinutesAndHours() {
        assertEquals(222_000L, InnerTubeParsers.parseDurationMs("3:42"))
        assertEquals(3_665_000L, InnerTubeParsers.parseDurationMs("1:01:05"))
        assertFalse(YouTubeSession(cookieHeader = "VISITOR=1").hasAuthCookies())
    }
}
