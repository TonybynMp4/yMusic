package dev.tony.ymusic.tv.data

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.tony.ymusic.youtube.InnerTubeHttpException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException

sealed interface Load<out T> {
    data object Loading : Load<Nothing>
    data class Failed(val message: String) : Load<Nothing>
    data class Ready<T>(val data: T) : Load<T>
}

/** `runCatching` that lets coroutine cancellation through. */
suspend fun <T> attempt(block: suspend () -> T): Result<T> = try {
    Result.success(block())
} catch (e: CancellationException) {
    throw e
} catch (e: Exception) {
    Result.failure(e)
}

fun loadErrorMessage(error: Throwable): String = when (error) {
    is InnerTubeHttpException -> "YouTube Music answered with an error (HTTP ${error.statusCode})."
    is IOException -> "Can't reach YouTube Music. Check the TV's internet connection."
    else -> "YouTube Music sent something yMusic couldn't read."
}

/** Loads one page, again on [retry] and whenever [reloadOn] emits a new value. */
@OptIn(ExperimentalCoroutinesApi::class)
open class LoadViewModel<T>(
    reloadOn: Flow<Any?> = flowOf(Unit),
    private val load: suspend () -> T,
) : ViewModel() {
    private val _state = MutableStateFlow<Load<T>>(Load.Loading)
    val state: StateFlow<Load<T>> = _state.asStateFlow()
    private val attempts = MutableStateFlow(0)

    init {
        viewModelScope.launch {
            combine(reloadOn, attempts) { key, attempt -> key to attempt }.collectLatestDistinct {
                _state.value = Load.Loading
                _state.value = attempt { load() }.fold(
                    onSuccess = { Load.Ready(it) },
                    onFailure = { Load.Failed(loadErrorMessage(it)) },
                )
            }
        }
    }

    fun retry() {
        attempts.update { it + 1 }
    }

    protected fun updateReady(transform: (T) -> T) {
        _state.update { if (it is Load.Ready) Load.Ready(transform(it.data)) else it }
    }
}
