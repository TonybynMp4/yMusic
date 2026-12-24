package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.AudioCodec
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.TrackId
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.IOException
import java.net.URI
import kotlin.math.abs

val PREMIUM_ITAGS: List<Int> = listOf(774, 141)
private const val NORMAL_TARGET_BITRATE = 128_000

class NotPlayableException(
    val status: String,
    val reason: String?,
) : Exception(if (reason != null) "$status: $reason" else status) {
    val needsPremium: Boolean
        get() = status == "UNPLAYABLE" && reason?.contains("Music Premium") == true

    val isUnavailable: Boolean
        get() = status == "ERROR"
}

data class RawAudioFormat(
    val itag: Int,
    val mimeType: String,
    val bitrate: Int,
    val url: String?,
    val signatureCipher: String?,
    val isDrc: Boolean,
    val loudnessDb: Double?,
)

/**
 * Optional JS cipher evaluator (e.g., backed by an Android WebView or JS engine)
 * for deciphering `signatureCipher` and `n` parameters on `WEB_REMIX` / `TV_SIMPLY`.
 */
interface CipherDecipherer {
    val signatureTimestamp: Int?
    suspend fun decipher(format: RawAudioFormat): String?
}

/**
 * Optional PO-token provider (e.g., hidden Android WebView running BotGuard)
 * used as a last-resort fallback for `TV_SIMPLY`.
 */
interface PoTokenProvider {
    suspend fun mintToken(videoId: String): Pair<String, String>? // (visitorData, poToken)
}

