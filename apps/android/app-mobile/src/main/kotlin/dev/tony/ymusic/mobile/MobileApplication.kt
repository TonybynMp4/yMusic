package dev.tony.ymusic.mobile

import android.app.Application
import dev.tony.ymusic.auth.KeystoreSessionStore
import dev.tony.ymusic.auth.SessionRotationScheduler
import dev.tony.ymusic.auth.SessionStore
import dev.tony.ymusic.auth.TvPairingClient
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.playback.PlaybackController
import dev.tony.ymusic.playback.PlaybackHostProvider
import dev.tony.ymusic.youtube.CookieRotator
import dev.tony.ymusic.youtube.InnerTubeClient
import dev.tony.ymusic.youtube.StreamResolver
import dev.tony.ymusic.youtube.YouTubeRepository
import dev.tony.ymusic.youtube.YouTubeSession
import dev.tony.ymusic.youtube.defaultYMusicOkHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

class MobileApplication : Application(), PlaybackHostProvider {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override val okHttpClient: OkHttpClient by lazy { defaultYMusicOkHttpClient() }
    val sessionStore: SessionStore by lazy { KeystoreSessionStore(this) }
    val audioQuality = MutableStateFlow(AudioQuality.HIGH)

    val innerTubeClient: InnerTubeClient by lazy {
        InnerTubeClient(
            httpClient = okHttpClient,
            onSessionExpired = {
                appScope.launch { sessionStore.clear() }
            },
        )
    }

    override val streamResolver: StreamResolver by lazy { StreamResolver(innerTubeClient) }
    val youtubeRepository: YouTubeRepository by lazy {
        YouTubeRepository(innerTubeClient) { sessionStore.session.value }
    }
    val playbackController: PlaybackController by lazy { PlaybackController(this) }
    val tvPairingClient: TvPairingClient by lazy { TvPairingClient() }

    private val rotationScheduler: SessionRotationScheduler by lazy {
        SessionRotationScheduler(sessionStore, CookieRotator(okHttpClient))
    }

    override fun onCreate() {
        super.onCreate()
        rotationScheduler.start(appScope)
        playbackController.connect()
    }

    override fun currentSession(): YouTubeSession? = sessionStore.session.value
    override fun currentAudioQuality(): AudioQuality = audioQuality.value
}
