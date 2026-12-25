package dev.tony.ymusic.playback

import android.content.ComponentName
import android.content.Context
import android.view.SurfaceView
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import dev.tony.ymusic.domain.QueueReducer
import dev.tony.ymusic.domain.QueueState
import dev.tony.ymusic.domain.RepeatMode
import dev.tony.ymusic.domain.Track
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.guava.await
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Shared Compose-friendly playback controller backed by [YMusicMediaService].
 * Both `app-mobile` and `app-tv` observe [state] and drive playback through this class.
 */
class PlaybackController(
    private val context: Context,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _state = MutableStateFlow(PlaybackState())
    val state: StateFlow<PlaybackState> = _state.asStateFlow()

    private var mediaController: MediaController? = null
    private var positionJob: Job? = null
    private var videoView: SurfaceView? = null
    private var tracksById = LinkedHashMap<String, Track>()

    init {
        scope.launch {
            YMusicMediaService.latestLease.collect { lease ->
                _state.update { it.copy(activeLease = lease) }
            }
        }
    }

    fun connect() {
        if (mediaController != null) return
        scope.launch {
            val token = SessionToken(
                context.applicationContext,
                ComponentName(context.applicationContext, YMusicMediaService::class.java),
            )
            val controller = runCatching {
                MediaController.Builder(context.applicationContext, token).buildAsync().await()
            }.getOrNull() ?: return@launch

            mediaController = controller
            controller.addListener(playerListener)
            applyVideoView(controller)
            syncFromPlayer(controller)
            startPositionPolling(controller)
        }
    }

    fun playTracks(
        tracks: List<Track>,
        startIndex: Int = 0,
        playingFrom: String? = null,
        playlistId: String? = null,
        shuffle: Boolean = false,
    ) {
        val playable = tracks.filter { it.isPlayable }
        if (playable.isEmpty()) return
        val nextQueue = QueueReducer.replace(
            tracks = playable,
            startIndex = startIndex,
            shuffle = shuffle,
            playingFrom = playingFrom,
            playlistId = playlistId,
            repeat = _state.value.repeatMode,
        )
        tracksById = LinkedHashMap<String, Track>().apply {
            playable.forEach { put(it.id.value, it) }
        }
        _state.update { it.copy(queue = nextQueue, errorMessage = null) }

        val controller = mediaController ?: return
        val mediaItems = nextQueue.orderedTracks.map(TrackMediaMapper::toMediaItem)
        controller.setMediaItems(mediaItems, nextQueue.cursor.coerceAtLeast(0), 0L)
        controller.shuffleModeEnabled = false // QueueReducer owns shuffle ordering.
        controller.repeatMode = nextQueue.repeat.toMedia3RepeatMode()
        controller.prepare()
        controller.play()
    }

    fun playNext(track: Track) {
        if (!track.isPlayable) return
        val current = _state.value.queue
        if (current.isEmpty) {
            playTracks(listOf(track))
            return
        }
        val updated = QueueReducer.playNext(current, track)
        tracksById[track.id.value] = track
        _state.update { it.copy(queue = updated) }
        val controller = mediaController ?: return
        val insertIndex = (controller.currentMediaItemIndex + 1).coerceIn(0, controller.mediaItemCount)
        controller.addMediaItem(insertIndex, TrackMediaMapper.toMediaItem(track))
    }

    fun addToQueue(tracks: List<Track>) {
        val playable = tracks.filter { it.isPlayable }
        if (playable.isEmpty()) return
        val current = _state.value.queue
        if (current.isEmpty) {
            playTracks(playable)
            return
        }
        val updated = QueueReducer.addToQueue(current, playable)
        playable.forEach { tracksById[it.id.value] = it }
        _state.update { it.copy(queue = updated) }
        val controller = mediaController ?: return
        controller.addMediaItems(playable.map(TrackMediaMapper::toMediaItem))
    }

    /** Adds [tracks] to a shuffled queue, mixed in with the songs still to come. */
    fun addShuffled(tracks: List<Track>) {
        val playable = tracks.filter { it.isPlayable }
        val current = _state.value.queue
        if (playable.isEmpty()) return
        if (current.isEmpty) {
            playTracks(playable, shuffle = true)
            return
        }
        val updated = QueueReducer.addShuffled(current, playable)
        playable.forEach { tracksById[it.id.value] = it }
        _state.update { it.copy(queue = updated) }
        val controller = mediaController ?: return
        val upcoming = updated.orderedTracks.drop(updated.cursor + 1)
        controller.replaceMediaItems(
            updated.cursor + 1,
            controller.mediaItemCount,
            upcoming.map(TrackMediaMapper::toMediaItem),
        )
    }

    fun jumpTo(index: Int) {
        val controller = mediaController ?: return
        if (index !in 0 until controller.mediaItemCount) return
        controller.seekToDefaultPosition(index)
        controller.play()
    }

    fun removeAt(index: Int) {
        val updated = QueueReducer.removeAt(_state.value.queue, index)
        _state.update { it.copy(queue = updated) }
        val controller = mediaController ?: return
        if (index in 0 until controller.mediaItemCount) {
            controller.removeMediaItem(index)
        }
    }

    fun move(fromIndex: Int, toIndex: Int) {
        val updated = QueueReducer.move(_state.value.queue, fromIndex, toIndex)
        _state.update { it.copy(queue = updated) }
        val controller = mediaController ?: return
        if (fromIndex in 0 until controller.mediaItemCount && toIndex in 0 until controller.mediaItemCount) {
            controller.moveMediaItem(fromIndex, toIndex)
        }
    }

    fun togglePlayPause() {
        val controller = mediaController ?: return
        if (controller.isPlaying) controller.pause() else controller.play()
    }

    fun seekTo(positionMs: Long) {
        val controller = mediaController ?: return
        controller.seekTo(positionMs.coerceAtLeast(0L))
        _state.update { it.copy(positionMs = positionMs.coerceAtLeast(0L)) }
    }

    fun next() {
        val controller = mediaController ?: return
        if (controller.hasNextMediaItem()) {
            controller.seekToNextMediaItem()
        }
    }

    fun previous() {
        val controller = mediaController ?: return
        if (controller.currentPosition > 3_000L) {
            controller.seekTo(0L)
        } else if (controller.hasPreviousMediaItem()) {
            controller.seekToPreviousMediaItem()
        }
    }

    fun toggleShuffle() {
        val updated = QueueReducer.toggleShuffle(_state.value.queue)
        _state.update { it.copy(queue = updated) }
        reloadItems(updated, resumePlayback = mediaController?.playWhenReady ?: false)
    }

    /**
     * Re-opens the current queue's streams at the same position. Needed after a playback
     * error (which leaves the player idle) and after changing audio quality so two formats
     * are not mixed within one song.
     */
    fun reload(resumePlayback: Boolean = mediaController?.playWhenReady ?: false) {
        val queue = _state.value.queue
        if (queue.isEmpty) return
        _state.update { it.copy(errorMessage = null) }
        reloadItems(queue, resumePlayback = resumePlayback)
    }

    /** Alias for [reload] keeping the current play/pause state. */
    fun reloadStreams() = reload()

    private fun reloadItems(queue: QueueState, resumePlayback: Boolean) {
        val controller = mediaController ?: return
        val currentPos = controller.currentPosition.coerceAtLeast(0L)
        controller.setMediaItems(
            queue.orderedTracks.map(TrackMediaMapper::toMediaItem),
            queue.cursor.coerceAtLeast(0),
            currentPos,
        )
        controller.prepare()
        controller.playWhenReady = resumePlayback
    }

    /**
     * Shows the current video in [view], or none with null, which also stops downloading the
     * picture. The view must be gone from the controller before it is destroyed.
     */
    fun showVideoIn(view: SurfaceView?) {
        videoView = view
        mediaController?.let(::applyVideoView)
    }

    private fun applyVideoView(controller: MediaController) {
        controller.trackSelectionParameters = controller.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, videoView == null)
            .build()
        controller.setVideoSurfaceView(videoView)
    }

    fun cycleRepeat() {
        val updated = QueueReducer.cycleRepeat(_state.value.queue)
        _state.update { it.copy(queue = updated) }
        mediaController?.repeatMode = updated.repeat.toMedia3RepeatMode()
    }

    fun clearQueue() {
        _state.update {
            it.copy(
                queue = QueueReducer.clear(it.queue),
                isPlaying = false,
                positionMs = 0L,
                durationMs = 0L,
                bufferedMs = 0L,
                errorMessage = null,
            )
        }
        mediaController?.clearMediaItems()
    }

    fun clearError() {
        _state.update { it.copy(errorMessage = null) }
    }

    fun release() {
        positionJob?.cancel()
        positionJob = null
        mediaController?.removeListener(playerListener)
        mediaController?.release()
        mediaController = null
    }

    private fun startPositionPolling(controller: MediaController) {
        positionJob?.cancel()
        positionJob = scope.launch {
            while (isActive) {
                if (controller.isPlaying || controller.playbackState == Player.STATE_BUFFERING) {
                    _state.update {
                        it.copy(
                            positionMs = controller.currentPosition.coerceAtLeast(0L),
                            durationMs = controller.duration.coerceAtLeast(0L),
                        )
                    }
                }
                // Loading goes on while paused.
                _state.update { it.copy(bufferedMs = controller.bufferedPosition.coerceAtLeast(0L)) }
                delay(500L)
            }
        }
    }

    private val playerListener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            syncFromPlayer(player)
        }

        override fun onPlayerError(error: PlaybackException) {
            _state.update {
                it.copy(
                    isPlaying = false,
                    isBuffering = false,
                    errorMessage = error.cause?.message ?: error.message ?: "Playback failed",
                )
            }
        }
    }

    private fun syncFromPlayer(player: Player) {
        val itemCount = player.mediaItemCount
        val currentIndex = player.currentMediaItemIndex.takeIf { it in 0 until itemCount } ?: -1
        val currentQueue = _state.value.queue
        val updatedQueue = if (itemCount == currentQueue.order.size && currentIndex >= 0) {
            currentQueue.copy(cursor = currentIndex)
        } else if (itemCount > 0) {
            val reconstructed = (0 until itemCount).mapNotNull { idx ->
                val mediaItem: MediaItem = player.getMediaItemAt(idx)
                tracksById[mediaItem.mediaId] ?: TrackMediaMapper.fromMediaItem(mediaItem)
            }
            if (reconstructed.isNotEmpty()) {
                QueueState(
                    items = reconstructed,
                    order = reconstructed.indices.toList(),
                    cursor = currentIndex.coerceIn(0, reconstructed.lastIndex),
                    shuffle = currentQueue.shuffle,
                    repeat = currentQueue.repeat,
                    playingFrom = currentQueue.playingFrom,
                    playlistId = currentQueue.playlistId,
                )
            } else {
                currentQueue
            }
        } else {
            currentQueue
        }

        _state.update {
            it.copy(
                queue = updatedQueue,
                isPlaying = player.isPlaying,
                isBuffering = player.playbackState == Player.STATE_BUFFERING,
                positionMs = player.currentPosition.coerceAtLeast(0L),
                durationMs = player.duration.coerceAtLeast(0L),
                bufferedMs = player.bufferedPosition.coerceAtLeast(0L),
                videoAspect = player.videoSize
                    .takeIf { size -> size.width > 0 && size.height > 0 }
                    ?.let { size -> size.width * size.pixelWidthHeightRatio / size.height },
            )
        }
    }

    private fun RepeatMode.toMedia3RepeatMode(): Int = when (this) {
        RepeatMode.OFF -> Player.REPEAT_MODE_OFF
        RepeatMode.ALL -> Player.REPEAT_MODE_ALL
        RepeatMode.ONE -> Player.REPEAT_MODE_ONE
    }
}