class StreamResolver(
    private val client: InnerTubeClient,
    private val cipherDecipherer: CipherDecipherer? = null,
    private val poTokenProvider: PoTokenProvider? = null,
) {
    private val visitorLock = Mutex()
    private var anonymousVisitor: String? = null

    /** Drops the cached anonymous visitor id so the next request fetches a fresh one. */
    suspend fun forgetVisitor() = visitorLock.withLock { anonymousVisitor = null }

    /**
     * Fetches and caches an anonymous visitor id for cookieless player clients.
     * Passing [stale] replaces the cached id only if it still matches [stale].
     */
    private suspend fun anonymousVisitorData(stale: String? = null): String? = visitorLock.withLock {
        anonymousVisitor?.takeIf { it != stale }?.let { return@withLock it }
        val fetched = try {
            client.post(endpoint = "visitor_id", profile = InnerTubeProfile.WEB_REMIX)["responseContext"]
                ?.jsonObject
                ?.get("visitorData")
                ?.jsonPrimitive
                ?.contentOrNull
        } catch (_: IOException) {
            // Most songs still play without an id, so a visitor_id outage should not block playback.
            null
        }
        anonymousVisitor = fetched
        fetched
    }

    suspend fun resolve(
        videoId: String,
        quality: AudioQuality = AudioQuality.HIGH,
        session: YouTubeSession? = null,
        startAfterClient: String? = null,
    ): StreamLease {
        val candidates = buildCandidateChain(session)
        val startIndex = if (startAfterClient != null) {
            val idx = candidates.indexOfFirst { it.clientName == startAfterClient }
            if (idx >= 0) idx + 1 else 0
        } else {
            0
        }
        val activeCandidates = candidates.drop(startIndex)
        if (activeCandidates.isEmpty()) {
            throw NotPlayableException("FAILED", "No player clients remaining after $startAfterClient")
        }

        var lastError: Exception? = null
        for (profile in activeCandidates) {
            try {
                val lease = resolveRenewingVisitor(videoId, quality, profile, session)
                val degraded = computeDegradedReason(lease, quality, session)
                return lease.copy(degraded = degraded)
            } catch (e: NotPlayableException) {
                if (e.isUnavailable) throw e
                if (e.needsPremium && profile == InnerTubeProfile.WEB_REMIX && session != null) {
                    throw e
                }
                lastError = e
            } catch (e: Exception) {
                lastError = e
            }
        }
        throw lastError ?: NotPlayableException("FAILED", "All player clients failed for $videoId")
    }

    private fun buildCandidateChain(session: YouTubeSession?): List<InnerTubeProfile> {
        val chain = mutableListOf<InnerTubeProfile>()
        if (session != null && session.hasAuthCookies() && cipherDecipherer != null) {
            chain += InnerTubeProfile.WEB_REMIX
        }
        chain += InnerTubeProfile.VISIONOS
        chain += InnerTubeProfile.ANDROID_VR
        if (poTokenProvider != null && cipherDecipherer != null) {
            chain += InnerTubeProfile.TV_SIMPLY
        }
        return chain
    }

    /**
     * Cookieless players can answer `LOGIN_REQUIRED` ("Sign in to confirm you're not a bot")
     * when the request has no visitor id or one YouTube stopped trusting. Fetch an anonymous
     * visitor id (never the account's) and renew once on `LOGIN_REQUIRED`.
     */
    private suspend fun resolveRenewingVisitor(
        videoId: String,
        quality: AudioQuality,
        profile: InnerTubeProfile,
        session: YouTubeSession?,
    ): StreamLease {
        if (profile.supportsCookies || profile == InnerTubeProfile.TV_SIMPLY) {
            return resolveWithProfile(videoId, quality, profile, session)
        }
        val visitor = anonymousVisitorData(stale = null)
        return try {
            resolveWithProfile(videoId, quality, profile, session, visitor)
        } catch (e: NotPlayableException) {
            if (e.status != "LOGIN_REQUIRED") throw e
            val renewed = anonymousVisitorData(stale = visitor)
            if (renewed == null || renewed == visitor) throw e
            resolveWithProfile(videoId, quality, profile, session, renewed)
        }
    }

    private suspend fun resolveWithProfile(
        videoId: String,
        quality: AudioQuality,
        profile: InnerTubeProfile,
        session: YouTubeSession?,
        visitor: String? = null,
    ): StreamLease {
        val body = mutableMapOf<String, kotlinx.serialization.json.JsonElement>(
            "videoId" to JsonPrimitive(videoId),
            "contentCheckOk" to JsonPrimitive(true),
            "racyCheckOk" to JsonPrimitive(true),
        )
        var visitorOverride: String? = visitor

        if (profile == InnerTubeProfile.WEB_REMIX || profile == InnerTubeProfile.TV_SIMPLY) {
            val sts = cipherDecipherer?.signatureTimestamp
            if (sts != null) {
                body["playbackContext"] = buildJsonObject {
                    put(
                        "contentPlaybackContext",
                        buildJsonObject { put("signatureTimestamp", sts) },
                    )
                }
            }
        }

        if (profile == InnerTubeProfile.TV_SIMPLY) {
            val minted = poTokenProvider?.mintToken(videoId)
                ?: throw NotPlayableException("NO_PO_TOKEN", "BotGuard PO token unavailable")
            visitorOverride = minted.first
            body["serviceIntegrityDimensions"] = buildJsonObject {
                put("poToken", minted.second)
            }
        }

        val response = client.post(
            endpoint = "player",
            profile = profile,
            body = body,
            session = if (profile.supportsCookies) session else null,
            visitorDataOverride = visitorOverride,
        )

        val playability = response["playabilityStatus"]?.jsonObject
        val status = playability?.get("status")?.jsonPrimitive?.contentOrNull ?: "UNKNOWN"
        if (status != "OK") {
            val reason = playability?.get("reason")?.jsonPrimitive?.contentOrNull
            throw NotPlayableException(status, reason)
        }

        val loudnessDb = response["playerConfig"]
            ?.jsonObject
            ?.get("audioConfig")
            ?.jsonObject
            ?.get("loudnessDb")
            ?.jsonPrimitive
            ?.doubleOrNull

        val adaptiveFormats = response["streamingData"]
            ?.jsonObject
            ?.get("adaptiveFormats")
            ?.let { it as? JsonArray }
            .orEmpty()
            .mapNotNull { parseAudioFormat(it.jsonObject, loudnessDb) }

        val chosen = bestAudioFormat(adaptiveFormats, quality)
            ?: throw NotPlayableException("NO_AUDIO_FORMAT", "No playable audio format found")

        val resolvedUrl = resolveFormatUrl(chosen, profile)
            ?: throw NotPlayableException("CIPHER_REQUIRED", "Stream URL requires cipher deciphering")

        return StreamLease(
            trackId = TrackId.forYouTube(videoId),
            url = resolvedUrl,
            itag = chosen.itag,
            codec = codecFromMimeType(chosen.mimeType),
            bitrate = chosen.bitrate.takeIf { it > 0 },
            isPremiumFormat = chosen.itag in PREMIUM_ITAGS,
            loudnessDb = chosen.loudnessDb,
            headers = emptyMap(),
            expiresAtMs = expiryFromUrl(resolvedUrl),
            playerClient = profile.clientName,
            degraded = null,
        )
    }

    private suspend fun resolveFormatUrl(format: RawAudioFormat, profile: InnerTubeProfile): String? {
        if (profile == InnerTubeProfile.VISIONOS || profile == InnerTubeProfile.ANDROID_VR) {
            val plain = format.url?.takeIf { it.isNotBlank() } ?: return null
            return plain
        }
        return cipherDecipherer?.decipher(format) ?: format.url?.takeIf { it.isNotBlank() }
    }

    companion object {
        fun parseAudioFormat(obj: JsonObject, fallbackLoudnessDb: Double?): RawAudioFormat? {
            val mimeType = obj["mimeType"]?.jsonPrimitive?.contentOrNull ?: return null
            if (!mimeType.startsWith("audio/")) return null
            val itag = obj["itag"]?.jsonPrimitive?.intOrNull ?: return null
            val bitrate = obj["bitrate"]?.jsonPrimitive?.intOrNull ?: 0
            val isDrc = obj["isDrc"]?.jsonPrimitive?.booleanOrNull == true
            val loudness = obj["loudnessDb"]?.jsonPrimitive?.doubleOrNull ?: fallbackLoudnessDb
            return RawAudioFormat(
                itag = itag,
                mimeType = mimeType,
                bitrate = bitrate,
                url = obj["url"]?.jsonPrimitive?.contentOrNull,
                signatureCipher = obj["signatureCipher"]?.jsonPrimitive?.contentOrNull
                    ?: obj["cipher"]?.jsonPrimitive?.contentOrNull,
                isDrc = isDrc,
                loudnessDb = loudness,
            )
        }

        fun bestAudioFormat(
            formats: List<RawAudioFormat>,
            quality: AudioQuality = AudioQuality.HIGH,
        ): RawAudioFormat? {
            val eligible = formats.filter { !it.isDrc && it.mimeType.startsWith("audio/") }
            if (eligible.isEmpty()) return null
            if (quality == AudioQuality.HIGH) {
                for (premiumItag in PREMIUM_ITAGS) {
                    val found = eligible.firstOrNull { it.itag == premiumItag }
                    if (found != null) return found
                }
            }
            return when (quality) {
                AudioQuality.HIGH -> eligible.maxByOrNull { it.bitrate }
                AudioQuality.NORMAL -> eligible.minByOrNull { abs(it.bitrate - NORMAL_TARGET_BITRATE) }
                AudioQuality.LOW -> eligible.minByOrNull { it.bitrate }
            }
        }

        fun codecFromMimeType(mimeType: String?): AudioCodec {
            val lower = mimeType?.lowercase().orEmpty()
            return when {
                "opus" in lower -> AudioCodec.OPUS
                "mp4a" in lower || "aac" in lower -> AudioCodec.AAC
                "vorbis" in lower -> AudioCodec.VORBIS
                "mp3" in lower -> AudioCodec.MP3
                "flac" in lower -> AudioCodec.FLAC
                else -> AudioCodec.UNKNOWN
            }
        }

        fun expiryFromUrl(url: String): Long? {
            val query = runCatching { URI(url).rawQuery }.getOrNull() ?: return null
            val expireParam = query.split('&')
                .firstOrNull { it.startsWith("expire=") }
                ?.substringAfter('=')
                ?.toLongOrNull()
                ?: return null
            return if (expireParam > 0L) expireParam * 1000L else null
        }

        fun computeDegradedReason(
            lease: StreamLease,
            quality: AudioQuality,
            session: YouTubeSession?,
        ): String? {
            if (quality != AudioQuality.HIGH || session == null || !session.hasAuthCookies()) return null
            if (session.isPremium == true && !lease.isPremiumFormat) {
                return "Playing standard quality through ${lease.playerClient ?: "fallback"} instead of a Premium format"
            }
            return null
        }
    }
}
