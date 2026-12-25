package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.unit.dp

/** Throws when nothing is attached to the requester, which only means the target scrolled away. */
fun FocusRequester.tryRequest() {
    runCatching { requestFocus() }
}

/** Focus shared between the rail and whichever screen is showing. */
class ShellFocus {
    val rail = FocusRequester()
    var railHasFocus by mutableStateOf(false)
    var screen: ScreenFocus? by mutableStateOf(null)

    /** Set before changing tab from the rail with Back, so that the new screen leaves focus there. */
    var keepOnRail = false

    /** Also set by Back: the rail's focus moves along to the tab it opened. */
    var followTab = false
}

/**
 * One screen's focus. Remembers the last focused [focusKey] across navigation so Back returns
 * to the same card, and hands focus to the content once it has loaded.
 */
class ScreenFocus {
    var lastKey: String? = null
    var hasFocus by mutableStateOf(false)
    internal var wanted by mutableStateOf<String?>(null)
    internal var settled by mutableStateOf(false)
    internal var lastRequester: FocusRequester? = null
    internal val group = FocusRequester()
    internal val anchor = FocusRequester()

    /** Moves focus back to where it last was, or to the first thing that takes it. */
    fun restore() {
        lastRequester?.tryRequest()
        if (!hasFocus) group.tryRequest()
    }

    /** False when neither key is on the screen. */
    internal suspend fun claim(defaultKey: String): Boolean {
        for (key in listOfNotNull(lastKey, defaultKey).distinct()) {
            wanted = key
            var frames = 0
            while (wanted != null && frames++ < CLAIM_FRAMES) withFrameNanos { }
            if (wanted == null) return true
        }
        wanted = null
        return false
    }

    private companion object {
        const val CLAIM_FRAMES = 4
    }
}

val LocalShellFocus = staticCompositionLocalOf { ShellFocus() }
val LocalScreenFocus = staticCompositionLocalOf<ScreenFocus> { error("Not inside a FocusPane") }

/**
 * Wraps a screen. While [ready] is false an invisible anchor holds focus, so the remote never
 * lands on nothing. When it turns true, focus goes to the last focused item or [defaultKey],
 * unless the viewer has gone to the rail in the meantime.
 */
@Composable
fun FocusPane(
    ready: Boolean,
    defaultKey: String,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    val shell = LocalShellFocus.current
    val focus = rememberSaveable(
        saver = Saver<ScreenFocus, String>(
            save = { it.lastKey.orEmpty() },
            restore = { saved -> ScreenFocus().apply { lastKey = saved.ifEmpty { null } } },
        ),
    ) { ScreenFocus() }
    var entered by remember { mutableStateOf(false) }

    DisposableEffect(focus) {
        shell.screen = focus
        onDispose { if (shell.screen === focus) shell.screen = null }
    }
    // Read before the old content goes: losing the focused item sends focus to the rail.
    val stayOnRail = remember(ready) { if (entered) shell.railHasFocus else shell.keepOnRail }
    LaunchedEffect(ready) {
        entered = true
        shell.keepOnRail = false
        if (ready) {
            val claimed = stayOnRail || focus.claim(defaultKey)
            focus.settled = true
            if (!claimed) {
                // Once the anchor is gone, or it would take the focus again and lose it.
                withFrameNanos { }
                focus.group.tryRequest()
            }
        } else {
            focus.settled = false
            withFrameNanos { }
            if (!stayOnRail) focus.anchor.tryRequest()
        }
    }

    CompositionLocalProvider(LocalScreenFocus provides focus) {
        Box(
            modifier
                .fillMaxSize()
                .focusRequester(focus.group)
                .onFocusChanged { focus.hasFocus = it.hasFocus }
                .focusGroup(),
        ) {
            if (!focus.settled) Box(Modifier.size(1.dp).focusRequester(focus.anchor).focusable())
            content()
        }
    }
}

/** Right on a row's last item does nothing. Otherwise focus jumps to whatever is further right in another row. */
@OptIn(ExperimentalComposeUiApi::class)
fun Modifier.stopAtEnd(): Modifier = this
    .focusProperties {
        exit = { if (it == FocusDirection.Right) FocusRequester.Cancel else FocusRequester.Default }
    }
    .focusGroup()

/** Names a focusable so its screen can return focus to it. Keys must be unique per screen. */
@Composable
fun Modifier.focusKey(key: String): Modifier {
    val focus = LocalScreenFocus.current
    val requester = remember { FocusRequester() }
    val wanted = focus.wanted == key
    LaunchedEffect(wanted) {
        if (wanted) {
            requester.tryRequest()
            focus.wanted = null
        }
    }
    return this
        .focusRequester(requester)
        .onFocusChanged {
            if (it.hasFocus) {
                focus.lastKey = key
                focus.lastRequester = requester
            }
        }
}
