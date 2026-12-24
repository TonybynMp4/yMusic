package dev.tony.ymusic.tv.playback

import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import dev.tony.ymusic.playback.PlaybackController
import dev.tony.ymusic.tv.data.attempt
import dev.tony.ymusic.youtube.YouTubeRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

const val SEEK_STEP_MS = 10_000L

/**
 * The index of `tracks[index]` once unplayable songs are dropped, which is what
 * [PlaybackController.playTracks] counts in. Null when that song can't play.
 */
fun playableIndex(tracks: List<Track>, index: Int): Int? {
    val track = tracks.getOrNull(index) ?: return null
    if (!track.isPlayable) return null
    return tracks.take(index).count { it.isPlayable }
}

/** What the remote can do to playback, shared by every screen and the media keys. */
class PlayerActions(
    private val scope: CoroutineScope,
    private val repository: YouTubeRepository,
    private val controller: PlaybackController,
    private val isSignedIn: () -> Boolean,
) {
    private val _messages = MutableSharedFlow<String>(
        extraBufferCapacity = 4,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    /** Ratings given on this TV. YouTube's own rating of a song isn't in the pages the core parses. */
    private val _ratings = MutableStateFlow<Map<TrackId, Rating>>(emptyMap())
    val ratings: StateFlow<Map<TrackId, Rating>> = _ratings.asStateFlow()

    /** The player reports a lease when it opens a song, including the next one while it preloads. */
    private val _leases = MutableStateFlow<Map<TrackId, StreamLease>>(emptyMap())
    val leases: StateFlow<Map<TrackId, StreamLease>> = _leases.asStateFlow()

    private var radioJob: Job? = null

    init {
        scope.launch {
            controller.state.map { it.activeLease }.filterNotNull().distinctUntilChanged().collect { lease ->
                _leases.update { known ->
                    ((known - lease.trackId) + (lease.trackId to lease)).entries.toList()
                        .takeLast(MAX_LEASES).associate { it.toPair() }
                }
            }
        }
        scope.launch {
            controller.state.map { it.errorMessage }.distinctUntilChanged().filterNotNull().collect {
                val title = controller.state.value.currentTrack?.title
                say(if (title != null) "Can't play $title" else "Playback failed")
            }
        }
    }

    fun say(message: String) {
        _messages.tryEmit(message)
    }

    fun playList(
        tracks: List<Track>,
        index: Int = 0,
        playingFrom: String? = null,
        playlistId: String? = null,
    ): Boolean {
        val start = playableIndex(tracks, index)
        if (start == null) {
            say("This song isn't available")
            return false
        }
        radioJob?.cancel()
        controller.playTracks(tracks, start, playingFrom, playlistId)
        return true
    }

    /** Plays from the first playable song. */
    fun playAll(tracks: List<Track>, playingFrom: String?, playlistId: String? = null): Boolean =
        playList(tracks, tracks.indexOfFirst { it.isPlayable }, playingFrom, playlistId)

    fun shuffleAll(tracks: List<Track>, playingFrom: String?, playlistId: String? = null): Boolean {
        val playable = tracks.filter { it.isPlayable }
        if (playable.isEmpty()) {
            say("Nothing here can be played")
            return false
        }
        radioJob?.cancel()
        controller.playTracks(playable, playable.indices.random(), playingFrom, playlistId, shuffle = true)
        return true
    }

    /** Plays one song at once, then fills the queue with its radio, as YouTube Music does. */
    fun playWithRadio(track: Track): Boolean {
        if (!playList(listOf(track), playingFrom = "${track.title} radio")) return false
        val videoId = track.id.videoId ?: return true
        radioJob = scope.launch {
            attempt { repository.upNext(videoId) }.fold(
                onSuccess = { tracks -> controller.addToQueue(tracks.filter { it.id != track.id }) },
                onFailure = { say("Couldn't load more songs like this one") },
            )
        }
        return true
    }

    /** Plays a server-made mix, such as an artist's radio. */
    fun playMix(videoId: String, playlistId: String, playingFrom: String) {
        radioJob?.cancel()
        radioJob = scope.launch {
            attempt { repository.upNext(videoId, playlistId) }.fold(
                onSuccess = { tracks ->
                    if (tracks.none { it.isPlayable }) {
                        say("Nothing here can be played")
                    } else {
                        controller.playTracks(tracks, playingFrom = playingFrom, playlistId = playlistId)
                    }
                },
                onFailure = { say("Couldn't start the radio") },
            )
        }
    }

    fun playNext(track: Track) {
        controller.playNext(track)
        say("Playing next")
    }

    fun addToQueue(track: Track) {
        controller.addToQueue(listOf(track))
        say("Added to queue")
    }

    fun clearQueue() {
        radioJob?.cancel()
        controller.clearQueue()
    }

    fun togglePlayPause() {
        if (controller.state.value.errorMessage != null) controller.reload(resumePlayback = true)
        else controller.togglePlayPause()
    }

    fun play() {
        if (!controller.state.value.isPlaying) togglePlayPause()
    }

    fun pause() {
        if (controller.state.value.isPlaying) controller.togglePlayPause()
    }

    fun jumpTo(index: Int) {
        val failed = controller.state.value.errorMessage != null
        controller.jumpTo(index)
        if (failed) controller.reload(resumePlayback = true)
    }

    fun next() = controller.next()

    fun previous() = controller.previous()

    fun seekBy(deltaMs: Long) {
        val state = controller.state.value
        val track = state.currentTrack ?: return
        val duration = state.durationMs.takeIf { it > 0 } ?: track.durationMs
        val target = (state.positionMs + deltaMs).coerceAtLeast(0L)
        controller.seekTo(if (duration != null) target.coerceAtMost(duration) else target)
    }

    /** Pressing the rating a song already has removes it. */
    fun rate(track: Track, rating: Rating) {
        val videoId = track.id.videoId ?: return
        if (!isSignedIn()) {
            say("Sign in to rate songs")
            return
        }
        val before = _ratings.value[track.id] ?: Rating.INDIFFERENT
        val after = if (before == rating) Rating.INDIFFERENT else rating
        _ratings.update { it + (track.id to after) }
        scope.launch {
            attempt { repository.rateTrack(videoId, after) }.onFailure {
                _ratings.update { it + (track.id to before) }
                say("Couldn't save your rating")
            }
        }
    }

    fun forgetRatings() {
        _ratings.value = emptyMap()
    }

    private companion object {
        const val MAX_LEASES = 20
    }
}
