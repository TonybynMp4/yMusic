package dev.tony.ymusic.youtube

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.MessageDigest

@Serializable
data class YouTubeSession(
    val cookieHeader: String,
    /** Remembered `accounts.google.com` cookies so re-login recognizes the device. */
    val accountCookies: String? = null,
    val visitorData: String? = null,
    val dataSyncId: String? = null,
    /** Brand Account delegation id sent as `X-Goog-PageId`. */
    val pageId: String? = null,
    val accountName: String? = null,
    val accountAvatarUrl: String? = null,
    val isPremium: Boolean? = null,
    val updatedAtMs: Long = System.currentTimeMillis(),
) {
    fun hasAuthCookies(): Boolean {
        val map = parseCookieHeader(cookieHeader)
        return map.containsKey("SAPISID") || map.containsKey("__Secure-3PAPISID")
    }

    /** Returns only cookie names, safe for logs. */
    fun cookieNames(): Set<String> = parseCookieHeader(cookieHeader).keys
}

fun parseCookieHeader(cookieHeader: String): LinkedHashMap<String, String> {
    val result = LinkedHashMap<String, String>()
    for (part in cookieHeader.split(';')) {
        val trimmed = part.trim()
        if (trimmed.isEmpty()) continue
        val eq = trimmed.indexOf('=')
        if (eq <= 0) continue
        val name = trimmed.substring(0, eq).trim()
        val value = trimmed.substring(eq + 1).trim()
        if (name.isNotEmpty()) {
            result[name] = value
        }
    }
    return result
}

fun formatCookieHeader(cookies: Map<String, String>): String =
    cookies.entries.joinToString("; ") { (k, v) -> "$k=$v" }

fun mergeSetCookies(existingHeader: String, setCookieHeaders: List<String>): String {
    val merged = parseCookieHeader(existingHeader)
    for (raw in setCookieHeaders) {
        val firstPair = raw.substringBefore(';').trim()
        val eq = firstPair.indexOf('=')
        if (eq <= 0) continue
        val name = firstPair.substring(0, eq).trim()
        val value = firstPair.substring(eq + 1).trim()
        if (name.isNotEmpty() && value.isNotEmpty()) {
            merged[name] = value
        }
    }
    return formatCookieHeader(merged)
}

object SapisidAuth {
    private const val MUSIC_ORIGIN = "https://music.youtube.com"

    fun authorizationHeader(
        cookieHeader: String,
        origin: String = MUSIC_ORIGIN,
        nowEpochSeconds: Long = System.currentTimeMillis() / 1000L,
    ): String? {
        val cookies = parseCookieHeader(cookieHeader)
        val sapisid = cookies["SAPISID"] ?: cookies["__Secure-3PAPISID"] ?: return null
        val parts = mutableListOf<String>()
        parts += "SAPISIDHASH ${hash(nowEpochSeconds, sapisid, origin)}"
        cookies["__Secure-1PAPISID"]?.let {
            parts += "SAPISID1PHASH ${hash(nowEpochSeconds, it, origin)}"
        }
        cookies["__Secure-3PAPISID"]?.let {
            parts += "SAPISID3PHASH ${hash(nowEpochSeconds, it, origin)}"
        }
        return parts.joinToString(" ")
    }

    private fun hash(timestamp: Long, sapisid: String, origin: String): String {
        val input = "$timestamp $sapisid $origin"
        val digest = MessageDigest.getInstance("SHA-1").digest(input.toByteArray(Charsets.UTF_8))
        val hex = buildString(digest.size * 2) {
            for (b in digest) {
                append(String.format("%02x", b))
            }
        }
        return "${timestamp}_$hex"
    }
}

sealed interface RotateResult {
    data class Rotated(val session: YouTubeSession, val updatedCookieNames: Set<String>) : RotateResult
    data object TooSoon : RotateResult
    data object Unchanged : RotateResult
    data class Failed(val statusCode: Int) : RotateResult
}

/**
 * Keeps a standalone cookie session alive the same way YouTube's hidden accounts
 * frame does: POST `[000,"-0000000000000000000"]` to `accounts.youtube.com/RotateCookies`.
 * Never share one rotating session across two devices; each device should own its own session.
 */
class CookieRotator(
    private val httpClient: OkHttpClient,
    private val endpoint: String = "https://accounts.youtube.com/RotateCookies",
) {
    suspend fun rotate(session: YouTubeSession): RotateResult = withContext(Dispatchers.IO) {
        val body = """[000,"-0000000000000000000"]"""
            .toRequestBody("application/json; charset=utf-8".toMediaType())

        val request = Request.Builder()
            .url(endpoint)
            .post(body)
            .header("Cookie", session.cookieHeader)
            .header("Origin", "https://accounts.youtube.com")
            .header("Referer", "https://accounts.youtube.com/")
            .header("User-Agent", WEB_USER_AGENT)
            .build()

        httpClient.newCall(request).execute().use { response ->
            if (response.code == 429) return@withContext RotateResult.TooSoon
            if (!response.isSuccessful) return@withContext RotateResult.Failed(response.code)

            val setCookies = response.headers("Set-Cookie")
            if (setCookies.isEmpty()) return@withContext RotateResult.Unchanged

            val updatedNames = setCookies.mapNotNull { raw ->
                raw.substringBefore(';').substringBefore('=').trim().takeIf { it.isNotEmpty() }
            }.toSet()
            val merged = mergeSetCookies(session.cookieHeader, setCookies)
            RotateResult.Rotated(
                session = session.copy(
                    cookieHeader = merged,
                    updatedAtMs = System.currentTimeMillis(),
                ),
                updatedCookieNames = updatedNames,
            )
        }
    }
}
