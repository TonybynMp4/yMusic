package dev.tony.ymusic.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class QueueReducerTest {
    private fun track(id: String, available: Boolean = true): Track = Track(
        id = TrackId.forYouTube(id),
        title = "Song $id",
        artists = listOf(Artist("Artist $id")),
        availability = if (available) Availability.AVAILABLE else Availability.UNAVAILABLE,
    )

    @Test
    fun replaceFiltersUnavailableTracksAndSetsCursor() {
        val state = QueueReducer.replace(
            tracks = listOf(track("a"), track("b", available = false), track("c")),
            startIndex = 1,
        )
        assertEquals(2, state.items.size)
        assertEquals(TrackId.forYouTube("c"), state.current?.id)
    }

    @Test
    fun playNextInsertsRightAfterCurrent() {
        val initial = QueueReducer.replace(listOf(track("a"), track("b")))
        val updated = QueueReducer.playNext(initial, track("x"))
        assertEquals(
            listOf("yt:a", "yt:x", "yt:b"),
            updated.orderedTracks.map { it.id.value },
        )
        assertEquals("yt:a", updated.current?.id?.value)
    }

    @Test
    fun addShuffledMixesIntoWhatIsStillToCome() {
        val initial = QueueReducer.replace((1..5).map { track("$it") }, shuffle = true, random = Random(1))
        val playing = QueueReducer.advance(initial)
        val updated = QueueReducer.addShuffled(playing, (6..30).map { track("$it") }, Random(2))
        assertEquals(playing.order.take(2), updated.order.take(2))
        assertEquals(playing.current, updated.current)
        assertEquals((0 until 30).toList(), updated.order.sorted())
        assertFalse(updated.order.subList(2, 5).all { it < 5 })
    }

    @Test
    fun toggleShuffleKeepsCurrentTrackFirstAndRestoresOrder() {
        val tracks = listOf(track("1"), track("2"), track("3"), track("4"))
        val initial = QueueReducer.replace(tracks, startIndex = 2)
        val shuffled = QueueReducer.toggleShuffle(initial, Random(42))
        assertTrue(shuffled.shuffle)
        assertEquals(0, shuffled.cursor)
        assertEquals("yt:3", shuffled.current?.id?.value)

        val unshuffled = QueueReducer.toggleShuffle(shuffled)
        assertFalse(unshuffled.shuffle)
        assertEquals("yt:3", unshuffled.current?.id?.value)
        assertEquals(listOf("yt:1", "yt:2", "yt:3", "yt:4"), unshuffled.orderedTracks.map { it.id.value })
    }

    @Test
    fun repeatOneKeepsCursorOnAutoAdvanceButMovesOnManual() {
        val state = QueueReducer.replace(
            tracks = listOf(track("a"), track("b")),
            repeat = RepeatMode.ONE,
        )
        assertEquals("yt:a", QueueReducer.advance(state, manual = false).current?.id?.value)
        assertEquals("yt:b", QueueReducer.advance(state, manual = true).current?.id?.value)
    }

    @Test
    fun streamLeaseChecksSafetyMargin() {
        val now = 1_000_000L
        val expiringSoon = StreamLease(
            trackId = TrackId.forYouTube("a"),
            url = "https://example.com/a",
            expiresAtMs = now + STREAM_LEASE_SAFETY_MARGIN_MS - 1,
        )
        val fresh = expiringSoon.copy(expiresAtMs = now + STREAM_LEASE_SAFETY_MARGIN_MS + 10_000)
        val local = expiringSoon.copy(expiresAtMs = null)

        assertFalse(expiringSoon.isUsable(now))
        assertTrue(fresh.isUsable(now))
        assertTrue(local.isUsable(now))
        assertNull(TrackId.forLocal("abc").videoId)
    }
}
