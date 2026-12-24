package dev.tony.ymusic.tv.data

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.tony.ymusic.domain.BrowseCard
import dev.tony.ymusic.domain.HomePage
import dev.tony.ymusic.domain.SearchFilter
import dev.tony.ymusic.domain.SearchResults
import dev.tony.ymusic.domain.ServerQueue
import dev.tony.ymusic.youtube.YouTubeRepository
import dev.tony.ymusic.youtube.YouTubeSession
import dev.tony.ymusic.youtube.parseCookieHeader
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

internal suspend fun <T> Flow<T>.collectLatestDistinct(action: suspend (T) -> Unit) =
    distinctUntilChanged().collectLatest(action)

/**
 * Tells accounts apart without reacting to cookie rotation: rotating replaces the
 * `*SIDTS` cookies and leaves SAPISID alone. Null when signed out.
 */
fun accountKey(session: YouTubeSession?): String? {
    if (session == null || !session.hasAuthCookies()) return null
    val cookies = parseCookieHeader(session.cookieHeader)
    return "${cookies["SAPISID"] ?: cookies["__Secure-3PAPISID"]}/${session.pageId.orEmpty()}"
}

class HomeViewModel(
    private val repository: YouTubeRepository,
    account: Flow<String?>,
) : LoadViewModel<HomePage>(account, { repository.home() }) {
    private var moreJob: Job? = null

    /** Appends the next batch of shelves. A failure is silent, and scrolling again retries it. */
    fun loadMore() {
        val page = (state.value as? Load.Ready)?.data ?: return
        val token = page.continuation ?: return
        if (moreJob?.isActive == true) return
        moreJob = viewModelScope.launch {
            attempt { repository.home(token) }.onSuccess { next ->
                updateReady { current ->
                    if (current.continuation != token) return@updateReady current
                    HomePage(
                        shelves = current.shelves + next.shelves,
                        continuation = next.continuation.takeIf { next.shelves.isNotEmpty() && it != token },
                    )
                }
            }
        }
    }
}

data class LibraryPage(
    val playlists: List<BrowseCard>,
    val albums: List<BrowseCard>,
    val artists: List<BrowseCard>,
    val resume: ServerQueue?,
) {
    val isEmpty: Boolean
        get() = playlists.isEmpty() && albums.isEmpty() && artists.isEmpty() && resume == null
}

/** One failing shelf leaves the others showing. Only when all three fail does the page. */
suspend fun loadLibrary(repository: YouTubeRepository): LibraryPage = coroutineScope {
    val playlists = async { attempt { repository.libraryPlaylists() } }
    val albums = async { attempt { repository.savedAlbums() } }
    val artists = async { attempt { repository.savedArtists() } }
    val resume = async { attempt { repository.resumeQueue() } }
    val shelves = listOf(playlists.await(), albums.await(), artists.await())
    if (shelves.all { it.isFailure }) throw checkNotNull(shelves.first().exceptionOrNull())
    LibraryPage(
        playlists = shelves[0].getOrDefault(emptyList()),
        albums = shelves[1].getOrDefault(emptyList()),
        artists = shelves[2].getOrDefault(emptyList()),
        resume = resume.await().getOrNull(),
    )
}

class LibraryViewModel(repository: YouTubeRepository, account: Flow<String?>) :
    LoadViewModel<LibraryPage>(account, { loadLibrary(repository) })

class SearchViewModel(private val repository: YouTubeRepository) : ViewModel() {
    private val _query = MutableStateFlow("")
    val query: StateFlow<String> = _query.asStateFlow()
    private val _suggestions = MutableStateFlow<List<String>>(emptyList())
    val suggestions: StateFlow<List<String>> = _suggestions.asStateFlow()
    private val _filter = MutableStateFlow<SearchFilter?>(null)
    val filter: StateFlow<SearchFilter?> = _filter.asStateFlow()

    /** Null until something has been searched for. */
    private val _results = MutableStateFlow<Load<SearchResults>?>(null)
    val results: StateFlow<Load<SearchResults>?> = _results.asStateFlow()

    private var submitted = ""
    private var suggestJob: Job? = null
    private var searchJob: Job? = null

    fun type(text: String) {
        _query.value = text
        suggestJob?.cancel()
        if (text.isBlank()) {
            _suggestions.value = emptyList()
            return
        }
        suggestJob = viewModelScope.launch {
            delay(SUGGEST_DELAY_MS)
            attempt { repository.searchSuggestions(text) }.onSuccess { _suggestions.value = it.take(MAX_SUGGESTIONS) }
        }
    }

    fun submit(text: String = _query.value) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        suggestJob?.cancel()
        _suggestions.value = emptyList()
        _query.value = trimmed
        if (trimmed != submitted) _filter.value = null
        submitted = trimmed
        search()
    }

    fun setFilter(filter: SearchFilter?) {
        if (filter == _filter.value) return
        _filter.value = filter
        search()
    }

    fun retry() = search()

    private fun search() {
        if (submitted.isEmpty()) return
        searchJob?.cancel()
        _results.value = Load.Loading
        searchJob = viewModelScope.launch {
            _results.value = attempt { repository.search(submitted, _filter.value) }.fold(
                onSuccess = { Load.Ready(it) },
                onFailure = { Load.Failed(loadErrorMessage(it)) },
            )
        }
    }

    private companion object {
        const val SUGGEST_DELAY_MS = 250L
        const val MAX_SUGGESTIONS = 8
    }
}
