package dev.tony.ymusic.tv.ui

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.foundation.background
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import androidx.tv.material3.NavigationDrawer
import androidx.tv.material3.NavigationDrawerItem
import androidx.tv.material3.NavigationDrawerScope
import androidx.tv.material3.Text
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.domain.Track
import dev.tony.ymusic.playback.PlaybackState
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.TvApplication
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

enum class Tab(val route: String, val label: String, @DrawableRes val icon: Int) {
    HOME("home", "Home", R.drawable.ic_home),
    EXPLORE("explore", "Explore", R.drawable.ic_compass),
    SEARCH("search", "Search", R.drawable.ic_search),
    LIBRARY("library", "Library", R.drawable.ic_library),
    ACCOUNT("account", "Account and settings", R.drawable.ic_user_circle),
}

object Routes {
    const val PAIR = "pair"
    fun album(id: String) = "album/${Uri.encode(id)}"
    fun playlist(id: String) = "playlist/${Uri.encode(id)}"
    fun artist(id: String) = "artist/${Uri.encode(id)}"
    fun page(id: String, params: String?, title: String?): String {
        val query = listOfNotNull(params?.let { "params=${Uri.encode(it)}" }, title?.let { "title=${Uri.encode(it)}" })
        return "page/${Uri.encode(id)}" + if (query.isEmpty()) "" else query.joinToString("&", prefix = "?")
    }
}

/** The slow-moving part of the playback state, so that a position tick doesn't redraw every row. */
data class NowPlaying(val track: Track? = null, val playing: Boolean = false)

val LocalNowPlaying = compositionLocalOf { NowPlaying() }

private fun Flow<PlaybackState>.nowPlaying(): Flow<NowPlaying> =
    map { NowPlaying(it.currentTrack, it.isPlaying) }.distinctUntilChanged()

@Composable
fun TvApp(app: TvApplication) {
    val current by remember(app) { app.playbackController.state.nowPlaying() }
        .collectAsStateWithLifecycle(NowPlaying())
    TvTheme {
        CompositionLocalProvider(LocalApp provides app, LocalNowPlaying provides current) {
            Box(Modifier.fillMaxSize().background(YMusicColors.Background)) {
                // The player is outside the main pane so that it covers the rail.
                val outer = rememberNavController()
                // A page chosen in the player, for the main pane to open once it is back.
                var requested by rememberSaveable { mutableStateOf<String?>(null) }
                NavHost(
                    outer,
                    startDestination = "main",
                    enterTransition = { EnterTransition.None },
                    exitTransition = { ExitTransition.None },
                ) {
                    composable("main") {
                        MainPane(
                            requested = requested,
                            onRequestOpened = { requested = null },
                            openPlayer = { outer.navigate("player") { launchSingleTop = true } },
                        )
                    }
                    composable("player") {
                        val close = { outer.popBackStack("main", inclusive = false) }
                        NowPlayingScreen(
                            onBack = { close() },
                            onOpen = {
                                requested = it
                                close()
                            },
                        )
                    }
                }
                Messages()
            }
        }
    }
}

