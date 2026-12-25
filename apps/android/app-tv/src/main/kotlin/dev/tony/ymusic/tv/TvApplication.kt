package dev.tony.ymusic.tv

import android.app.Application
import android.content.pm.ApplicationInfo
import dev.tony.ymusic.auth.KeystoreSessionStore
import dev.tony.ymusic.auth.SessionRotationScheduler
import dev.tony.ymusic.auth.SessionStore
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.playback.PlaybackController
import dev.tony.ymusic.playback.PlaybackHostProvider
import dev.tony.ymusic.playback.VideoHost
import dev.tony.ymusic.tv.data.accountKey
import dev.tony.ymusic.tv.data.WatchPages
import dev.tony.ymusic.tv.playback.PlayerActions
import dev.tony.ymusic.tv.playback.WatchHistory
import dev.tony.ymusic.youtube.CookieRotator
import dev.tony.ymusic.youtube.InnerTubeClient
import dev.tony.ymusic.youtube.PlayReports
import dev.tony.ymusic.youtube.StreamResolver
import dev.tony.ymusic.youtube.YouTubeExtras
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
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

data class PlayerOptions(
    /** Plays the music video of a song, where it has one. */
    val videoOn: Boolean = false,
    /** The tallest picture to load. */
    val videoHeight: Int = 1080,
    /** Keeps adding similar songs at the end of the queue. */
    val autoplay: Boolean = true,
    /** Puts songs in the account's YouTube history. */
    val saveHistory: Boolean = true,
    /** Names the format and bitrate under the song. */
    val showStats: Boolean = false,
)

open class TvApplication : Application(), PlaybackHostProvider {
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override val okHttpClient: OkHttpClient by lazy { createHttpClient() }
    val sessionStore: SessionStore by lazy { createSessionStore() }
    private val settings by lazy { getSharedPreferences("settings", MODE_PRIVATE) }
    private val _audioQuality by lazy { MutableStateFlow(readAudioQuality()) }
    val audioQuality: StateFlow<AudioQuality> get() = _audioQuality
    private val _options by lazy { MutableStateFlow(readOptions()) }
    val options: StateFlow<PlayerOptions> get() = _options

    /** Changes only when a different account signs in or the current one signs out. */
    val account: Flow<String?> by lazy { sessionStore.session.map(::accountKey).distinctUntilChanged() }

    /** Counts what was saved to or removed from the library here, so that the Library tab reloads. */
    val libraryChanges = MutableStateFlow(0)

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
    val extras: YouTubeExtras by lazy { YouTubeExtras(innerTubeClient) { sessionStore.session.value } }
    val watchPages: WatchPages by lazy {
        WatchPages(extras) { options.value.videoHeight.takeIf { options.value.videoOn } }
    }
    override val videoHost: VideoHost get() = watchPages
    val playbackController: PlaybackController by lazy { PlaybackController(this) }

    val playerActions: PlayerActions by lazy {
        PlayerActions(
            appScope,
            youtubeRepository,
            extras,
            watchPages,
            playbackController,
            options,
            libraryChanges,
        ) { currentSession()?.hasAuthCookies() == true }
    }

    private val watchHistory by lazy {
        WatchHistory(appScope, PlayReports(innerTubeClient), ::currentSession, { options.value.saveHistory })
    }

    private val rotationScheduler: SessionRotationScheduler by lazy {
        SessionRotationScheduler(sessionStore, CookieRotator(okHttpClient))
    }

    override fun onCreate() {
        super.onCreate()
        rotationScheduler.start(appScope)
        playbackController.connect()
        appScope.launch { playbackController.state.collect(watchHistory::onState) }
        // YouTube's answers about a song hold the account's rating of it.
        appScope.launch { account.drop(1).collect { watchPages.clear() } }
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

    fun setOptions(options: PlayerOptions) {
        val before = _options.value
        if (options == before) return
        _options.value = options
        settings.edit()
            .putBoolean(KEY_VIDEO_ON, options.videoOn)
            .putInt(KEY_VIDEO_HEIGHT, options.videoHeight)
            .putBoolean(KEY_AUTOPLAY, options.autoplay)
            .putBoolean(KEY_SAVE_HISTORY, options.saveHistory)
            .putBoolean(KEY_SHOW_STATS, options.showStats)
            .apply()
        val pictureChanged = options.videoOn != before.videoOn ||
            (options.videoOn && options.videoHeight != before.videoHeight)
        if (pictureChanged) playbackController.reload()
    }

    /** Development shouldn't fill anyone's history, so there the setting starts off. */
    private val isDebugBuild get() = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0

    private fun readOptions() = PlayerOptions().let { default ->
        PlayerOptions(
            videoOn = settings.getBoolean(KEY_VIDEO_ON, default.videoOn),
            videoHeight = settings.getInt(KEY_VIDEO_HEIGHT, default.videoHeight),
            autoplay = settings.getBoolean(KEY_AUTOPLAY, default.autoplay),
            saveHistory = settings.getBoolean(KEY_SAVE_HISTORY, !isDebugBuild),
            showStats = settings.getBoolean(KEY_SHOW_STATS, default.showStats),
        )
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
        const val KEY_VIDEO_ON = "video_on"
        const val KEY_VIDEO_HEIGHT = "video_height"
        const val KEY_AUTOPLAY = "autoplay"
        const val KEY_SAVE_HISTORY = "save_history"
        const val KEY_SHOW_STATS = "show_stats"
    }
}
