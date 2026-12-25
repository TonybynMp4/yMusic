package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.domain.BrowseCard
import dev.tony.ymusic.domain.CardShelf
import dev.tony.ymusic.domain.ServerQueue
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.data.BrowseViewModel
import dev.tony.ymusic.tv.data.LibraryPage
import dev.tony.ymusic.tv.data.LibraryViewModel
import dev.tony.ymusic.tv.data.Load
import dev.tony.ymusic.youtube.BrowseLink
import dev.tony.ymusic.youtube.BrowsePage

private val PagePadding = PaddingValues(top = Overscan.Vertical, bottom = 48.dp)
private const val GRID_COLUMNS = 5
private const val MOOD_COLUMNS = 4

private const val HISTORY = "FEmusic_history"
private const val EMPTY_HISTORY = "Songs you play while signed in show up here. If they don't, " +
    "check that YouTube history is on for your account at myactivity.google.com."

/** Pages that are lists of songs rather than shelves of things to discover. */
private val SONG_LISTS = setOf(HISTORY, "FEmusic_liked_videos")

@Composable
fun HomeScreen() = ShelvesScreen("FEmusic_home", defaultKey = "shelf/0/0")

@Composable
fun ExploreScreen() = ShelvesScreen("FEmusic_explore", title = "Explore", defaultKey = "link/0")

/** Any page YouTube Music builds from shelves. */
@Composable
fun ShelvesScreen(id: String, params: String? = null, title: String? = null, defaultKey: String = "shelf/0/0") {
    val app = LocalApp.current
    val model = viewModel { BrowseViewModel(app.extras, id, params, app.account) }
    val state by model.state.collectAsStateWithLifecycle()
    val chip by model.selectedChip.collectAsStateWithLifecycle()
    val chips = remember { mutableStateOf<List<BrowseLink>>(emptyList()) }
    // The filters stay while the page they chose is loading.
    (state as? Load.Ready)?.data?.chips?.takeIf { it.isNotEmpty() && chip == null }?.let { chips.value = it }
    val filters = chips.value
    LoadPane(state, model::retry, defaultKey = chip?.let { "chip/${it.title}" } ?: defaultKey) { page ->
        if (page.shelves.isEmpty() && page.moods.isEmpty()) {
            val message = if (id == HISTORY) EMPTY_HISTORY else "YouTube Music has nothing to show here."
            Notice(R.drawable.ic_music, title ?: "Nothing here yet", message) {
                ActionButton("Try again", R.drawable.ic_refresh, RETRY_KEY, onClick = model::retry)
            }
            return@LoadPane
        }
        ShelfList(
            page,
            title = title ?: page.title.takeIf { id != "FEmusic_home" },
            onEnd = model::loadMore,
            songList = id in SONG_LISTS || id.startsWith(PODCAST_PREFIX),
        ) { if (filters.isNotEmpty()) FilterChips(filters, chip, model::selectChip) }
    }
}

@Composable
private fun FilterChips(chips: List<BrowseLink>, selected: BrowseLink?, onSelect: (BrowseLink) -> Unit) {
    LazyRow(Modifier.stopAtEnd(), contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        items(chips) { chip ->
            Chip(chip.title, selected = chip.title == selected?.title, focusKey = "chip/${chip.title}") { onSelect(chip) }
        }
    }
}

@Composable
private fun ShelfList(
    page: BrowsePage,
    title: String?,
    onEnd: () -> Unit,
    songList: Boolean,
    header: @Composable () -> Unit,
) {
    val list = rememberLazyListState()
    val nearEnd by remember {
        derivedStateOf {
            val last = list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
            last >= list.layoutInfo.totalItemsCount - 2
        }
    }
    LaunchedEffect(nearEnd, page) { if (nearEnd) onEnd() }
    // Colourless buttons lead to other pages, coloured ones are moods and genres.
    val (moods, links) = page.moods.partition { it.color != null }
    LazyColumn(state = list, contentPadding = PagePadding, verticalArrangement = Arrangement.spacedBy(20.dp)) {
        item { header() }
        if (!title.isNullOrEmpty()) {
            item { Text(title, Modifier.padding(start = 28.dp), style = MaterialTheme.typography.headlineMedium) }
        }
        if (links.isNotEmpty()) item { PageLinks(links) }
        val onlyCards = page.shelves.singleOrNull()?.cards.orEmpty()
        when {
            songList -> page.shelves.forEachIndexed { index, shelf -> songShelf(shelf, index) }
            onlyCards.size > GRID_COLUMNS -> cardGrid(onlyCards)
            else -> page.shelves.forEachIndexed { index, shelf ->
                item { Shelf(shelf, "shelf/$index") }
                if (index == 0 && moods.isNotEmpty()) item { MoodRow(moods) }
            }
        }
        if (page.shelves.isEmpty()) moodGrid(moods)
    }
}

