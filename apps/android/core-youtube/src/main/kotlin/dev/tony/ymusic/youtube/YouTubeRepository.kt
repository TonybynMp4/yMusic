package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.AlbumPage
import dev.tony.ymusic.domain.Artist
import dev.tony.ymusic.domain.ArtistMix
import dev.tony.ymusic.domain.ArtistPage
import dev.tony.ymusic.domain.Availability
import dev.tony.ymusic.domain.BrowseCard
import dev.tony.ymusic.domain.BrowseCardKind
import dev.tony.ymusic.domain.CardShelf
import dev.tony.ymusic.domain.HomePage
import dev.tony.ymusic.domain.PlaylistChunk
import dev.tony.ymusic.domain.PlaylistPage
import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.SearchFilter
import dev.tony.ymusic.domain.SearchResults
import dev.tony.ymusic.domain.SearchShelf
import dev.tony.ymusic.domain.SearchTopItem
import dev.tony.ymusic.domain.SearchTopResult
import dev.tony.ymusic.domain.ServerQueue
import dev.tony.ymusic.domain.ShelfMore
import dev.tony.ymusic.domain.Thumbnail
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

data class AccountProfile(
    val name: String,
    val handle: String? = null,
    val avatarUrl: String? = null,
)

class YouTubeRepository(
    private val client: InnerTubeClient,
    private val sessionProvider: () -> YouTubeSession?,
) {
    private val session: YouTubeSession?
        get() = sessionProvider()

    /**
     * Maps issued continuation tokens to the `visitorData` that produced them so
     * signed-out continuations always send back the exact visitor id YouTube expects.
     */
    private val continuationVisitors = object : LinkedHashMap<String, String>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?): Boolean = size > 64
    }

    private fun visitorForContinuation(continuation: String?): String? {
        if (continuation == null) return null
        return synchronized(continuationVisitors) { continuationVisitors[continuation] }
    }

    private fun rememberContinuationVisitor(
        continuation: String?,
        response: JsonObject,
        fallbackVisitor: String?,
    ) {
        if (continuation == null) return
        val visitor = InnerTubeClient.extractVisitorData(response) ?: fallbackVisitor ?: return
        synchronized(continuationVisitors) {
            continuationVisitors[continuation] = visitor
        }
    }

    suspend fun home(continuation: String? = null): HomePage {
        val currentSession = session
        val body = if (continuation != null) {
            mapOf("continuation" to JsonPrimitive(continuation))
        } else {
            mapOf("browseId" to JsonPrimitive("FEmusic_home"))
        }
        val visitorOverride = if (currentSession?.hasAuthCookies() == true) {
            null
        } else {
            visitorForContinuation(continuation)
        }
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = body,
            session = currentSession,
            visitorDataOverride = visitorOverride,
            checkSessionExpiry = true,
        )
        val page = InnerTubeParsers.parseHome(root)
        if (currentSession?.hasAuthCookies() != true) {
            rememberContinuationVisitor(page.continuation, root, visitorOverride)
        }
        return page
    }

    suspend fun search(query: String, filter: SearchFilter? = null): SearchResults {
        val body = mutableMapOf<String, JsonElement>("query" to JsonPrimitive(query))
        if (filter != null) {
            body["params"] = JsonPrimitive(filter.param)
        }
        val root = client.post(
            endpoint = "search",
            profile = InnerTubeProfile.WEB_REMIX,
            body = body,
            session = session,
        )
        return InnerTubeParsers.parseSearch(root, filter)
    }

    suspend fun searchSuggestions(query: String): List<String> {
        val root = client.post(
            endpoint = "music/get_search_suggestions",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("input" to JsonPrimitive(query)),
            session = session,
        )
        return InnerTubeParsers.parseSearchSuggestions(root)
    }

    suspend fun album(browseId: String): AlbumPage {
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("browseId" to JsonPrimitive(browseId)),
            session = session,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseAlbum(browseId, root)
    }

    suspend fun playlist(browseId: String): PlaylistPage {
        val currentSession = session
        val normalized = if (browseId.startsWith("VL")) browseId else "VL$browseId"
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("browseId" to JsonPrimitive(normalized)),
            session = currentSession,
            checkSessionExpiry = true,
        )
        val page = InnerTubeParsers.parsePlaylist(normalized, root)
        if (currentSession?.hasAuthCookies() != true) {
            rememberContinuationVisitor(page.continuation, root, null)
        }
        return page
    }

    /** The songs after those of [playlist], or after an earlier chunk, by its continuation. */
    suspend fun playlistMore(continuation: String): PlaylistChunk {
        val currentSession = session
        val visitorOverride = if (currentSession?.hasAuthCookies() == true) {
            null
        } else {
            visitorForContinuation(continuation)
        }
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("continuation" to JsonPrimitive(continuation)),
            session = currentSession,
            visitorDataOverride = visitorOverride,
            checkSessionExpiry = true,
        )
        val chunk = InnerTubeParsers.parsePlaylistMore(root)
        if (currentSession?.hasAuthCookies() != true) {
            rememberContinuationVisitor(chunk.continuation, root, visitorOverride)
        }
        return chunk
    }

    suspend fun artist(browseId: String): ArtistPage {
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("browseId" to JsonPrimitive(browseId)),
            session = session,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseArtist(browseId, root)
    }

    suspend fun libraryPlaylists(): List<BrowseCard> {
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("browseId" to JsonPrimitive("FEmusic_liked_playlists")),
            session = session,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseGridCards(root, BrowseCardKind.PLAYLIST)
    }

    suspend fun savedAlbums(): List<BrowseCard> {
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("browseId" to JsonPrimitive("FEmusic_liked_albums")),
            session = session,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseGridCards(root, BrowseCardKind.ALBUM)
    }

    suspend fun savedArtists(): List<BrowseCard> {
        val root = client.post(
            endpoint = "browse",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("browseId" to JsonPrimitive("FEmusic_library_corpus_track_artists")),
            session = session,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseListCards(root, BrowseCardKind.ARTIST)
    }

    suspend fun upNext(videoId: String, playlistId: String? = null): List<Track> {
        val body = mutableMapOf<String, JsonElement>(
            "videoId" to JsonPrimitive(videoId),
            "playlistId" to JsonPrimitive(playlistId ?: "RDAMVM$videoId"),
            "isAudioOnly" to JsonPrimitive(true),
        )
        val root = client.post(
            endpoint = "next",
            profile = InnerTubeProfile.WEB_REMIX,
            body = body,
            session = session,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseUpNextTracks(root)
    }

    suspend fun resumeQueue(): ServerQueue? {
        val currentSession = session ?: return null
        if (!currentSession.hasAuthCookies()) return null
        val root = client.post(
            endpoint = "next",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf(
                "watchNextType" to JsonPrimitive("WATCH_NEXT_TYPE_GET_QUEUE"),
                "enablePersistentPlaylistPanel" to JsonPrimitive(true),
            ),
            session = currentSession,
            checkSessionExpiry = true,
        )
        return InnerTubeParsers.parseServerQueue(root)
    }

    /** The account's rating of a song, or null when signed out or YouTube does not say. */
    suspend fun rating(videoId: String): Rating? {
        val currentSession = session?.takeIf { it.hasAuthCookies() } ?: return null
        val root = client.post(
            endpoint = "next",
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("videoId" to JsonPrimitive(videoId)),
            session = currentSession,
        )
        return InnerTubeParsers.parseRating(root)
    }

    suspend fun rateTrack(videoId: String, rating: Rating) {
        val endpoint = when (rating) {
            Rating.LIKE -> "like/like"
            Rating.DISLIKE -> "like/dislike"
            Rating.INDIFFERENT -> "like/removelike"
        }
        client.post(
            endpoint = endpoint,
            profile = InnerTubeProfile.WEB_REMIX,
            body = mapOf("target" to buildJsonObject { put("videoId", videoId) }),
            session = session,
        )
    }

    suspend fun accountProfile(): AccountProfile? {
        val currentSession = session ?: return null
        if (!currentSession.hasAuthCookies()) return null
        val root = client.post(
            endpoint = "account/account_menu",
            profile = InnerTubeProfile.WEB_REMIX,
            body = emptyMap(),
            session = currentSession,
        )
        return InnerTubeParsers.parseAccountProfile(root)
    }
}

object InnerTubeParsers {
    fun parseHome(root: JsonObject): HomePage {
        val sections = findAllObjects(root, "musicCarouselShelfRenderer")
        val shelves = sections.mapNotNull { shelf ->
            val header = shelf["header"]?.jsonObject?.get("musicCarouselShelfBasicHeaderRenderer")?.jsonObject
            val title = runsText(header?.get("title")) ?: return@mapNotNull null
            val moreNav = header?.get("moreContentButton")
                ?.jsonObject?.get("buttonRenderer")
                ?.jsonObject?.get("navigationEndpoint")
                ?.jsonObject?.get("browseEndpoint")
                ?.jsonObject
            val more = moreNav?.get("browseId")?.jsonPrimitive?.contentOrNull?.let { bid ->
                ShelfMore(
                    browseId = bid,
                    params = moreNav["params"]?.jsonPrimitive?.contentOrNull,
                )
            }
            val contents = shelf["contents"] as? JsonArray ?: JsonArray(emptyList())
            val cards = mutableListOf<BrowseCard>()
            val tracks = mutableListOf<Track>()
            for (item in contents) {
                val obj = item as? JsonObject ?: continue
                obj["musicTwoRowItemRenderer"]?.jsonObject?.let { twoRow ->
                    val card = parseTwoRowItem(twoRow)
                    if (card != null) {
                        cards += card
                    } else {
                        parseTwoRowTrack(twoRow)?.let { tracks += it }
                    }
                }
                obj["musicResponsiveListItemRenderer"]?.jsonObject?.let { row ->
                    parseResponsiveTrack(row)?.let { tracks += it }
                }
            }
            if (cards.isEmpty() && tracks.isEmpty()) null else CardShelf(title, cards, tracks, more)
        }
        val continuation = findFirstString(root, "continuation")
        return HomePage(shelves = shelves, continuation = continuation)
    }

    fun parseSearch(root: JsonObject, activeFilter: SearchFilter?): SearchResults {
        var top: SearchTopResult? = null
        val topCard = findAllObjects(root, "musicCardShelfRenderer").firstOrNull()
        if (topCard != null) {
            val title = runsText(topCard["title"]).orEmpty()
            val subtitle = runsText(topCard["subtitle"])
            val thumbs = parseThumbnails(topCard["thumbnail"])
            val nav = topCard["title"]?.jsonObject?.get("runs")?.let { it as? JsonArray }
                ?.firstOrNull()?.jsonObject?.get("navigationEndpoint")?.jsonObject
            val videoId = nav?.get("watchEndpoint")?.jsonObject?.get("videoId")?.jsonPrimitive?.contentOrNull
            val browseId = nav?.get("browseEndpoint")?.jsonObject?.get("browseId")?.jsonPrimitive?.contentOrNull
            val subTracks = (topCard["contents"] as? JsonArray).orEmpty().mapNotNull { el ->
                (el as? JsonObject)?.get("musicResponsiveListItemRenderer")?.jsonObject?.let {
                    parseResponsiveTrack(it)
                }
            }
            // An artist's songs leave the artist out, as the card already names them.
            val namedTracks = if (browseId?.startsWith("UC") == true) {
                val artist = listOf(Artist(name = title, channelId = browseId))
                subTracks.map { if (it.artists.isEmpty()) it.copy(artists = artist) else it }
            } else {
                subTracks
            }
            if (videoId != null) {
                top = SearchTopResult(
                    item = SearchTopItem.TrackItem(
                        Track(
                            id = TrackId.forYouTube(videoId),
                            title = title,
                            artists = parseArtistsFromSubtitle(subtitle),
                            thumbnails = thumbs,
                        ),
                    ),
                    tracks = namedTracks,
                )
            } else if (browseId != null) {
                top = SearchTopResult(
                    item = SearchTopItem.CardItem(
                        BrowseCard(
                            kind = cardKindFromBrowseId(browseId),
                            id = browseId,
                            title = title,
                            subtitle = subtitle,
                            thumbnails = thumbs,
                        ),
                    ),
                    tracks = namedTracks,
                )
            }
        }

        val shelves = mutableListOf<SearchShelf>()
        for (shelf in findAllObjects(root, "musicShelfRenderer")) {
            val title = runsText(shelf["title"])?.lowercase().orEmpty()
            val filter = activeFilter ?: when {
                "song" in title -> SearchFilter.SONGS
                "video" in title -> SearchFilter.VIDEOS
                "album" in title -> SearchFilter.ALBUMS
                "artist" in title -> SearchFilter.ARTISTS
                "community" in title -> SearchFilter.COMMUNITY_PLAYLISTS
                "playlist" in title -> SearchFilter.FEATURED_PLAYLISTS
                else -> SearchFilter.SONGS
            }
            val contents = shelf["contents"] as? JsonArray ?: continue
            if (filter == SearchFilter.SONGS || filter == SearchFilter.VIDEOS) {
                val tracks = contents.mapNotNull { el ->
                    (el as? JsonObject)?.get("musicResponsiveListItemRenderer")?.jsonObject?.let {
                        parseResponsiveTrack(it)
                    }
                }
                if (tracks.isNotEmpty()) shelves += SearchShelf.Tracks(filter, tracks)
            } else {
                val cards = contents.mapNotNull { el ->
                    (el as? JsonObject)?.get("musicResponsiveListItemRenderer")?.jsonObject?.let {
                        parseResponsiveCard(it, filter)
                    }
                }
                if (cards.isNotEmpty()) shelves += SearchShelf.Cards(filter, cards)
            }
        }

        val filters = if (activeFilter != null) emptyList() else SearchFilter.entries
        return SearchResults(
            top = top,
            shelves = shelves,
            filters = filters,
            continuation = findFirstString(root, "continuation"),
        )
    }

    fun parseSearchSuggestions(root: JsonObject): List<String> {
        val out = mutableListOf<String>()
        for (obj in findAllObjects(root, "searchSuggestionRenderer")) {
            runsText(obj["suggestion"])?.let { out += it }
        }
        for (obj in findAllObjects(root, "historySuggestionRenderer")) {
            runsText(obj["suggestion"])?.let { out += it }
        }
        return out.distinct()
    }

    fun parseAlbum(browseId: String, root: JsonObject): AlbumPage {
        val header = findAllObjects(root, "musicResponsiveHeaderRenderer").firstOrNull()
            ?: findAllObjects(root, "musicDetailHeaderRenderer").firstOrNull()
        val title = runsText(header?.get("title")).orEmpty()
        val subtitle = runsText(header?.get("subtitle"))
        val thumbnails = parseThumbnails(header?.get("thumbnail"))
        val artists = extractLinkedArtists(header?.get("straplineTextOne") ?: header?.get("subtitle"))
        val audioPlaylistId = findAllObjects(root, "watchPlaylistEndpoint")
            .firstOrNull()?.get("playlistId")?.jsonPrimitive?.contentOrNull
        val tracks = findAllObjects(root, "musicResponsiveListItemRenderer")
            .mapNotNull { parseResponsiveTrack(it, fallbackAlbum = title, fallbackAlbumId = browseId, fallbackThumbnails = thumbnails) }
        val shelves = parseHome(root).shelves
        return AlbumPage(
            id = browseId,
            title = title,
            subtitle = subtitle,
            artists = artists,
            thumbnails = thumbnails,
            tracks = tracks,
            audioPlaylistId = audioPlaylistId,
            saved = savedFromHeader(header),
            shelves = shelves,
        )
    }

    fun parsePlaylist(browseId: String, root: JsonObject): PlaylistPage {
        val header = findAllObjects(root, "musicResponsiveHeaderRenderer").firstOrNull()
            ?: findAllObjects(root, "musicEditablePlaylistDetailHeaderRenderer")
                .firstOrNull()?.get("header")?.jsonObject?.get("musicResponsiveHeaderRenderer")?.jsonObject
            ?: findAllObjects(root, "musicDetailHeaderRenderer").firstOrNull()
        val title = runsText(header?.get("title")).orEmpty()
        val subtitle = runsText(header?.get("subtitle"))
        val secondSubtitle = runsText(header?.get("secondSubtitle"))
        val thumbnails = parseThumbnails(header?.get("thumbnail"))
        // The page can also hold suggested songs, with a continuation of their own.
        val shelf = findAllObjects(root, "musicPlaylistShelfRenderer").firstOrNull()
        val tracks = findAllObjects(shelf ?: root, "musicResponsiveListItemRenderer")
            .mapNotNull { parseResponsiveTrack(it) }
        return PlaylistPage(
            id = browseId,
            title = title,
            subtitle = subtitle,
            thumbnails = thumbnails,
            tracks = tracks,
            saved = savedFromHeader(header),
            length = secondSubtitle,
            continuation = shelf?.let(::nextRowsToken),
        )
    }

    fun parsePlaylistMore(root: JsonObject): PlaylistChunk = PlaylistChunk(
        tracks = findAllObjects(root, "musicResponsiveListItemRenderer").mapNotNull { parseResponsiveTrack(it) },
        continuation = nextRowsToken(root),
    )

    internal fun nextRowsToken(rows: JsonObject): String? =
        findAllObjects(rows, "continuationItemRenderer").firstOrNull()?.let { findFirstString(it, "token") }

    /** Signed in, the like button is a view model in the video action bar. Signed out, it is a renderer. */
    fun parseRating(root: JsonObject): Rating? {
        val overlay = root["playerOverlays"] ?: return null
        return when (findFirstString(overlay, "likeStatus")) {
            "LIKE" -> Rating.LIKE
            "DISLIKE" -> Rating.DISLIKE
            "INDIFFERENT" -> Rating.INDIFFERENT
            else -> null
        }
    }

    fun parseArtist(browseId: String, root: JsonObject): ArtistPage {
        val header = findAllObjects(root, "musicImmersiveHeaderRenderer").firstOrNull()
            ?: findAllObjects(root, "musicVisualHeaderRenderer").firstOrNull()
        val name = runsText(header?.get("title")).orEmpty()
        val description = runsText(header?.get("description"))
        val thumbnails = parseThumbnails(header?.get("thumbnail"))
        val avatar = parseThumbnails(header?.get("foregroundThumbnail")).ifEmpty { thumbnails }
        val topSongsShelf = findAllObjects(root, "musicShelfRenderer").firstOrNull()
        val topSongs = topSongsShelf?.let { shelf ->
            (shelf["contents"] as? JsonArray).orEmpty().mapNotNull { el ->
                (el as? JsonObject)?.get("musicResponsiveListItemRenderer")?.jsonObject?.let {
                    parseResponsiveTrack(it)
                }
            }
        }.orEmpty()
        val topSongsPlaylistId = topSongsShelf?.get("bottomEndpoint")
            ?.jsonObject?.get("browseEndpoint")
            ?.jsonObject?.get("browseId")
            ?.jsonPrimitive?.contentOrNull
            ?.removePrefix("VL")
            ?.takeIf { it.isNotBlank() }
        val mixNav = header?.get("startRadioButton")
            ?.jsonObject?.get("buttonRenderer")
            ?.jsonObject?.get("navigationEndpoint")
            ?.jsonObject
        val mixEndpoint = mixNav?.get("watchPlaylistEndpoint")?.jsonObject
            ?: mixNav?.get("watchEndpoint")?.jsonObject
        val mix = mixEndpoint?.get("playlistId")?.jsonPrimitive?.contentOrNull?.let { pid ->
            ArtistMix(
                playlistId = pid,
                videoId = mixEndpoint["videoId"]?.jsonPrimitive?.contentOrNull,
            )
        }
        val subscribed = header?.get("subscriptionButton")
            ?.jsonObject?.get("subscribeButtonRenderer")
            ?.jsonObject?.get("subscribed")
            ?.jsonPrimitive?.booleanOrNull
        val shelves = parseHome(root).shelves
        return ArtistPage(
            id = browseId,
            name = name,
            description = description,
            thumbnails = thumbnails,
            avatar = avatar,
            topSongs = topSongs,
            topSongsPlaylistId = topSongsPlaylistId,
            mix = mix,
            subscribed = subscribed,
            shelves = shelves,
        )
    }

    fun parseGridCards(root: JsonObject, defaultKind: BrowseCardKind): List<BrowseCard> =
        findAllObjects(root, "musicTwoRowItemRenderer").mapNotNull { parseTwoRowItem(it, defaultKind) }

    fun parseListCards(root: JsonObject, kind: BrowseCardKind): List<BrowseCard> {
        val filter = when (kind) {
            BrowseCardKind.ALBUM -> SearchFilter.ALBUMS
            BrowseCardKind.ARTIST -> SearchFilter.ARTISTS
            BrowseCardKind.PLAYLIST -> SearchFilter.COMMUNITY_PLAYLISTS
        }
        return findAllObjects(root, "musicResponsiveListItemRenderer").mapNotNull {
            parseResponsiveCard(it, filter)
        }
    }

    fun parseUpNextTracks(root: JsonObject): List<Track> =
        collectPanelVideos(root).mapNotNull { parsePanelTrack(it) }

    fun parseServerQueue(root: JsonObject): ServerQueue? {
        val items = collectPanelVideos(root)
        if (items.isEmpty()) return null
        val tracks = mutableListOf<Track>()
        var selectedIndex = 0
        for (item in items) {
            val track = parsePanelTrack(item) ?: continue
            if (item["selected"]?.jsonPrimitive?.booleanOrNull == true) {
                selectedIndex = tracks.size
            }
            tracks += track
        }
        if (tracks.isEmpty()) return null
        val playlistId = findAllObjects(root, "playlistPanelRenderer")
            .firstOrNull()?.get("playlistId")?.jsonPrimitive?.contentOrNull
        val playingFrom = findAllObjects(root, "queueHeaderRenderer")
            .firstOrNull()?.let { runsText(it["subtitle"]) }
        val restoration = findAllObjects(root, "musicQueueRestorationInfo").firstOrNull()
        val originDevice = runsText(restoration?.get("text"))
        return ServerQueue(
            tracks = tracks,
            currentIndex = selectedIndex.coerceIn(0, tracks.lastIndex),
            playlistId = playlistId,
            playingFrom = playingFrom,
            originDevice = originDevice,
        )
    }

    /**
     * Collects queue panel rows while keeping only `primaryRenderer` inside any
     * `playlistPanelVideoWrapperRenderer`, so signed-in song/video counterparts are not duplicated.
     */
    private fun collectPanelVideos(root: JsonElement): List<JsonObject> {
        val results = mutableListOf<JsonObject>()
        fun walk(el: JsonElement) {
            when (el) {
                is JsonObject -> {
                    val wrapper = el["playlistPanelVideoWrapperRenderer"] as? JsonObject
                    if (wrapper != null) {
                        wrapper["primaryRenderer"]
                            ?.let { it as? JsonObject }
                            ?.get("playlistPanelVideoRenderer")
                            ?.let { it as? JsonObject }
                            ?.let { results += it }
                        return
                    }
                    val video = el["playlistPanelVideoRenderer"] as? JsonObject
                    if (video != null) {
                        results += video
                        return
                    }
                    for ((k, v) in el) {
                        if (k != "counterpart") walk(v)
                    }
                }
                is JsonArray -> el.forEach(::walk)
                else -> Unit
            }
        }
        walk(root)
        return results
    }

    private fun savedFromHeader(header: JsonObject?): Boolean? {
        if (header == null) return null
        val buttons = header["buttons"] as? JsonArray ?: return null
        for (button in buttons) {
            val toggle = (button as? JsonObject)?.get("toggleButtonRenderer") as? JsonObject ?: continue
            if (!isLibrarySaveToggle(toggle)) continue
            toggle["isToggled"]?.jsonPrimitive?.booleanOrNull?.let { return it }
        }
        return null
    }

    /**
     * Headers can carry other toggles before the bookmark (such as playlist shuffle).
     * Signed-in library toggles carry a `likeEndpoint`; signed-out ones carry `modalEndpoint`.
     */
    private fun isLibrarySaveToggle(toggle: JsonObject): Boolean {
        val hasLikeEndpoint = toggle["defaultServiceEndpoint"]?.let { it as? JsonObject }?.containsKey("likeEndpoint") == true ||
            toggle["toggledServiceEndpoint"]?.let { it as? JsonObject }?.containsKey("likeEndpoint") == true
        if (hasLikeEndpoint) return true
        val icon = toggle["defaultIcon"]?.let { it as? JsonObject }?.get("iconType")?.jsonPrimitive?.contentOrNull
        val isModalSignIn = toggle["defaultNavigationEndpoint"]?.let { it as? JsonObject }?.containsKey("modalEndpoint") == true
        return !isModalSignIn && (icon == "BOOKMARK_BORDER" || icon == "LIBRARY_ADD")
    }

    fun parseAccountProfile(root: JsonObject): AccountProfile? {
        val header = findAllObjects(root, "activeAccountHeaderRenderer").firstOrNull() ?: return null
        val name = runsText(header["accountName"]) ?: return null
        val handle = runsText(header["channelHandle"])
        val avatar = parseThumbnails(header["accountPhoto"]).lastOrNull()?.url
        return AccountProfile(name = name, handle = handle, avatarUrl = avatar)
    }

    private fun parsePanelTrack(obj: JsonObject): Track? {
        val videoId = obj["videoId"]?.jsonPrimitive?.contentOrNull ?: return null
        val title = runsText(obj["title"]) ?: return null
        val artists = extractLinkedArtists(obj["longBylineText"] ?: obj["shortBylineText"])
            .ifEmpty { parseArtistsFromSubtitle(runsText(obj["shortBylineText"])) }
        val durationMs = parseDurationMs(runsText(obj["lengthText"]))
        val thumbs = parseThumbnails(obj["thumbnail"])
        return Track(
            id = TrackId.forYouTube(videoId),
            title = title,
            artists = artists,
            durationMs = durationMs,
            thumbnails = thumbs,
        )
    }

    internal fun parseResponsiveTrack(
        obj: JsonObject,
        fallbackAlbum: String? = null,
        fallbackAlbumId: String? = null,
        fallbackThumbnails: List<Thumbnail> = emptyList(),
    ): Track? {
        val videoId = obj["playlistItemData"]?.jsonObject?.get("videoId")?.jsonPrimitive?.contentOrNull
            ?: findFirstString(obj, "videoId")
            ?: return null
        val columns = obj["flexColumns"] as? JsonArray ?: return null
        val firstCol = columns.getOrNull(0)?.jsonObject
            ?.get("musicResponsiveListItemFlexColumnRenderer")?.jsonObject?.get("text")
        val secondCol = columns.getOrNull(1)?.jsonObject
            ?.get("musicResponsiveListItemFlexColumnRenderer")?.jsonObject?.get("text")
        val title = runsText(firstCol) ?: return null

        val artists = extractLinkedArtists(secondCol)
            .ifEmpty { parseArtistsFromSubtitle(runsText(secondCol)) }

        var album = fallbackAlbum
        var albumId = fallbackAlbumId
        // Search names the album next to the artist, playlists in a column of its own.
        for (column in columns.drop(1)) {
            val runs = column.jsonObject["musicResponsiveListItemFlexColumnRenderer"]
                ?.jsonObject?.get("text")?.jsonObject?.get("runs") as? JsonArray
            for (run in runs.orEmpty()) {
                val rObj = run.jsonObject
                val bid = rObj["navigationEndpoint"]?.jsonObject?.get("browseEndpoint")
                    ?.jsonObject?.get("browseId")?.jsonPrimitive?.contentOrNull
                if (bid != null && bid.startsWith("MPREb_")) {
                    album = rObj["text"]?.jsonPrimitive?.contentOrNull
                    albumId = bid
                }
            }
        }

        val fixedColumns = obj["fixedColumns"] as? JsonArray
        val durationText = fixedColumns?.firstOrNull()?.jsonObject
            ?.get("musicResponsiveListItemFixedColumnRenderer")?.jsonObject
            ?.get("text")?.let { runsText(it) }
            ?: runsText(secondCol)?.split(" • ")?.lastOrNull()
        val durationMs = parseDurationMs(durationText)
        val thumbs = parseThumbnails(obj["thumbnail"]).ifEmpty { fallbackThumbnails }
        val availability = availabilityOf(obj, firstCol)

        return Track(
            id = TrackId.forYouTube(videoId),
            title = title,
            artists = artists,
            album = album,
            albumId = albumId,
            durationMs = durationMs,
            thumbnails = thumbs,
            isExplicit = hasExplicitBadge(obj),
            availability = availability,
        )
    }

    private fun hasExplicitBadge(obj: JsonObject): Boolean {
        val badges = (obj["badges"] ?: obj["subtitleBadges"]) as? JsonArray ?: return false
        return badges.any { badge ->
            val iconType = (badge as? JsonObject)
                ?.get("musicInlineBadgeRenderer")?.jsonObject
                ?.get("icon")?.jsonObject
                ?.get("iconType")?.jsonPrimitive?.contentOrNull
            iconType == "MUSIC_EXPLICIT_BADGE"
        }
    }

    private fun availabilityOf(obj: JsonObject, firstCol: JsonElement?): Availability {
        val policy = obj["musicItemRendererDisplayPolicy"]?.jsonPrimitive?.contentOrNull
        val greyedOut = policy == "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT" ||
            (policy == null && obj["itemHeight"]?.jsonPrimitive?.contentOrNull == "DISABLED")
        if (!greyedOut) return Availability.AVAILABLE
        val titleRun = firstCol?.jsonObject?.get("runs")?.let { it as? JsonArray }?.firstOrNull()?.jsonObject
        val panelId = titleRun?.let { findFirstString(it, "panelId") }
        return if (panelId != null && panelId.contains("premium", ignoreCase = true)) {
            Availability.PREMIUM
        } else {
            Availability.UNAVAILABLE
        }
    }

    internal fun parseResponsiveCard(obj: JsonObject, filter: SearchFilter): BrowseCard? {
        val browseId = obj["navigationEndpoint"]?.jsonObject?.get("browseEndpoint")
            ?.jsonObject?.get("browseId")?.jsonPrimitive?.contentOrNull
            ?: return null
        val columns = obj["flexColumns"] as? JsonArray ?: return null
        val title = runsText(
            columns.getOrNull(0)?.jsonObject
                ?.get("musicResponsiveListItemFlexColumnRenderer")?.jsonObject?.get("text"),
        ) ?: return null
        val subtitle = runsText(
            columns.getOrNull(1)?.jsonObject
                ?.get("musicResponsiveListItemFlexColumnRenderer")?.jsonObject?.get("text"),
        )
        val kind = when (filter) {
            SearchFilter.ALBUMS -> BrowseCardKind.ALBUM
            SearchFilter.ARTISTS -> BrowseCardKind.ARTIST
            else -> cardKindFromBrowseId(browseId)
        }
        return BrowseCard(
            kind = kind,
            id = browseId,
            title = title,
            subtitle = subtitle,
            thumbnails = parseThumbnails(obj["thumbnail"]),
        )
    }

    internal fun parseTwoRowItem(
        obj: JsonObject,
        defaultKind: BrowseCardKind? = null,
    ): BrowseCard? {
        val browseId = obj["navigationEndpoint"]?.jsonObject?.get("browseEndpoint")
            ?.jsonObject?.get("browseId")?.jsonPrimitive?.contentOrNull
            ?: return null
        val title = runsText(obj["title"]) ?: return null
        val subtitle = runsText(obj["subtitle"])
        val kind = defaultKind ?: cardKindFromBrowseId(browseId)
        return BrowseCard(
            kind = kind,
            id = browseId,
            title = title,
            subtitle = subtitle,
            thumbnails = parseThumbnails(obj["thumbnailRenderer"]),
        )
    }

    internal fun parseTwoRowTrack(obj: JsonObject): Track? {
        val videoId = obj["navigationEndpoint"]?.jsonObject?.get("watchEndpoint")
            ?.jsonObject?.get("videoId")?.jsonPrimitive?.contentOrNull
            ?: return null
        val title = runsText(obj["title"]) ?: return null
        val subtitleEl = obj["subtitle"]
        val artists = extractLinkedArtists(subtitleEl)
            .ifEmpty { parseArtistsFromSubtitle(runsText(subtitleEl)) }
        return Track(
            id = TrackId.forYouTube(videoId),
            title = title,
            artists = artists,
            thumbnails = parseThumbnails(obj["thumbnailRenderer"]),
            isExplicit = hasExplicitBadge(obj),
        )
    }

    internal fun cardKindFromBrowseId(browseId: String): BrowseCardKind = when {
        browseId.startsWith("MPREb_") -> BrowseCardKind.ALBUM
        browseId.startsWith("UC") -> BrowseCardKind.ARTIST
        else -> BrowseCardKind.PLAYLIST
    }

    private fun extractLinkedArtists(textElement: JsonElement?): List<Artist> {
        val runs = textElement?.jsonObject?.get("runs") as? JsonArray ?: return emptyList()
        val artists = mutableListOf<Artist>()
        for (run in runs) {
            val rObj = run.jsonObject
            val text = rObj["text"]?.jsonPrimitive?.contentOrNull ?: continue
            val bid = rObj["navigationEndpoint"]?.jsonObject?.get("browseEndpoint")
                ?.jsonObject?.get("browseId")?.jsonPrimitive?.contentOrNull
            if (bid != null && bid.startsWith("UC")) {
                artists += Artist(name = text, channelId = bid)
            }
        }
        return artists
    }

    private fun parseArtistsFromSubtitle(subtitle: String?): List<Artist> {
        if (subtitle.isNullOrBlank()) return emptyList()
        val parts = subtitle.split(" • ")
        val candidate = parts.firstOrNull { part ->
            part.lowercase() !in setOf("song", "video", "single", "ep", "album") &&
                parseDurationMs(part) == null
        } ?: return emptyList()
        return candidate.split(", ", " & ").mapNotNull { name ->
            name.trim().takeIf { it.isNotEmpty() }?.let { Artist(name = it) }
        }
    }

    fun parseDurationMs(text: String?): Long? {
        if (text.isNullOrBlank()) return null
        val parts = text.trim().split(':').map { it.toLongOrNull() ?: return null }
        val seconds = when (parts.size) {
            2 -> parts[0] * 60 + parts[1]
            3 -> parts[0] * 3600 + parts[1] * 60 + parts[2]
            else -> return null
        }
        return seconds * 1000L
    }

    internal fun parseThumbnails(element: JsonElement?): List<Thumbnail> {
        if (element == null) return emptyList()
        val thumbArrays = findAllArrays(element, "thumbnails")
        val list = thumbArrays.firstOrNull() ?: return emptyList()
        return list.mapNotNull { item ->
            val obj = item as? JsonObject ?: return@mapNotNull null
            val url = obj["url"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            val width = obj["width"]?.jsonPrimitive?.intOrNull ?: 0
            val height = obj["height"]?.jsonPrimitive?.intOrNull ?: 0
            if (width > 0 && height > 0) Thumbnail(url, width, height) else null
        }
    }

    internal fun runsText(element: JsonElement?): String? {
        val obj = element as? JsonObject ?: return null
        obj["simpleText"]?.jsonPrimitive?.contentOrNull?.let { return it }
        val runs = obj["runs"] as? JsonArray ?: return null
        val joined = runs.mapNotNull { (it as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull }
            .joinToString("")
        return joined.takeIf { it.isNotEmpty() }
    }

    internal fun findAllObjects(root: JsonElement, key: String): List<JsonObject> {
        val results = mutableListOf<JsonObject>()
        fun walk(el: JsonElement) {
            when (el) {
                is JsonObject -> {
                    el[key]?.let { if (it is JsonObject) results += it }
                    for ((_, v) in el) walk(v)
                }
                is JsonArray -> el.forEach(::walk)
                else -> Unit
            }
        }
        walk(root)
        return results
    }

    internal fun findAllArrays(root: JsonElement, key: String): List<JsonArray> {
        val results = mutableListOf<JsonArray>()
        fun walk(el: JsonElement) {
            when (el) {
                is JsonObject -> {
                    el[key]?.let { if (it is JsonArray) results += it }
                    for ((_, v) in el) walk(v)
                }
                is JsonArray -> el.forEach(::walk)
                else -> Unit
            }
        }
        walk(root)
        return results
    }

    internal fun findFirstString(root: JsonElement, key: String): String? {
        when (root) {
            is JsonObject -> {
                root[key]?.let {
                    if (it is JsonPrimitive && it.isString) return it.content
                }
                for ((_, v) in root) {
                    findFirstString(v, key)?.let { return it }
                }
            }
            is JsonArray -> {
                for (item in root) {
                    findFirstString(item, key)?.let { return it }
                }
            }
            else -> Unit
        }
        return null
    }
}
