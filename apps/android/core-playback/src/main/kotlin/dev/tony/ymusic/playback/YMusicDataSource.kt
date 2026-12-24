package dev.tony.ymusic.playback

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.youtube.StreamResolver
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

    val dataSourceFactory: DataSource.Factory = CacheDataSource.Factory()
        .setCache(simpleCache)
        .setUpstreamDataSourceFactory(resolvingUpstreamFactory)
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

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
    }

    fun release() {
        runCatching { simpleCache.release() }
    }
}
