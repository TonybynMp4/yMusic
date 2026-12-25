package dev.tony.ymusic.playback

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.drm.DrmSessionManagerProvider
import androidx.media3.exoplayer.source.CompositeMediaSource
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.Allocator
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.youtube.VideoLease
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Lets an app play the music video of a song instead of the song alone. */
interface VideoHost {
    /** The tallest picture to load, or null to play sound only. Read when a queue is loaded. */
    fun maxVideoHeight(): Int?

    /** The id of the video that goes with [track], its own if it is one, or null without one. */
    suspend fun videoIdFor(track: Track): String?
}

/** What became of the picture of the song [trackId]. A null [lease] means it has none. */
data class VideoOutcome(val trackId: String, val lease: VideoLease?)

private const val HOST_VIDEO = "video"
private const val SOUND_CHECK_BYTES = 64 * 1024

internal fun videoStreamUri(videoId: String): Uri =
    Uri.Builder().scheme(TrackMediaMapper.SCHEME).authority(HOST_VIDEO).appendPath(videoId).build()

internal fun videoStreamId(uri: Uri): String? =
    uri.lastPathSegment?.takeIf { uri.scheme == TrackMediaMapper.SCHEME && uri.host == HOST_VIDEO }

/** Makes [SongOrVideoSource]s while video is on, and plain audio sources while it is off. */
@OptIn(UnstableApi::class)
internal class VideoMediaSourceFactory(
    private val audio: MediaSource.Factory,
    private val graph: YMusicDataSourceGraph,
    private val host: VideoHost,
    private val onOutcome: (VideoOutcome) -> Unit,
) : MediaSource.Factory {
    private val video = ProgressiveMediaSource.Factory(graph.videoSourceFactory)

    /**
     * ExoPlayer decides whether to fetch more sound or more picture only when one of them has
     * loaded this much. The default is a minute of sound, and the picture would wait for it.
     */
    private val sound = ProgressiveMediaSource.Factory(graph.videoSoundFactory)
        .setContinueLoadingCheckIntervalBytes(SOUND_CHECK_BYTES)

    override fun createMediaSource(mediaItem: MediaItem): MediaSource {
        val height = host.maxVideoHeight()
        val track = TrackMediaMapper.fromMediaItem(mediaItem)
        if (height == null || track?.id?.videoId == null) return audio.createMediaSource(mediaItem)
        return SongOrVideoSource(mediaItem) {
            val lease = try {
                host.videoIdFor(track)?.let { graph.videoLease(it, height) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The song still plays without its picture.
                null
            }
            onOutcome(VideoOutcome(track.id.value, lease))
            if (lease == null) audio.createMediaSource(mediaItem) else merged(mediaItem, lease.videoId)
        }
    }

    /** The video has its own sound: the song's can be cut differently and would drift from the picture. */
    private fun merged(item: MediaItem, videoId: String): MediaSource {
        val soundItem = item.buildUpon()
            .setUri(TrackMediaMapper.virtualUriForVideo(videoId))
            .setCustomCacheKey("yt:$videoId")
            .build()
        val picture = MediaItem.Builder().setMediaId(item.mediaId).setUri(videoStreamUri(videoId)).build()
        return MergingMediaSource(
            /* adjustPeriodTimeOffsets = */ true,
            /* clipDurations = */ true,
            sound.createMediaSource(soundItem),
            video.createMediaSource(picture),
        )
    }

    override fun getSupportedTypes(): IntArray = audio.supportedTypes

    override fun setDrmSessionManagerProvider(provider: DrmSessionManagerProvider) = apply {
        audio.setDrmSessionManagerProvider(provider)
    }

    override fun setLoadErrorHandlingPolicy(policy: LoadErrorHandlingPolicy) = apply {
        audio.setLoadErrorHandlingPolicy(policy)
        sound.setLoadErrorHandlingPolicy(policy)
        video.setLoadErrorHandlingPolicy(policy)
    }
}

/**
 * Finds out whether a song has a video when the player gets to it, not when the queue is made:
 * asking for a hundred songs at once would be slow and most would never play.
 */
@OptIn(UnstableApi::class)
private class SongOrVideoSource(
    private val item: MediaItem,
    private val choose: suspend () -> MediaSource,
) : CompositeMediaSource<Unit>() {
    private var scope: CoroutineScope? = null
    private var chosen: MediaSource? = null

    override fun getMediaItem(): MediaItem = item

    override fun prepareSourceInternal(mediaTransferListener: TransferListener?) {
        super.prepareSourceInternal(mediaTransferListener)
        val dispatcher = Util.createHandlerForCurrentLooper().asCoroutineDispatcher()
        scope = CoroutineScope(SupervisorJob() + dispatcher).also {
            it.launch {
                val source = withContext(Dispatchers.IO) { choose() }
                chosen = source
                prepareChildSource(Unit, source)
            }
        }
    }

    override fun onChildSourceInfoRefreshed(childSourceId: Unit, mediaSource: MediaSource, newTimeline: Timeline) =
        refreshSourceInfo(newTimeline)

    // Media3 creates periods only once the timeline is known, which needs the child.
    override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
        checkNotNull(chosen).createPeriod(id, allocator, startPositionUs)

    override fun releasePeriod(mediaPeriod: MediaPeriod) {
        chosen?.releasePeriod(mediaPeriod)
    }

    override fun releaseSourceInternal() {
        scope?.cancel()
        scope = null
        super.releaseSourceInternal()
        chosen = null
    }
}

/**
 * Asks for a long stream in parts, as YouTube's own players do. YouTube slows an open-ended
 * request down to about the speed of playback, and sometimes refuses one for a large video.
 */
@OptIn(UnstableApi::class)
internal class ChunkedDataSource(
    private val upstream: DataSource,
    private val chunkBytes: Long = 2L * 1024L * 1024L,
) : DataSource by upstream {
    private var spec: DataSpec? = null
    private var position = 0L
    private var remaining = 0L
    private var chunkRemaining = 0L

    override fun open(dataSpec: DataSpec): Long {
        spec = dataSpec
        position = dataSpec.position
        remaining = dataSpec.length
        if (remaining == C.LENGTH_UNSET.toLong()) {
            upstream.open(dataSpec.buildUpon().setLength(chunkBytes).build())
            val total = totalLength()
            if (total == null) {
                spec = null
                upstream.close()
                return upstream.open(dataSpec)
            }
            remaining = (total - position).coerceAtLeast(0L)
            chunkRemaining = minOf(remaining, chunkBytes)
        } else if (remaining > 0L) {
            openChunk(dataSpec)
        }
        return remaining
    }

    /** From `Content-Range: bytes 0-99/1234`. */
    private fun totalLength(): Long? = upstream.responseHeaders.entries
        .firstOrNull { it.key.equals("Content-Range", ignoreCase = true) }
        ?.value?.firstOrNull()?.substringAfter('/', "")?.toLongOrNull()

    private fun openChunk(base: DataSpec) {
        val size = minOf(remaining, chunkBytes)
        upstream.open(base.buildUpon().setPosition(position).setLength(size).build())
        chunkRemaining = size
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val base = spec ?: return upstream.read(buffer, offset, length)
        if (length == 0) return 0
        if (remaining == 0L) return C.RESULT_END_OF_INPUT
        if (chunkRemaining == 0L) {
            upstream.close()
            openChunk(base)
        }
        val read = upstream.read(buffer, offset, minOf(length.toLong(), chunkRemaining).toInt())
        if (read == C.RESULT_END_OF_INPUT) return read
        position += read
        remaining -= read
        chunkRemaining -= read
        return read
    }

    // Kotlin does not delegate Java default methods.
    override fun getResponseHeaders(): Map<String, List<String>> = upstream.responseHeaders
}
