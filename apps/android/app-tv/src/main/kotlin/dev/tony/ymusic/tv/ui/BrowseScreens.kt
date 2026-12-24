package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import dev.tony.ymusic.domain.ServerQueue
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.data.HomeViewModel
import dev.tony.ymusic.tv.data.LibraryPage
import dev.tony.ymusic.tv.data.LibraryViewModel
import dev.tony.ymusic.tv.data.Load

private val PagePadding = PaddingValues(top = Overscan.Vertical, bottom = 48.dp)

@Composable
fun HomeScreen() {
    val app = LocalApp.current
    val model = viewModel { HomeViewModel(app.youtubeRepository, app.account) }
    val state by model.state.collectAsStateWithLifecycle()
    LoadPane(state, model::retry, defaultKey = "shelf/0/0") { page ->
        if (page.shelves.isEmpty()) {
            Notice(R.drawable.ic_home, "Nothing here yet", "YouTube Music sent an empty home page.") {
                ActionButton("Try again", R.drawable.ic_refresh, RETRY_KEY, onClick = model::retry)
            }
            return@LoadPane
        }
        val list = rememberLazyListState()
        val nearEnd by remember {
            derivedStateOf {
                val last = list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0
                last >= list.layoutInfo.totalItemsCount - 2
            }
        }
        LaunchedEffect(nearEnd, page.shelves.size) { if (nearEnd) model.loadMore() }
        LazyColumn(state = list, contentPadding = PagePadding, verticalArrangement = Arrangement.spacedBy(20.dp)) {
            itemsIndexed(page.shelves) { index, shelf ->
                if (shelf.cards.isNotEmpty()) CardRow(shelf.title, shelf.cards, "shelf/$index")
                else QuickPicks(shelf.title, shelf.tracks, "shelf/$index")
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
    val model = viewModel { LibraryViewModel(app.youtubeRepository, app.account) }
    val state by model.state.collectAsStateWithLifecycle()
    val defaultKey = if ((state as? Load.Ready)?.data?.resume != null) "resume" else "refresh"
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
