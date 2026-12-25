package dev.tony.ymusic.tv

import dev.tony.ymusic.auth.PairingOffer
import dev.tony.ymusic.auth.TvPairingClient
import dev.tony.ymusic.tv.data.PairingState
import dev.tony.ymusic.tv.data.PairingViewModel
import dev.tony.ymusic.youtube.AccountProfile
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.net.ConnectException
import java.net.Socket

@OptIn(ExperimentalCoroutinesApi::class)
class PairingViewModelTest {
    private val store = MemorySessionStore()
    private val model = PairingViewModel(store, "Living room") { AccountProfile("Ada", avatarUrl = "https://x/a") }

    @Before
    fun setUp() = Dispatchers.setMain(Dispatchers.Unconfined)

    @After
    fun tearDown() {
        model.stop()
        Dispatchers.resetMain()
    }

    private suspend fun offerAfter(previous: PairingOffer? = null): PairingOffer = withTimeout(5_000) {
        val state = model.state.first {
            it is PairingState.Failed || (it is PairingState.Waiting && it.offer != previous)
        }
        assumeTrue("needs a LAN address", state is PairingState.Waiting)
        (state as PairingState.Waiting).offer
    }

    private fun isListening(offer: PairingOffer) = try {
        Socket(offer.host, offer.port).close()
        true
    } catch (_: ConnectException) {
        false
    }

    /** A closed socket lingers until the thread blocked in accept() has woken up. */
    private suspend fun waitUntilClosed(offer: PairingOffer) = withTimeout(2_000) {
        while (isListening(offer)) delay(10)
    }

    @Test
    fun `signs in with the session the phone sends`() = runBlocking {
        model.start()
        val offer = offerAfter()
        TvPairingClient().pushSession(offer, YouTubeSession("SAPISID=tv"))
        val done = withTimeout(5_000) { model.state.first { it is PairingState.Done } }
        assertEquals(PairingState.Done("Ada", "https://x/a"), done)
        assertEquals("SAPISID=tv", store.session.value?.cookieHeader)
        assertEquals("Ada", store.session.value?.accountName)
    }

    @Test
    fun `a new code replaces the old one and keeps listening`() = runBlocking {
        model.start()
        val first = offerAfter()
        model.start()
        val second = offerAfter(first)
        assertNotEquals(first.code, second.code)
        waitUntilClosed(first)
        assertTrue(isListening(second))
        model.stop()
        waitUntilClosed(second)
    }
}
