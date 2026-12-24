package dev.tony.ymusic.tv.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.tv.material3.Button
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.IconButton
import androidx.tv.material3.IconButtonDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import coil3.compose.AsyncImage
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.design.YMusicFormat
import dev.tony.ymusic.domain.QueueState
import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.RepeatMode
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.playback.PlaybackState
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.playback.SEEK_STEP_MS

private const val PLAY_KEY = "play"
private const val QUEUE_KEY = "queue"

@Composable
fun NowPlayingScreen(onBack: () -> Unit) {
    val state by LocalApp.current.playbackController.state.collectAsStateWithLifecycle()
    val track = state.currentTrack
    // Keyed on whether there is a song: the two layouts have different things to focus.
    if (track == null) {
        FocusPane(ready = true, defaultKey = "back") {
            Notice(R.drawable.ic_music, "Nothing is playing", "Pick a song, album or playlist to start.") {
                ActionButton("Find something to play", R.drawable.ic_home, "back", onClick = onBack)
            }
        }
    } else {
        FocusPane(ready = true, defaultKey = PLAY_KEY) { Player(state, track) }
    }
}

@Composable
private fun Player(state: PlaybackState, track: Track) {
    val screen = LocalScreenFocus.current
    var queueOpen by rememberSaveable { mutableStateOf(false) }
    val closeQueue = {
        queueOpen = false
        screen.wanted = QUEUE_KEY
    }
    BackHandler(enabled = queueOpen, onBack = closeQueue)

    Box(Modifier.fillMaxSize()) {
        Backdrop(artworkUrl(track.thumbnails, 544))
        Row(
            Modifier.fillMaxSize().padding(horizontal = Overscan.Horizontal, vertical = Overscan.Vertical),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(40.dp),
        ) {
            Artwork(artworkUrl(track.thumbnails, 1080), Modifier.size(320.dp))
            Column(Modifier.weight(1f)) {
                TrackDetails(state, track)
                Spacer(Modifier.height(24.dp))
                SeekBar(state, track)
                Spacer(Modifier.height(20.dp))
                Transport(state, track) { if (queueOpen) closeQueue() else queueOpen = true }
            }
        }
        AnimatedVisibility(
            queueOpen,
            Modifier.align(Alignment.CenterEnd),
            enter = slideInHorizontally { it },
            exit = slideOutHorizontally { it },
        ) { QueueDrawer(state.queue, closeQueue) }
    }
}

@Composable
private fun Backdrop(url: String?) {
    Box(Modifier.fillMaxSize()) {
        AsyncImage(url, null, Modifier.fillMaxSize().alpha(0.25f), contentScale = ContentScale.Crop)
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(
                    listOf(YMusicColors.Background.copy(alpha = 0.55f), YMusicColors.Background),
                ),
            ),
        )
    }
}

@Composable
private fun TrackDetails(state: PlaybackState, track: Track) {
    val leases by LocalApp.current.playerActions.leases.collectAsStateWithLifecycle()
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        state.queue.playingFrom?.let { Secondary("Playing from $it") }
        Text(
            track.title,
            style = MaterialTheme.typography.headlineLarge,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (track.artists.isNotEmpty()) {
            Text(
                track.artistLine,
                style = MaterialTheme.typography.titleLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        track.album?.let { Secondary(it) }
        val error = state.errorMessage
        if (error != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                TvIcon(R.drawable.ic_alert_triangle, null, Modifier.size(18.dp))
                Text("Can't play this song. Press Play to try again.", style = MaterialTheme.typography.bodyMedium)
            }
        } else {
            leases[track.id]?.let { LeaseLine(it) }
        }
    }
}

@Composable
private fun LeaseLine(lease: StreamLease) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(leaseSummary(lease), color = YMusicColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
        if (lease.isPremiumFormat) Badge("Premium")
        lease.degraded?.let { Badge("Degraded: $it") }
    }
}

