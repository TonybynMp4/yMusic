package dev.tony.ymusic.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.IOException

class RetryRefusedTest {
    private class Refused : IOException()

    private var opens = 0
    private var refusals = 0

    private fun run(open: () -> Int) = retryRefused({ it is Refused }, { refusals++ }) {
        opens++
        open()
    }

    @Test
    fun refusedStreamIsRetriedUntilItSucceeds() {
        assertEquals(7, run { if (opens < 3) throw Refused() else 7 })
        assertEquals(2, refusals)
    }

    @Test
    fun givesUpAfterMaxRetries() {
        assertThrows(Refused::class.java) { run { throw Refused() } }
        assertEquals(4, opens)
    }

    @Test
    fun nonRefusalErrorsAreNotRetried() {
        assertThrows(IOException::class.java) { run { throw IOException("offline") } }
        assertEquals(1, opens)
        assertEquals(0, refusals)
    }
}
