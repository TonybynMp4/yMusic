package dev.tony.ymusic.tv.playback

import dev.tony.ymusic.domain.TrackId
import dev.tony.ymusic.playback.PlaybackState
import dev.tony.ymusic.tv.data.attempt
import dev.tony.ymusic.youtube.PlayReports
import dev.tony.ymusic.youtube.ReportedPlay
import dev.tony.ymusic.youtube.WatchReport
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Which stretches of a song were heard. A jump in position is a seek and starts a new one. */
class ListenedSegments {
    private val done = mutableListOf<LongRange>()
    private var start: Long? = null
    private var last = 0L
    private var lastAt = 0L

    fun update(positionMs: Long, playing: Boolean, nowMs: Long) {
        val from = start
        if (from != null) {
            val expected = last + (nowMs - lastAt)
            if (abs(positionMs - expected) > SEEK_TOLERANCE_MS) {
                close(last)
                if (playing) start = positionMs
            } else if (!playing) {
                close(positionMs)
            }
        } else if (playing) {
            start = positionMs
        }
        last = positionMs
        lastAt = nowMs
    }

    private fun close(end: Long) {
        start?.let { if (end > it) done += it..end }
        start = null
    }

    /** Everything since the last call. */
    fun take(): List<LongRange> {
        val open = start
        close(last)
        if (open != null) start = last
        return done.toList().also { done.clear() }
    }

    private companion object {
        const val SEEK_TOLERANCE_MS = 1_500L
    }
}

/** Reports plays to the signed-in account's YouTube history, from the playback state alone. */
class WatchHistory(
    private val scope: CoroutineScope,
    private val reports: PlayReports,
    private val session: () -> YouTubeSession?,
    private val enabled: () -> Boolean,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private class Play(val trackId: TrackId, val session: YouTubeSession) {
        val segments = ListenedSegments()
        val started = CompletableDeferred<ReportedPlay?>()
        var nextReportAt = 0L
        var reportCount = 0
        var wasPlaying = true
        var positionMs = 0L
    }

    private var play: Play? = null

    fun onState(state: PlaybackState) {
        val now = clock()
        val track = state.currentTrack
        val current = play
        if (current != null && current.trackId != track?.id) {
            report(current, playing = false, final = true, now)
            play = null
        }
        if (track == null) return
        val active = play ?: run {
            if (!state.isPlaying || !enabled()) return
            val account = session()?.takeIf { it.hasAuthCookies() } ?: return
            val videoId = track.id.videoId ?: return
            begin(track.id, videoId, state.queue.playlistId, account, now)
        }
        active.positionMs = state.positionMs
        // Loading stops the position, which would look like a seek backwards.
        active.segments.update(state.positionMs, state.isPlaying, now)
        val paused = active.wasPlaying && !state.isPlaying && !state.isBuffering
        if (paused || (state.isPlaying && now >= active.nextReportAt)) report(active, state.isPlaying, final = false, now)
        if (!state.isBuffering) active.wasPlaying = state.isPlaying
    }

    private fun begin(trackId: TrackId, videoId: String, playlistId: String?, account: YouTubeSession, now: Long): Play {
        val fresh = Play(trackId, account).also { it.nextReportAt = now + intervalAfter(0) }
        play = fresh
        scope.launch {
            fresh.started.complete(attempt { reports.start(account, videoId, playlistId, now) }.getOrNull())
        }
        return fresh
    }

    private fun report(target: Play, playing: Boolean, final: Boolean, now: Long) {
        val report = WatchReport(target.segments.take(), target.positionMs, playing, final)
        target.nextReportAt = now + intervalAfter(++target.reportCount)
        if (report.segments.isEmpty() && !final) return
        scope.launch {
            val started = target.started.await() ?: return@launch
            attempt { reports.report(target.session, started, report, now) }
        }
    }

    /** Every ten seconds for the first half minute, then every forty, as the web player does. */
    private fun intervalAfter(reports: Int): Long = if (reports < 3) 10_000L else 40_000L
}
