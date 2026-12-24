package dev.tony.ymusic.tv.ui

import android.app.Activity
import android.content.Intent
import android.speech.RecognizerIntent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.tv.material3.Border
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.IconButton
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.domain.BrowseCard
import dev.tony.ymusic.domain.BrowseCardKind
import dev.tony.ymusic.domain.SearchFilter
import dev.tony.ymusic.domain.SearchResults
import dev.tony.ymusic.domain.SearchShelf
import dev.tony.ymusic.domain.SearchTopItem
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.data.Load
import dev.tony.ymusic.tv.data.SearchViewModel

private const val FIELD_KEY = "query"
private const val UNFILTERED_SONGS = 5
private const val GRID_COLUMNS = 5
private val SidePadding = Modifier.padding(start = 28.dp, end = Overscan.Horizontal)

@Composable
fun SearchScreen() {
    val app = LocalApp.current
    val model = viewModel { SearchViewModel(app.youtubeRepository) }
    val suggestions by model.suggestions.collectAsStateWithLifecycle()
    val results by model.results.collectAsStateWithLifecycle()
    val filter by model.filter.collectAsStateWithLifecycle()

    FocusPane(ready = true, defaultKey = FIELD_KEY) {
        val focus = LocalScreenFocus.current
        Column(Modifier.fillMaxSize().padding(top = Overscan.Vertical)) {
            SearchBar(model) {
                // The first chip, where spatial search would pick the one under the box's middle.
                if (suggestions.isNotEmpty()) focus.wanted = "suggestion/0"
                else if (results != null) focus.wanted = "filter/all"
            }
            if (suggestions.isNotEmpty()) {
                LazyRow(contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    itemsIndexed(suggestions) { index, suggestion ->
                        Chip(suggestion, selected = false, focusKey = "suggestion/$index") {
                            // The chip disappears with this press, so the field takes focus first.
                            focus.wanted = FIELD_KEY
                            model.submit(suggestion)
                        }
                    }
                }
            }
            if (results != null) {
                LazyRow(contentPadding = RowPadding, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    item { Chip("All", selected = filter == null, focusKey = "filter/all") { model.setFilter(null) } }
                    items(SearchFilter.entries) {
                        Chip(it.label(), selected = filter == it, focusKey = "filter/$it") { model.setFilter(it) }
                    }
                }
            }
            when (val state = results) {
                null -> Notice(
                    R.drawable.ic_search,
                    "Search YouTube Music",
                    "Press Select on the box above to type, or use the microphone.",
                )
                Load.Loading -> Notice(R.drawable.ic_search, "Searching", "One moment.")
                is Load.Failed -> ErrorNotice(state.message, model::retry)
                is Load.Ready -> Results(state.data, filter) { model.setFilter(it) }
            }
        }
    }
}

/** White means selected, as on YouTube Music. The ring stands clear of the chip so it shows on both. */
@Composable
private fun Chip(label: String, selected: Boolean, focusKey: String, onClick: () -> Unit) {
    val container = if (selected) YMusicColors.TextPrimary else YMusicColors.SurfaceElevated
    val content = if (selected) YMusicColors.Background else YMusicColors.TextPrimary
    val ring = Border(BorderStroke(2.dp, YMusicColors.FocusRing), inset = 3.dp, shape = RowShape)
    Surface(
        onClick = onClick,
        modifier = Modifier.focusKey(focusKey).semantics { this.selected = selected },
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

/**
 * The box is a button until it is pressed. A bare text field would open the on-screen keyboard
 * every time focus passed over it.
 */
@Composable
private fun SearchBar(model: SearchViewModel, onDown: () -> Unit) {
    val query by model.query.collectAsStateWithLifecycle()
    val screen = LocalScreenFocus.current
    val keyboard = LocalSoftwareKeyboardController.current
    var editing by remember { mutableStateOf(false) }

    fun stopEditing() {
        editing = false
        keyboard?.hide()
        screen.wanted = FIELD_KEY
    }

    BackHandler(enabled = editing) { stopEditing() }

    Row(
        SidePadding.padding(bottom = 4.dp).fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        val box = Modifier.weight(1f).height(48.dp)
        if (editing) {
            SearchField(
                query = query,
                onType = model::type,
                onSearch = {
                    model.submit()
                    stopEditing()
                },
                onLeave = { editing = false },
                onDown = onDown,
                modifier = box.background(YMusicColors.SurfaceElevated, CircleShape)
                    .border(2.dp, YMusicColors.FocusRing, CircleShape),
            )
        } else {
            Surface(
                onClick = { editing = true },
                modifier = box.focusKey(FIELD_KEY).semantics { contentDescription = "Search" },
                shape = ClickableSurfaceDefaults.shape(CircleShape),
                colors = quietSurface(YMusicColors.SurfaceElevated),
                border = focusRing(CircleShape),
                scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
            ) {
                SearchBoxRow(Modifier.fillMaxSize()) {
                    Text(
                        query.ifEmpty { "Search songs, albums, artists" },
                        color = if (query.isEmpty()) YMusicColors.TextSecondary else YMusicColors.TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        VoiceButton { model.submit(it) }
    }
}

@Composable
private fun SearchBoxRow(modifier: Modifier, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier.padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        TvIcon(R.drawable.ic_search, null, Modifier.size(20.dp), YMusicColors.TextSecondary)
        content()
    }
}

@Composable
private fun SearchField(
    query: String,
    onType: (String) -> Unit,
    onSearch: () -> Unit,
    onLeave: () -> Unit,
    onDown: () -> Unit,
    modifier: Modifier,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    val requester = remember { FocusRequester() }
    var hadFocus by remember { mutableStateOf(false) }
    // The cursor starts after what was typed before, not in front of it.
    var value by remember { mutableStateOf(TextFieldValue(query, TextRange(query.length))) }
    LaunchedEffect(Unit) {
        requester.tryRequest()
        keyboard?.show()
    }
    SearchBoxRow(modifier) {
        BasicTextField(
            value = value,
            onValueChange = {
                val changed = it.text != value.text
                value = it
                if (changed) onType(it.text)
            },
            modifier = Modifier
                .weight(1f)
                .focusRequester(requester)
                .onFocusChanged { if (it.isFocused) hadFocus = true else if (hadFocus) onLeave() }
                .onPreviewKeyEvent {
                    // Some remotes report as keyboards, which would leave Down stuck in the field.
                    if (it.key != Key.DirectionDown) return@onPreviewKeyEvent false
                    if (it.type == KeyEventType.KeyDown) onDown()
                    true
                },
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = YMusicColors.TextPrimary),
            cursorBrush = SolidColor(YMusicColors.TextPrimary),
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { onSearch() }),
        )
    }
}

/** Absent on devices with no speech recogniser. */
@Composable
private fun VoiceButton(onSpoken: (String) -> Unit) {
    val context = LocalContext.current
    val intent = remember {
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_WEB_SEARCH)
    }
    val available = remember { intent.resolveActivity(context.packageManager) != null }
    if (!available) return
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let(onSpoken)
        }
    }
    val actions = LocalApp.current.playerActions
    IconButton(
        onClick = { runCatching { launcher.launch(intent) }.onFailure { actions.say("Voice search isn't available") } },
        modifier = Modifier.focusKey("voice"),
    ) { TvIcon(R.drawable.ic_microphone, "Search by voice", Modifier.size(20.dp)) }
}

