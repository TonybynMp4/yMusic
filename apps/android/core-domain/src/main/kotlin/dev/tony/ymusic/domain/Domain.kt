package dev.tony.ymusic.domain

import kotlinx.serialization.Serializable

/**
 * Source-namespaced track identity (`yt:<videoId>` or `local:<id>`).
 * Keeps YouTube and local identifiers separate in mixed queues and saved state.
 */
@JvmInline
@Serializable
value class TrackId(val value: String) {
    init {
        require(value.startsWith("yt:") || value.startsWith("local:")) {
            "TrackId must start with 'yt:' or 'local:', got: $value"
        }
        require(value.substringAfter(':').isNotEmpty()) {
            "TrackId payload must not be empty: $value"
        }
    }

    val source: TrackSource
        get() = if (value.startsWith("yt:")) TrackSource.YOUTUBE else TrackSource.LOCAL

    val videoId: String?
        get() = if (value.startsWith("yt:")) value.removePrefix("yt:") else null

    companion object {
        fun forYouTube(videoId: String): TrackId = TrackId("yt:$videoId")
        fun forLocal(localId: String): TrackId = TrackId("local:$localId")
    }
}

@Serializable
enum class TrackSource {
    YOUTUBE,
    LOCAL,
}

@Serializable
data class Thumbnail(
    val url: String,
    val width: Int,
    val height: Int,
)

@Serializable
data class Artist(
    val name: String,
    val channelId: String? = null,
)

@Serializable
enum class Availability {
    AVAILABLE,
    PREMIUM,
    UNAVAILABLE,
}

@Serializable
data class Track(
    val id: TrackId,
    val title: String,
    val artists: List<Artist>,
    val album: String? = null,
    val albumId: String? = null,
    val durationMs: Long? = null,
    val thumbnails: List<Thumbnail> = emptyList(),
    val isExplicit: Boolean = false,
    val year: Int? = null,
    val availability: Availability = Availability.AVAILABLE,
) {
    val isPlayable: Boolean
        get() = availability == Availability.AVAILABLE

    val artistLine: String
        get() = artists.joinToString(", ") { it.name }
}

@Serializable
enum class BrowseCardKind {
    ALBUM,
    PLAYLIST,
    ARTIST,
}

@Serializable
data class BrowseCard(
    val kind: BrowseCardKind,
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val thumbnails: List<Thumbnail> = emptyList(),
)

@Serializable
data class ShelfMore(
    val browseId: String,
    val params: String? = null,
)

@Serializable
data class CardShelf(
    val title: String,
    val cards: List<BrowseCard>,
    val tracks: List<Track> = emptyList(),
    val more: ShelfMore? = null,
)

@Serializable
data class HomePage(
    val shelves: List<CardShelf>,
    val continuation: String? = null,
)

@Serializable
data class AlbumPage(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val artists: List<Artist> = emptyList(),
    val thumbnails: List<Thumbnail> = emptyList(),
    val tracks: List<Track> = emptyList(),
    val audioPlaylistId: String? = null,
    val saved: Boolean? = null,
    val shelves: List<CardShelf> = emptyList(),
)

@Serializable
enum class PlaylistPrivacy {
    PUBLIC,
    UNLISTED,
    PRIVATE,
}

@Serializable
data class PlaylistPage(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val thumbnails: List<Thumbnail> = emptyList(),
    val tracks: List<Track> = emptyList(),
    val itemIds: List<String?> = emptyList(),
    val saved: Boolean? = null,
    val owner: Artist? = null,
    val description: String? = null,
    val privacy: PlaylistPrivacy? = null,
    val trackCount: Int? = null,
    val length: String? = null,
    val editable: Boolean = false,
    val continuation: String? = null,
)

/** The songs after a playlist's first page. A null [continuation] means these are the last. */
@Serializable
data class PlaylistChunk(
    val tracks: List<Track>,
    val continuation: String? = null,
)

@Serializable
data class ArtistMix(
    val playlistId: String,
    val videoId: String? = null,
)

@Serializable
data class ArtistPage(
    val id: String,
    val name: String,
    val description: String? = null,
    val thumbnails: List<Thumbnail> = emptyList(),
    val avatar: List<Thumbnail> = emptyList(),
    val topSongs: List<Track> = emptyList(),
    val topSongsPlaylistId: String? = null,
    val mix: ArtistMix? = null,
    val subscribed: Boolean? = null,
    val shelves: List<CardShelf> = emptyList(),
    val library: List<BrowseCard> = emptyList(),
)

@Serializable
enum class SearchFilter(val param: String) {
    SONGS("EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D"),
    VIDEOS("EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D"),
    ALBUMS("EgWKAQIYAWoKEAkQChAFEAMQBA%3D%3D"),
    FEATURED_PLAYLISTS("EgeKAQQoADgBagwQDhAKEAMQBRAJEAQ%3D"),
    COMMUNITY_PLAYLISTS("EgeKAQQoAEABagoQAxAEEAoQCRAF"),
    ARTISTS("EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D"),
}

@Serializable
sealed interface SearchShelf {
    val filter: SearchFilter

    @Serializable
    data class Tracks(
        override val filter: SearchFilter,
        val tracks: List<Track>,
    ) : SearchShelf

    @Serializable
    data class Cards(
        override val filter: SearchFilter,
        val cards: List<BrowseCard>,
    ) : SearchShelf
}

@Serializable
sealed interface SearchTopItem {
    @Serializable
    data class TrackItem(val track: Track) : SearchTopItem

    @Serializable
    data class CardItem(val card: BrowseCard) : SearchTopItem
}

@Serializable
data class SearchTopResult(
    val item: SearchTopItem,
    val tracks: List<Track> = emptyList(),
)

@Serializable
data class SearchResults(
    val top: SearchTopResult? = null,
    val shelves: List<SearchShelf> = emptyList(),
    val filters: List<SearchFilter> = emptyList(),
    val continuation: String? = null,
)

@Serializable
enum class AudioCodec {
    OPUS,
    AAC,
    MP3,
    FLAC,
    ALAC,
    VORBIS,
    PCM,
    UNKNOWN,
}

@Serializable
enum class AudioQuality {
    HIGH,
    NORMAL,
    LOW,
}

@Serializable
enum class Rating {
    LIKE,
    DISLIKE,
    INDIFFERENT,
}

/** Re-resolve 5 minutes before expiry rather than opening a URL that dies mid-track. */
const val STREAM_LEASE_SAFETY_MARGIN_MS: Long = 5L * 60L * 1000L

@Serializable
data class StreamLease(
    val trackId: TrackId,
    val url: String,
    val itag: Int? = null,
    val codec: AudioCodec = AudioCodec.UNKNOWN,
    val bitrate: Int? = null,
    val isPremiumFormat: Boolean = false,
    val loudnessDb: Double? = null,
    val headers: Map<String, String> = emptyMap(),
    val expiresAtMs: Long? = null,
    val playerClient: String? = null,
    val degraded: String? = null,
) {
    fun isUsable(nowMs: Long = System.currentTimeMillis()): Boolean {
        val expiry = expiresAtMs ?: return true
        return expiry - STREAM_LEASE_SAFETY_MARGIN_MS > nowMs
    }
}

@Serializable
data class ServerQueue(
    val tracks: List<Track>,
    val currentIndex: Int,
    val playlistId: String? = null,
    val playingFrom: String? = null,
    val originDevice: String? = null,
)
