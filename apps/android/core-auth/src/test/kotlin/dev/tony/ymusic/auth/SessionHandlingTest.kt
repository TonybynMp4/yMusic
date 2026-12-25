package dev.tony.ymusic.auth

import dev.tony.ymusic.youtube.CookieRotator
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SessionHandlingTest {
    @Test
    fun primaryAccountHasNoPageId() {
        assertNull(WebViewCookieHelper.pageIdFrom(ExtractedYtCfg(dataSyncId = "user||")))
        assertNull(WebViewCookieHelper.pageIdFrom(null))
    }

    @Test
    fun brandAccountPageIdComesFromEitherField() {
        assertEquals("brand", WebViewCookieHelper.pageIdFrom(ExtractedYtCfg(dataSyncId = "brand||user")))
        assertEquals("page", WebViewCookieHelper.pageIdFrom(ExtractedYtCfg(delegatedSessionId = "page")))
    }

    @Test
    fun signingOutDuringARotationStaysSignedOut() = runBlocking {
        val store = MemorySessionStore(YouTubeSession(cookieHeader = "SAPISID=a; SIDCC=old"))
        val answered = CompletableDeferred<Unit>()
        val client = respondingClient {
            runBlocking { store.clear() }
            answered.complete(Unit)
        }
        val scope = CoroutineScope(Dispatchers.Default + Job())
        SessionRotationScheduler(store, CookieRotator(client)).start(scope)
        withTimeout(5_000) { answered.await() }
        delay(200)
        scope.cancel()
        assertNull(store.session.value)
    }

    @Test
    fun rotationKeepsTheRestOfTheSession() = runBlocking {
        val store = MemorySessionStore(YouTubeSession(cookieHeader = "SAPISID=a; SIDCC=old", accountName = "Name"))
        val scope = CoroutineScope(Dispatchers.Default + Job())
        SessionRotationScheduler(store, CookieRotator(respondingClient {})).start(scope)
        withTimeout(5_000) {
            while (store.session.value?.cookieHeader != "SAPISID=a; SIDCC=new") delay(10)
        }
        scope.cancel()
        assertEquals("Name", store.session.value?.accountName)
    }

    private fun respondingClient(onRequest: () -> Unit): OkHttpClient =
        OkHttpClient.Builder().addInterceptor(
            Interceptor { chain ->
                onRequest()
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .addHeader("Set-Cookie", "SIDCC=new; Path=/")
                    .body("".toResponseBody())
                    .build()
            },
        ).build()

    private class MemorySessionStore(initial: YouTubeSession?) : SessionStore {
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
}
