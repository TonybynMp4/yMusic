package dev.tony.ymusic.tv.data

import androidx.lifecycle.viewModelScope
import dev.tony.ymusic.domain.ArtistPage
import dev.tony.ymusic.domain.CardShelf
import dev.tony.ymusic.domain.Thumbnail
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.youtube.BrowseLink
import dev.tony.ymusic.youtube.BrowsePage
import dev.tony.ymusic.youtube.YouTubeExtras
import dev.tony.ymusic.youtube.YouTubeRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** A page of shelves that grows as the viewer scrolls, with the filters YouTube puts on top of it. */
class BrowseViewModel private constructor(
    private val extras: YouTubeExtras,
    private val browseId: String,
    private val chip: MutableStateFlow<BrowseLink?>,
    account: Flow<String?>,
    params: String?,
) : LoadViewModel<BrowsePage>(
    combine(account, chip) { key, selected -> key to selected },
    {
        val selected = chip.value
        extras.browse(selected?.browseId ?: browseId, selected?.params ?: params)
    },
) {
    constructor(extras: YouTubeExtras, browseId: String, params: String?, account: Flow<String?>) :
        this(extras, browseId, MutableStateFlow(null), account, params)

    val selectedChip: StateFlow<BrowseLink?> get() = chip
    private var moreJob: Job? = null

    /** Choosing the selected filter again goes back to the whole page. */
    fun selectChip(link: BrowseLink) {
        moreJob?.cancel()
        chip.value = link.takeIf { it.title != chip.value?.title }
    }

    /** A failure is silent, and scrolling again retries it. */
    fun loadMore() {
        val token = (state.value as? Load.Ready)?.data?.continuation ?: return
        if (moreJob?.isActive == true) return
        moreJob = viewModelScope.launch {
            attempt { extras.more(token) }.onSuccess { next ->
                updateReady { current -> if (current.continuation == token) current + next else current }
            }
        }
    }
}

/** An album, playlist or artist that can be kept in the library, and whether it is. */
interface Keepable {
    /** Null when it can't be: signed out, or the account's own playlist. */
    val kept: Boolean?
}

abstract class KeepableViewModel<T : Keepable>(
    reloadOn: Flow<Any?>,
    private val libraryChanges: MutableStateFlow<Int>,
    load: suspend () -> T,
) : LoadViewModel<T>(reloadOn, load) {
    protected abstract fun withKept(page: T, kept: Boolean): T
    protected abstract suspend fun save(page: T, kept: Boolean)

    /** Shows the change at once and takes it back if YouTube refuses it. */
    fun toggleKept(onFailure: () -> Unit) {
        val page = (state.value as? Load.Ready)?.data ?: return
        val before = page.kept ?: return
        updateReady { withKept(it, !before) }
        viewModelScope.launch {
            attempt { save(page, !before) }
                .onSuccess { libraryChanges.update { it + 1 } }
                .onFailure {
                    updateReady { withKept(it, before) }
                    onFailure()
                }
        }
    }
}

/** What albums and playlists have in common on screen. */
data class TrackPage(
    val title: String,
    val lines: List<String>,
    val thumbnails: List<Thumbnail>,
    val tracks: List<Track>,
    val playlistId: String?,
    val numbered: Boolean,
    override val kept: Boolean? = null,
    val shelves: List<CardShelf> = emptyList(),
    /** Where the rest of a long playlist is. */
    val continuation: String? = null,
) : Keepable

class TrackPageViewModel(
    private val extras: YouTubeExtras,
    private val repository: YouTubeRepository,
    account: Flow<String?>,
    libraryChanges: MutableStateFlow<Int>,
    load: suspend () -> TrackPage,
) : KeepableViewModel<TrackPage>(account, libraryChanges, load) {
    init {
        viewModelScope.launch {
            state.map { (it as? Load.Ready)?.data?.continuation }.distinctUntilChanged().collectLatest(::loadRest)
        }
    }

    /** Runs on its own, so that Play all and Shuffle soon cover the whole playlist. */
    private suspend fun loadRest(token: String?) {
        if (token == null) return
        val (tracks, next) = attempt { repository.playlistMore(token) }.getOrNull() ?: return
        updateReady { page ->
            page.copy(
                tracks = page.tracks + tracks,
                continuation = next.takeIf { it != token && tracks.isNotEmpty() && page.tracks.size < MAX_PLAYLIST_TRACKS },
            )
        }
    }

    override fun withKept(page: TrackPage, kept: Boolean) = page.copy(kept = kept)

    override suspend fun save(page: TrackPage, kept: Boolean) = extras.setSaved(checkNotNull(page.playlistId), kept)

    private companion object {
        const val MAX_PLAYLIST_TRACKS = 2_000
    }
}

data class ArtistView(val artist: ArtistPage) : Keepable {
    override val kept: Boolean? get() = artist.subscribed
}

class ArtistViewModel(
    private val repository: YouTubeRepository,
    private val extras: YouTubeExtras,
    private val id: String,
    account: Flow<String?>,
    libraryChanges: MutableStateFlow<Int>,
) : KeepableViewModel<ArtistView>(account, libraryChanges, { ArtistView(repository.artist(id)) }) {
    override fun withKept(page: ArtistView, kept: Boolean) = ArtistView(page.artist.copy(subscribed = kept))
    override suspend fun save(page: ArtistView, kept: Boolean) = extras.setSubscribed(id, kept)
}
