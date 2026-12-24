package dev.tony.ymusic.tv.ui

import android.view.KeyEvent
import androidx.annotation.DrawableRes
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.tv.material3.Border
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Icon
import androidx.tv.material3.IconButton
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import coil3.compose.AsyncImage
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.design.YMusicFormat
import dev.tony.ymusic.domain.BrowseCard
import dev.tony.ymusic.domain.BrowseCardKind
import dev.tony.ymusic.domain.CardShelf
import dev.tony.ymusic.domain.ShelfMore
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.data.Load
import dev.tony.ymusic.tv.data.attempt
import dev.tony.ymusic.tv.data.loadErrorMessage
import dev.tony.ymusic.youtube.PlaylistOption

/** Where screens can send the viewer. */
interface Navigator {
    fun openAlbum(id: String)
    fun openPlaylist(id: String)
    fun openArtist(id: String)
    fun openPlayer()
    fun openPairing()
    fun openPage(id: String, params: String? = null, title: String? = null)
    fun openHome()
    fun back()
}

val LocalNavigator = staticCompositionLocalOf<Navigator> { error("LocalNavigator not provided") }

/** Where "See all" and the like lead: some ids are playlists or albums, the rest are pages of shelves. */
fun Navigator.open(id: String, params: String? = null, title: String? = null) = when {
    id.startsWith("VL") -> openPlaylist(id)
    id.startsWith("MPREb_") -> openAlbum(id)
    id.startsWith("UC") && params == null -> openArtist(id)
    else -> openPage(id, params, title)
}

fun Navigator.open(card: BrowseCard) = if (card.id.startsWith(PODCAST_PREFIX)) openPage(card.id, title = card.title) else when (card.kind) {
    BrowseCardKind.ALBUM -> openAlbum(card.id)
    BrowseCardKind.PLAYLIST -> openPlaylist(card.id)
    BrowseCardKind.ARTIST -> openArtist(card.id)
}

val ScreenPadding = PaddingValues(start = 28.dp, top = Overscan.Vertical, end = Overscan.Horizontal, bottom = 40.dp)
val RowPadding = PaddingValues(start = 28.dp, end = Overscan.Horizontal, top = 8.dp, bottom = 8.dp)
const val PODCAST_PREFIX = "MPSP"
private const val PLACEHOLDER_ALPHA = 0.55f

@Composable
fun TvIcon(@DrawableRes id: Int, description: String?, modifier: Modifier = Modifier, tint: Color? = null) {
    if (tint == null) Icon(painterResource(id), description, modifier)
    else Icon(painterResource(id), description, modifier, tint)
}

