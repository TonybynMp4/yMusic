package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.Artist
import dev.tony.ymusic.domain.BrowseCard
import dev.tony.ymusic.domain.BrowseCardKind
import dev.tony.ymusic.domain.CardShelf
import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.SearchFilter
import dev.tony.ymusic.domain.ShelfMore
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import dev.tony.ymusic.youtube.InnerTubeParsers.findAllArrays
import dev.tony.ymusic.youtube.InnerTubeParsers.findAllObjects
import dev.tony.ymusic.youtube.InnerTubeParsers.findFirstString
import dev.tony.ymusic.youtube.InnerTubeParsers.runsText
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/** A button that opens another page: a mood, a genre, or a filter at the top of Home. */
data class BrowseLink(
    val title: String,
    val browseId: String,
    val params: String? = null,
    /** The ARGB stripe YouTube Music paints on the button. */
    val color: Int? = null,
    val selected: Boolean = false,
)

/** Signed out, a token only works together with the visitor id of the answer it came from. */
data class Continuation(val token: String, val visitorData: String?)

/** Any page made of shelves: Home, Explore, charts, a mood, related songs, history. */
data class BrowsePage(
    val title: String? = null,
    val shelves: List<CardShelf> = emptyList(),
    val chips: List<BrowseLink> = emptyList(),
    val moods: List<BrowseLink> = emptyList(),
    val continuation: Continuation? = null,
) {
    operator fun plus(next: BrowsePage) = copy(
        shelves = shelves + next.shelves,
        moods = moods + next.moods,
        continuation = next.continuation?.takeIf { next.shelves.isNotEmpty() && it.token != continuation?.token },
    )
}

data class LyricLine(val text: String, val startMs: Long? = null, val endMs: Long? = null)

data class Lyrics(val lines: List<LyricLine>, val source: String? = null) {
    val isTimed: Boolean
        get() = lines.any { it.startMs != null }
}

/** A variation of the radio in the queue, such as "Popular" or "Deep cuts". */
data class RadioChip(val title: String, val playlistId: String, val params: String?, val selected: Boolean)

/** What YouTube Music shows around a song that is playing. */
data class WatchPage(
    val lyricsId: String? = null,
    val relatedId: String? = null,
    val rating: Rating? = null,
    /** False for a song over still artwork. */
    val isVideo: Boolean = false,
    /** The music video of a song, or the song of a music video. */
    val counterpartId: String? = null,
    val radioChips: List<RadioChip> = emptyList(),
)

data class PlaylistOption(val id: String, val title: String, val containsTrack: Boolean)

