package dev.tony.ymusic.playback

import android.net.Uri
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import dev.tony.ymusic.domain.Artist
import dev.tony.ymusic.domain.QueueState
import dev.tony.ymusic.domain.RepeatMode
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Thumbnail
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId

data class PlaybackState(
    val queue: QueueState = QueueState(),
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    /** How far into the song is loaded. */
    val bufferedMs: Long = 0L,
    val activeLease: StreamLease? = null,
    val errorMessage: String? = null,
    /** Width over height of the picture on screen, or null while there is none. */
    val videoAspect: Float? = null,
) {
    val currentTrack: Track?
        get() = queue.current

    val repeatMode: RepeatMode
        get() = queue.repeat

    val shuffleEnabled: Boolean
        get() = queue.shuffle
}

object TrackMediaMapper {
    const val SCHEME = "ymusic"
    const val HOST_TRACK = "track"

    private const val EXTRA_TRACK_ID = "ymusic.track_id"
    private const val EXTRA_ALBUM_ID = "ymusic.album_id"
    private const val EXTRA_DURATION_MS = "ymusic.duration_ms"
    private const val EXTRA_ARTWORK_URL = "ymusic.artwork_url"

    fun virtualUriForVideo(videoId: String): Uri =
        Uri.Builder().scheme(SCHEME).authority(HOST_TRACK).appendPath(videoId).build()

    fun videoIdFromUri(uri: Uri?): String? {
        if (uri == null || uri.scheme != SCHEME || uri.host != HOST_TRACK) return null
        return uri.lastPathSegment?.takeIf { it.isNotBlank() }
    }

    @OptIn(UnstableApi::class)
    fun toMediaItem(track: Track): MediaItem {
        val videoId = track.id.videoId
        val uri = if (videoId != null) virtualUriForVideo(videoId) else Uri.parse(track.id.value)
        val artworkUrl = track.thumbnails.maxByOrNull { it.width }?.url
        val extras = Bundle().apply {
            putString(EXTRA_TRACK_ID, track.id.value)
            track.albumId?.let { putString(EXTRA_ALBUM_ID, it) }
            track.durationMs?.let { putLong(EXTRA_DURATION_MS, it) }
            artworkUrl?.let { putString(EXTRA_ARTWORK_URL, it) }
        }
        val metadata = MediaMetadata.Builder()
            .setTitle(track.title)
            .setArtist(track.artistLine)
            .setAlbumTitle(track.album)
            .setArtworkUri(artworkUrl?.let(Uri::parse))
            .setExtras(extras)
            .build()

        return MediaItem.Builder()
            .setMediaId(track.id.value)
            .setUri(uri)
            .setCustomCacheKey(track.id.value)
            .setMediaMetadata(metadata)
            .build()
    }

    fun fromMediaItem(item: MediaItem): Track? {
        val idRaw = item.mediaMetadata.extras?.getString(EXTRA_TRACK_ID) ?: item.mediaId
        val id = runCatching { TrackId(idRaw) }.getOrNull() ?: return null
        val extras = item.mediaMetadata.extras
        val artUrl = extras?.getString(EXTRA_ARTWORK_URL) ?: item.mediaMetadata.artworkUri?.toString()
        val artists = item.mediaMetadata.artist?.toString()
            ?.split(", ")
            ?.filter { it.isNotBlank() }
            ?.map { Artist(it) }
            .orEmpty()
        return Track(
            id = id,
            title = item.mediaMetadata.title?.toString().orEmpty(),
            artists = artists,
            album = item.mediaMetadata.albumTitle?.toString(),
            albumId = extras?.getString(EXTRA_ALBUM_ID),
            durationMs = extras?.takeIf { it.containsKey(EXTRA_DURATION_MS) }?.getLong(EXTRA_DURATION_MS),
            thumbnails = if (artUrl != null) listOf(Thumbnail(artUrl, 544, 544)) else emptyList(),
        )
    }
}