@Composable
fun Artwork(
    url: String?,
    modifier: Modifier = Modifier,
    circle: Boolean = false,
    @DrawableRes placeholder: Int = R.drawable.ic_music,
) {
    Box(
        modifier.clip(artworkShape(circle)).background(YMusicColors.SurfaceElevated),
        contentAlignment = Alignment.Center,
    ) {
        TvIcon(placeholder, null, Modifier.size(24.dp), YMusicColors.TextSecondary)
        if (url != null) {
            AsyncImage(url, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        }
    }
}

@Composable
fun Heading(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
}

@Composable
fun Secondary(text: String, modifier: Modifier = Modifier, maxLines: Int = 1) {
    Text(
        text,
        modifier,
        color = YMusicColors.TextSecondary,
        style = MaterialTheme.typography.bodyMedium,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
fun ActionButton(
    label: String,
    @DrawableRes icon: Int,
    focusKey: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    Button(
        onClick = onClick,
        modifier = modifier.focusKey(focusKey),
        scale = ButtonDefaults.scale(focusedScale = 1.04f),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
    ) {
        TvIcon(icon, null, Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Text(label, maxLines = 1)
    }
}

@Composable
fun MediaCard(card: BrowseCard, focusKey: String, modifier: Modifier = Modifier, width: Dp = 140.dp) {
    val navigator = LocalNavigator.current
    val circle = card.kind == BrowseCardKind.ARTIST
    val shape = artworkShape(circle)
    Column(modifier.width(width)) {
        Surface(
            onClick = { navigator.open(card) },
            modifier = Modifier
                .size(width)
                .focusKey(focusKey)
                .semantics { contentDescription = listOfNotNull(card.title, card.subtitle).joinToString(", ") },
            shape = ClickableSurfaceDefaults.shape(shape),
            colors = quietSurface(),
            border = focusRing(shape),
            scale = ClickableSurfaceDefaults.scale(focusedScale = 1.05f),
        ) {
            Artwork(
                artworkUrl(card.thumbnails, 400),
                Modifier.fillMaxSize(),
                circle = circle,
                placeholder = if (circle) R.drawable.ic_user else R.drawable.ic_disc,
            )
        }
        Spacer(Modifier.height(10.dp))
        Text(card.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
        card.subtitle?.let { Secondary(it) }
    }
}

/** Any shelf YouTube sends: cards, songs, or music videos. */
@Composable
fun Shelf(shelf: CardShelf, keyPrefix: String, modifier: Modifier = Modifier) {
    val videos = shelf.tracks.isNotEmpty() && shelf.tracks.all { it.isVideo }
    when {
        shelf.cards.isNotEmpty() -> CardRow(shelf.title, shelf.cards, keyPrefix, modifier, shelf.more)
        videos -> VideoRow(shelf.title, shelf.tracks, keyPrefix, modifier)
        else -> QuickPicks(shelf.title, shelf.tracks, keyPrefix, modifier)
    }
}

@Composable
fun CardRow(
    title: String?,
    cards: List<BrowseCard>,
    keyPrefix: String,
    modifier: Modifier = Modifier,
    more: ShelfMore? = null,
) {
    val navigator = LocalNavigator.current
    Column(modifier) {
        if (!title.isNullOrEmpty()) Heading(title, Modifier.padding(start = 28.dp, end = Overscan.Horizontal))
        LazyRow(Modifier.stopAtEnd(), contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            itemsIndexed(cards) { index, card -> MediaCard(card, "$keyPrefix/$index") }
            // At the end, where the viewer is once the shelf has run out.
            if (more != null) {
                item { SeeAllCard("$keyPrefix/more") { navigator.open(more.browseId, more.params, title) } }
            }
        }
    }
}

@Composable
private fun SeeAllCard(focusKey: String, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.size(140.dp).focusKey(focusKey),
        shape = ClickableSurfaceDefaults.shape(ArtworkShape),
        colors = quietSurface(YMusicColors.SurfaceElevated),
        border = focusRing(ArtworkShape),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.05f),
    ) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("See all") } }
}

/** Music videos, wide like their pictures. Choosing one turns video on. */
@Composable
fun VideoRow(title: String, tracks: List<Track>, keyPrefix: String, modifier: Modifier = Modifier) {
    val play = rememberPlaySong()
    Column(modifier) {
        if (title.isNotEmpty()) Heading(title, Modifier.padding(start = 28.dp, end = Overscan.Horizontal))
        LazyRow(Modifier.stopAtEnd(), contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            itemsIndexed(tracks) { index, track ->
                var menuOpen by remember { mutableStateOf(false) }
                Column(Modifier.width(VideoCardWidth).onMenuKeyOrHold { menuOpen = true }) {
                    Surface(
                        onClick = { play(track) },
                        modifier = Modifier
                            .size(VideoCardWidth, VideoCardWidth * 9 / 16)
                            .focusKey("$keyPrefix/$index")
                            .semantics { contentDescription = "${track.title}, ${track.artistLine}" },
                        shape = ClickableSurfaceDefaults.shape(ArtworkShape),
                        colors = quietSurface(),
                        border = focusRing(ArtworkShape),
                        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.05f),
                    ) {
                        Artwork(artworkUrl(track.thumbnails, 640), Modifier.fillMaxSize(), placeholder = R.drawable.ic_movie)
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(track.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Secondary(track.artistLine)
                }
                if (menuOpen) TrackMenu(track) { menuOpen = false }
            }
        }
    }
}

private val VideoCardWidth = 232.dp

/** Plays one song with its radio and opens the player. A music video plays as one. */
@Composable
fun rememberPlaySong(): (Track) -> Unit {
    val app = LocalApp.current
    val navigator = LocalNavigator.current
    return { track ->
        if (track.isVideo) app.setOptions(app.options.value.copy(videoOn = true))
        if (app.playerActions.playWithRadio(track)) navigator.openPlayer()
    }
}

/** Songs as columns of three that scroll sideways, like YouTube Music's quick picks. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun QuickPicks(title: String, tracks: List<Track>, keyPrefix: String, modifier: Modifier = Modifier) {
    val play = rememberPlaySong()
    val density = LocalDensity.current
    val scroll = remember(density) { SongColumnScroll(density) }
    Column(modifier) {
        if (title.isNotEmpty()) Heading(title, Modifier.padding(start = 28.dp, end = Overscan.Horizontal))
        CompositionLocalProvider(LocalBringIntoViewSpec provides scroll) {
            LazyRow(Modifier.stopAtEnd(), contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                itemsIndexed(tracks.chunked(3)) { column, songs ->
                    Column(Modifier.width(SongColumnWidth), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        songs.forEachIndexed { row, track ->
                            TrackRow(track, "$keyPrefix/${column * 3 + row}", compact = true) { play(track) }
                        }
                    }
                }
            }
        }
    }
}

/** White means selected, as on YouTube Music. The ring stands clear of the chip so it shows on both. */
@Composable
fun Chip(label: String, selected: Boolean, focusKey: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val container = if (selected) YMusicColors.TextPrimary else YMusicColors.SurfaceElevated
    val content = if (selected) YMusicColors.Background else YMusicColors.TextPrimary
    val ring = Border(BorderStroke(2.dp, YMusicColors.FocusRing), inset = 3.dp, shape = RowShape)
    Surface(
        onClick = onClick,
        modifier = modifier.focusKey(focusKey).semantics { this.selected = selected },
        shape = ClickableSurfaceDefaults.shape(RowShape),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = container,
            contentColor = content,
            focusedContainerColor = container,
            focusedContentColor = content,
            pressedContainerColor = container,
            pressedContentColor = content,
        ),
        border = ClickableSurfaceDefaults.border(focusedBorder = ring, pressedBorder = ring),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
    ) {
        Text(
            label,
            Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
        )
    }
}

private val SongColumnWidth = 360.dp
private val MoreButtonSize = 40.dp

/**
 * Scrolls a column of songs to the start of its row, whether the song or the button at its end
 * has focus. The default would bring only the button into place and push the artwork off screen.
 */
@OptIn(ExperimentalFoundationApi::class)
private class SongColumnScroll(private val density: Density) : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float = with(density) {
        val isMoreButton = size <= MoreButtonSize.toPx() + 1f
        val withinColumn = if (isMoreButton) (SongColumnWidth - MoreButtonSize).toPx() else 0f
        offset - withinColumn - 28.dp.toPx()
    }
}