/** The YouTube Music calls beyond [YouTubeRepository]'s basics. */
class YouTubeExtras(
    private val client: InnerTubeClient,
    private val sessionProvider: () -> YouTubeSession?,
) {
    private suspend fun post(
        endpoint: String,
        body: Map<String, JsonElement>,
        visitor: String? = null,
    ): JsonObject {
        val session = sessionProvider()
        return client.post(
            endpoint = endpoint,
            profile = InnerTubeProfile.WEB_REMIX,
            body = body,
            session = session,
            visitorDataOverride = visitor.takeIf { session?.hasAuthCookies() != true },
            checkSessionExpiry = endpoint == "browse" || endpoint == "next",
        )
    }

    suspend fun browse(browseId: String, params: String? = null): BrowsePage {
        val body = buildMap<String, JsonElement> {
            put("browseId", JsonPrimitive(browseId))
            if (params != null) put("params", JsonPrimitive(params))
        }
        return ExtrasParsers.parsePage(post("browse", body))
    }

    suspend fun more(continuation: Continuation): BrowsePage {
        val body = mapOf("continuation" to JsonPrimitive(continuation.token))
        val page = ExtrasParsers.parsePage(post("browse", body, continuation.visitorData))
        return page.copy(
            continuation = page.continuation?.let { it.copy(visitorData = it.visitorData ?: continuation.visitorData) },
        )
    }

    suspend fun watch(videoId: String): WatchPage = ExtrasParsers.parseWatch(
        post(
            "next",
            mapOf(
                "videoId" to JsonPrimitive(videoId),
                "playlistId" to JsonPrimitive("RDAMVM$videoId"),
                "isAudioOnly" to JsonPrimitive(true),
            ),
        ),
    )

    /** The songs of a [RadioChip]. */
    suspend fun radio(chip: RadioChip): List<Track> {
        val body = buildMap<String, JsonElement> {
            put("playlistId", JsonPrimitive(chip.playlistId))
            put("isAudioOnly", JsonPrimitive(true))
            if (chip.params != null) put("params", JsonPrimitive(chip.params))
        }
        return InnerTubeParsers.parseUpNextTracks(post("next", body))
    }

    /**
     * The official video of a song, found by searching. YouTube only names it in [watch] for
     * some accounts.
     */
    suspend fun findMusicVideo(track: Track): String? {
        val query = "${track.title} ${track.artistLine}".trim()
        val root = post(
            "search",
            mapOf("query" to JsonPrimitive(query), "params" to JsonPrimitive(SearchFilter.VIDEOS.param)),
        )
        return ExtrasParsers.matchMusicVideo(track, root)
    }

    /** Timed where YouTube has timings, plain text otherwise, null without lyrics. */
    suspend fun lyrics(lyricsId: String): Lyrics? {
        val body = mapOf("browseId" to JsonPrimitive(lyricsId))
        val timed = runCatching { client.post("browse", InnerTubeProfile.ANDROID_MUSIC, body) }
            .onFailure { if (it is CancellationException) throw it }
            .getOrNull()
            ?.let(ExtrasParsers::parseTimedLyrics)
        return timed ?: ExtrasParsers.parsePlainLyrics(post("browse", body))
    }

    /** Saves an album or playlist to the library. An album is saved by its `audioPlaylistId`. */
    suspend fun setSaved(playlistId: String, saved: Boolean) {
        val target = buildJsonObject { put("playlistId", playlistId.removePrefix("VL")) }
        post(if (saved) "like/like" else "like/removelike", mapOf("target" to target))
    }

    suspend fun setSubscribed(channelId: String, subscribed: Boolean) {
        val channels = buildJsonArray { add(JsonPrimitive(channelId)) }
        post(if (subscribed) "subscription/subscribe" else "subscription/unsubscribe", mapOf("channelIds" to channels))
    }

    /** The account's own playlists that [videoId] can be added to. */
    suspend fun playlistOptions(videoId: String): List<PlaylistOption> {
        val videos = buildJsonArray { add(JsonPrimitive(videoId)) }
        return ExtrasParsers.parsePlaylistOptions(post("playlist/get_add_to_playlist", mapOf("videoIds" to videos)))
    }

    suspend fun addToPlaylist(playlistId: String, videoId: String) {
        val add = buildJsonObject {
            put("action", "ACTION_ADD_VIDEO")
            put("addedVideoId", videoId)
        }
        val root = post(
            "browse/edit_playlist",
            mapOf(
                "playlistId" to JsonPrimitive(playlistId.removePrefix("VL")),
                "actions" to buildJsonArray { add(add) },
            ),
        )
        val status = root["status"]?.jsonPrimitive?.contentOrNull
        check(status == "STATUS_SUCCEEDED") { "YouTube did not change the playlist" }
    }
}

object ExtrasParsers {
    private val SHELF_TYPES = listOf(
        "musicCarouselShelfRenderer",
        "musicShelfRenderer",
        "musicPlaylistShelfRenderer",
        "gridRenderer",
        "musicShelfContinuation",
        "gridContinuation",
    )

    fun parsePage(root: JsonObject): BrowsePage {
        val shelves = mutableListOf<CardShelf>()
        val moods = mutableListOf<BrowseLink>()
        fun walk(element: JsonElement) {
            when (element) {
                is JsonArray -> element.forEach(::walk)
                is JsonObject -> for ((key, value) in element) {
                    if (key in SHELF_TYPES && value is JsonObject) {
                        moods += findAllObjects(value, "musicNavigationButtonRenderer").mapNotNull(::parseMood)
                        parseShelf(value)?.let { shelves += it }
                    } else {
                        walk(value)
                    }
                }
                else -> Unit
            }
        }
        walk(root)
        val header = root["header"]
        val token = (findAllObjects(root, "nextContinuationData") + findAllObjects(root, "nextRadioContinuationData"))
            .firstNotNullOfOrNull { it["continuation"]?.jsonPrimitive?.contentOrNull }
            ?: InnerTubeParsers.nextRowsToken(root)
        return BrowsePage(
            title = header?.let { h -> findAllObjects(h, "title").firstNotNullOfOrNull { runsText(it) } },
            shelves = shelves,
            chips = findAllObjects(root, "chipCloudChipRenderer").mapNotNull(::parseChip),
            moods = moods.distinctBy { it.browseId to it.params },
            continuation = token?.let { Continuation(it, InnerTubeClient.extractVisitorData(root)) },
        )
    }

