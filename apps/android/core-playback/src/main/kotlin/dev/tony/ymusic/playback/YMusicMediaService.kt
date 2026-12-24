package dev.tony.ymusic.playback

import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.youtube.StreamResolver
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient

/**
 * Implemented by the Android [android.app.Application] in both `app-mobile` and `app-tv`
 * so [YMusicMediaService] gets the shared HTTP client, session, and stream resolver
 * without needing a DI framework.
 */
interface PlaybackHostProvider {
    val okHttpClient: OkHttpClient
    val streamResolver: StreamResolver
    fun currentSession(): YouTubeSession?
    fun currentAudioQuality(): AudioQuality
}

@OptIn(UnstableApi::class)
class YMusicMediaService : MediaLibraryService() {
    private var player: ExoPlayer? = null
    private var mediaLibrarySession: MediaLibrarySession? = null
    private var dataSourceGraph: YMusicDataSourceGraph? = null

    override fun onCreate() {
        super.onCreate()
        val host = application as? PlaybackHostProvider
            ?: error("Application must implement PlaybackHostProvider to use YMusicMediaService")

        val graph = YMusicDataSourceGraph(
            context = this,
            httpClient = host.okHttpClient,
            streamResolver = host.streamResolver,
            sessionProvider = host::currentSession,
            qualityProvider = host::currentAudioQuality,
            onLeaseResolved = { lease -> _latestLease.value = lease },
        )
        dataSourceGraph = graph

        val audioAttributes = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        val exoPlayer = ExoPlayer.Builder(this)
            .setMediaSourceFactory(DefaultMediaSourceFactory(graph.dataSourceFactory))
            .setAudioAttributes(audioAttributes, true)
            .setHandleAudioBecomingNoisy(true)
            .build()

        exoPlayer.addListener(object : Player.Listener {
            override fun onPlayerError(error: PlaybackException) {
                val failedVideoId = exoPlayer.currentMediaItem?.localConfiguration?.uri
                    ?.let(TrackMediaMapper::videoIdFromUri)
                if (failedVideoId != null) {
                    graph.invalidateLease(failedVideoId)
                }
            }
        })

        player = exoPlayer
        mediaLibrarySession = MediaLibrarySession.Builder(
            this,
            exoPlayer,
            object : MediaLibrarySession.Callback {},
        ).build()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? =
        mediaLibrarySession

    override fun onTaskRemoved(rootIntent: Intent?) {
        val p = player
        if (p == null || !p.playWhenReady || p.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        mediaLibrarySession?.run {
            player.release()
            release()
        }
        mediaLibrarySession = null
        player = null
        dataSourceGraph?.release()
        dataSourceGraph = null
        super.onDestroy()
    }

    companion object {
        private val _latestLease = MutableStateFlow<StreamLease?>(null)
        val latestLease: StateFlow<StreamLease?> = _latestLease.asStateFlow()
    }
}
