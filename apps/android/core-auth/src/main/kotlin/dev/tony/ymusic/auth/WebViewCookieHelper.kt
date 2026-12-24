package dev.tony.ymusic.auth

import android.webkit.CookieManager
import dev.tony.ymusic.youtube.YouTubeSession
import dev.tony.ymusic.youtube.formatCookieHeader
import dev.tony.ymusic.youtube.parseCookieHeader
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.coroutines.resume

@Serializable
data class ExtractedYtCfg(
    val dataSyncId: String? = null,
    val delegatedSessionId: String? = null,
    val visitorData: String? = null,
    val isSubscriber: Boolean? = null,
)

object WebViewCookieHelper {
    const val GOOGLE_SIGN_IN_URL =
        "https://accounts.google.com/ServiceLogin?ltmpl=music&service=youtube&passive=true&continue=https%3A%2F%2Fmusic.youtube.com%2F"

    const val MUSIC_YOUTUBE_ORIGIN = "https://music.youtube.com"

    /**
     * Evaluate inside the sign-in WebView once it lands on `music.youtube.com`
     * to extract Brand Account delegation id, visitor data, and Premium flag.
     */
    const val YTCFG_EXTRACTION_JS: String = """
        (function() {
            try {
                var cfg = window.ytcfg;
                if (!cfg || !cfg.get) return "{}";
                return JSON.stringify({
                    dataSyncId: cfg.get("DATASYNC_ID") || null,
                    delegatedSessionId: cfg.get("DELEGATED_SESSION_ID") || null,
                    visitorData: cfg.get("VISITOR_DATA") || null,
                    isSubscriber: typeof cfg.get("IS_SUBSCRIBER") === "boolean" ? cfg.get("IS_SUBSCRIBER") : null
                });
            } catch (e) {
                return "{}";
            }
        })();
    """

    private val json = Json { ignoreUnknownKeys = true }

    fun isSignedInMusicUrl(url: String?): Boolean {
        if (url == null) return false
        return url.startsWith("https://music.youtube.com") && !url.contains("ServiceLogin")
    }

    /**
     * Clears WebView cookies before a fresh sign-in or dedicated TV session mint.
     * Because the mobile app stores its own session in [SessionStore] rather than
     * relying on [CookieManager], clearing WebView cookies never affects the phone's
     * active playback session.
     *
     * Optionally seeds remembered `accounts.google.com` cookies so Google recognizes
     * the phone as a known device while still issuing a fresh, independent YouTube session.
     */
    suspend fun prepareCleanWebView(rememberedAccountCookies: String? = null) {
        clearWebViewCookies()
        if (!rememberedAccountCookies.isNullOrBlank()) {
            val manager = CookieManager.getInstance()
            for ((name, value) in parseCookieHeader(rememberedAccountCookies)) {
                manager.setCookie("https://accounts.google.com", "$name=$value; Path=/; Secure")
            }
            manager.flush()
        }
    }

    suspend fun clearWebViewCookies() = suspendCancellableCoroutine<Unit> { cont ->
        val manager = CookieManager.getInstance()
        manager.removeAllCookies {
            manager.flush()
            if (cont.isActive) cont.resume(Unit)
        }
    }

    /**
     * Reads YouTube Music and Google account cookies from [CookieManager]
     * after the WebView finishes signing in on `music.youtube.com`.
     */
    fun extractSession(rawYtCfgJson: String? = null): YouTubeSession? {
        val manager = CookieManager.getInstance()
        val combined = LinkedHashMap<String, String>()
        listOf("https://youtube.com", "https://www.youtube.com", "https://music.youtube.com").forEach { url ->
            val raw = manager.getCookie(url)
            if (!raw.isNullOrBlank()) {
                combined.putAll(parseCookieHeader(raw))
            }
        }
        val cookieHeader = formatCookieHeader(combined)
        val accountCookies = manager.getCookie("https://accounts.google.com")?.takeIf { it.isNotBlank() }

        val cfg = parseYtCfg(rawYtCfgJson)
        val pageId = pageIdFrom(cfg)

        val session = YouTubeSession(
            cookieHeader = cookieHeader,
            accountCookies = accountCookies,
            visitorData = cfg?.visitorData,
            dataSyncId = cfg?.dataSyncId,
            pageId = pageId,
            isPremium = cfg?.isSubscriber,
            updatedAtMs = System.currentTimeMillis(),
        )
        return session.takeIf { it.hasAuthCookies() }
    }

    /**
     * `DATASYNC_ID` reads `<channel>||<user>` for a Brand Account and `<user>||` for a
     * primary one. Only the first shape names a page: sending a primary account's own id
     * as `X-Goog-PageId` gets its requests refused.
     */
    internal fun pageIdFrom(cfg: ExtractedYtCfg?): String? {
        cfg?.delegatedSessionId?.takeIf { it.isNotBlank() }?.let { return it }
        val parts = cfg?.dataSyncId?.split("||") ?: return null
        if (parts.size < 2 || parts[0].isBlank() || parts[1].isBlank()) return null
        return parts[0]
    }

    private fun parseYtCfg(raw: String?): ExtractedYtCfg? {
        if (raw.isNullOrBlank() || raw == "null") return null
        val cleaned = if (raw.startsWith('"') && raw.endsWith('"')) {
            runCatching { json.decodeFromString<String>(raw) }.getOrDefault(raw)
        } else {
            raw
        }
        return runCatching { json.decodeFromString<ExtractedYtCfg>(cleaned) }.getOrNull()
    }
}
