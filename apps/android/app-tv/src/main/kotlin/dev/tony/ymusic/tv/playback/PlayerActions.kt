package dev.tony.ymusic.tv.playback

import dev.tony.ymusic.domain.QueueState
import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.RepeatMode
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import dev.tony.ymusic.playback.PlaybackController
import dev.tony.ymusic.playback.YMusicMediaService
import dev.tony.ymusic.tv.PlayerOptions
import dev.tony.ymusic.tv.data.WatchPages
import dev.tony.ymusic.tv.data.attempt
import dev.tony.ymusic.youtube.PlaylistOption
import dev.tony.ymusic.youtube.RadioChip
import dev.tony.ymusic.youtube.VideoLease
import dev.tony.ymusic.youtube.WatchPage
import dev.tony.ymusic.youtube.YouTubeExtras
import dev.tony.ymusic.youtube.YouTubeRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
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

sealed interface SleepTimer {
    data class At(val deadlineMs: Long) : SleepTimer
    data object EndOfSong : SleepTimer
}

/** What the remote can do to playback, shared by every screen and the media keys. */
class PlayerActions(
    private val scope: CoroutineScope,
    private val repository: YouTubeRepository,
    private val extras: YouTubeExtras,
    private val watchPages: WatchPages,
    private val controller: PlaybackController,
    private val options: StateFlow<PlayerOptions>,
    private val libraryChanges: MutableStateFlow<Int>,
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

    /** The picture of each song played with video on. Null for a song without one. */
    private val _videos = MutableStateFlow<Map<String, VideoLease?>>(emptyMap())
    val videos: StateFlow<Map<String, VideoLease?>> = _videos.asStateFlow()

    /** What YouTube shows around the current song. Null until it has answered. */
    private val _watch = MutableStateFlow<WatchPage?>(null)
    val watch: StateFlow<WatchPage?> = _watch.asStateFlow()

    private val _sleep = MutableStateFlow<SleepTimer?>(null)
    val sleep: StateFlow<SleepTimer?> = _sleep.asStateFlow()

    private var radioJob: Job? = null
    private var autoplayJob: Job? = null
    private var sleepJob: Job? = null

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
            YMusicMediaService.latestVideo.filterNotNull().collect { outcome ->
                _videos.update { known ->
                    ((known - outcome.trackId) + (outcome.trackId to outcome.lease)).entries.toList()
                        .takeLast(MAX_LEASES).associate { it.toPair() }
                }
            }
        }
        scope.launch {
            controller.state.map { it.currentTrack?.id }.distinctUntilChanged().collectLatest { id ->
                _watch.value = null
                val videoId = id?.videoId ?: return@collectLatest
                attempt { watchPages.page(videoId) }.onSuccess { page ->
                    _watch.value = page
                    // A rating given on this TV is newer than the page.
                    val rating = page.rating
                    if (rating != null && id !in _ratings.value) _ratings.update { it + (id to rating) }
                }
            }
        }
        scope.launch {
            controller.state.map { it.queue }.distinctUntilChanged().collect(::keepPlaying)
        }
        scope.launch {
            controller.state.map { it.errorMessage }.distinctUntilChanged().filterNotNull().collect {
                val title = controller.state.value.currentTrack?.title
                say(if (title != null) "Can't play $title" else "Playback failed")
            }
        }
    }

    /** Adds similar songs once the queue is about to run out. */
    private fun keepPlaying(queue: QueueState) {
        val nearEnd = queue.order.size - queue.cursor <= AUTOPLAY_MARGIN
        if (queue.isEmpty || !nearEnd || !options.value.autoplay || queue.repeat != RepeatMode.OFF) return
        if (radioJob?.isActive == true || autoplayJob?.isActive == true) return
        val last = queue.orderedTracks.lastOrNull()?.id ?: return
        val videoId = last.videoId ?: return
        if (last == autoplayedAfter) return
        autoplayedAfter = last
        autoplayJob = scope.launch {
            attempt { repository.upNext(videoId) }.onSuccess { tracks ->
                val now = controller.state.value.queue
                // The viewer may have started something else in the meantime.
                if (now.orderedTracks.lastOrNull()?.id != last) return@onSuccess
                val known = now.items.map { it.id }.toSet()
                controller.addToQueue(tracks.filter { it.id !in known })
            }.onFailure { autoplayedAfter = null }
        }
    }

    private var autoplayedAfter: TrackId? = null

    fun playRadio(chip: RadioChip) {
        radioJob?.cancel()
        radioJob = scope.launch {
            attempt { extras.radio(chip) }.fold(
                onSuccess = { tracks ->
                    val current = controller.state.value.queue
                    val playing = current.current
                    val upcoming = tracks.filter { it.isPlayable && it.id != playing?.id }
                    if (upcoming.isEmpty()) {
                        say("Nothing here can be played")
                        return@fold
                    }
                    // From the end, so that the indexes still to remove stay right.
                    for (index in current.order.lastIndex downTo current.cursor + 1) controller.removeAt(index)
                    controller.addToQueue(upcoming)
                    say("${chip.title} songs are up next")
                },
                onFailure = { say("Couldn't load those songs") },
            )
        }
    }

    fun setSleepTimer(timer: SleepTimer?) {
        sleepJob?.cancel()
        _sleep.value = timer
        if (timer == null) return
        sleepJob = scope.launch {
            when (timer) {
                is SleepTimer.At -> delay(timer.deadlineMs - System.currentTimeMillis())
                SleepTimer.EndOfSong -> {
                    val song = controller.state.value.currentTrack?.id
                    controller.state.first { state ->
                        val left = state.durationMs - state.positionMs
                        state.currentTrack?.id != song || (state.durationMs > 0 && left < SONG_END_MS)
                    }
                }
            }
            pause()
            _sleep.value = null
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
        // A queue of one song has just started it, and it would add the same songs again.
        autoplayJob?.cancel()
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

    fun signedInOr(message: String): Boolean = isSignedIn().also { if (!it) say(message) }

    /** Pressing the rating a song already has removes it. */
    fun rate(track: Track, rating: Rating) {
        val videoId = track.id.videoId ?: return
        if (!signedInOr("Sign in to rate songs")) return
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

    fun removeFromQueue(index: Int) = controller.removeAt(index)

    suspend fun playlistOptions(track: Track): List<PlaylistOption> =
        track.id.videoId?.let { extras.playlistOptions(it) }.orEmpty()

    fun addToPlaylist(track: Track, playlist: PlaylistOption) {
        val videoId = track.id.videoId ?: return
        scope.launch {
            attempt { extras.addToPlaylist(playlist.id, videoId) }.fold(
                onSuccess = {
                    say("Added to ${playlist.title}")
                    libraryChanges.update { it + 1 }
                },
                onFailure = { say("Couldn't add to ${playlist.title}") },
            )
        }
    }

    fun forgetRatings() {
        _ratings.value = emptyMap()
    }

    private companion object {
        const val MAX_LEASES = 20
        const val AUTOPLAY_MARGIN = 2
        const val SONG_END_MS = 1_000L
    }
}
