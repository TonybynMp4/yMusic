package dev.tony.ymusic.tv.ui

import android.view.SurfaceView
import android.view.accessibility.AccessibilityManager
import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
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
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.tv.material3.Button
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.IconButton
import androidx.tv.material3.IconButtonDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.design.YMusicFormat
import dev.tony.ymusic.domain.QueueState
import dev.tony.ymusic.domain.Rating
import dev.tony.ymusic.domain.RepeatMode
import dev.tony.ymusic.domain.StreamLease
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.domain.TrackId
import dev.tony.ymusic.playback.PlaybackState
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.playback.SEEK_STEP_MS
import dev.tony.ymusic.tv.playback.SleepTimer
import dev.tony.ymusic.youtube.Lyrics
import dev.tony.ymusic.youtube.VideoLease
import kotlinx.coroutines.delay

/** What the right side of the player shows next to the song. */
private enum class PlayerPanel { NONE, LYRICS, QUEUE }

private const val SEEK_KEY = "seek"
private const val PLAY_KEY = "play"
private const val QUEUE_KEY = "queue"
private const val LYRICS_KEY = "lyrics"
private const val VIDEO_KEY = "video"
private const val MORE_KEY = "more"
private const val HIDE_OVER_VIDEO_MS = 5_000L
private const val HIDE_OVER_ARTWORK_MS = 15_000L

/** Leads out of the player, to a page of the main pane underneath it. */
private class PlayerNavigator(private val onBack: () -> Unit, private val onOpen: (String) -> Unit) : Navigator {
    override fun openAlbum(id: String) = onOpen(Routes.album(id))
    override fun openPlaylist(id: String) = onOpen(Routes.playlist(id))
    override fun openArtist(id: String) = onOpen(Routes.artist(id))
    override fun openPage(id: String, params: String?, title: String?) = onOpen(Routes.page(id, params, title))
    override fun openPairing() = onOpen(Routes.PAIR)
    override fun openPlayer() = Unit
    override fun openHome() = onBack()
    override fun back() = onBack()
}

