package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.playback.PlaybackState
import dev.tony.ymusic.tv.data.Load
import dev.tony.ymusic.tv.data.attempt
import dev.tony.ymusic.tv.data.loadErrorMessage
import dev.tony.ymusic.youtube.LyricLine
import dev.tony.ymusic.youtube.Lyrics
import dev.tony.ymusic.youtube.VideoLease
import kotlin.math.abs

/** Lines light up slightly early, since reading one takes a moment. */
private const val LEAD_MS = 300L

/** A video cut differently from the song would show every line at the wrong time. */
private const val SAME_CUT_MS = 2_000L

/** The line being sung at [positionMs], or -1 before the first and without timings. */
fun currentLine(lines: List<LyricLine>, positionMs: Long): Int =
    lines.indexOfLast { line -> line.startMs?.let { it <= positionMs + LEAD_MS } == true }

@Composable
fun LyricsPanel(state: PlaybackState, track: Track, video: VideoLease?, overVideo: Boolean, browsing: MutableState<Boolean>) {
    val app = LocalApp.current
    val watch by app.playerActions.watch.collectAsStateWithLifecycle()
    val page = watch
    val lyrics by produceState<Load<Lyrics?>>(Load.Loading, track.id, page) {
        value = Load.Loading
        if (page == null) return@produceState
        val id = page.lyricsId
        value = attempt { id?.let { app.extras.lyrics(it) } }
            .fold(onSuccess = { Load.Ready(it) }, onFailure = { Load.Failed(loadErrorMessage(it)) })
    }
    val box = Modifier
        .width(420.dp)
        .fillMaxHeight()
        .then(if (overVideo) Modifier.clip(RowShape).background(Color.Black.copy(alpha = 0.6f)) else Modifier)
    Box(box, contentAlignment = Alignment.CenterStart) {
        when (val loaded = lyrics) {
            Load.Loading -> Secondary("Loading lyrics", Modifier.padding(16.dp))
            is Load.Failed -> Secondary(loaded.message, Modifier.padding(16.dp), maxLines = 3)
            is Load.Ready -> {
                val words = loaded.data
                if (words == null) {
                    Secondary("YouTube Music has no lyrics for this song.", Modifier.padding(16.dp), maxLines = 2)
                } else {
                    val songLength = track.durationMs
                    val otherCut = video != null && video.videoId != track.id.videoId &&
                        (songLength == null || abs(songLength - state.durationMs) > SAME_CUT_MS)
                    LyricLines(words, state.positionMs.takeIf { words.isTimed && !otherCut }, browsing)
                }
            }
        }
    }
}

/**
 * Follows the song until the viewer moves into the lines, where Up and Down scroll and Select
 * jumps to a line.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun LyricLines(lyrics: Lyrics, positionMs: Long?, browsing: MutableState<Boolean>) {
    val controller = LocalApp.current.playbackController
    val screen = LocalScreenFocus.current
    val list = rememberLazyListState()
    val enter = remember { FocusRequester() }
    val current = positionMs?.let { currentLine(lyrics.lines, it) } ?: -1
    LaunchedEffect(current, browsing.value) {
        if (browsing.value || current < 0) return@LaunchedEffect
        list.animateScrollToItem(current, -list.layoutInfo.viewportSize.height / 3)
    }
    LazyColumn(
        Modifier
            .fillMaxSize()
            .fadingEdges()
            .onFocusChanged { browsing.value = it.hasFocus }
            .focusProperties {
                this.enter = {
                    val visible = list.layoutInfo.visibleItemsInfo.any { it.index == current }
                    if (visible) enter else FocusRequester.Default
                }
            }
            .focusGroup()
            .onPreviewKeyEvent {
                // Down only leaves after the last line, which can be a long way.
                val leaves = it.key == Key.DirectionLeft
                if (leaves && it.type == KeyEventType.KeyDown) screen.wanted = "play"
                leaves
            },
        state = list,
        contentPadding = PaddingValues(horizontal = 2.dp, vertical = 60.dp),
    ) {
        itemsIndexed(lyrics.lines) { index, line ->
            val shade = when {
                positionMs == null || index == current -> 1f
                index < current -> 0.35f
                else -> 0.6f
            }
            Surface(
                onClick = { if (positionMs != null) line.startMs?.let(controller::seekTo) },
                modifier = Modifier
                    .fillMaxWidth()
                    .then(if (index == current) Modifier.focusRequester(enter) else Modifier),
                shape = ClickableSurfaceDefaults.shape(RowShape),
                colors = quietSurface(),
                border = focusRing(RowShape),
                scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
            ) {
                Text(
                    line.text,
                    Modifier.padding(horizontal = 14.dp, vertical = 7.dp).alpha(shade),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = if (positionMs == null) FontWeight.Medium else FontWeight.Bold,
                )
            }
        }
        lyrics.source?.let { item { Secondary(it, Modifier.padding(horizontal = 14.dp, vertical = 16.dp)) } }
    }
}

/** Lines fade out at the top and bottom instead of being cut in half. */
private fun Modifier.fadingEdges(): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    .drawWithContent {
        drawContent()
        drawRect(
            Brush.verticalGradient(0f to Color.Transparent, 0.12f to Color.Black, 0.88f to Color.Black, 1f to Color.Transparent),
            blendMode = BlendMode.DstIn,
        )
    }
