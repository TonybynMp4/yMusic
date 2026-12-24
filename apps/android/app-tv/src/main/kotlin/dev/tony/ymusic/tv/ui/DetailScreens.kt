package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import dev.tony.ymusic.domain.ArtistPage
import dev.tony.ymusic.domain.CardShelf
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.data.ArtistViewModel
import dev.tony.ymusic.tv.data.TrackPage
import dev.tony.ymusic.tv.data.TrackPageViewModel

@Composable
fun AlbumScreen(id: String) {
    val app = LocalApp.current
    val model = viewModel {
        TrackPageViewModel(app.extras, app.youtubeRepository, app.account, app.libraryChanges) {
            val album = app.youtubeRepository.album(id)
            TrackPage(
                title = album.title,
                lines = listOfNotNull(
                    album.artists.joinToString(", ") { it.name }.ifEmpty { null },
                    album.subtitle,
                    songCount(album.tracks.size),
                ).distinct(),
                thumbnails = album.thumbnails,
                tracks = album.tracks,
                playlistId = album.audioPlaylistId,
                numbered = true,
                kept = album.saved.takeIf { album.audioPlaylistId != null },
                shelves = album.shelves,
            )
        }
    }
    TrackPageScreen(model)
}

@Composable
fun PlaylistScreen(id: String) {
    val app = LocalApp.current
    val model = viewModel {
        TrackPageViewModel(app.extras, app.youtubeRepository, app.account, app.libraryChanges) {
            val playlist = app.youtubeRepository.playlist(id)
            TrackPage(
                title = playlist.title,
                lines = listOfNotNull(playlist.subtitle, playlist.length ?: songCount(playlist.tracks.size)),
                thumbnails = playlist.thumbnails,
                tracks = playlist.tracks,
                playlistId = playlist.id.removePrefix("VL"),
                numbered = false,
                // YouTube sends a save button for Liked Music too, but it is always in the library.
                kept = playlist.saved.takeIf { playlist.id.removePrefix("VL") != "LM" },
                continuation = playlist.continuation,
            )
        }
    }
    TrackPageScreen(model)
}

private fun songCount(count: Int): String? = when (count) {
    0 -> null
    1 -> "1 song"
    else -> "$count songs"
}