@Composable
fun NowPlayingScreen(onBack: () -> Unit, onOpen: (String) -> Unit) {
    val state by LocalApp.current.playbackController.state.collectAsStateWithLifecycle()
    val track = state.currentTrack
    val navigator = remember { PlayerNavigator(onBack, onOpen) }
    CompositionLocalProvider(LocalNavigator provides navigator) {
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
}

@Composable
private fun Player(state: PlaybackState, track: Track) {
    val app = LocalApp.current
    val screen = LocalScreenFocus.current
    val options by app.options.collectAsStateWithLifecycle()
    val videos by app.playerActions.videos.collectAsStateWithLifecycle()
    val watch by app.playerActions.watch.collectAsStateWithLifecycle()
    var chosenPanel by rememberSaveable { mutableStateOf(PlayerPanel.NONE) }
    // Stays chosen, so that the lyrics are back with the next song that has some.
    val noLyrics = watch?.let { it.lyricsId == null } == true
    val panel = chosenPanel.takeUnless { it == PlayerPanel.LYRICS && noLyrics } ?: PlayerPanel.NONE
    var menuOpen by remember { mutableStateOf(false) }
    val lease = videos[track.id.value]
    val showsVideo = options.videoOn && lease != null && state.videoAspect != null

    fun closePanel() {
        screen.wanted = if (panel == PlayerPanel.LYRICS) LYRICS_KEY else QUEUE_KEY
        chosenPanel = PlayerPanel.NONE
    }
    BackHandler(enabled = panel != PlayerPanel.NONE, onBack = ::closePanel)

    // The focused line goes away with its song.
    val inLyrics = remember { mutableStateOf(false) }
    val wasInLyrics = remember(track.id) { inLyrics.value }
    LaunchedEffect(track.id) { if (wasInLyrics) screen.wanted = PLAY_KEY }

    val idle = rememberIdle(
        // Hiding controls from someone using a screen reader would take them away for good.
        enabled = state.isPlaying && !menuOpen && panel != PlayerPanel.QUEUE,
        afterMs = if (showsVideo) HIDE_OVER_VIDEO_MS else HIDE_OVER_ARTWORK_MS,
    )
    val controls by animateFloatAsState(if (idle.hidden) 0f else 1f, tween(300), label = "controls")
    if (showsVideo && state.isPlaying) KeepScreenOn()

    Box(Modifier.fillMaxSize().background(Color.Black).then(idle.wakeOnKey)) {
        if (options.videoOn) VideoPicture(state.videoAspect)
        if (!showsVideo) ArtworkBackdrop(artworkUrl(track.thumbnails, 544))
        else Scrim(Modifier.alpha(controls))
        Column(
            Modifier.fillMaxSize().padding(horizontal = Overscan.Horizontal, vertical = Overscan.Vertical),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                Modifier.weight(1f).fillMaxWidth(),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(28.dp),
            ) {
                val lyrics = panel == PlayerPanel.LYRICS
                if (!showsVideo) {
                    Artwork(artworkUrl(track.thumbnails, 1080), Modifier.size(if (lyrics) 200.dp else 280.dp))
                }
                TrackDetails(
                    state,
                    track,
                    lease.takeIf { options.videoOn },
                    Modifier.weight(1f).alpha(if (showsVideo) controls else 1f),
                )
                if (lyrics) LyricsPanel(state, track, lease, overVideo = showsVideo, browsing = inLyrics)
            }
            Column(Modifier.alpha(controls), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SeekBar(state, track, onLeaveUp = idle.hide.takeIf { panel != PlayerPanel.LYRICS })
                Controls(
                    state,
                    track,
                    panel,
                    hasLyrics = !noLyrics,
                    // Only known once the app has looked for one.
                    hasVideo = lease != null || track.id.value !in videos,
                    onPanel = { wanted -> if (panel == wanted) closePanel() else chosenPanel = wanted },
                    onMore = { menuOpen = true },
                )
            }
        }
        AnimatedVisibility(
            panel == PlayerPanel.QUEUE,
            Modifier.align(Alignment.CenterEnd),
            enter = slideInHorizontally { it },
            exit = slideOutHorizontally { it },
        ) { QueueDrawer(state.queue, ::closePanel) }
    }
    if (menuOpen) PlayerMenu(track) { menuOpen = false }
}

private class Idle(val hidden: Boolean, val wakeOnKey: Modifier, val hide: () -> Unit)

/**
 * Hides the controls once the remote has been left alone or on request, and brings them back on the
 * next press. That press does nothing else, since the viewer couldn't see what it was aimed at.
 */
@Composable
private fun rememberIdle(enabled: Boolean, afterMs: Long): Idle {
    val context = LocalContext.current
    val screenReader = remember {
        context.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true
    }
    var presses by remember { mutableIntStateOf(0) }
    var timedOut by remember { mutableStateOf(false) }
    var dismissed by remember { mutableStateOf(false) }
    val hidden = timedOut || dismissed
    var swallowed by remember { mutableStateOf<Key?>(null) }
    LaunchedEffect(enabled, afterMs, presses) {
        if (!enabled || screenReader) {
            timedOut = false
            return@LaunchedEffect
        }
        delay(afterMs)
        timedOut = true
    }
    val wake = Modifier.onPreviewKeyEvent { event ->
        if (event.key == Key.Back) return@onPreviewKeyEvent false
        if (event.type == KeyEventType.KeyDown) {
            presses++
            if (hidden) {
                timedOut = false
                dismissed = false
                swallowed = event.key
            }
        }
        val swallow = swallowed == event.key
        if (swallow && event.type == KeyEventType.KeyUp) swallowed = null
        swallow
    }
    return Idle(hidden, wake, hide = { if (!screenReader) dismissed = true })
}

@Composable
private fun KeepScreenOn() {
    val view = LocalView.current
    DisposableEffect(view) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }
}

/** Stops downloading the picture whenever it can't be seen, while the sound goes on. */
@Composable
private fun VideoPicture(aspect: Float?) {
    val controller = LocalApp.current.playbackController
    val context = LocalContext.current
    val surface = remember { SurfaceView(context) }
    LifecycleStartEffect(surface) {
        controller.showVideoIn(surface)
        onStopOrDispose { controller.showVideoIn(null) }
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        AndroidView({ surface }, Modifier.aspectRatio(aspect ?: (16f / 9f)))
    }
}