/** The way into a page's sub-pages, such as New releases and Charts. */
@Composable
private fun PageLinks(links: List<BrowseLink>) {
    val navigator = LocalNavigator.current
    Row(Modifier.padding(horizontal = 28.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        links.forEachIndexed { index, link ->
            val icon = when (link.browseId) {
                "FEmusic_new_releases" -> R.drawable.ic_sparkles
                "FEmusic_charts" -> R.drawable.ic_chart_bar
                "FEmusic_moods_and_genres" -> R.drawable.ic_mood_smile
                else -> R.drawable.ic_compass
            }
            ActionButton(link.title, icon, "link/$index") { navigator.open(link.browseId, link.params, link.title) }
        }
    }
}

@Composable
private fun MoodRow(moods: List<BrowseLink>) = Column {
    Heading("Moods and genres", Modifier.padding(start = 28.dp))
    LazyRow(Modifier.stopAtEnd(), contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        itemsIndexed(moods) { index, mood -> MoodTile(mood, "mood/$index", Modifier.width(180.dp)) }
    }
}

private fun LazyListScope.moodGrid(moods: List<BrowseLink>) {
    itemsIndexed(moods.chunked(MOOD_COLUMNS)) { row, tiles ->
        Row(
            Modifier.padding(start = 28.dp, end = Overscan.Horizontal),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            tiles.forEachIndexed { column, mood ->
                // Named like a shelf so that the page's default finds the first one.
                MoodTile(mood, "shelf/$row/$column", Modifier.weight(1f))
            }
            repeat(MOOD_COLUMNS - tiles.size) { Spacer(Modifier.weight(1f)) }
        }
    }
}

@Composable
private fun MoodTile(mood: BrowseLink, focusKey: String, modifier: Modifier) {
    val navigator = LocalNavigator.current
    Surface(
        onClick = { navigator.open(mood.browseId, mood.params, mood.title) },
        modifier = modifier.height(56.dp).focusKey(focusKey),
        shape = ClickableSurfaceDefaults.shape(RowShape),
        colors = quietSurface(YMusicColors.SurfaceElevated),
        border = focusRing(RowShape),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
    ) {
        Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(6.dp).fillMaxHeight().background(mood.color?.let { Color(it) } ?: Color.Transparent))
            Text(
                mood.title,
                Modifier.padding(horizontal = 14.dp),
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private fun LazyListScope.cardGrid(cards: List<BrowseCard>) {
    itemsIndexed(cards.chunked(GRID_COLUMNS)) { row, line ->
        Row(Modifier.padding(horizontal = 28.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            line.forEachIndexed { column, card ->
                MediaCard(card, if (row == 0) "shelf/0/$column" else "grid/$row/$column")
            }
        }
    }
}

private fun LazyListScope.songShelf(shelf: CardShelf, index: Int) {
    item {
        val actions = LocalApp.current.playerActions
        val navigator = LocalNavigator.current
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (shelf.title.isNotEmpty()) Heading(shelf.title, Modifier.padding(start = 28.dp, bottom = 4.dp))
            shelf.tracks.forEachIndexed { row, track ->
                TrackRow(track, "shelf/$index/$row", Modifier.padding(start = 28.dp, end = Overscan.Horizontal)) {
                    if (actions.playList(shelf.tracks, row, shelf.title.ifEmpty { "your library" })) navigator.openPlayer()
                }
            }
        }
    }
}

@Composable
fun LibraryScreen() {
    val app = LocalApp.current
    val session by app.sessionStore.session.collectAsStateWithLifecycle()
    if (session?.hasAuthCookies() != true) {
        SignedOutLibrary()
        return
    }
    val model = viewModel { LibraryViewModel(app.youtubeRepository, app.account, app.libraryChanges) }
    val state by model.state.collectAsStateWithLifecycle()
    val defaultKey = if ((state as? Load.Ready)?.data?.resume != null) "resume" else "liked"
    LoadPane(state, model::retry, defaultKey) { page -> LibraryContent(page, model::retry) }
}

@Composable
private fun SignedOutLibrary() {
    val navigator = LocalNavigator.current
    FocusPane(ready = true, defaultKey = "sign-in") {
        Notice(
            R.drawable.ic_library,
            "Your library is one scan away",
            "Sign in with your phone to see your playlists, albums and artists here.",
        ) {
            ActionButton("Sign in with phone", R.drawable.ic_device_mobile, "sign-in", onClick = navigator::openPairing)
        }
    }
}

@Composable
private fun LibraryContent(page: LibraryPage, onRefresh: () -> Unit) {
    val navigator = LocalNavigator.current
    LazyColumn(contentPadding = PagePadding, verticalArrangement = Arrangement.spacedBy(20.dp)) {
        item {
            Row(
                Modifier.padding(start = 28.dp, end = Overscan.Horizontal),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Library", Modifier.weight(1f), style = MaterialTheme.typography.headlineMedium)
                page.resume?.let { ResumeButton(it) }
                ActionButton("Refresh", R.drawable.ic_refresh, "refresh", onClick = onRefresh)
            }
        }
        item {
            Row(Modifier.padding(horizontal = 28.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ActionButton("Liked music", R.drawable.ic_thumb_up, "liked") { navigator.openPlaylist("LM") }
                ActionButton("Songs", R.drawable.ic_music, "songs") {
                    navigator.openPage("FEmusic_liked_videos", title = "Songs")
                }
                ActionButton("History", R.drawable.ic_history, "history") {
                    navigator.openPage(HISTORY, title = "History")
                }
            }
        }
        if (page.playlists.isNotEmpty()) item { CardRow("Playlists", page.playlists, "playlists") }
        if (page.albums.isNotEmpty()) item { CardRow("Albums", page.albums, "albums") }
        if (page.artists.isNotEmpty()) item { CardRow("Artists", page.artists, "artists") }
        if (page.isEmpty) {
            item {
                Secondary(
                    "Playlists, albums and artists you save in YouTube Music show up here.",
                    Modifier.padding(horizontal = 28.dp),
                )
            }
        }
    }
}

/** Picks up the queue the account was last playing, on whichever device that was. */
@Composable
private fun ResumeButton(queue: ServerQueue) {
    val app = LocalApp.current
    val navigator = LocalNavigator.current
    val title = queue.tracks.getOrNull(queue.currentIndex)?.title.orEmpty()
    ActionButton("Resume ${title.take(28)}${if (title.length > 28) "..." else ""}", R.drawable.ic_history, "resume") {
        val played = app.playerActions.playList(queue.tracks, queue.currentIndex, queue.playingFrom, queue.playlistId)
        if (played) navigator.openPlayer()
    }
}