/**
 * A song. Select plays it. Its other actions open from the button on its right, from holding
 * Select, or from the remote's Menu key.
 */
@Composable
fun TrackRow(
    track: Track,
    focusKey: String,
    modifier: Modifier = Modifier,
    number: Int? = null,
    compact: Boolean = false,
    onPlay: () -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    Row(
        modifier.fillMaxWidth().onMenuKeyOrHold { menuOpen = true },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Surface(
            onClick = onPlay,
            modifier = Modifier.weight(1f).height(56.dp).focusKey(focusKey),
            shape = ClickableSurfaceDefaults.shape(RowShape),
            colors = quietSurface(),
            border = focusRing(RowShape),
            scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
        ) {
            TrackRowContent(track, number, showDuration = !compact)
        }
        IconButton(onClick = { menuOpen = true }, Modifier.size(MoreButtonSize).focusKey("$focusKey/more")) {
            TvIcon(R.drawable.ic_dots_vertical, "More for ${track.title}", Modifier.size(20.dp))
        }
    }
    if (menuOpen) TrackMenu(track) { menuOpen = false }
}

@Composable
fun TrackRowContent(track: Track, number: Int? = null, showDuration: Boolean = true, isCurrent: Boolean? = null) {
    val playing = isCurrent ?: (LocalNowPlaying.current.track?.id == track.id)
    Row(
        Modifier.fillMaxSize().padding(horizontal = 10.dp).alpha(if (track.isPlayable) 1f else PLACEHOLDER_ALPHA),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (number != null) {
            Box(Modifier.width(28.dp), contentAlignment = Alignment.Center) {
                if (playing) PlayingIcon() else Secondary(number.toString())
            }
        } else {
            Box(contentAlignment = Alignment.Center) {
                Artwork(artworkUrl(track.thumbnails, 120), Modifier.size(40.dp))
                if (playing) {
                    Box(
                        Modifier.size(40.dp).clip(ArtworkShape).background(YMusicColors.Background.copy(alpha = 0.85f)),
                        contentAlignment = Alignment.Center,
                    ) { PlayingIcon() }
                }
            }
        }
        Column(Modifier.weight(1f)) {
            Text(track.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (track.isExplicit) ExplicitBadge()
                if (track.artists.isNotEmpty()) Secondary(track.artistLine)
            }
        }
        if (showDuration) Secondary(YMusicFormat.formatDuration(track.durationMs))
    }
}

@Composable
private fun ExplicitBadge() = Box(
    Modifier
        .size(14.dp)
        .clip(RoundedCornerShape(2.dp))
        .background(YMusicColors.TextSecondary)
        .clearAndSetSemantics { contentDescription = "Explicit" },
    contentAlignment = Alignment.Center,
) {
    Text("E", color = YMusicColors.Background, fontSize = 10.sp, lineHeight = 10.sp, fontWeight = FontWeight.Bold)
}

