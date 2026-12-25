package dev.tony.ymusic.tv

import android.content.ComponentName
import dev.tony.ymusic.auth.SessionStore
import dev.tony.ymusic.playback.YMusicMediaService
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.flow.MutableStateFlow
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.robolectric.Shadows.shadowOf
import java.util.concurrent.CopyOnWriteArrayList

class MemorySessionStore(initial: YouTubeSession? = null) : SessionStore {
    override val session = MutableStateFlow(initial)
    override suspend fun save(session: YouTubeSession) {
        this.session.value = session
    }
    override suspend fun clear() {
        session.value = null
    }
    override suspend fun update(transform: (YouTubeSession) -> YouTubeSession) {
        session.value = session.value?.let(transform)
    }
}

/** The real app over canned InnerTube answers. */
class TestTvApplication : TvApplication() {
    val requests = CopyOnWriteArrayList<String>()

    @Volatile
    var offline = false

    override fun onCreate() {
        // Robolectric can't run the media service, so the controller keeps the queue and plays nothing.
        shadowOf(this).declareComponentUnbindable(ComponentName(this, YMusicMediaService::class.java))
        super.onCreate()
    }

    override fun createSessionStore() = MemorySessionStore()

    override fun createHttpClient(): OkHttpClient = OkHttpClient.Builder().addInterceptor { chain ->
        val path = chain.request().url.encodedPath.substringAfter("/v1/")
        val body = Buffer().also { chain.request().body?.writeTo(it) }.readUtf8()
        requests += "$path $body"
        Response.Builder()
            .request(chain.request())
            .protocol(Protocol.HTTP_1_1)
            .code(if (offline) 503 else 200)
            .message("")
            .body(InnerTubeFixtures.answer(path, body).toResponseBody("application/json".toMediaType()))
            .build()
    }.build()
}

object InnerTubeFixtures {
    private fun runs(text: String, browseId: String? = null): String {
        val nav = browseId?.let { ""","navigationEndpoint":{"browseEndpoint":{"browseId":"$it"}}""" }.orEmpty()
        return """{"runs":[{"text":"$text"$nav}]}"""
    }

    private fun song(id: String, title: String) = """{"musicResponsiveListItemRenderer":{
        "playlistItemData":{"videoId":"$id"},"flexColumns":[
        {"musicResponsiveListItemFlexColumnRenderer":{"text":${runs(title)}}},
        {"musicResponsiveListItemFlexColumnRenderer":{"text":${runs("Boards of Canada", "UCboc")}}}],
        "fixedColumns":[{"musicResponsiveListItemFixedColumnRenderer":{"text":${runs("3:0${id.last().digitToIntOrNull() ?: 0}")}}}]}}"""

    private fun card(id: String, title: String) = """{"musicTwoRowItemRenderer":{"title":${runs(title)},
        "subtitle":${runs("Album • Boards of Canada")},
        "navigationEndpoint":{"browseEndpoint":{"browseId":"$id"}}}}"""

    private fun shelf(title: String, items: List<String>) = """{"musicCarouselShelfRenderer":{
        "header":{"musicCarouselShelfBasicHeaderRenderer":{"title":${runs(title)}}},"contents":[${items.joinToString(",")}]}}"""

    private fun chip(title: String) = """{"chipCloudChipRenderer":{"text":${runs(title)},
        "navigationEndpoint":{"browseEndpoint":{"browseId":"FEmusic_home","params":"$title"}}}}"""

    private val songs = (1..8).map { song("song$it", "Song $it") }
    private fun cards(prefix: String) = (1..8).map { card("MPREb_$prefix$it", "$prefix $it") }

    fun answer(path: String, body: String): String = when {
        path == "music/get_search_suggestions" ->
            """{"a":[{"searchSuggestionRenderer":{"suggestion":${runs("boards of canada")}}},
                {"searchSuggestionRenderer":{"suggestion":${runs("boards")}}}]}"""
        path == "search" -> """{"musicShelfRenderer":{"title":${runs("Songs")},"contents":[${songs.joinToString(",")}]}}"""
        path == "next" -> """{"contents":[${(1..6).joinToString(",") {
            """{"playlistPanelVideoRenderer":{"videoId":"radio$it","title":${runs("Radio $it")},
                "longBylineText":${runs("Boards of Canada", "UCboc")},"lengthText":${runs("4:0$it")}}}"""
        }}]}"""
        "FEmusic_home" in body -> """{"chips":[${chip("Relax")},${chip("Focus")}],"contents":[${shelf("Quick picks", songs)},
            ${shelf("Albums for you", cards("Album "))},${shelf("New releases", cards("Release "))}]}"""
        "FEmusic_liked_playlists" in body -> """{"items":[${card("VLPLmine", "Mine")}]}"""
        "FEmusic_liked_albums" in body -> """{"items":[${cards("Saved ").joinToString(",")}]}"""
        "MPREb_" in body -> """{"musicResponsiveHeaderRenderer":{"title":${runs("Geogaddi")},
            "subtitle":${runs("Album • 2002")},"straplineTextOne":${runs("Boards of Canada", "UCboc")}},
            "contents":[${songs.joinToString(",")}]}"""
        "UCboc" in body -> """{"musicImmersiveHeaderRenderer":{"title":${runs("Boards of Canada")}},
            "musicShelfRenderer":{"contents":[${songs.joinToString(",")}]},"x":[${shelf("Albums", cards("Album "))}]}"""
        else -> "{}"
    }
}
