package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.Artist
import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ExtrasParsersTest {
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private fun runs(text: String) = """{"runs":[{"text":"$text"}]}"""

    private fun browse(id: String, params: String) = """{"browseEndpoint":{"browseId":"$id","params":"$params"}}"""

    private fun row(id: String, title: String, artist: String, type: String) = """{"musicResponsiveListItemRenderer":{
        "playlistItemData":{"videoId":"$id"},
        "overlay":{"watchEndpoint":{"videoId":"$id","musicVideoType":"$type"}},
        "flexColumns":[{"musicResponsiveListItemFlexColumnRenderer":{"text":${runs(title)}}},
        {"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[{"text":"$artist",
        "navigationEndpoint":{"browseEndpoint":{"browseId":"UC1"}}}]}}}]}}"""

    @Test
    fun aPageHasItsShelvesChipsAndMoods() {
        val page = ExtrasParsers.parsePage(
            json(
                """{"responseContext":{"visitorData":"visitor"},"contents":[
                {"chipCloudChipRenderer":{"text":${runs("Relax")},"navigationEndpoint":${browse("FEmusic_home", "relax")}}},
                {"musicCarouselShelfRenderer":{"header":{"musicCarouselShelfBasicHeaderRenderer":{"title":${runs("Moods")},
                "moreContentButton":{"buttonRenderer":{"navigationEndpoint":${browse("FEmusic_moods", "all")}}}}},
                "contents":[{"musicNavigationButtonRenderer":{"buttonText":${runs("Chill")},
                "solid":{"leftStripeColor":4278242559},"clickCommand":${browse("FEmusic_mood", "chill")}}}]}},
                {"musicCarouselShelfRenderer":{"header":{"musicCarouselShelfBasicHeaderRenderer":{"title":${runs("Songs")},
                "moreContentButton":{"buttonRenderer":{"navigationEndpoint":${browse("VLsongs", "more")}}}}},
                "contents":[${row("a", "One", "Artist", "MUSIC_VIDEO_TYPE_ATV")}]}}],
                "continuations":[{"nextContinuationData":{"continuation":"next"}}]}""",
            ),
        )
        assertEquals(listOf("Relax"), page.chips.map { it.title })
        assertEquals(BrowseLink("Chill", "FEmusic_mood", "chill", 0xFF00CCFF.toInt()), page.moods.single())
        assertEquals("Songs", page.shelves.single().title)
        assertEquals("One", page.shelves.single().tracks.single().title)
        assertEquals("VLsongs", page.shelves.single().more?.browseId)
        assertEquals(Continuation("next", "visitor"), page.continuation)
    }

    @Test
    fun addingAPageThatRepeatsItsTokenEndsTheList() {
        val shelf = ExtrasParsers.parsePage(
            json("""{"musicShelfRenderer":{"contents":[${row("a", "One", "Artist", "MUSIC_VIDEO_TYPE_ATV")}]}}"""),
        ).shelves
        val first = BrowsePage(shelves = shelf, continuation = Continuation("1", null))
        val second = first + BrowsePage(shelves = shelf, continuation = Continuation("2", null))
        assertEquals(2, second.shelves.size)
        assertEquals("2", second.continuation?.token)
        assertNull((second + BrowsePage(shelves = shelf, continuation = Continuation("2", null))).continuation)
        assertNull((second + BrowsePage(continuation = Continuation("3", null))).continuation)
    }

    private fun tab(id: String, unselectable: Boolean = false) =
        """{"tabRenderer":{"endpoint":{"browseEndpoint":{"browseId":"$id"}},"unselectable":$unselectable}}"""

    @Test
    fun theWatchPageHasTheTabsRatingCounterpartAndRadioChips() {
        val page = ExtrasParsers.parseWatch(
            json(
                """{"tabs":[${tab("MPLYt_1")},${tab("MPTRt_1")}],
                "contents":[{"playlistPanelVideoWrapperRenderer":{
                "primaryRenderer":{"playlistPanelVideoRenderer":{"videoId":"song","selected":true,
                "navigationEndpoint":{"watchEndpoint":{"musicVideoType":"MUSIC_VIDEO_TYPE_ATV"}}}},
                "counterpart":[{"counterpartRenderer":{"playlistPanelVideoRenderer":{"videoId":"video"}}}]}}],
                "chips":[{"chipCloudChipRenderer":{"text":${runs("Popular")},"navigationEndpoint":{"queueUpdateCommand":{
                "watchEndpoint":{"playlistId":"RDAMVMsong","params":"popular"}}}}},
                {"chipCloudChipRenderer":{"text":${runs("Save")},"navigationEndpoint":{"saveCommand":{}}}}],
                "playerOverlays":{"likeButtonRenderer":{"likeStatus":"LIKE"}}}""",
            ),
        )
        assertEquals("MPLYt_1", page.lyricsId)
        assertEquals("MPTRt_1", page.relatedId)
        assertEquals(Rating.LIKE, page.rating)
        assertFalse(page.isVideo)
        assertEquals("video", page.counterpartId)
        assertEquals(listOf(RadioChip("Popular", "RDAMVMsong", "popular", false)), page.radioChips)
    }

    @Test
    fun aSongWithoutLyricsHasAnUnselectableTab() {
        val page = ExtrasParsers.parseWatch(json("""{"tabs":[${tab("MPLYt_1", unselectable = true)}]}"""))
        assertNull(page.lyricsId)
    }

    @Test
    fun lyricsAreTimedOrPlain() {
        val timed = ExtrasParsers.parseTimedLyrics(
            json(
                """{"timedLyricsData":[{"lyricLine":"Hello","cueRange":{"startTimeMilliseconds":"1500",
                "endTimeMilliseconds":"2500"}}],"sourceMessage":"Source: LyricFind"}""",
            ),
        )
        assertEquals(Lyrics(listOf(LyricLine("Hello", 1500, 2500)), "Source: LyricFind"), timed)
        assertTrue(checkNotNull(timed).isTimed)

        val plain = ExtrasParsers.parsePlainLyrics(
            json("""{"musicDescriptionShelfRenderer":{"description":${runs("One\\r\\nTwo")},"footer":${runs("Source")}}}"""),
        )
        assertEquals(listOf("One", "Two"), plain?.lines?.map { it.text })
        assertFalse(checkNotNull(plain).isTimed)
        assertNull(ExtrasParsers.parseTimedLyrics(json("{}")))
        assertNull(ExtrasParsers.parsePlainLyrics(json("{}")))
    }

    private fun match(vararg rows: String): String? = ExtrasParsers.matchMusicVideo(
        Track(TrackId.forYouTube("song"), "Instant Crush (feat. Julian Casablancas)", listOf(Artist("Daft Punk"))),
        json("""{"contents":[${rows.joinToString(",")}]}"""),
    )

    @Test
    fun onlyTheArtistsOwnVideoStandsInForASong() {
        val official = "MUSIC_VIDEO_TYPE_OMV"
        val video = row("video", "Daft Punk - Instant Crush (Video) ft. Julian Casablancas", "Daft Punk", official)
        val fanMade = row("fan", "Instant Crush", "Daft Punk", "MUSIC_VIDEO_TYPE_UGC")
        val cover = row("cover", "Instant Crush", "Somebody Else", official)
        val otherSong = row("other", "Around the World", "Daft Punk", official)
        assertEquals("video", match(fanMade, cover, otherSong, video))
        assertNull(match(fanMade, cover, otherSong))
    }

    @Test
    fun playlistsSayWhetherTheyHoldTheSong() {
        val options = ExtrasParsers.parsePlaylistOptions(
            json(
                """{"playlists":[
                {"playlistAddToOptionRenderer":{"playlistId":"PL1","title":${runs("Road")},"containsSelectedVideos":"ALL"}},
                {"playlistAddToOptionRenderer":{"playlistId":"PL2","title":${runs("Home")},"containsSelectedVideos":"NONE"}}]}""",
            ),
        )
        assertEquals(listOf(PlaylistOption("PL1", "Road", true), PlaylistOption("PL2", "Home", false)), options)
    }
}
