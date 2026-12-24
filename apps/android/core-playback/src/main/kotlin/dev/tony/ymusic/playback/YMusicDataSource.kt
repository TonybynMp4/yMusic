package dev.tony.ymusic.playback

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.youtube.StreamResolver
import dev.tony.ymusic.youtube.VideoLease
import dev.tony.ymusic.youtube.WEB_USER_AGENT
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

class StreamLeaseCache {
    private data class Key(val videoId: String, val quality: AudioQuality)

    private val entries = ConcurrentHashMap<Key, StreamLease>()

    fun get(videoId: String, quality: AudioQuality, nowMs: Long = System.currentTimeMillis()): StreamLease? {
        val lease = entries[Key(videoId, quality)] ?: return null
        if (!lease.isUsable(nowMs)) {
            entries.remove(Key(videoId, quality))
            return null
        }
        return lease
    }

    fun put(videoId: String, quality: AudioQuality, lease: StreamLease) {
        entries[Key(videoId, quality)] = lease
    }

    fun invalidate(videoId: String) {
        entries.keys.removeIf { it.videoId == videoId }
    }

    fun clear() {
        entries.clear()
    }
}

private const val MAX_REFUSED_RETRIES = 3

/** Runs [open] again after each refusal, up to [MAX_REFUSED_RETRIES] times, calling [onRefused] in between. */
internal fun <T> retryRefused(isRefused: (IOException) -> Boolean, onRefused: () -> Unit, open: () -> T): T {
    repeat(MAX_REFUSED_RETRIES) {
        try {
            return open()
        } catch (e: IOException) {
            if (!isRefused(e)) throw e
            onRefused()
        }
    }
    return open()
}

/**
 * Occasionally YouTube issues stream URLs that answer every request with HTTP 403.
 * Dropping the cached lease and anonymous visitor id before retrying recovers playback.
 */
@OptIn(UnstableApi::class)
private class RefusedStreamRetry(
    private val upstream: DataSource,
    private val onRefused: (Uri) -> Unit,
) : DataSource by upstream {
    override fun open(dataSpec: DataSpec): Long = retryRefused(
        isRefused = { it is HttpDataSource.InvalidResponseCodeException && it.responseCode == 403 },
        onRefused = {
            upstream.close()
            onRefused(dataSpec.uri)
        },
    ) { upstream.open(dataSpec) }

    // Kotlin does not delegate Java default methods.
    override fun getResponseHeaders(): Map<String, List<String>> = upstream.responseHeaders
}

/**
 * Resolves `ymusic://track/<videoId>` URIs just-in-time on ExoPlayer's loader thread
 * so background playlists keep advancing with the screen off, layered behind a local
 * [SimpleCache] for instant replays and seeking.
 */
