package dev.tony.ymusic.tv.data

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dev.tony.ymusic.auth.PairingOffer
import dev.tony.ymusic.auth.SessionStore
import dev.tony.ymusic.auth.TvPairingServer
import dev.tony.ymusic.youtube.AccountProfile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface PairingState {
    data object Starting : PairingState
    data class Waiting(val offer: PairingOffer) : PairingState
    data object SigningIn : PairingState
    data class Done(val name: String?, val avatarUrl: String?) : PairingState
    data class Failed(val message: String) : PairingState
}

class PairingViewModel(
    private val sessionStore: SessionStore,
    private val deviceName: String,
    private val loadProfile: suspend () -> AccountProfile?,
) : ViewModel() {
    private val _state = MutableStateFlow<PairingState>(PairingState.Starting)
    val state: StateFlow<PairingState> = _state.asStateFlow()

    private var server: TvPairingServer? = null
    private var job: Job? = null

    /** Shows a new offer. The previous code stops working. */
    fun start() {
        stop()
        // Each offer gets its own server: awaitSession() stops the server it ran on when it is
        // cancelled, which would otherwise close the socket of the offer replacing it.
        val current = TvPairingServer()
        server = current
        _state.value = PairingState.Starting
        job = viewModelScope.launch {
            val offer = attempt {
                withContext(Dispatchers.IO) { current.start(viewModelScope, deviceName) }
            }.getOrElse {
                _state.value = PairingState.Failed("Couldn't open a connection for the phone.")
                return@launch
            }
            if (server !== current) {
                current.stop()
                return@launch
            }
            if (offer.host == LOOPBACK) {
                current.stop()
                _state.value = PairingState.Failed("Connect the TV to the same network as your phone, then try again.")
                return@launch
            }
            _state.value = PairingState.Waiting(offer)
            val session = current.awaitSession()
            _state.value = PairingState.SigningIn
            // The phone has already been told this worked, so leaving the screen must not lose it.
            withContext(NonCancellable) {
                attempt { sessionStore.save(session) }.onFailure {
                    _state.value = PairingState.Failed("Couldn't store the sign-in on this TV.")
                    return@withContext
                }
                val profile = attempt { loadProfile() }.getOrNull()
                if (profile != null) {
                    attempt {
                        sessionStore.update { it.copy(accountName = profile.name, accountAvatarUrl = profile.avatarUrl) }
                    }
                }
                _state.value = PairingState.Done(
                    name = profile?.name ?: session.accountName,
                    avatarUrl = profile?.avatarUrl ?: session.accountAvatarUrl,
                )
            }
        }
    }

    fun stop() {
        job?.cancel()
        job = null
        server?.stop()
        server = null
    }

    override fun onCleared() = stop()

    private companion object {
        const val LOOPBACK = "127.0.0.1"
    }
}