@Composable
private fun Results(results: SearchResults, filter: SearchFilter?, onFilter: (SearchFilter) -> Unit) {
    if (results.top == null && results.shelves.isEmpty()) {
        Notice(R.drawable.ic_search, "No results", "Try different words or another filter.")
        return
    }
    LazyColumn(
        contentPadding = PaddingValues(top = 8.dp, bottom = 48.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        results.top?.let { top ->
            item { Heading("Top result", SidePadding) }
            when (val item = top.item) {
                is SearchTopItem.TrackItem -> item { SearchTrack(item.track, "top") }
                is SearchTopItem.CardItem -> item { TopCard(item.card) }
            }
            itemsIndexed(top.tracks) { index, track -> SearchTrack(track, "top/$index") }
        }
        results.shelves.forEachIndexed { index, shelf ->
            when (shelf) {
                is SearchShelf.Tracks -> trackShelf(shelf, index, filter, onFilter)
                is SearchShelf.Cards -> cardShelf(shelf, index, filter)
            }
        }
    }
}

private fun LazyListScope.trackShelf(
    shelf: SearchShelf.Tracks,
    index: Int,
    filter: SearchFilter?,
    onFilter: (SearchFilter) -> Unit,
) {
    val shown = if (filter == null) shelf.tracks.take(UNFILTERED_SONGS) else shelf.tracks
    if (filter == null) item { Heading(shelf.filter.label(), SidePadding.padding(top = 16.dp)) }
    itemsIndexed(shown) { row, track -> SearchTrack(track, "shelf/$index/$row") }
    if (filter == null) {
        item {
            ActionButton(
                "Show all ${shelf.filter.label().lowercase()}",
                R.drawable.ic_search,
                "shelf/$index/all",
                SidePadding.padding(top = 4.dp),
            ) { onFilter(shelf.filter) }
        }
    }
}

private fun LazyListScope.cardShelf(shelf: SearchShelf.Cards, index: Int, filter: SearchFilter?) {
    if (filter == null) {
        item { CardRow(shelf.filter.label(), shelf.cards, "shelf/$index", Modifier.padding(top = 16.dp)) }
        return
    }
    itemsIndexed(shelf.cards.chunked(GRID_COLUMNS)) { row, cards ->
        Row(SidePadding.padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            cards.forEachIndexed { column, card -> MediaCard(card, "shelf/$index/${row * GRID_COLUMNS + column}") }
        }
    }
}

@Composable
private fun SearchTrack(track: Track, focusKey: String) {
    val actions = LocalApp.current.playerActions
    val navigator = LocalNavigator.current
    TrackRow(track, focusKey, SidePadding) { if (actions.playWithRadio(track)) navigator.openPlayer() }
}

@Composable
private fun TopCard(card: BrowseCard) {
    val navigator = LocalNavigator.current
    Surface(
        onClick = { navigator.open(card) },
        modifier = SidePadding.fillMaxWidth().height(80.dp).focusKey("top"),
        shape = ClickableSurfaceDefaults.shape(RowShape),
        colors = quietSurface(YMusicColors.SurfaceQuiet),
        border = focusRing(RowShape),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
    ) {
        Row(
            Modifier.fillMaxSize().padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Artwork(artworkUrl(card.thumbnails, 200), Modifier.size(60.dp), card.kind == BrowseCardKind.ARTIST)
            Column {
                Text(card.title, style = MaterialTheme.typography.titleMedium, maxLines = 1)
                card.subtitle?.let { Secondary(it) }
            }
        }
    }
}
