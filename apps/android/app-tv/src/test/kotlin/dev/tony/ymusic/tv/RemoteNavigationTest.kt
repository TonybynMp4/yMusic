package dev.tony.ymusic.tv

import android.os.Looper
import android.view.KeyEvent
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performTextInput
import dev.tony.ymusic.auth.SessionStore
import dev.tony.ymusic.youtube.YouTubeSession
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.time.Duration

/** Drives the whole app with remote key presses and checks where focus ends up. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = TestTvApplication::class, sdk = [34], qualifiers = "w960dp-h540dp-land-television-xhdpi")
class RemoteNavigationTest {
    @get:Rule
    val compose = createAndroidComposeRule<TvMainActivity>()

    private val app get() = compose.activity.application as TestTvApplication
    private val store: SessionStore get() = app.sessionStore
    private val queue get() = app.playbackController.state.value.queue

    private fun send(code: Int, repeats: Int = 0, dispatch: (KeyEvent) -> Unit) {
        compose.runOnUiThread {
            for (repeat in 0..repeats) dispatch(KeyEvent(0L, 0L, KeyEvent.ACTION_DOWN, code, repeat))
        }
        compose.waitForIdle()
    }

    private fun press(vararg codes: Int) = codes.forEach { code ->
        send(code) { compose.activity.dispatchKeyEvent(it) }
        compose.runOnUiThread { compose.activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code)) }
        compose.waitForIdle()
    }

    private fun waitFocus(matcher: SemanticsMatcher) {
        try {
            compose.waitUntil(5_000) { compose.onAllNodes(matcher and isFocused()).fetchSemanticsNodes().isNotEmpty() }
        } catch (e: Throwable) {
            val now = compose.onAllNodes(isFocused()).fetchSemanticsNodes().map { node -> node.config.filter { it.key.name in setOf("Text", "ContentDescription") }.map { it.value } }
            throw AssertionError("Expected focus on ${matcher.description}, but it is on $now", e)
        }
    }

    private fun waitText(text: String) =
        compose.waitUntil(5_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun `content takes focus once loaded and Back walks out through the rail`() {
        waitFocus(hasText("Song 1"))
        press(DOWN)
        waitFocus(hasText("Song 2"))
        press(BACK)
        waitFocus(hasText("Home"))
        press(RIGHT)
        waitFocus(hasText("Song 2"))
    }

    @Test
    fun `Back on another tab's rail returns to Home and stays on the rail`() {
        waitFocus(hasText("Song 1"))
        press(BACK, DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Sign in with phone"))
        press(BACK)
        waitFocus(hasText("Library"))
        press(BACK)
        waitText("Quick picks")
        waitFocus(hasText("Home"))
    }

    @Test
    fun `Left from the content reaches the rail at the current tab`() {
        waitFocus(hasText("Song 1"))
        press(DOWN, DOWN)
        waitFocus(hasText("Song 3"))
        press(LEFT)
        waitFocus(hasText("Home"))
        press(DOWN)
        waitFocus(hasText("Explore"))
    }

    @Test
    fun `choosing a tab shows its own page and not the last one opened from it`() {
        waitFocus(hasText("Song 1"))
        press(DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Play all"))
        press(LEFT)
        waitFocus(hasText("Home"))
        press(DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Sign in with phone"))
        press(LEFT, UP, UP, UP, SELECT)
        waitText("Quick picks")
        waitFocus(hasContentDescription("Album  2", substring = true))
    }

    @Test
    fun `closing an album returns to the card that opened it`() {
        waitFocus(hasText("Song 1"))
        press(DOWN, DOWN, DOWN, RIGHT, RIGHT, RIGHT, RIGHT, RIGHT, RIGHT, RIGHT)
        waitFocus(hasContentDescription("Album  8", substring = true))
        press(SELECT)
        waitFocus(hasText("Play all"))
        press(BACK)
        waitFocus(hasContentDescription("Album  8", substring = true))
    }

    @Test
    fun `playing from an album starts at that song and opens the player`() {
        waitFocus(hasText("Song 1"))
        press(DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Play all"))
        press(RIGHT)
        compose.onAllNodes(isFocused())[0].assertIsFocused()
        press(UP, UP, UP, UP, UP, UP, DOWN, SELECT)
        waitFocus(hasContentDescription("Play"))
        assertEquals("Song 2", queue.current?.title)
        assertEquals(8, queue.items.size)
        assertEquals("Geogaddi", queue.playingFrom)
    }

    @Test
    fun `a quick pick plays and fills the queue with its radio`() {
        waitFocus(hasText("Song 1"))
        press(SELECT)
        waitFocus(hasContentDescription("Play"))
        compose.waitUntil(5_000) { queue.items.size == 7 }
        assertEquals("Song 1", queue.current?.title)
        press(BACK)
        waitFocus(hasText("Song 1"))
    }

    @Test
    fun `the queue drawer opens on the current song and Back closes it`() {
        waitFocus(hasText("Song 1"))
        press(SELECT)
        waitFocus(hasContentDescription("Play"))
        repeat(7) { press(RIGHT) }
        waitFocus(hasContentDescription("Up next"))
        press(SELECT)
        waitText("Clear queue")
        waitFocus(hasText("Song 1"))
        press(BACK)
        waitFocus(hasContentDescription("Up next"))
        press(SELECT)
        waitFocus(hasText("Song 1"))
        press(UP)
        waitFocus(hasText("Clear queue"))
        press(SELECT)
        waitFocus(hasText("Find something to play"))
        assertTrue(queue.isEmpty)
    }

    @Test
    fun `holding Select opens the menu without choosing from it`() {
        waitFocus(hasText("Song 1"))
        send(SELECT, repeats = 3) { compose.activity.dispatchKeyEvent(it) }
        waitText("Add to queue")
        val menu = ShadowDialog.getLatestDialog()
        val toMenu = { event: KeyEvent -> menu.dispatchKeyEvent(event); Unit }
        // The key is still down, so its repeats and its release go to the menu.
        compose.runOnUiThread { toMenu(KeyEvent(KeyEvent.ACTION_UP, SELECT)) }
        compose.waitForIdle()
        assertTrue(queue.isEmpty)
        waitFocus(hasText("Play next"))
        send(SELECT, dispatch = toMenu)
        compose.runOnUiThread { toMenu(KeyEvent(KeyEvent.ACTION_UP, SELECT)) }
        compose.waitUntil(5_000) { queue.current?.title == "Song 1" }
    }

    @Test
    fun `searching from the keyboard and from a suggestion`() {
        waitFocus(hasText("Song 1"))
        press(BACK, DOWN, DOWN, SELECT)
        waitFocus(hasContentDescription("Search"))
        press(SELECT)
        waitFocus(hasSetTextAction())
        compose.onNode(hasSetTextAction()).performTextInput("boa")
        // Suggestions wait for a pause in typing, and Robolectric only moves this clock when told to.
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        waitText("boards")
        press(DOWN)
        waitFocus(hasText("boards of canada"))
        press(SELECT)
        waitFocus(hasContentDescription("Search"))
        waitText("Show all songs")
        assertTrue(app.requests.any { it.startsWith("search ") && "boards of canada" in it })
    }

    @Test
    fun `a failed page can be retried from the remote`() {
        waitFocus(hasText("Song 1"))
        app.offline = true
        press(DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Try again"))
        app.offline = false
        press(SELECT)
        waitFocus(hasText("Play all"))
    }

    @Test
    fun `media keys work anywhere and seeking follows the remote`() {
        waitFocus(hasText("Song 1"))
        press(SELECT)
        waitFocus(hasContentDescription("Play"))
        assertTrue(compose.activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)))
        assertTrue(compose.activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_NEXT)))
        press(UP)
        waitFocus(hasContentDescription("Position", substring = true))
    }

    @Test
    fun `choosing a filter on Home keeps focus on it`() {
        waitFocus(hasText("Song 1"))
        press(UP)
        waitFocus(hasText("Focus"))
        press(LEFT, SELECT)
        waitFocus(hasText("Relax") and isSelected())
        press(DOWN)
        waitFocus(hasText("Song", substring = true))
    }

    @Test
    fun `the lyrics button does nothing for a song without lyrics`() {
        waitFocus(hasText("Song 1"))
        press(SELECT)
        waitFocus(hasContentDescription("Play"))
        press(RIGHT, RIGHT, RIGHT, RIGHT, RIGHT, RIGHT)
        waitFocus(hasContentDescription("No lyrics"))
        press(SELECT)
        waitFocus(hasContentDescription("No lyrics"))
    }

    @Test
    fun `Up from the seek bar hides the controls and the next press only brings them back`() {
        waitFocus(hasText("Song 1"))
        press(SELECT)
        waitFocus(hasContentDescription("Play"))
        press(UP)
        waitFocus(hasContentDescription("Position", substring = true))
        press(UP, DOWN)
        waitFocus(hasContentDescription("Position", substring = true))
        press(DOWN)
        waitFocus(hasContentDescription("Play"))
    }

    @Test
    fun `signing in fills the library and signing out asks first`() {
        waitFocus(hasText("Song 1"))
        runBlocking { store.save(YouTubeSession("SAPISID=x", accountName = "Ada")) }
        waitFocus(hasText("Song 1"))
        press(BACK, DOWN, DOWN, DOWN, SELECT)
        waitText("Albums")
        waitFocus(hasText("Resume", substring = true))
        press(BACK, DOWN, DOWN, SELECT)
        waitFocus(hasText("Pair with phone again"))
        press(RIGHT, SELECT)
        waitText("Sign out of this TV?")
        assertTrue(store.session.value != null)
    }

    @Test
    fun `Right on the last card of a short row stays there`() {
        waitFocus(hasText("Song 1"))
        runBlocking { store.save(YouTubeSession("SAPISID=x", accountName = "Ada")) }
        waitFocus(hasText("Song 1"))
        press(BACK, DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Resume", substring = true))
        press(DOWN, LEFT, LEFT, DOWN)
        val mine = hasContentDescription("Mine", substring = true)
        waitFocus(mine)
        press(RIGHT)
        waitFocus(mine)
    }

    @Test
    fun `an empty page gives focus to its button`() {
        waitFocus(hasText("Song 1"))
        runBlocking { store.save(YouTubeSession("SAPISID=x", accountName = "Ada")) }
        waitFocus(hasText("Song 1"))
        press(BACK, DOWN, DOWN, DOWN, SELECT)
        waitFocus(hasText("Resume", substring = true))
        press(DOWN)
        waitFocus(hasText("History"))
        press(SELECT)
        waitFocus(hasText("Try again"))
    }

    private companion object {
        const val UP = KeyEvent.KEYCODE_DPAD_UP
        const val DOWN = KeyEvent.KEYCODE_DPAD_DOWN
        const val RIGHT = KeyEvent.KEYCODE_DPAD_RIGHT
        const val LEFT = KeyEvent.KEYCODE_DPAD_LEFT
        const val SELECT = KeyEvent.KEYCODE_DPAD_CENTER
        const val BACK = KeyEvent.KEYCODE_BACK
    }
}