@Composable
private fun PlayingIcon() = TvIcon(R.drawable.ic_volume, "Playing", Modifier.size(20.dp), YMusicColors.BrandRed)

private fun isSelectKey(keyCode: Int) = keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
    keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER

/**
 * Surface has its own long press, but it opens on key down and then waits for a key up that goes
 * to the menu's window instead, which swallows the row's next click. This takes the hold first.
 */
@Composable
fun Modifier.onMenuKeyOrHold(open: () -> Unit): Modifier = onPreviewKeyEvent { event ->
    val key = event.nativeKeyEvent
    when {
        key.keyCode == KeyEvent.KEYCODE_MENU -> {
            if (key.action == KeyEvent.ACTION_UP) open()
            true
        }
        isSelectKey(key.keyCode) && key.action == KeyEvent.ACTION_DOWN && key.repeatCount > 0 -> {
            if (key.repeatCount == 1) open()
            true
        }
        else -> false
    }
}

data class MenuAction(
    val label: String,
    @DrawableRes val icon: Int,
    /** False keeps the menu open, for an entry that leads to more choices. */
    val closes: Boolean = true,
    val run: () -> Unit,
)

private enum class MenuPage { ACTIONS, PLAYLISTS }

@Composable
fun TrackMenu(track: Track, extra: List<MenuAction> = emptyList(), onDismiss: () -> Unit) {
    val app = LocalApp.current
    val actions = app.playerActions
    val navigator = LocalNavigator.current
    val session by app.sessionStore.session.collectAsStateWithLifecycle()
    var page by remember { mutableStateOf(MenuPage.ACTIONS) }
    val entries = extra + buildList {
        if (track.isPlayable) {
            add(MenuAction("Play next", R.drawable.ic_player_track_next) { actions.playNext(track) })
            add(MenuAction("Add to queue", R.drawable.ic_playlist_add) { actions.addToQueue(track) })
            if (track.id.videoId != null) {
                add(
                    MenuAction("Start radio", R.drawable.ic_broadcast) {
                        if (actions.playWithRadio(track)) navigator.openPlayer()
                    },
                )
            }
        }
        if (track.id.videoId != null && session?.hasAuthCookies() == true) {
            add(MenuAction("Save to playlist", R.drawable.ic_playlist, closes = false) { page = MenuPage.PLAYLISTS })
        }
        track.albumId?.let { id -> add(MenuAction("Go to album", R.drawable.ic_disc) { navigator.openAlbum(id) }) }
        track.artists.filter { it.channelId != null }.take(3).forEach { artist ->
            val label = if (track.artists.size == 1) "Go to artist" else "Go to ${artist.name}"
            add(MenuAction(label, R.drawable.ic_user) { navigator.openArtist(checkNotNull(artist.channelId)) })
        }
        add(MenuAction("Close", R.drawable.ic_x) { })
    }
    TvDialog(onDismiss) {
        Heading(if (page == MenuPage.PLAYLISTS) "Save to playlist" else track.title)
        if (page == MenuPage.PLAYLISTS) Secondary(track.title)
        else if (track.artists.isNotEmpty()) Secondary(track.artistLine)
        Spacer(Modifier.height(12.dp))
        when (page) {
            MenuPage.ACTIONS -> MenuEntries(entries, onDismiss)
            MenuPage.PLAYLISTS -> PlaylistChoices(track, onDismiss)
        }
    }
}

/** A dialog with a title and a list of choices. */
@Composable
fun MenuDialog(title: String, entries: List<MenuAction>, onDismiss: () -> Unit) = TvDialog(onDismiss) {
    Heading(title)
    Spacer(Modifier.height(12.dp))
    MenuEntries(entries, onDismiss)
}

@Composable
private fun PlaylistChoices(track: Track, onDismiss: () -> Unit) {
    val actions = LocalApp.current.playerActions
    val options by produceState<Load<List<PlaylistOption>>>(Load.Loading, track) {
        value = attempt { actions.playlistOptions(track) }
            .fold(onSuccess = { Load.Ready(it) }, onFailure = { Load.Failed(loadErrorMessage(it)) })
    }
    val close = MenuAction("Close", R.drawable.ic_x) { }
    when (val state = options) {
        Load.Loading -> MenuEntries(listOf(MenuAction("Loading your playlists", R.drawable.ic_playlist, false) { }), onDismiss)
        is Load.Failed -> {
            Secondary(state.message, maxLines = 2)
            MenuEntries(listOf(close), onDismiss)
        }
        is Load.Ready -> {
            if (state.data.isEmpty()) Secondary("You have no playlists of your own yet.", maxLines = 2)
            MenuEntries(
                state.data.map { option ->
                    val icon = if (option.containsTrack) R.drawable.ic_check else R.drawable.ic_playlist
                    MenuAction(option.title, icon) { actions.addToPlaylist(track, option) }
                } + close,
                onDismiss,
            )
        }
    }
}

