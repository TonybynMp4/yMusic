package dev.tony.ymusic.tv

import dev.tony.ymusic.tv.playback.ListenedSegments
import dev.tony.ymusic.tv.ui.backdropColor
import dev.tony.ymusic.tv.ui.currentLine
import dev.tony.ymusic.youtube.LyricLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class ListenedSegmentsTest {
    private val segments = ListenedSegments()

    @Test
    fun `a seek splits what was heard`() {
        segments.update(0, true, 0)
        segments.update(5_000, true, 5_000)
        segments.update(60_000, true, 5_500)
        segments.update(62_000, true, 7_500)
        assertEquals(listOf(0L..5_000L, 60_000L..62_000L), segments.take())
    }

    @Test
    fun `each report carries on from the last one`() {
        segments.update(0, true, 0)
        segments.update(10_000, true, 10_000)
        assertEquals(listOf(0L..10_000L), segments.take())
        segments.update(12_000, true, 12_000)
        assertEquals(listOf(10_000L..12_000L), segments.take())
    }

    @Test
    fun `a pause is not listened to`() {
        segments.update(0, true, 0)
        segments.update(3_000, false, 3_000)
        segments.update(3_000, true, 60_000)
        segments.update(4_000, true, 61_000)
        assertEquals(listOf(0L..3_000L, 3_000L..4_000L), segments.take())
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = android.app.Application::class, sdk = [34])
class PlayerLooksTest {
    @Test
    fun `the line being sung is the last one that has started`() {
        val lines = listOf(LyricLine("a", 5_000), LyricLine("b", 9_000), LyricLine("c", 14_000))
        assertEquals(-1, currentLine(lines, 0))
        assertEquals(0, currentLine(lines, 6_000))
        assertEquals(1, currentLine(lines, 9_000))
        assertEquals(2, currentLine(lines, 60_000))
    }

    @Test
    fun `the backdrop takes the artwork's colour, dark enough for white text`() {
        val color = checkNotNull(backdropColor(IntArray(90) { 0xFFFFFFFF.toInt() } + IntArray(10) { 0xFFFF0000.toInt() }))
        val (red, green, blue) = listOf(16, 8, 0).map { (color shr it) and 0xFF }
        assertTrue(red > green && red > blue && red < 170)
        assertNull(backdropColor(IntArray(0)))
    }
}
