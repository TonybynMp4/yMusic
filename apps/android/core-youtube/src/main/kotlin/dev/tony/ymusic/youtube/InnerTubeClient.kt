package dev.tony.ymusic.youtube

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Dns
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

const val WEB_USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36"

enum class InnerTubeProfile(
    val clientName: String,
    val clientVersion: String,
    val clientIdHeader: String,
    val baseUrl: String,
    val userAgent: String,
    val origin: String?,
    val osName: String? = null,
    val osVersion: String? = null,
    val deviceMake: String? = null,
    val deviceModel: String? = null,
    val supportsCookies: Boolean = false,
) {
    WEB_REMIX(
        clientName = "WEB_REMIX",
        clientVersion = "1.20250402.01.00",
        clientIdHeader = "67",
        baseUrl = "https://music.youtube.com/youtubei/v1",
        userAgent = WEB_USER_AGENT,
        origin = "https://music.youtube.com",
        supportsCookies = true,
    ),
    // The only client that gets lyrics with their timings.
    ANDROID_MUSIC(
        clientName = "ANDROID_MUSIC",
        clientVersion = "7.21.50",
        clientIdHeader = "21",
        baseUrl = "https://music.youtube.com/youtubei/v1",
        userAgent = "com.google.android.apps.youtube.music/7.21.50 (Linux; U; Android 11) gzip",
        origin = null,
        supportsCookies = false,
    ),
    // YouTube refuses outdated versions of this client as a bot. Keep these in step with
    // youtubei.js, which the desktop app uses.
    VISIONOS(
        clientName = "VISIONOS",
        clientVersion = "1.02",
        clientIdHeader = "101",
        baseUrl = "https://www.youtube.com/youtubei/v1",
        userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
        origin = null,
        osName = "visionOS",
        osVersion = "26.5.23O471",
        deviceMake = "Apple",
        deviceModel = "RealityDevice17,1",
        supportsCookies = false,
    ),
    ANDROID_VR(
        clientName = "ANDROID_VR",
        clientVersion = "1.61.48",
        clientIdHeader = "28",
        baseUrl = "https://www.youtube.com/youtubei/v1",
        userAgent = "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
        origin = null,
        osName = "Android",
        osVersion = "12L",
        deviceMake = "Oculus",
        deviceModel = "Quest 3",
        supportsCookies = false,
    ),
    TV_SIMPLY(
        clientName = "TVHTML5_SIMPLY",
        clientVersion = "1.0",
        clientIdHeader = "74",
        baseUrl = "https://www.youtube.com/youtubei/v1",
        userAgent = "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.5359.125 TV Safari/537.36",
        origin = "https://www.youtube.com",
        supportsCookies = false,
    ),
}

/**
 * Prefers IPv4 addresses when resolving hosts, avoiding ISP IPv6 rate limits
 * that commonly trigger YouTube 403s on Android TV boxes.
 */
object Ipv4PreferredDns : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
        val addresses = Dns.SYSTEM.lookup(hostname)
        val ipv4 = addresses.filterIsInstance<Inet4Address>()
        return if (ipv4.isNotEmpty()) ipv4 + addresses.filterNot { it is Inet4Address } else addresses
    }
}

fun defaultYMusicOkHttpClient(preferIpv4: Boolean = true): OkHttpClient =
    OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .apply { if (preferIpv4) dns(Ipv4PreferredDns) }
        .build()

class InnerTubeHttpException(val statusCode: Int, message: String) : IOException(message)