@Composable
private fun TrackPageScreen(model: TrackPageViewModel) {
    val state by model.state.collectAsStateWithLifecycle()
    val actions = LocalApp.current.playerActions
    val navigator = LocalNavigator.current
    LoadPane(state, model::retry, defaultKey = "play") { page ->
        if (page.tracks.isEmpty() && page.shelves.isEmpty()) {
            Notice(R.drawable.ic_playlist, page.title.ifEmpty { "Nothing here" }, "There are no songs here to play.") {
                ActionButton("Go back", R.drawable.ic_x, "play", onClick = navigator::back)
            }
            return@LoadPane
        }
        ArtworkBackdrop(artworkUrl(page.thumbnails, 544), strength = 0.8f)
        Row {
            Column(
                Modifier
                    .width(264.dp)
                    .fillMaxHeight()
                    .padding(start = 28.dp, top = Overscan.Vertical, end = 20.dp, bottom = Overscan.Vertical),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Artwork(artworkUrl(page.thumbnails, 544), Modifier.size(if (page.kept == null) 200.dp else 170.dp), placeholder = R.drawable.ic_disc)
                Text(
                    page.title,
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                page.lines.forEach { Secondary(it) }
                Spacer(Modifier.weight(1f))
                ActionButton("Play all", R.drawable.ic_player_play_filled, "play", Modifier.fillMaxWidth()) {
                    if (actions.playAll(page.tracks, page.title, page.playlistId)) navigator.openPlayer()
                }
                ActionButton("Shuffle", R.drawable.ic_arrows_shuffle, "shuffle", Modifier.fillMaxWidth()) {
                    if (actions.shuffleAll(page.tracks, page.title, page.playlistId)) navigator.openPlayer()
                }
                page.kept?.let { kept ->
                    ActionButton(
                        if (kept) "Remove from library" else "Save to library",
                        if (kept) R.drawable.ic_bookmark_filled else R.drawable.ic_bookmark,
                        "keep",
                        Modifier.fillMaxWidth(),
                    ) {
                        if (actions.signedInOr("Sign in to save to your library")) {
                            model.toggleKept { actions.say("Couldn't change your library") }
                        }
                    }
                }
            }
            LazyColumn(
                Modifier.weight(1f),
                contentPadding = PaddingValues(top = Overscan.Vertical, bottom = 48.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                itemsIndexed(page.tracks) { index, track ->
                    TrackRow(
                        track,
                        "track/$index",
                        Modifier.padding(start = 4.dp, end = Overscan.Horizontal),
                        number = (index + 1).takeIf { page.numbered },
                    ) {
                        val played = actions.playList(page.tracks, index, page.title, page.playlistId)
                        if (played) navigator.openPlayer()
                    }
                }
                shelves(page.shelves)
            }
        }
    }
}

private fun LazyListScope.shelves(shelves: List<CardShelf>) {
    itemsIndexed(shelves) { index, shelf ->
        val modifier = Modifier.padding(top = 20.dp)
        Shelf(shelf, "shelf/$index", modifier)
    }
}

@Composable
fun ArtistScreen(id: String) {
    val app = LocalApp.current
    val model = viewModel { ArtistViewModel(app.youtubeRepository, app.extras, id, app.account, app.libraryChanges) }
    val state by model.state.collectAsStateWithLifecycle()
    val actions = LocalApp.current.playerActions
    val navigator = LocalNavigator.current
    LoadPane(state, model::retry, defaultKey = "play") { view ->
        val page = view.artist
        ArtworkBackdrop(artworkUrl(page.thumbnails.ifEmpty { page.avatar }, 544), strength = 0.8f)
        LazyColumn(
            contentPadding = PaddingValues(top = Overscan.Vertical, bottom = 48.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            item {
                ArtistHeader(page) {
                    if (actions.signedInOr("Sign in to subscribe")) {
                        model.toggleKept { actions.say("Couldn't change your subscription") }
                    }
                }
            }
            if (page.topSongs.isNotEmpty()) {
                item { Heading("Top songs", Modifier.padding(start = 28.dp, top = 16.dp, bottom = 4.dp)) }
            }
            itemsIndexed(page.topSongs) { index, track ->
                TrackRow(track, "track/$index", Modifier.padding(start = 28.dp, end = Overscan.Horizontal)) {
                    if (actions.playList(page.topSongs, index, page.name)) navigator.openPlayer()
                }
            }
            shelves(page.shelves)
        }
    }
}

@Composable
private fun ArtistHeader(page: ArtistPage, onSubscribe: () -> Unit) {
    val actions = LocalApp.current.playerActions
    val navigator = LocalNavigator.current
    Row(
        Modifier.padding(start = 28.dp, end = Overscan.Horizontal),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        Artwork(
            artworkUrl(page.avatar.ifEmpty { page.thumbnails }, 544),
            Modifier.size(170.dp),
            circle = true,
            placeholder = R.drawable.ic_user,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                page.name,
                style = MaterialTheme.typography.headlineLarge,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            page.description?.let { Secondary(it, maxLines = 2) }
            Spacer(Modifier.height(4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (page.topSongs.isNotEmpty()) {
                    ActionButton("Play all", R.drawable.ic_player_play_filled, "play") {
                        if (actions.playAll(page.topSongs, page.name)) navigator.openPlayer()
                    }
                    ActionButton("Shuffle", R.drawable.ic_arrows_shuffle, "shuffle") {
                        if (actions.shuffleAll(page.topSongs, page.name)) navigator.openPlayer()
                    }
                }
                val mix = page.mix
                val seed = mix?.videoId
                if (mix != null && seed != null) {
                    ActionButton("Radio", R.drawable.ic_broadcast, "radio") {
                        actions.playMix(seed, mix.playlistId, "${page.name} radio")
                        navigator.openPlayer()
                    }
                }
                page.subscribed?.let { subscribed ->
                    ActionButton(
                        if (subscribed) "Subscribed" else "Subscribe",
                        if (subscribed) R.drawable.ic_user_check else R.drawable.ic_user_plus,
                        "subscribe",
                        onClick = onSubscribe,
                    )
                }
            }
        }
    }
}
