package dev.tony.ymusic.tv

import android.app.Application
import dev.tony.ymusic.auth.KeystoreSessionStore
import dev.tony.ymusic.auth.SessionRotationScheduler
import dev.tony.ymusic.auth.SessionStore
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.playback.PlaybackController
import dev.tony.ymusic.playback.PlaybackHostProvider
import dev.tony.ymusic.tv.data.accountKey
import dev.tony.ymusic.tv.playback.PlayerActions
import dev.tony.ymusic.youtube.CookieRotator
import dev.tony.ymusic.youtube.InnerTubeClient
import dev.tony.ymusic.youtube.StreamResolver
import dev.tony.ymusic.youtube.YouTubeRepository
import dev.tony.ymusic.youtube.YouTubeSession
import dev.tony.ymusic.youtube.defaultYMusicOkHttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

open class TvApplication : Application(), PlaybackHostProvider {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override val okHttpClient: OkHttpClient by lazy { createHttpClient() }
    val sessionStore: SessionStore by lazy { createSessionStore() }
    private val settings by lazy { getSharedPreferences("settings", MODE_PRIVATE) }
    private val _audioQuality by lazy { MutableStateFlow(readAudioQuality()) }
    val audioQuality: StateFlow<AudioQuality> get() = _audioQuality

    /** Changes only when a different account signs in or the current one signs out. */
    val account: Flow<String?> by lazy { sessionStore.session.map(::accountKey).distinctUntilChanged() }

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

    val playerActions: PlayerActions by lazy {
        PlayerActions(appScope, youtubeRepository, playbackController) { currentSession()?.hasAuthCookies() == true }
    }

    private val rotationScheduler: SessionRotationScheduler by lazy {
        SessionRotationScheduler(sessionStore, CookieRotator(okHttpClient))
    }

    override fun onCreate() {
        super.onCreate()
        rotationScheduler.start(appScope)
        playbackController.connect()
    }

    /** Replaced in tests, which have no network or Android Keystore. */
    protected open fun createHttpClient(): OkHttpClient = defaultYMusicOkHttpClient(preferIpv4 = true)
    protected open fun createSessionStore(): SessionStore = KeystoreSessionStore(this)

    fun setAudioQuality(quality: AudioQuality) {
        if (quality == _audioQuality.value) return
        _audioQuality.value = quality
        settings.edit().putString(KEY_AUDIO_QUALITY, quality.name).apply()
        // The player reads the quality each time it opens a stream, so the song in progress
        // has to be opened again instead of continuing into a different file.
        playbackController.reload()
    }

    fun signOut() {
        playerActions.forgetRatings()
        appScope.launch { sessionStore.clear() }
    }

    private fun readAudioQuality(): AudioQuality =
        settings.getString(KEY_AUDIO_QUALITY, null)
            ?.let { saved -> AudioQuality.entries.firstOrNull { it.name == saved } }
            ?: AudioQuality.HIGH

    override fun currentSession(): YouTubeSession? = sessionStore.session.value
    override fun currentAudioQuality(): AudioQuality = audioQuality.value

    private companion object {
        const val KEY_AUDIO_QUALITY = "audio_quality"
    }
}