@Composable
private fun MenuEntries(entries: List<MenuAction>, onDismiss: () -> Unit) {
    val first = remember { FocusRequester() }
    LaunchedEffect(Unit) { first.tryRequest() }
    Column(Modifier.heightIn(max = 380.dp).verticalScroll(rememberScrollState()).padding(2.dp)) {
        entries.forEachIndexed { index, entry ->
            Surface(
                onClick = {
                    if (entry.closes) onDismiss()
                    entry.run()
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .then(if (index == 0) Modifier.focusRequester(first) else Modifier),
                shape = ClickableSurfaceDefaults.shape(RowShape),
                colors = quietSurface(),
                border = focusRing(RowShape),
                scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
            ) {
                Row(
                    Modifier.fillMaxSize().padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    TvIcon(entry.icon, null, Modifier.size(20.dp))
                    Text(entry.label, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/**
 * A dialog that ignores Select until it is pressed afresh. When holding Select opened it, the
 * release arrives here and would otherwise click the first entry.
 */
@Composable
fun TvDialog(onDismiss: () -> Unit, content: @Composable () -> Unit) {
    Dialog(onDismissRequest = onDismiss) {
        var armed by remember { mutableStateOf(false) }
        Column(
            Modifier
                .width(360.dp)
                .clip(RowShape)
                .background(YMusicColors.SurfaceElevated)
                .onPreviewKeyEvent { event ->
                    val key = event.nativeKeyEvent
                    if (!isSelectKey(key.keyCode)) return@onPreviewKeyEvent false
                    if (key.action == KeyEvent.ACTION_DOWN && key.repeatCount == 0) armed = true
                    !armed
                }
                .padding(20.dp),
        ) { content() }
    }
}

/** Shows loading placeholders, a retry screen or the content, and moves focus to match. */
@Composable
fun <T> LoadPane(
    state: Load<T>,
    onRetry: () -> Unit,
    defaultKey: String,
    content: @Composable (T) -> Unit,
) {
    FocusPane(
        ready = state !is Load.Loading,
        defaultKey = if (state is Load.Failed) RETRY_KEY else defaultKey,
    ) {
        when (state) {
            Load.Loading -> LoadingShelves()
            is Load.Failed -> ErrorNotice(state.message, onRetry)
            is Load.Ready -> content(state.data)
        }
    }
}

const val RETRY_KEY = "retry"

@Composable
fun ErrorNotice(message: String, onRetry: () -> Unit) {
    Notice(R.drawable.ic_alert_triangle, "Something went wrong", message) {
        ActionButton("Try again", R.drawable.ic_refresh, RETRY_KEY, onClick = onRetry)
    }
}

/** A centred message for a screen with nothing else to show. */
@Composable
fun Notice(
    @DrawableRes icon: Int,
    title: String,
    message: String,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Column(
        Modifier.fillMaxSize().padding(ScreenPadding),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
    ) {
        TvIcon(icon, null, Modifier.size(48.dp), YMusicColors.TextSecondary)
        Text(title, style = MaterialTheme.typography.headlineSmall)
        Text(
            message,
            Modifier.widthIn(max = 480.dp),
            color = YMusicColors.TextSecondary,
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), content = actions)
    }
}

@Composable
private fun LoadingShelves() {
    val transition = rememberInfiniteTransition(label = "loading")
    val pulse by transition.animateFloat(
        initialValue = 0.5f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse),
        label = "loading",
    )
    Column(
        Modifier.fillMaxSize().padding(ScreenPadding).semantics { contentDescription = "Loading" }.alpha(pulse),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        repeat(2) {
            Block(Modifier.size(width = 200.dp, height = 22.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                repeat(5) { Block(Modifier.size(140.dp)) }
            }
        }
    }
}

@Composable
private fun Block(modifier: Modifier) = Box(modifier.clip(ArtworkShape).background(YMusicColors.SurfaceElevated))

@Composable
fun Avatar(url: String?, size: Dp) = Artwork(url, Modifier.size(size).clip(CircleShape), true, R.drawable.ic_user)
