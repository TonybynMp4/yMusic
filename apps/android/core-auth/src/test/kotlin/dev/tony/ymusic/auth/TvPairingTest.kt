package dev.tony.ymusic.auth

import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.AEADBadTagException

class TvPairingTest {
    @Test
    fun pairingOfferRoundTripsThroughUri() {
        val offer = PairingOffer(
            host = "192.168.1.42",
            port = 45678,
            keyBase64Url = PairingCrypto.generateKeyBase64Url(),
            code = "K7M2PQ",
            deviceName = "Living Room TV",
        )
        val parsed = PairingOffer.parse(offer.toUri())
        assertEquals(offer, parsed)
    }

    @Test
    fun pairingCryptoRejectsWrongCodeAad() {
        val offer = PairingOffer(
            host = "127.0.0.1",
            port = 8080,
            keyBase64Url = PairingCrypto.generateKeyBase64Url(),
            code = "ABC123",
        )
        val session = YouTubeSession(
            cookieHeader = "SAPISID=secret; __Secure-1PSIDTS=ts1",
            pageId = "1234567890",
            isPremium = true,
            // Pin timestamp so serialization within the same millisecond never flakes.
            updatedAtMs = 1L,
        )
        val payload = PairingCrypto.encryptSession(session, offer)
        assertEquals(session, PairingCrypto.decryptSession(payload, offer))

        val tamperedOffer = offer.copy(code = "XYZ999")
        assertThrows(AEADBadTagException::class.java) {
            PairingCrypto.decryptSession(payload, tamperedOffer)
        }
    }

    @Test
    fun serverAndClientTransferDedicatedSessionOverLoopback() = runTest {
        val server = TvPairingServer()
        val offer = server.start(this, deviceName = "Test TV", hostOverride = "127.0.0.1")
        val client = TvPairingClient()

        assertTrue(client.checkReachable(offer))

        val tvSession = YouTubeSession(
            cookieHeader = "SAPISID=tv_only_token; __Secure-1PSIDTS=tv_ts",
            visitorData = "Cgt0ZXN0",
            pageId = "brand-123",
            isPremium = true,
        )
        val receivedDeferred = async { server.awaitSession() }
        client.pushSession(offer, tvSession)
        val received = receivedDeferred.await()

        assertNotNull(received)
        assertEquals(tvSession.cookieHeader, received.cookieHeader)
        assertEquals(tvSession.pageId, received.pageId)
        assertEquals(true, received.isPremium)
    }
}
