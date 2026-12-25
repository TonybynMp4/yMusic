package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.AudioCodec
import dev.tony.ymusic.domain.AudioQuality
import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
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

    @Test
    fun signedOutHomeContinuationCarriesVisitorDataAcrossPages() = runTest {
        val receivedVisitors = mutableListOf<String?>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val visitor = req.header("X-Goog-Visitor-Id")
            receivedVisitors += visitor
            val body = when (receivedVisitors.size) {
                1 -> """{
                    "responseContext": {"visitorData": "v-home-1"},
                    "contents": {"musicCarouselShelfRenderer": {
                        "header": {"musicCarouselShelfBasicHeaderRenderer": {"title": {"runs": [{"text": "Page 1"}]}}},
                        "contents": [{"musicTwoRowItemRenderer": {
                            "title": {"runs": [{"text": "Album 1"}]},
                            "navigationEndpoint": {"browseEndpoint": {"browseId": "MPREb_1"}}
                        }}]
                    }},
                    "continuations": [{"nextContinuationData": {"continuation": "tok-page-2"}}]
                }"""
                2 -> if (visitor == "v-home-1") {
                    // Page 2 omits visitorData to verify we still carry v-home-1 onto page 3.
                    """{
                        "continuationContents": {"musicCarouselShelfRenderer": {
                            "header": {"musicCarouselShelfBasicHeaderRenderer": {"title": {"runs": [{"text": "Page 2"}]}}},
                            "contents": [{"musicTwoRowItemRenderer": {
                                "title": {"runs": [{"text": "Album 2"}]},
                                "navigationEndpoint": {"browseEndpoint": {"browseId": "MPREb_2"}}
                            }}]
                        }},
                        "continuations": [{"nextContinuationData": {"continuation": "tok-page-3"}}]
                    }"""
                } else {
                    "{}"
                }
                else -> if (visitor == "v-home-1") {
                    """{
                        "continuationContents": {"musicCarouselShelfRenderer": {
                            "header": {"musicCarouselShelfBasicHeaderRenderer": {"title": {"runs": [{"text": "Page 3"}]}}},
                            "contents": [{"musicTwoRowItemRenderer": {
                                "title": {"runs": [{"text": "Album 3"}]},
                                "navigationEndpoint": {"browseEndpoint": {"browseId": "MPREb_3"}}
                            }}]
                        }}
                    }"""
                } else {
                    "{}"
                }
            }
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(body.toResponseBody("application/json".toMediaType()))
                .build()
        }.build()

        val repo = YouTubeRepository(InnerTubeClient(http)) { null }
        val page1 = repo.home()
        assertEquals(listOf("Page 1"), page1.shelves.map { it.title })
        assertEquals("tok-page-2", page1.continuation)

        val page2 = repo.home(page1.continuation)
        assertEquals(listOf("Page 2"), page2.shelves.map { it.title })
        assertEquals("tok-page-3", page2.continuation)

        val page3 = repo.home(page2.continuation)
        assertEquals(listOf("Page 3"), page3.shelves.map { it.title })
        assertEquals(listOf<String?>(null, "v-home-1", "v-home-1"), receivedVisitors)
    }

    @Test
    fun playlistPrefixesLikedMusicIdWithVl() = runTest {
        val sentBodies = mutableListOf<String>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val buf = okio.Buffer()
            req.body?.writeTo(buf)
            sentBodies += buf.readUtf8()
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body("{}".toResponseBody("application/json".toMediaType()))
                .build()
        }.build()

        val repo = YouTubeRepository(InnerTubeClient(http)) { null }
        assertEquals("VLLM", repo.playlist("LM").id)
        assertEquals("VLLM", repo.playlist("VLLM").id)
        assertTrue(sentBodies[0].contains(""""browseId":"VLLM""""))
        assertTrue(sentBodies[1].contains(""""browseId":"VLLM""""))
    }
}
