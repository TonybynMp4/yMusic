package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import dev.tony.ymusic.design.YMusicFormat
import dev.tony.ymusic.domain.AudioCodec
import dev.tony.ymusic.domain.SearchFilter
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Thumbnail
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.youtube.VideoCodec
import dev.tony.ymusic.youtube.VideoLease

private val GOOGLE_IMAGE_SIZE = Regex("=w\\d+-h\\d+")
private val GOOGLE_AVATAR_SIZE = Regex("=s\\d+")

/**
 * Song rows only list thumbnails of 60 and 120 px. Google's image host resizes on request, so
 * ask it for the size a television needs. Other hosts serve the best size they listed.
 */
fun artworkUrl(thumbnails: List<Thumbnail>, targetPx: Int): String? {
    val url = YMusicFormat.bestThumbnailUrl(thumbnails, targetPx) ?: return null
    if ("googleusercontent.com" !in url && "ggpht.com" !in url) return url
    val best = thumbnails.maxBy { it.width }
    val height = if (best.width > 0) targetPx * best.height / best.width else targetPx
    return url
        .replace(GOOGLE_IMAGE_SIZE, "=w$targetPx-h$height")
        .replace(GOOGLE_AVATAR_SIZE, "=s$targetPx")
}

/** Songs come with square artwork and music videos with a frame of the picture. */
val Track.isVideo: Boolean
    get() = thumbnails.lastOrNull()?.let { it.width > it.height * 1.3 } == true

fun SearchFilter.label(): String = when (this) {
    SearchFilter.SONGS -> "Songs"
    SearchFilter.VIDEOS -> "Videos"
    SearchFilter.ALBUMS -> "Albums"
    SearchFilter.FEATURED_PLAYLISTS -> "Featured playlists"
    SearchFilter.COMMUNITY_PLAYLISTS -> "Community playlists"
    SearchFilter.ARTISTS -> "Artists"
}

/** Such as "Opus 256 kbps, VISIONOS". */
fun leaseSummary(lease: StreamLease): String {
    val codec = when (lease.codec) {
        AudioCodec.OPUS -> "Opus"
        AudioCodec.VORBIS -> "Vorbis"
        AudioCodec.UNKNOWN -> null
        else -> lease.codec.name
    }
    val format = listOfNotNull(codec, lease.bitrate?.let { "${(it + 500) / 1000} kbps" }).joinToString(" ")
    return listOfNotNull(format.ifEmpty { null }, lease.playerClient).joinToString(", ")
}

/** Such as "1080p H.264". */
fun videoSummary(lease: VideoLease): String {
    val codec = when (lease.codec) {
        VideoCodec.H264 -> "H.264"
        VideoCodec.VP9 -> "VP9"
        VideoCodec.AV1 -> "AV1"
    }
    return "${lease.height}p${if (lease.fps > 30) lease.fps else ""} $codec"
}
