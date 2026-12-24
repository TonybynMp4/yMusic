package dev.tony.ymusic.youtube

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import java.io.IOException
import java.security.SecureRandom
import java.util.Locale

/** One play of one song. Every report about it carries the same [cpn]. */
data class ReportedPlay(
    val playbackUrl: String,
    val watchtimeUrl: String,
    val cpn: String,
    val startedAtMs: Long,
    /** Without it, YouTube takes the song as playing on its own and makes the account's queue that song. */
    val playlistId: String?,
)

data class WatchReport(
    /** Start and end of the stretches listened to since the last report. */
    val segments: List<LongRange>,
    val positionMs: Long,
    val playing: Boolean,
    val final: Boolean,
)

/**
 * Tells the account what plays, the way YouTube Music's web player does, which puts songs in its
 * history and feeds its recommendations. `docs/engine.md` explains the protocol. Signed-in only.
 */
class PlayReports(private val client: InnerTubeClient) {
    private val timestampLock = Mutex()
    private var signatureTimestamp: Int? = null

    /** Null when YouTube gives no tracking URLs for the song. */
    suspend fun start(session: YouTubeSession, videoId: String, playlistId: String?, nowMs: Long): ReportedPlay? {
        val timestamp = signatureTimestamp()
        val root = client.post(
            endpoint = "player",
            profile = InnerTubeProfile.WEB_REMIX,
            body = buildMap {
                put("videoId", JsonPrimitive(videoId))
                if (playlistId != null) put("playlistId", JsonPrimitive(playlistId))
                put(
                    "playbackContext",
                    buildJsonObject {
                        put("contentPlaybackContext", buildJsonObject { put("signatureTimestamp", timestamp) })
                    },
                )
            },
            session = session,
        )
        val (playback, watchtime) = trackingUrls(root) ?: return null
        val play = ReportedPlay(playback, watchtime, newCpn(), nowMs, playlistId)
        send(session, playbackUrl(play, nowMs))
        return play
    }

    suspend fun report(session: YouTubeSession, play: ReportedPlay, report: WatchReport, nowMs: Long) =
        send(session, watchtimeUrl(play, report, nowMs))

    private suspend fun send(session: YouTubeSession, url: HttpUrl) = withContext(Dispatchers.IO) {
        val request = Request.Builder().url(url)
            .header("User-Agent", WEB_USER_AGENT)
            .header("Cookie", session.cookieHeader)
            .header("Origin", ORIGIN)
            .header("Referer", "$ORIGIN/")
            .apply {
                SapisidAuth.authorizationHeader(session.cookieHeader, ORIGIN)?.let { header("Authorization", it) }
                session.pageId?.takeIf { it.isNotBlank() }?.let { header("X-Goog-PageId", it) }
            }
            .build()
        client.httpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw InnerTubeHttpException(response.code, "Play report failed with HTTP ${response.code}")
        }
    }

    /** YouTube leaves the tracking URLs out without the timestamp of its current player script. */
    private suspend fun signatureTimestamp(): Int = timestampLock.withLock {
        signatureTimestamp?.let { return@withLock it }
        val player = playerIdFrom(fetchText("https://www.youtube.com/iframe_api"))
            ?: throw IOException("Could not find the player script's id")
        val script = fetchText("https://www.youtube.com/s/player/$player/player_es6.vflset/en_US/base.js")
        val found = timestampFrom(script) ?: throw IOException("The player script has no signature timestamp")
        signatureTimestamp = found
        found
    }

    private suspend fun fetchText(url: String): String = withContext(Dispatchers.IO) {
        val request = Request.Builder().url(url).header("User-Agent", WEB_USER_AGENT).build()
        client.httpClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw IOException("HTTP ${response.code} for the player script")
            response.body?.string().orEmpty()
        }
    }

    companion object {
        private const val ORIGIN = "https://music.youtube.com"
        private const val CPN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

        fun playerIdFrom(iframeApi: String): String? =
            Regex("""player\\/([\w-]+)\\/""").find(iframeApi)?.groupValues?.get(1)

        fun timestampFrom(script: String): Int? =
            Regex("""(?:signatureTimestamp|sts)\s*:\s*(\d{5})""").find(script)?.groupValues?.get(1)?.toInt()

        internal fun trackingUrls(root: JsonObject): Pair<String, String>? {
            val tracking = root["playbackTracking"] as? JsonObject ?: return null
            fun url(key: String) = (tracking[key] as? JsonObject)?.get("baseUrl")?.jsonPrimitive?.contentOrNull
            return (url("videostatsPlaybackUrl") ?: return null) to (url("videostatsWatchtimeUrl") ?: return null)
        }

        private fun newCpn(): String {
            val bytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
            return bytes.joinToString("") { CPN_ALPHABET[it.toInt() and 63].toString() }
        }

        fun playbackUrl(play: ReportedPlay, nowMs: Long): HttpUrl =
            statsUrl(play, play.playbackUrl, mapOf("rt" to seconds(nowMs - play.startedAtMs)))

        fun watchtimeUrl(play: ReportedPlay, report: WatchReport, nowMs: Long): HttpUrl = statsUrl(
            play,
            play.watchtimeUrl,
            buildMap {
                put("st", report.segments.joinToString(",") { seconds(it.first) })
                put("et", report.segments.joinToString(",") { seconds(it.last) })
                put("cmt", seconds(report.positionMs))
                put("state", if (report.playing) "playing" else "paused")
                put("rt", seconds(nowMs - play.startedAtMs))
                if (report.final) put("final", "1")
            },
        )

        /** YouTube hands these out on `s.youtube.com`. The session's cookies belong to `music.youtube.com`. */
        private fun statsUrl(play: ReportedPlay, base: String, params: Map<String, String>): HttpUrl {
            val url = base.toHttpUrlOrNull()?.takeIf { it.host == "youtube.com" || it.host.endsWith(".youtube.com") }
                ?: throw IOException("Unexpected play report address")
            return url.newBuilder().scheme("https").host("music.youtube.com").apply {
                setQueryParameter("ver", "2")
                setQueryParameter("c", InnerTubeProfile.WEB_REMIX.clientName)
                setQueryParameter("cver", InnerTubeProfile.WEB_REMIX.clientVersion)
                setQueryParameter("cpn", play.cpn)
                if (play.playlistId != null) setQueryParameter("list", play.playlistId)
                params.forEach { (key, value) -> setQueryParameter(key, value) }
            }.build()
        }

        private fun seconds(ms: Long): String = String.format(Locale.ROOT, "%.3f", ms / 1000.0)
    }
}