    private fun parseShelf(shelf: JsonObject): CardShelf? {
        val header = (shelf["header"] as? JsonObject)?.values?.firstOrNull() as? JsonObject
        val title = runsText(header?.get("title")) ?: runsText(shelf["title"])
        val cards = mutableListOf<BrowseCard>()
        val tracks = mutableListOf<Track>()
        val items = shelf["contents"] as? JsonArray ?: shelf["items"] as? JsonArray ?: return null
        for (item in items) {
            val obj = item as? JsonObject ?: continue
            (obj["musicTwoRowItemRenderer"] as? JsonObject)?.let { row ->
                val card = InnerTubeParsers.parseTwoRowItem(row)
                if (card != null) cards += card else InnerTubeParsers.parseTwoRowTrack(row)?.let { tracks += it }
            }
            (obj["musicResponsiveListItemRenderer"] as? JsonObject)?.let { row ->
                val opens = ((row["navigationEndpoint"] as? JsonObject)?.get("browseEndpoint") as? JsonObject)
                if (opens != null) parseRowCard(row)?.let { cards += it }
                else InnerTubeParsers.parseResponsiveTrack(row)?.let { tracks += it }
            }
            (obj["musicMultiRowListItemRenderer"] as? JsonObject)?.let { row -> parseEpisode(row)?.let { tracks += it } }
        }
        if (cards.isEmpty() && tracks.isEmpty()) return null
        val more = (header?.get("moreContentButton") ?: shelf["bottomEndpoint"])
            ?.let { findAllObjects(it, "browseEndpoint").firstOrNull() }
        return CardShelf(
            title = title.orEmpty(),
            cards = cards,
            tracks = tracks,
            more = more?.get("browseId")?.jsonPrimitive?.contentOrNull?.let {
                ShelfMore(it, more["params"]?.jsonPrimitive?.contentOrNull)
            },
        )
    }

    private fun parseRowCard(row: JsonObject): BrowseCard? {
        val filter = when (findFirstString(row, "browseId")?.let(InnerTubeParsers::cardKindFromBrowseId)) {
            BrowseCardKind.ALBUM -> SearchFilter.ALBUMS
            BrowseCardKind.ARTIST -> SearchFilter.ARTISTS
            else -> SearchFilter.COMMUNITY_PLAYLISTS
        }
        return InnerTubeParsers.parseResponsiveCard(row, filter)
    }

    /** A podcast episode. */
    private fun parseEpisode(row: JsonObject): Track? {
        val videoId = row["onTap"]?.let { findAllObjects(it, "watchEndpoint").firstOrNull() }
            ?.get("videoId")?.jsonPrimitive?.contentOrNull ?: return null
        val title = runsText(row["title"]) ?: return null
        val show = runsText(row["secondTitle"]) ?: runsText(row["subtitle"])
        return Track(
            id = TrackId.forYouTube(videoId),
            title = title,
            artists = listOfNotNull(show?.let { Artist(it) }),
            thumbnails = InnerTubeParsers.parseThumbnails(row["thumbnail"]),
        )
    }

    private fun parseMood(button: JsonObject): BrowseLink? {
        val endpoint = (button["clickCommand"] as? JsonObject)?.get("browseEndpoint") as? JsonObject ?: return null
        return BrowseLink(
            title = runsText(button["buttonText"]) ?: return null,
            browseId = endpoint["browseId"]?.jsonPrimitive?.contentOrNull ?: return null,
            params = endpoint["params"]?.jsonPrimitive?.contentOrNull,
            color = ((button["solid"] as? JsonObject)?.get("leftStripeColor") as? JsonPrimitive)?.longOrNull?.toInt(),
        )
    }

    private fun parseChip(chip: JsonObject): BrowseLink? {
        val endpoint = (chip["navigationEndpoint"] as? JsonObject)?.get("browseEndpoint") as? JsonObject ?: return null
        return BrowseLink(
            title = runsText(chip["text"]) ?: return null,
            browseId = endpoint["browseId"]?.jsonPrimitive?.contentOrNull ?: return null,
            params = endpoint["params"]?.jsonPrimitive?.contentOrNull,
            selected = chip["isSelected"]?.jsonPrimitive?.booleanOrNull == true,
        )
    }

