package dev.tony.ymusic.youtube

import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StreamResolverVisitorTest {
    private val playerVisitors = mutableListOf<String?>()
    private val playerCookies = mutableListOf<String?>()
    private var issued = 0

    private fun resolver(trusted: Set<String?>, visitorStatus: Int = 200): StreamResolver {
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            var status = 200
            val body = if (request.url.encodedPath.endsWith("/visitor_id")) {
                status = visitorStatus
                """{"responseContext":{"visitorData":"v${++issued}"}}"""
            } else {
                val visitor = request.header("X-Goog-Visitor-Id")
                playerVisitors += visitor
                playerCookies += request.header("Cookie")
                if (visitor in trusted) PLAYABLE else BOT_CHECK
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("OK")
                .body(body.toResponseBody("application/json".toMediaType())).build()
        }.build()
        return StreamResolver(InnerTubeClient(http))
    }

    @Test
    fun cookielessPlayersReuseOneAnonymousVisitorAndSendNoAccountData() = runTest {
        val resolver = resolver(trusted = setOf("v1"))
        val session = YouTubeSession(cookieHeader = "SAPISID=secret; SID=x", visitorData = "account-visitor")

        assertEquals("VISIONOS", resolver.resolve("a", session = session).playerClient)
        resolver.resolve("b", session = session)

        assertEquals(1, issued)
        assertEquals(listOf<String?>("v1", "v1"), playerVisitors)
        playerCookies.forEach { assertNull(it) }
    }

    @Test
    fun renewsVisitorIdImmediatelyOnLoginRequired() = runTest {
        val resolver = resolver(trusted = setOf("v2"))
        assertEquals("VISIONOS", resolver.resolve("a").playerClient)
        assertEquals(listOf<String?>("v1", "v2"), playerVisitors)
    }

    @Test
    fun forgetVisitorForcesFreshVisitorOnNextResolve() = runTest {
        val resolver = resolver(trusted = setOf("v1", "v2"))
        resolver.resolve("a")
        resolver.forgetVisitor()
        resolver.resolve("b")
        assertEquals(listOf<String?>("v1", "v2"), playerVisitors)
    }

    @Test
    fun stillPlaysWhenVisitorEndpointFails() = runTest {
        val resolver = resolver(trusted = setOf(null), visitorStatus = 503)
        assertEquals("VISIONOS", resolver.resolve("a").playerClient)
    }

    private companion object {
        const val BOT_CHECK =
            """{"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Sign in to confirm you're not a bot"}}"""
        const val PLAYABLE =
            """{"playabilityStatus":{"status":"OK"},"streamingData":{"adaptiveFormats":[
                {"itag":251,"mimeType":"audio/webm; codecs=\"opus\"","bitrate":130000,"url":"https://example.test/a?expire=1"}]}}"""
    }
}
