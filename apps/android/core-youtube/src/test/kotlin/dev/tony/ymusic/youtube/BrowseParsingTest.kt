package dev.tony.ymusic.youtube

import dev.tony.ymusic.domain.Rating
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
                """{"sections":[
                    {"continuations":[{"nextContinuationData":{"continuation":"suggestions"}}]},
                    {"musicPlaylistShelfRenderer":{"contents":[$song,${more("rows")}]}},
                    {"musicShelfRenderer":{"contents":[${row("s", text("Suggested"), text("Other"))}]}}]}""",
            ),
        )
        assertEquals(listOf("A"), page.tracks.map { it.title })
        assertEquals("Record" to "MPREb_1", page.tracks[0].album to page.tracks[0].albumId)
        assertEquals("rows", page.continuation)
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
}