    fun parseWatch(root: JsonObject): WatchPage {
        val tabs = findAllObjects(root, "tabRenderer")
            .filter { (it["unselectable"] as? JsonPrimitive)?.booleanOrNull != true }
            .mapNotNull { tab -> tab["endpoint"]?.let { findFirstString(it, "browseId") } }
        val panel = findAllObjects(root, "playlistPanelVideoRenderer")
        val current = panel.firstOrNull { it["selected"]?.jsonPrimitive?.booleanOrNull == true } ?: panel.firstOrNull()
        val type = current?.get("navigationEndpoint")?.let { findFirstString(it, "musicVideoType") }
        val currentId = current?.get("videoId")?.jsonPrimitive?.contentOrNull
        val counterpart = findAllObjects(root, "playlistPanelVideoWrapperRenderer")
            .firstOrNull { wrapper ->
                wrapper["primaryRenderer"]?.let { findFirstString(it, "videoId") } == currentId
            }
            ?.get("counterpart")?.let { findFirstString(it, "videoId") }
        return WatchPage(
            lyricsId = tabs.firstOrNull { it.startsWith("MPLY") },
            relatedId = tabs.firstOrNull { it.startsWith("MPTR") },
            rating = root["playerOverlays"]?.let { findFirstString(it, "likeStatus") }
                ?.let { status -> Rating.entries.firstOrNull { it.name == status } },
            isVideo = type != null && type != "MUSIC_VIDEO_TYPE_ATV",
            counterpartId = counterpart,
            radioChips = findAllObjects(root, "chipCloudChipRenderer").mapNotNull(::parseRadioChip)
                .distinctBy { it.playlistId to it.params },
        )
    }

    /** The "Save" chip next to these opens a dialog instead of queueing something. */
    private fun parseRadioChip(chip: JsonObject): RadioChip? {
        val command = (chip["navigationEndpoint"] as? JsonObject)?.get("queueUpdateCommand") ?: return null
        val endpoint = findAllObjects(command, "watchEndpoint").firstOrNull() ?: return null
        return RadioChip(
            title = runsText(chip["text"]) ?: return null,
            playlistId = endpoint["playlistId"]?.jsonPrimitive?.contentOrNull ?: return null,
            params = endpoint["params"]?.jsonPrimitive?.contentOrNull,
            selected = chip["isSelected"]?.jsonPrimitive?.booleanOrNull == true,
        )
    }

    fun parseTimedLyrics(root: JsonObject): Lyrics? {
        val lines = findAllArrays(root, "timedLyricsData").firstOrNull()?.mapNotNull { item ->
            val line = item as? JsonObject ?: return@mapNotNull null
            val range = line["cueRange"] as? JsonObject
            LyricLine(
                text = line["lyricLine"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null,
                startMs = range?.get("startTimeMilliseconds")?.jsonPrimitive?.longOrNull,
                endMs = range?.get("endTimeMilliseconds")?.jsonPrimitive?.longOrNull,
            )
        }.orEmpty()
        return if (lines.isEmpty()) null else Lyrics(lines, findFirstString(root, "sourceMessage"))
    }

    fun parsePlainLyrics(root: JsonObject): Lyrics? {
        val shelf = findAllObjects(root, "musicDescriptionShelfRenderer").firstOrNull() ?: return null
        val text = runsText(shelf["description"]) ?: return null
        return Lyrics(text.lines().map { LyricLine(it.trim()) }, runsText(shelf["footer"]))
    }

    fun parsePlaylistOptions(root: JsonObject): List<PlaylistOption> =
        findAllObjects(root, "playlistAddToOptionRenderer").mapNotNull { option ->
            PlaylistOption(
                id = option["playlistId"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null,
                title = runsText(option["title"]) ?: return@mapNotNull null,
                containsTrack = option["containsSelectedVideos"]?.jsonPrimitive?.contentOrNull == "ALL",
            )
        }.distinctBy { it.id }

    /**
     * Only an official video whose title holds the song's and whose channel is one of its
     * artists. Playing the bare song beats playing somebody's cover of it.
     */
    fun matchMusicVideo(track: Track, searchRoot: JsonObject): String? {
        val wanted = simplify(track.title)
        val artists = track.artists.map { simplify(it.name) }.filter { it.isNotEmpty() }
        if (wanted.isEmpty()) return null
        return findAllObjects(searchRoot, "musicResponsiveListItemRenderer").firstNotNullOfOrNull { row ->
            if (findFirstString(row, "musicVideoType") != "MUSIC_VIDEO_TYPE_OMV") return@firstNotNullOfOrNull null
            val video = InnerTubeParsers.parseResponsiveTrack(row) ?: return@firstNotNullOfOrNull null
            val title = simplify(video.title)
            val by = simplify(video.artistLine)
            val sameTitle = wanted in title || title in wanted
            val sameArtist = artists.isEmpty() || artists.any { it in by || it in title || (by.isNotEmpty() && by in it) }
            video.id.videoId.takeIf { sameTitle && sameArtist && title.isNotEmpty() }
        }
    }

    /** Drops "(feat. ...)", "[Remastered]" and punctuation. */
    private fun simplify(text: String): String = text.lowercase()
        .replace(Regex("[(\\[][^)\\]]*[)\\]]"), " ")
        .replace(Regex("[^\\p{L}\\p{N}]+"), " ")
        .trim()
}