@OptIn(UnstableApi::class)
class YMusicDataSourceGraph(
    context: Context,
    httpClient: OkHttpClient,
    private val streamResolver: StreamResolver,
    private val sessionProvider: () -> YouTubeSession?,
    private val qualityProvider: () -> AudioQuality,
    private val leaseCache: StreamLeaseCache = StreamLeaseCache(),
    private val onLeaseResolved: (StreamLease) -> Unit = {},
    maxCacheBytes: Long = 256L * 1024L * 1024L,
) {
    private val cacheDir = File(context.applicationContext.cacheDir, "ymusic_audio_cache")
    val simpleCache: SimpleCache = SimpleCache(
        cacheDir,
        LeastRecentlyUsedCacheEvictor(maxCacheBytes),
        StandaloneDatabaseProvider(context.applicationContext),
    )

    private val upstreamFactory: DataSource.Factory = OkHttpDataSource.Factory(httpClient)
        .setUserAgent(WEB_USER_AGENT)

    private val resolvingUpstreamFactory: DataSource.Factory = ResolvingDataSource.Factory(
        upstreamFactory,
        object : ResolvingDataSource.Resolver {
            override fun resolveDataSpec(dataSpec: DataSpec): DataSpec {
                val videoId = TrackMediaMapper.videoIdFromUri(dataSpec.uri) ?: return dataSpec
                val quality = qualityProvider()
                val lease = leaseCache.get(videoId, quality) ?: resolveFresh(videoId, quality)
                onLeaseResolved(lease)
                val builder = dataSpec.buildUpon().setUri(Uri.parse(lease.url))
                if (lease.headers.isNotEmpty()) {
                    builder.setHttpRequestHeaders(lease.headers)
                }
                return builder.build()
            }
        },
    )

    // Bounded range chunks avoid YouTube's ~32 KB/s throttling on open-ended audio requests.
    val dataSourceFactory: DataSource.Factory = cached(::ChunkedDataSource)

    /** The sound of a video. */
    internal val videoSoundFactory: DataSource.Factory = dataSourceFactory

    private fun cached(wrap: (DataSource) -> DataSource) = CacheDataSource.Factory()
        .setCache(simpleCache)
        // Each audio quality is a distinct file, so cached bytes must not mix across qualities.
        .setCacheKeyFactory { spec -> "${spec.key ?: spec.uri}#${qualityProvider().name}" }
        .setUpstreamDataSourceFactory {
            wrap(
                RefusedStreamRetry(resolvingUpstreamFactory.createDataSource()) { uri ->
                    TrackMediaMapper.videoIdFromUri(uri)?.let(leaseCache::invalidate)
                    runBlocking { streamResolver.forgetVisitor() }
                },
            )
        }
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    private data class VideoKey(val videoId: String, val maxHeight: Int)

    private val videoLeases = ConcurrentHashMap<VideoKey, VideoLease>()
    private val videoHeights = ConcurrentHashMap<String, Int>()

    /** Remembers the height, so that the stream can be opened again after its URL expires. */
    suspend fun videoLease(videoId: String, maxHeight: Int): VideoLease {
        videoHeights[videoId] = maxHeight
        val key = VideoKey(videoId, maxHeight)
        videoLeases[key]?.takeIf { it.isUsable() }?.let { return it }
        return streamResolver.resolveVideo(videoId, maxHeight).also { videoLeases[key] = it }
    }

    private fun videoLeaseBlocking(videoId: String): VideoLease = try {
        runBlocking { videoLease(videoId, checkNotNull(videoHeights[videoId])) }
    } catch (e: Exception) {
        throw IOException("Failed to resolve video for $videoId: ${e.message}", e)
    }

    /** Pictures skip the disk cache: one video would push out dozens of songs. */
    internal val videoSourceFactory: DataSource.Factory = DataSource.Factory {
        val resolving = ResolvingDataSource(upstreamFactory.createDataSource()) { dataSpec ->
            val videoId = videoStreamId(dataSpec.uri) ?: return@ResolvingDataSource dataSpec
            dataSpec.withUri(Uri.parse(videoLeaseBlocking(videoId).url))
        }
        val retrying = RefusedStreamRetry(resolving) { uri ->
            videoStreamId(uri)?.let { id -> videoLeases.keys.removeIf { it.videoId == id } }
            runBlocking { streamResolver.forgetVisitor() }
        }
        ChunkedDataSource(retrying)
    }

    private fun resolveFresh(videoId: String, quality: AudioQuality): StreamLease {
        return try {
            runBlocking {
                val lease = streamResolver.resolve(
                    videoId = videoId,
                    quality = quality,
                    session = sessionProvider(),
                )
                leaseCache.put(videoId, quality, lease)
                lease
            }
        } catch (e: Exception) {
            throw IOException("Failed to resolve stream for $videoId: ${e.message}", e)
        }
    }

    fun invalidateLease(videoId: String) {
        leaseCache.invalidate(videoId)
        videoLeases.keys.removeIf { it.videoId == videoId }
    }

    fun release() {
        runCatching { simpleCache.release() }
    }
}