/** Dark enough behind the title to read it over a white video. */
@Composable
private fun Scrim(modifier: Modifier) = Box(
    modifier.fillMaxSize().background(
        Brush.verticalGradient(
            0.2f to Color.Transparent,
            0.52f to Color.Black.copy(alpha = 0.75f),
            1f to Color.Black.copy(alpha = 0.92f),
        ),
    ),
)

@Composable
private fun TrackDetails(state: PlaybackState, track: Track, video: VideoLease?, modifier: Modifier) {
    val app = LocalApp.current
    val leases by app.playerActions.leases.collectAsStateWithLifecycle()
    val options by app.options.collectAsStateWithLifecycle()
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        state.queue.playingFrom?.takeIf { it.isNotBlank() }?.let { Secondary("Playing from $it") }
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
                color = YMusicColors.TextPrimary.copy(alpha = 0.8f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        track.album?.let { Secondary(it) }
        val streamed = video?.videoId?.let(TrackId::forYouTube) ?: track.id
        when {
            state.errorMessage != null -> Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TvIcon(R.drawable.ic_alert_triangle, null, Modifier.size(18.dp))
                Text("Can't play this song. Press Play to try again.", style = MaterialTheme.typography.bodyMedium)
            }
            options.showStats -> leases[streamed]?.let { LeaseLine(it, video) }
        }
    }
}