@Composable
private fun Badge(text: String) {
    Text(
        text,
        Modifier.clip(ArtworkShape).background(YMusicColors.SurfaceHover).padding(horizontal = 8.dp, vertical = 3.dp),
        style = MaterialTheme.typography.labelSmall,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
private fun SeekBar(state: PlaybackState, track: Track) {
    val actions = LocalApp.current.playerActions
    var focused by remember { mutableStateOf(false) }
    val duration = state.durationMs.takeIf { it > 0 } ?: track.durationMs ?: 0L
    val fraction = if (duration > 0) (state.positionMs.toFloat() / duration).coerceIn(0f, 1f) else 0f
    val elapsed = YMusicFormat.formatDuration(state.positionMs)
    val total = YMusicFormat.formatDuration(duration)
    Column {
        Box(
            Modifier
                .fillMaxWidth()
                .height(24.dp)
                .focusKey("seek")
                .onFocusChanged { focused = it.isFocused }
                .onPreviewKeyEvent {
                    val step = when (it.key) {
                        Key.DirectionLeft -> -SEEK_STEP_MS
                        Key.DirectionRight -> SEEK_STEP_MS
                        Key.DirectionCenter, Key.Enter -> 0L
                        else -> return@onPreviewKeyEvent false
                    }
                    if (it.type == KeyEventType.KeyDown) {
                        if (step != 0L) actions.seekBy(step)
                        else if (it.nativeKeyEvent.repeatCount == 0) actions.togglePlayPause()
                    }
                    true
                }
                .focusable()
                .border(2.dp, if (focused) YMusicColors.FocusRing else Color.Transparent, CircleShape)
                .padding(horizontal = 8.dp)
                .semantics { contentDescription = "Position, $elapsed of $total. Left and right seek 10 seconds" },
            contentAlignment = Alignment.CenterStart,
        ) {
            val thickness = if (focused) 8.dp else 4.dp
            Box(Modifier.fillMaxWidth().height(thickness).clip(CircleShape).background(YMusicColors.TextPrimary.copy(alpha = 0.2f)))
            Box(Modifier.fillMaxWidth(fraction).height(thickness).clip(CircleShape).background(YMusicColors.BrandRed))
        }
        Row(Modifier.fillMaxWidth().padding(top = 4.dp, start = 8.dp, end = 8.dp), Arrangement.SpaceBetween) {
            Secondary(elapsed)
            Secondary(if (state.isBuffering) "Loading" else total)
        }
    }
}

@Composable
private fun Transport(state: PlaybackState, track: Track, onQueue: () -> Unit) {
    val app = LocalApp.current
    val actions = app.playerActions
    val ratings by actions.ratings.collectAsStateWithLifecycle()
    val rating = ratings[track.id]
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            PlayerButton(R.drawable.ic_player_skip_back_filled, "Previous", "previous", 52.dp, onClick = actions::previous)
            // One call for both states: two would be two buttons, and pressing Play would drop focus.
            PlayerButton(
                if (state.isPlaying) R.drawable.ic_player_pause_filled else R.drawable.ic_player_play_filled,
                if (state.isPlaying) "Pause" else "Play",
                PLAY_KEY,
                68.dp,
                onClick = actions::togglePlayPause,
            )
            PlayerButton(R.drawable.ic_player_skip_forward_filled, "Next", "next", 52.dp, onClick = actions::next)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            val shuffle = state.shuffleEnabled
            PlayerButton(
                R.drawable.ic_arrows_shuffle,
                if (shuffle) "Shuffle on" else "Shuffle off",
                "shuffle",
                active = shuffle,
                onClick = app.playbackController::toggleShuffle,
            )
            PlayerButton(
                if (state.repeatMode == RepeatMode.ONE) R.drawable.ic_repeat_once else R.drawable.ic_repeat,
                when (state.repeatMode) {
                    RepeatMode.OFF -> "Repeat off"
                    RepeatMode.ALL -> "Repeat all"
                    RepeatMode.ONE -> "Repeat one"
                },
                "repeat",
                active = state.repeatMode != RepeatMode.OFF,
                onClick = app.playbackController::cycleRepeat,
            )
            PlayerButton(
                if (rating == Rating.LIKE) R.drawable.ic_thumb_up_filled else R.drawable.ic_thumb_up,
                if (rating == Rating.LIKE) "Remove like" else "Like",
                "like",
                active = rating == Rating.LIKE,
            ) { actions.rate(track, Rating.LIKE) }
            PlayerButton(
                if (rating == Rating.DISLIKE) R.drawable.ic_thumb_down_filled else R.drawable.ic_thumb_down,
                if (rating == Rating.DISLIKE) "Remove dislike" else "Dislike",
                "dislike",
                active = rating == Rating.DISLIKE,
            ) { actions.rate(track, Rating.DISLIKE) }
            PlayerButton(R.drawable.ic_playlist, "Up next", QUEUE_KEY, onClick = onQueue)
        }
    }
}

@Composable
private fun PlayerButton(
    @DrawableRes icon: Int,
    description: String,
    focusKey: String,
    size: Dp = 44.dp,
    active: Boolean = true,
    onClick: () -> Unit,
) {
    IconButton(
        onClick = onClick,
        modifier = Modifier.size(size).focusKey(focusKey),
        colors = IconButtonDefaults.colors(
            contentColor = if (active) YMusicColors.TextPrimary else YMusicColors.TextSecondary,
        ),
    ) { TvIcon(icon, description, Modifier.size(size * 0.45f)) }
}

@Composable
private fun QueueDrawer(queue: QueueState, onClose: () -> Unit) {
    val actions = LocalApp.current.playerActions
    val list = rememberLazyListState(initialFirstVisibleItemIndex = (queue.cursor - 1).coerceAtLeast(0))
    val current = remember { FocusRequester() }
    LaunchedEffect(Unit) { current.tryRequest() }
    Column(
        Modifier
            .width(400.dp)
            .fillMaxHeight()
            .background(YMusicColors.SurfaceQuiet)
            .onPreviewKeyEvent {
                // Closes in one step instead of letting focus wander under the open drawer.
                val leaves = it.key == Key.DirectionLeft
                if (leaves && it.type == KeyEventType.KeyDown) onClose()
                leaves
            }
            .padding(start = 20.dp, end = Overscan.Horizontal, top = Overscan.Vertical),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Heading("Up next", Modifier.weight(1f))
            Button(onClick = actions::clearQueue) { Text("Clear queue") }
        }
        LazyColumn(
            state = list,
            contentPadding = PaddingValues(top = 12.dp, bottom = 40.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            itemsIndexed(queue.orderedTracks) { index, track ->
                val isCurrent = index == queue.cursor
                Surface(
                    onClick = { actions.jumpTo(index) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(56.dp)
                        .then(if (isCurrent) Modifier.focusRequester(current) else Modifier),
                    shape = ClickableSurfaceDefaults.shape(RowShape),
                    colors = quietSurface(if (isCurrent) YMusicColors.SurfaceElevated else Color.Transparent),
                    border = focusRing(RowShape),
                    scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
                ) { TrackRowContent(track, isCurrent = isCurrent) }
            }
        }
    }
}
