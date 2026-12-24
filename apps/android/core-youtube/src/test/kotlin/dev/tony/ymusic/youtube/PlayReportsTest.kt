package dev.tony.ymusic.youtube

import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class PlayReportsTest {
    private val requests = mutableListOf<Request>()
    private var player = """{"playbackTracking":{
        "videostatsPlaybackUrl":{"baseUrl":"https://s.youtube.com/api/stats/playback?docid=song&ver=1"},
        "videostatsWatchtimeUrl":{"baseUrl":"https://s.youtube.com/api/stats/watchtime?docid=song"}}}"""

    private val reports = PlayReports(
        InnerTubeClient(
            OkHttpClient.Builder().addInterceptor { chain ->
                requests += chain.request()
                val path = chain.request().url.encodedPath
                val body = when {
                    path == "/iframe_api" -> """'https:\/\/www.youtube.com\/s\/player\/abc_123\/www-widgetapi.js'"""
                    path.endsWith("/base.js") -> "{signatureTimestamp:20443}"
                    path.endsWith("/player") -> player
                    else -> ""
                }
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                    .body(body.toResponseBody("application/json".toMediaType())).build()
            }.build(),
        ),
    )
    private val session = YouTubeSession(cookieHeader = "SAPISID=secret; SID=x")

    @Test
    fun aPlayIsAnnouncedOnTheSessionsOwnSite() = runTest {
        val play = checkNotNull(reports.start(session, "song", "RDAMVMsong", nowMs = 0))
        val sent = requests.last()
        assertEquals("music.youtube.com", sent.url.host)
        assertEquals("/api/stats/playback", sent.url.encodedPath)
        assertEquals("song", sent.url.queryParameter("docid"))
        assertEquals(listOf<String?>("2"), sent.url.queryParameterValues("ver"))
        assertEquals("RDAMVMsong", sent.url.queryParameter("list"))
        assertEquals(play.cpn, sent.url.queryParameter("cpn"))
        assertEquals(session.cookieHeader, sent.header("Cookie"))

        val report = WatchReport(listOf(0L..4_000L, 60_000L..66_500L), positionMs = 66_500, playing = false, final = true)
        reports.report(session, play, report, nowMs = 11_000)
        val url = requests.last().url
        assertEquals("0.000,60.000", url.queryParameter("st"))
        assertEquals("4.000,66.500", url.queryParameter("et"))
        assertEquals("66.500", url.queryParameter("cmt"))
        assertEquals("11.000", url.queryParameter("rt"))
        assertEquals("paused", url.queryParameter("state"))
        assertEquals("1", url.queryParameter("final"))
        assertEquals(play.cpn, url.queryParameter("cpn"))
    }

    @Test
    fun aSongWithoutTrackingIsNotReported() = runTest {
        player = "{}"
        assertNull(reports.start(session, "song", null, nowMs = 0))
        assertEquals(0, requests.count { "/api/stats/" in it.url.encodedPath })
    }

    @Test
    fun cookiesOnlyGoToYouTube() {
        for (address in listOf("https://example.com/stats", "https://notyoutube.com/stats", "nonsense")) {
            val play = ReportedPlay(address, address, "cpn", 0, null)
            assertThrows(IOException::class.java) { PlayReports.playbackUrl(play, 0) }
        }
    }
}