@Composable
private fun LeaseLine(lease: StreamLease, video: VideoLease?) {
    val summary = listOfNotNull(video?.let(::videoSummary), leaseSummary(lease)).joinToString(", ")
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(summary, color = YMusicColors.TextSecondary, style = MaterialTheme.typography.labelMedium)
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
private fun SeekBar(state: PlaybackState, track: Track, onLeaveUp: (() -> Unit)?) {
    val actions = LocalApp.current.playerActions
    val screen = LocalScreenFocus.current
    var focused by remember { mutableStateOf(false) }
    val duration = state.durationMs.takeIf { it > 0 } ?: track.durationMs ?: 0L
    fun fraction(ms: Long) = if (duration > 0) (ms.toFloat() / duration).coerceIn(0f, 1f) else 0f
    val elapsed = YMusicFormat.formatDuration(state.positionMs)
    val total = YMusicFormat.formatDuration(duration)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Secondary(elapsed)
        Box(
            Modifier
                .weight(1f)
                .height(24.dp)
                .focusKey(SEEK_KEY)
                .onFocusChanged { focused = it.isFocused }
                .onPreviewKeyEvent {
                    if (it.key == Key.DirectionUp && onLeaveUp != null) {
                        if (it.type == KeyEventType.KeyDown && it.nativeKeyEvent.repeatCount == 0) onLeaveUp()
                        return@onPreviewKeyEvent true
                    }
                    // Otherwise it goes to whichever button is nearest the middle, which means nothing.
                    if (it.key == Key.DirectionDown) {
                        if (it.type == KeyEventType.KeyDown) screen.wanted = PLAY_KEY
                        return@onPreviewKeyEvent true
                    }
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
            @Composable
            fun Part(width: Float, color: Color) =
                Box(Modifier.fillMaxWidth(width).height(thickness).clip(CircleShape).background(color))
            Part(1f, YMusicColors.TextPrimary.copy(alpha = 0.2f))
            Part(fraction(state.bufferedMs), YMusicColors.TextPrimary.copy(alpha = 0.3f))
            Part(fraction(state.positionMs), YMusicColors.BrandRed)
        }
        Secondary(if (state.isBuffering) "Loading" else total)
    }
}

@Composable
private fun Controls(
    state: PlaybackState,
    track: Track,
    panel: PlayerPanel,
    hasLyrics: Boolean,
    hasVideo: Boolean,
    onPanel: (PlayerPanel) -> Unit,
    onMore: () -> Unit,
) {
    val app = LocalApp.current
    val actions = app.playerActions
    val ratings by actions.ratings.collectAsStateWithLifecycle()
    val options by app.options.collectAsStateWithLifecycle()
    val rating = ratings[track.id]
    val screen = LocalScreenFocus.current
    // Up would skip the seek bar for a line of the lyrics.
    val toSeekBar = Modifier.onPreviewKeyEvent {
        if (it.key == Key.DirectionUp && it.type == KeyEventType.KeyDown) screen.wanted = SEEK_KEY
        it.key == Key.DirectionUp
    }
    Row(toSeekBar, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        val shuffle = state.shuffleEnabled
        PlayerButton(
            R.drawable.ic_arrows_shuffle,
            if (shuffle) "Shuffle on" else "Shuffle off",
            "shuffle",
            active = shuffle,
            onClick = app.playbackController::toggleShuffle,
        )
        PlayerButton(R.drawable.ic_player_skip_back_filled, "Previous", "previous", onClick = actions::previous)
        // One call for both states: two would be two buttons, and pressing Play would drop focus.
        PlayerButton(
            if (state.isPlaying) R.drawable.ic_player_pause_filled else R.drawable.ic_player_play_filled,
            if (state.isPlaying) "Pause" else "Play",
            PLAY_KEY,
            size = 56.dp,
            onClick = actions::togglePlayPause,
        )
        PlayerButton(R.drawable.ic_player_skip_forward_filled, "Next", "next", onClick = actions::next)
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
        Spacer(Modifier.weight(1f))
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
        PlayerButton(
            R.drawable.ic_movie,
            if (!hasVideo) "No video" else if (options.videoOn) "Switch to song" else "Switch to video",
            VIDEO_KEY,
            active = options.videoOn,
            enabled = hasVideo,
        ) { app.setOptions(options.copy(videoOn = !options.videoOn)) }
        PlayerButton(
            R.drawable.ic_microphone_2,
            if (hasLyrics) "Lyrics" else "No lyrics",
            LYRICS_KEY,
            active = panel == PlayerPanel.LYRICS,
            enabled = hasLyrics,
        ) { onPanel(PlayerPanel.LYRICS) }
        PlayerButton(R.drawable.ic_playlist, "Up next", QUEUE_KEY, active = panel == PlayerPanel.QUEUE) {
            onPanel(PlayerPanel.QUEUE)
        }
        PlayerButton(R.drawable.ic_dots_vertical, "More", MORE_KEY, onClick = onMore)
    }
}

/**
 * Names itself underneath while it has focus. Icons alone are hard to tell apart from a sofa.
 * A disabled one still takes focus, which would otherwise jump away when the song changes.
 */
@Composable
private fun PlayerButton(
    @DrawableRes icon: Int,
    description: String,
    focusKey: String,
    size: Dp = 44.dp,
    active: Boolean = true,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(size, 56.dp), contentAlignment = Alignment.Center) {
            IconButton(
                onClick = { if (enabled) onClick() },
                modifier = Modifier
                    .size(size)
                    .focusKey(focusKey)
                    .onFocusChanged { focused = it.isFocused }
                    .semantics { if (!enabled) disabled() },
                colors = IconButtonDefaults.colors(
                    contentColor = if (active) YMusicColors.TextPrimary else YMusicColors.TextSecondary,
                ),
            ) { TvIcon(icon, description, Modifier.size(size * 0.45f).alpha(if (enabled) 1f else 0.35f)) }
        }
        Text(
            description,
            // The button already says its name to a screen reader.
            Modifier.padding(top = 6.dp).width(size).wrapContentWidth(unbounded = true).alpha(if (focused) 1f else 0f).clearAndSetSemantics { },
            style = MaterialTheme.typography.labelSmall,
            maxLines = 1,
        )
    }
}

@Composable
private fun PlayerMenu(track: Track, onDismiss: () -> Unit) {
    val actions = LocalApp.current.playerActions
    val navigator = LocalNavigator.current
    val watch by actions.watch.collectAsStateWithLifecycle()
    val sleep by actions.sleep.collectAsStateWithLifecycle()
    var choosingSleep by remember { mutableStateOf(false) }
    if (choosingSleep) {
        SleepMenu(sleep, onDismiss)
        return
    }
    val extra = buildList {
        watch?.relatedId?.let { id ->
            add(MenuAction("Related", R.drawable.ic_sparkles) { navigator.openPage(id, title = "Related to ${track.title}") })
        }
        add(MenuAction(sleepLabel(sleep), R.drawable.ic_moon, closes = false) { choosingSleep = true })
    }
    TrackMenu(track, extra, onDismiss)
}

