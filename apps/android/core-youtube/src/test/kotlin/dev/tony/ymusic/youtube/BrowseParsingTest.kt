package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.Availability
import dev.tony.ymusic.domain.Rating
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowseParsingTest {
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private fun row(id: String, vararg columns: String) = """{"musicResponsiveListItemRenderer":{
        "playlistItemData":{"videoId":"$id"},"flexColumns":[${
        columns.joinToString { """{"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[$it]}}}""" }
    }]}}"""

    private fun text(value: String, browseId: String? = null) =
        """{"text":"$value"${browseId?.let { ""","navigationEndpoint":{"browseEndpoint":{"browseId":"$it"}}""" }.orEmpty()}}"""

    private fun more(token: String) =
        """{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"$token"}}}}"""

    @Test
    fun `a playlist takes its songs and token from its own shelf, not the suggestions`() {
        val song = row("a", text("A"), text("Band", "UCband"), text("Record", "MPREb_1"))
        val page = InnerTubeParsers.parsePlaylist(
            "VLx",
            json(
                """{"header":{"musicResponsiveHeaderRenderer":{"title":{"runs":[{"text":"Mix"}]},
                    "buttons":[
                        {"toggleButtonRenderer":{"isToggled":false,"defaultIcon":{"iconType":"MUSIC_SHUFFLE"},
                            "defaultServiceEndpoint":{"commandExecutorCommand":{}}}},
                        {"toggleButtonRenderer":{"isToggled":true,"defaultIcon":{"iconType":"BOOKMARK_BORDER"},
                            "defaultServiceEndpoint":{"likeEndpoint":{"status":"LIKE","target":{"playlistId":"PLx"}}}}}
                    ]}},
                    "sections":[
                    {"continuations":[{"nextContinuationData":{"continuation":"suggestions"}}]},
                    {"musicPlaylistShelfRenderer":{"contents":[$song,${more("rows")}]}},
                    {"musicShelfRenderer":{"contents":[${row("s", text("Suggested"), text("Other"))}]}}]}""",
            ),
        )
        assertEquals(listOf("A"), page.tracks.map { it.title })
        assertEquals("Record" to "MPREb_1", page.tracks[0].album to page.tracks[0].albumId)
        assertEquals("rows", page.continuation)
        assertEquals(true, page.saved)
    }

    @Test
    fun `later chunks end without a token`() {
        fun chunk(items: String) = InnerTubeParsers.parsePlaylistMore(
            json("""{"onResponseReceivedActions":[{"appendContinuationItemsAction":{"continuationItems":[$items]}}]}"""),
        )
        val song = row("b", text("B"), text("Band"))
        assertEquals("next", chunk("$song,${more("next")}").continuation)
        assertEquals(listOf("B"), chunk(song).tracks.map { it.title })
        assertNull(chunk(song).continuation)
    }

    @Test
    fun `songs under an artist's top result are by that artist`() {
        val results = InnerTubeParsers.parseSearch(
            json(
                """{"musicCardShelfRenderer":{"title":{"runs":[${text("Band", "UCband")}]},
                    "contents":[${row("a", text("A"), """${text("Song")},${text(" • ")},${text("4:28")}""")}]}}""",
            ),
            null,
        )
        assertEquals("Band", results.top!!.tracks.single().artistLine)
    }

    @Test
    fun `reads the rating from either like button`() {
        fun rating(overlay: String) = InnerTubeParsers.parseRating(json("""{"playerOverlays":$overlay}"""))
        assertEquals(Rating.LIKE, rating("""{"videoActionBar":{"likeStatusEntity":{"key":"k","likeStatus":"LIKE"}}}"""))
        assertEquals(Rating.INDIFFERENT, rating("""{"actions":[{"likeButtonRenderer":{"likeStatus":"INDIFFERENT"}}]}"""))
        assertNull(rating("{}"))
    }

    @Test
    fun `up next and server queue skip video counterparts inside wrappers`() {
        val payload = json(
            """{"playlistPanelRenderer":{"playlistId":"RDAMVM1","contents":[
                {"playlistPanelVideoWrapperRenderer":{
                    "primaryRenderer":{"playlistPanelVideoRenderer":{
                        "videoId":"song1","title":{"runs":[{"text":"Track 1"}]},
                        "shortBylineText":{"runs":[{"text":"Artist A"}]},"selected":false}},
                    "counterpart":[{"counterpartRenderer":{"playlistPanelVideoRenderer":{
                        "videoId":"vid1","title":{"runs":[{"text":"Track 1 (Video)"}]},
                        "shortBylineText":{"runs":[{"text":"Artist A"}]}}}}]}},
                {"playlistPanelVideoRenderer":{
                    "videoId":"song2","title":{"runs":[{"text":"Track 2"}]},
                    "shortBylineText":{"runs":[{"text":"Artist B"}]},"selected":true}}
            ]}}""",
        )

        val upNext = InnerTubeParsers.parseUpNextTracks(payload)
        assertEquals(listOf("yt:song1", "yt:song2"), upNext.map { it.id.value })

        val queue = InnerTubeParsers.parseServerQueue(payload)!!
        assertEquals(listOf("yt:song1", "yt:song2"), queue.tracks.map { it.id.value })
        assertEquals(1, queue.currentIndex)
    }

    @Test
    fun `artist page reads watchPlaylistEndpoint mix, subscribed, and topSongsPlaylistId`() {
        val page = InnerTubeParsers.parseArtist(
            "UC123",
            json(
                """{"header":{"musicImmersiveHeaderRenderer":{
                    "title":{"runs":[{"text":"Daft Punk"}]},
                    "subscriptionButton":{"subscribeButtonRenderer":{"subscribed":true}},
                    "startRadioButton":{"buttonRenderer":{"navigationEndpoint":{
                        "watchPlaylistEndpoint":{"playlistId":"RDEMabc"}}}}}},
                    "contents":{"musicShelfRenderer":{
                        "bottomEndpoint":{"browseEndpoint":{"browseId":"VLOLAK5uy_top"}},
                        "contents":[${row("s1", text("One More Time"), text("Daft Punk", "UC123"))}]}}}""",
            ),
        )
        assertEquals("RDEMabc", page.mix?.playlistId)
        assertEquals(true, page.subscribed)
        assertEquals("OLAK5uy_top", page.topSongsPlaylistId)
    }

    @Test
    fun `home shelf keeps two-row song tiles alongside browse cards`() {
        val home = InnerTubeParsers.parseHome(
            json(
                """{"musicCarouselShelfRenderer":{
                    "header":{"musicCarouselShelfBasicHeaderRenderer":{"title":{"runs":[{"text":"Listen again"}]}}},
                    "contents":[
                        {"musicTwoRowItemRenderer":{
                            "title":{"runs":[{"text":"Song Tile"}]},
                            "subtitle":{"runs":[${text("Singer", "UC1")}]},
                            "subtitleBadges":[{"musicInlineBadgeRenderer":{"icon":{"iconType":"MUSIC_EXPLICIT_BADGE"}}}],
                            "navigationEndpoint":{"watchEndpoint":{"videoId":"vid99"}}}},
                        {"musicTwoRowItemRenderer":{
                            "title":{"runs":[{"text":"Album Card"}]},
                            "navigationEndpoint":{"browseEndpoint":{"browseId":"MPREb_9"}}}}
                    ]}}""",
            ),
        )
        val shelf = home.shelves.single()
        assertEquals(listOf("Album Card"), shelf.cards.map { it.title })
        assertEquals(listOf("Song Tile"), shelf.tracks.map { it.title })
        assertEquals("Singer", shelf.tracks.single().artistLine)
        assertTrue(shelf.tracks.single().isExplicit)
    }

    @Test
    fun `responsive rows read explicit badge and display policy availability`() {
        val page = InnerTubeParsers.parseAlbum(
            "MPREb_a",
            json(
                """{"header":{"musicResponsiveHeaderRenderer":{"title":{"runs":[{"text":"LP"}]},
                    "buttons":[{"toggleButtonRenderer":{"isToggled":false,"defaultIcon":{"iconType":"BOOKMARK_BORDER"},
                        "defaultServiceEndpoint":{"likeEndpoint":{"status":"LIKE","target":{"playlistId":"OLAK5uy_a"}}}}}]}},
                    "contents":[
                        {"musicResponsiveListItemRenderer":{
                            "playlistItemData":{"videoId":"ok1"},
                            "badges":[{"musicInlineBadgeRenderer":{"icon":{"iconType":"MUSIC_EXPLICIT_BADGE"}}}],
                            "flexColumns":[{"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[{"text":"Clean? No"}]}}}]}},
                        {"musicResponsiveListItemRenderer":{
                            "playlistItemData":{"videoId":"gone1"},
                            "musicItemRendererDisplayPolicy":"MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT",
                            "flexColumns":[{"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[{"text":"Region locked"}]}}}]}},
                        {"musicResponsiveListItemRenderer":{
                            "playlistItemData":{"videoId":"prem1"},
                            "musicItemRendererDisplayPolicy":"MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT",
                            "flexColumns":[{"musicResponsiveListItemFlexColumnRenderer":{"text":{"runs":[
                                {"text":"Premium Track","navigationEndpoint":{"panelLoadingStrategy":{"requestTemplate":{"panelId":"music_premium_upsell"}}}}]}}}]}}
                    ]}""",
            ),
        )
        assertEquals(false, page.saved)
        assertEquals(3, page.tracks.size)
        assertTrue(page.tracks[0].isExplicit)
        assertEquals(Availability.AVAILABLE, page.tracks[0].availability)
        assertFalse(page.tracks[1].isExplicit)
        assertEquals(Availability.UNAVAILABLE, page.tracks[1].availability)
        assertEquals(Availability.PREMIUM, page.tracks[2].availability)
    }

    @Test
    fun `saved is null when header has only a shuffle toggle or a signed-out modal bookmark`() {
        val ownPlaylist = InnerTubeParsers.parsePlaylist(
            "VLmine",
            json(
                """{"header":{"musicResponsiveHeaderRenderer":{"title":{"runs":[{"text":"Mine"}]},
                    "buttons":[{"toggleButtonRenderer":{"isToggled":false,"defaultIcon":{"iconType":"MUSIC_SHUFFLE"},
                        "defaultServiceEndpoint":{"commandExecutorCommand":{}}}}]}}}""",
            ),
        )
        assertNull(ownPlaylist.saved)

        val signedOutAlbum = InnerTubeParsers.parseAlbum(
            "MPREb_out",
            json(
                """{"header":{"musicResponsiveHeaderRenderer":{"title":{"runs":[{"text":"LP"}]},
                    "buttons":[{"toggleButtonRenderer":{"isToggled":false,"defaultIcon":{"iconType":"BOOKMARK_BORDER"},
                        "defaultNavigationEndpoint":{"modalEndpoint":{}}}}]}}}""",
            ),
        )
        assertNull(signedOutAlbum.saved)
    }
}