private class InnerNavigator(
    private val controller: NavHostController,
    private val showPlayer: () -> Unit,
) : Navigator {
    override fun openAlbum(id: String) = controller.navigate(Routes.album(id))
    override fun openPlaylist(id: String) = controller.navigate(Routes.playlist(id))
    override fun openArtist(id: String) = controller.navigate(Routes.artist(id))
    override fun openPage(id: String, params: String?, title: String?) = controller.navigate(Routes.page(id, params, title))
    override fun openPairing() = controller.navigate(Routes.PAIR) { launchSingleTop = true }
    override fun openPlayer() = showPlayer()
    override fun openHome() {
        controller.popBackStack(Tab.HOME.route, inclusive = false)
    }
    override fun back() {
        controller.popBackStack()
    }

    /** Always shows the tab's own page. The pages opened from [current] close before its state is saved. */
    fun openTab(tab: Tab, current: Tab) {
        popToRoot(current)
        controller.navigate(tab.route) {
            popUpTo(Tab.HOME.route) { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }

    /** True when there was something above the tab's own page to close. */
    fun popToRoot(tab: Tab): Boolean =
        controller.currentDestination?.route != tab.route && controller.popBackStack(tab.route, inclusive = false)
}

@Composable
private fun MainPane(requested: String?, onRequestOpened: () -> Unit, openPlayer: () -> Unit) {
    val controller = rememberNavController()
    val navigator = remember(controller) { InnerNavigator(controller, openPlayer) }
    val shell = remember { ShellFocus() }
    val entry by controller.currentBackStackEntryAsState()
    val route = entry?.destination?.route
    var tab by rememberSaveable { mutableStateOf(Tab.HOME) }
    LaunchedEffect(route) { Tab.entries.firstOrNull { it.route == route }?.let { tab = it } }
    LaunchedEffect(requested) {
        if (requested == null) return@LaunchedEffect
        controller.navigate(requested)
        onRequestOpened()
    }
    LaunchedEffect(tab) {
        if (shell.followTab) shell.rail.tryRequest()
        shell.followTab = false
    }

    CompositionLocalProvider(LocalNavigator provides navigator, LocalShellFocus provides shell) {
        NavigationDrawer(
            drawerContent = {
                Rail(
                    selected = tab,
                    shell = shell,
                    onTab = { target ->
                        if (target != tab) navigator.openTab(target, current = tab)
                        else if (!navigator.popToRoot(target)) shell.screen?.restore()
                    },
                    onPlayer = openPlayer,
                )
            },
        ) {
            NavHost(
                controller,
                startDestination = Tab.HOME.route,
                modifier = Modifier.fillMaxSize(),
                enterTransition = { EnterTransition.None },
                exitTransition = { ExitTransition.None },
            ) {
                composable(Tab.HOME.route) { HomeScreen() }
                composable(Tab.EXPLORE.route) { ExploreScreen() }
                composable(Tab.SEARCH.route) { SearchScreen() }
                composable(Tab.LIBRARY.route) { LibraryScreen() }
                composable(Tab.ACCOUNT.route) { AccountScreen() }
                composable(Routes.PAIR) { PairingScreen() }
                composable(
                    "page/{id}?params={params}&title={title}",
                    arguments = listOf("params", "title").map { name -> navArgument(name) { nullable = true } },
                ) {
                    val args = it.arguments
                    ShelvesScreen(args?.getString("id").orEmpty(), args?.getString("params"), args?.getString("title"))
                }
                composable("album/{id}") { AlbumScreen(it.arguments?.getString("id").orEmpty()) }
                composable("playlist/{id}") { PlaylistScreen(it.arguments?.getString("id").orEmpty()) }
                composable("artist/{id}") { ArtistScreen(it.arguments?.getString("id").orEmpty()) }
            }
            // Back from a tab's own page goes to the rail, then to Home, then out of the app.
            // Deeper pages leave Back to the NavHost above.
            val atTabRoot = Tab.entries.any { it.route == route }
            BackHandler(enabled = atTabRoot && !(shell.railHasFocus && route == Tab.HOME.route)) {
                if (shell.railHasFocus) {
                    shell.keepOnRail = true
                    shell.followTab = true
                    navigator.openTab(Tab.HOME, current = tab)
                } else {
                    shell.rail.tryRequest()
                }
            }
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun NavigationDrawerScope.Rail(
    selected: Tab,
    shell: ShellFocus,
    onTab: (Tab) -> Unit,
    onPlayer: () -> Unit,
) {
    val towardsContent = if (LocalLayoutDirection.current == LayoutDirection.Ltr) Key.DirectionRight else Key.DirectionLeft
    val current = LocalNowPlaying.current
    Column(
        Modifier
            .fillMaxHeight()
            .background(YMusicColors.SurfaceQuiet)
            .padding(horizontal = 12.dp, vertical = Overscan.Vertical)
            .onFocusChanged { shell.railHasFocus = it.hasFocus }
            // Always enter at the current tab rather than at whatever is level with the content.
            .focusProperties { enter = { if (shell.railHasFocus) FocusRequester.Default else shell.rail } }
            .focusGroup()
            .onPreviewKeyEvent {
                // Spatial search would pick whatever is level with the rail item.
                if (it.key != towardsContent) return@onPreviewKeyEvent false
                if (it.type == KeyEventType.KeyDown) shell.screen?.restore()
                true
            },
        verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
    ) {
        Tab.entries.forEach { tab ->
            if (tab == Tab.ACCOUNT) NowPlayingItem(current.track, current.playing, onPlayer)
            NavigationDrawerItem(
                selected = tab == selected,
                onClick = { onTab(tab) },
                leadingContent = { TvIcon(tab.icon, tab.label) },
                modifier = if (tab == selected) Modifier.focusRequester(shell.rail) else Modifier,
            ) { Text(tab.label, maxLines = 1) }
        }
    }
}

/** Doubles as the "something is playing" indicator: the artwork replaces the icon, even while the rail is closed. */
@Composable
private fun NavigationDrawerScope.NowPlayingItem(track: Track?, playing: Boolean, onClick: () -> Unit) {
    NavigationDrawerItem(
        selected = false,
        onClick = onClick,
        leadingContent = {
            Box(Modifier.size(24.dp)) {
                if (track == null) {
                    TvIcon(R.drawable.ic_music, "Now playing")
                } else {
                    Artwork(artworkUrl(track.thumbnails, 120), Modifier.fillMaxSize())
                    if (playing) PlayingDot()
                }
            }
        },
        supportingContent = track?.let { { Text(it.title, maxLines = 1, overflow = TextOverflow.Ellipsis) } },
    ) { Text("Now playing", maxLines = 1) }
}

@Composable
private fun BoxScope.PlayingDot() = Box(
    Modifier.align(Alignment.BottomEnd).size(8.dp).clip(RoundedCornerShape(4.dp)).background(YMusicColors.BrandRed),
)

/** Short confirmations and errors, at the bottom so they never cover what has focus for long. */
@Composable
private fun BoxScope.Messages() {
    val actions = LocalApp.current.playerActions
    var message by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(actions) {
        actions.messages.collectLatest {
            message = it
            delay(3_000)
            message = null
        }
    }
    message?.let {
        Box(
            Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = Overscan.Vertical)
                .clip(RowShape)
                .background(YMusicColors.TextPrimary)
                .padding(horizontal = 20.dp, vertical = 12.dp),
        ) { Text(it, color = YMusicColors.Background, maxLines = 2) }
    }
}