private fun sleepLabel(timer: SleepTimer?): String = when (timer) {
    null -> "Sleep timer"
    SleepTimer.EndOfSong -> "Sleep timer: end of song"
    is SleepTimer.At -> {
        val minutes = ((timer.deadlineMs - System.currentTimeMillis()) / 60_000L + 1).coerceAtLeast(1)
        "Sleep timer: $minutes min left"
    }
}

@Composable
private fun SleepMenu(current: SleepTimer?, onDismiss: () -> Unit) {
    val actions = LocalApp.current.playerActions
    fun choice(label: String, message: String, timer: () -> SleepTimer?) = MenuAction(label, R.drawable.ic_moon) {
        actions.setSleepTimer(timer())
        actions.say(message)
    }
    val entries = buildList {
        for (minutes in listOf(15, 30, 45, 60)) {
            add(
                choice("$minutes minutes", "Music stops in $minutes minutes") {
                    SleepTimer.At(System.currentTimeMillis() + minutes * 60_000L)
                },
            )
        }
        add(choice("End of this song", "Music stops after this song") { SleepTimer.EndOfSong })
        if (current != null) add(choice("Turn off", "Sleep timer off") { null })
    }
    MenuDialog("Sleep timer", entries, onDismiss)
}

@Composable
private fun QueueDrawer(queue: QueueState, onClose: () -> Unit) {
    val actions = LocalApp.current.playerActions
    val watch by actions.watch.collectAsStateWithLifecycle()
    val chips = watch?.radioChips.orEmpty()
    val list = rememberLazyListState(initialFirstVisibleItemIndex = (queue.cursor - 1).coerceAtLeast(0))
    val current = remember { FocusRequester() }
    LaunchedEffect(Unit) { current.tryRequest() }
    Column(
        Modifier
            .width(420.dp)
            .fillMaxHeight()
            .background(YMusicColors.SurfaceQuiet)
            .padding(top = Overscan.Vertical),
    ) {
        Row(Modifier.padding(start = 20.dp, end = Overscan.Horizontal), verticalAlignment = Alignment.CenterVertically) {
            Heading("Up next", Modifier.weight(1f))
            Button(onClick = actions::clearQueue) { Text("Clear queue") }
        }
        if (chips.isNotEmpty()) {
            LazyRow(
                Modifier.stopAtEnd(),
                contentPadding = PaddingValues(start = 20.dp, end = Overscan.Horizontal, top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                itemsIndexed(chips) { index, chip ->
                    Chip(chip.title, selected = false, focusKey = "chip/$index") { actions.playRadio(chip) }
                }
            }
        }
        LazyColumn(
            // Closes in one step instead of letting focus wander under the open drawer.
            Modifier.onPreviewKeyEvent {
                val leaves = it.key == Key.DirectionLeft
                if (leaves && it.type == KeyEventType.KeyDown) onClose()
                leaves
            },
            state = list,
            contentPadding = PaddingValues(start = 20.dp, end = Overscan.Horizontal, top = 12.dp, bottom = 40.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            itemsIndexed(queue.orderedTracks) { index, track ->
                val isCurrent = index == queue.cursor
                var menuOpen by remember { mutableStateOf(false) }
                Surface(
                    onClick = { actions.jumpTo(index) },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(56.dp)
                        .onMenuKeyOrHold { menuOpen = true }
                        .then(if (isCurrent) Modifier.focusRequester(current) else Modifier),
                    shape = ClickableSurfaceDefaults.shape(RowShape),
                    colors = quietSurface(if (isCurrent) YMusicColors.SurfaceElevated else Color.Transparent),
                    border = focusRing(RowShape),
                    scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
                ) { TrackRowContent(track, isCurrent = isCurrent) }
                if (menuOpen) {
                    val remove = MenuAction("Remove from queue", R.drawable.ic_trash) { actions.removeFromQueue(index) }
                    TrackMenu(track, listOf(remove)) { menuOpen = false }
                }
            }
        }
    }
}