class InnerTubeClient(
    val httpClient: OkHttpClient = defaultYMusicOkHttpClient(),
    private val json: Json = Json { ignoreUnknownKeys = true },
    private val language: String = "en",
    private val region: String = "US",
    private val onSessionExpired: () -> Unit = {},
) {
    /**
     * Anonymous visitor id issued by YouTube for signed-out `WEB_REMIX` browsing.
     * Kept separate from `visitor_id` player calls and never sent on signed-in requests.
     */
    private val anonymousBrowsingVisitor = AtomicReference<String?>(null)

    suspend fun post(
        endpoint: String,
        profile: InnerTubeProfile,
        body: Map<String, kotlinx.serialization.json.JsonElement> = emptyMap(),
        session: YouTubeSession? = null,
        visitorDataOverride: String? = null,
        checkSessionExpiry: Boolean = false,
    ): JsonObject = withContext(Dispatchers.IO) {
        val useAuth = profile.supportsCookies && session != null && session.hasAuthCookies()
        val useBrowsingVisitor = !useAuth && profile == InnerTubeProfile.WEB_REMIX && endpoint != "visitor_id"
        val visitorData = visitorDataOverride
            ?: session?.visitorData
            ?: if (useBrowsingVisitor) anonymousBrowsingVisitor.get() else null

        val payload = buildJsonObject {
            put("context", buildContext(profile, visitorData))
            for ((k, v) in body) {
                put(k, v)
            }
        }

        val url = "${profile.baseUrl}/$endpoint?prettyPrint=false"
        val reqBuilder = Request.Builder()
            .url(url)
            .post(payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .header("User-Agent", profile.userAgent)
            .header("X-YouTube-Client-Name", profile.clientIdHeader)
            .header("X-YouTube-Client-Version", profile.clientVersion)
            .header("Accept-Language", "$language-$region,$language;q=0.9")

        if (profile.origin != null) {
            reqBuilder.header("Origin", profile.origin)
            reqBuilder.header("Referer", "${profile.origin}/")
        }
        if (visitorData != null) {
            reqBuilder.header("X-Goog-Visitor-Id", visitorData)
        }
        if (useAuth) {
            val activeSession = checkNotNull(session)
            reqBuilder.header("Cookie", activeSession.cookieHeader)
            SapisidAuth.authorizationHeader(activeSession.cookieHeader, profile.origin ?: "https://music.youtube.com")
                ?.let { reqBuilder.header("Authorization", it) }
            reqBuilder.header("X-Goog-AuthUser", "0")
            activeSession.pageId?.takeIf { it.isNotBlank() }?.let {
                reqBuilder.header("X-Goog-PageId", it)
            }
        }

        httpClient.newCall(reqBuilder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                throw InnerTubeHttpException(
                    response.code,
                    "InnerTube $endpoint (${profile.clientName}) failed with HTTP ${response.code}",
                )
            }
            val parsed = json.parseToJsonElement(raw).jsonObject
            if (useBrowsingVisitor && visitorDataOverride == null) {
                extractVisitorData(parsed)?.let { anonymousBrowsingVisitor.set(it) }
            }
            if (useAuth && checkSessionExpiry && isLoggedOutResponse(parsed)) {
                onSessionExpired()
            }
            parsed
        }
    }

    private fun buildContext(profile: InnerTubeProfile, visitorData: String?): JsonObject =
        buildJsonObject {
            put(
                "client",
                buildJsonObject {
                    put("clientName", profile.clientName)
                    put("clientVersion", profile.clientVersion)
                    put("hl", language)
                    put("gl", region)
                    if (visitorData != null) put("visitorData", visitorData)
                    if (profile.osName != null) put("osName", profile.osName)
                    if (profile.osVersion != null) put("osVersion", profile.osVersion)
                    if (profile.deviceMake != null) put("deviceMake", profile.deviceMake)
                    if (profile.deviceModel != null) put("deviceModel", profile.deviceModel)
                },
            )
        }

    companion object {
        fun extractVisitorData(root: JsonObject): String? =
            root["responseContext"]
                ?.jsonObject
                ?.get("visitorData")
                ?.jsonPrimitive
                ?.contentOrNull
                ?.takeIf { it.isNotBlank() }

        /**
         * Inspects `responseContext.serviceTrackingParams` for `logged_in == "0"`,
         * which YouTube returns when a previously signed-in cookie session goes stale.
         */
        fun isLoggedOutResponse(root: JsonObject): Boolean {
            val params = root["responseContext"]
                ?.jsonObject
                ?.get("serviceTrackingParams")
                ?.let { it as? JsonArray }
                ?: return false
            for (service in params) {
                val kvList = service.jsonObject["params"] as? JsonArray ?: continue
                for (entry in kvList) {
                    val obj = entry.jsonObject
                    val key = obj["key"]?.jsonPrimitive?.contentOrNull
                    val value = obj["value"]?.jsonPrimitive?.contentOrNull
                    if (key == "logged_in") {
                        return value == "0"
                    }
                }
            }
            return false
        }
    }
}
