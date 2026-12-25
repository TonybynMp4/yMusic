package dev.tony.ymusic.tv.ui

import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.tv.material3.Button
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import dev.tony.ymusic.auth.PairingOffer
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.design.YMusicFormat
import dev.tony.ymusic.domain.AudioQuality
import dev.tony.ymusic.tv.R
import dev.tony.ymusic.tv.data.PairingState
import dev.tony.ymusic.tv.data.PairingViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private const val CONFIRMATION_MS = 4_000L
private val QrSize = 256.dp

@Composable
fun AccountScreen() {
    val app = LocalApp.current
    val navigator = LocalNavigator.current
    val session by app.sessionStore.session.collectAsStateWithLifecycle()
    val quality by app.audioQuality.collectAsStateWithLifecycle()
    val options by app.options.collectAsStateWithLifecycle()
    val signedIn = session?.hasAuthCookies() == true
    var confirming by remember { mutableStateOf(false) }

    FocusPane(ready = true, defaultKey = "pair") {
        val focus = LocalScreenFocus.current
        LazyColumn(contentPadding = ScreenPadding, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item { Text("Account and settings", style = MaterialTheme.typography.headlineMedium) }
            item {
                Row(
                    Modifier.padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    Avatar(session?.accountAvatarUrl, 72.dp)
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Heading(if (signedIn) session?.accountName ?: "Signed in" else "Not signed in")
                        Secondary(
                            if (signedIn) "This TV has its own sign-in, separate from your phone's."
                            else "Sign in with your phone to get your library and ratings on this TV.",
                        )
                    }
                }
            }
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    ActionButton(
                        if (signedIn) "Pair with phone again" else "Sign in with phone",
                        R.drawable.ic_device_mobile,
                        "pair",
                        onClick = navigator::openPairing,
                    )
                    if (signedIn) {
                        ActionButton("Sign out", R.drawable.ic_logout, "sign-out") { confirming = true }
                    }
                }
            }
            item { Heading("Audio quality", Modifier.padding(top = 16.dp)) }
            items(AudioQuality.entries) { option ->
                val (title, detail) = describe(option)
                OptionRow(title, detail, "quality/$option", checked = option == quality) { app.setAudioQuality(option) }
            }
            item { Heading("Video quality", Modifier.padding(top = 16.dp)) }
            items(VideoHeights) { (height, title, detail) ->
                OptionRow(title, detail, "video/$height", checked = height == options.videoHeight) {
                    app.setOptions(options.copy(videoHeight = height))
                }
            }
            item { Heading("Listening", Modifier.padding(top = 16.dp)) }
            item {
                OptionRow(
                    "Autoplay",
                    "Keeps adding similar songs when the queue runs out",
                    "autoplay",
                    checked = options.autoplay,
                ) { app.setOptions(options.copy(autoplay = !options.autoplay)) }
            }
            item {
                OptionRow(
                    "Watch history",
                    "Adds what you play here to your YouTube history while you are signed in",
                    "save-history",
                    checked = options.saveHistory,
                ) { app.setOptions(options.copy(saveHistory = !options.saveHistory)) }
            }
            item {
                OptionRow(
                    "Stats for nerds",
                    "Shows the format and bitrate under the song",
                    "stats",
                    checked = options.showStats,
                ) { app.setOptions(options.copy(showStats = !options.showStats)) }
            }
        }
        if (confirming) {
            SignOutDialog(
                onDismiss = { confirming = false },
                onConfirm = {
                    confirming = false
                    // The Sign out button goes away with the session.
                    focus.wanted = "pair"
                    app.signOut()
                },
            )
        }
    }
}

private val VideoHeights = listOf(
    Triple(2160, "Up to 4K", "For a 4K TV on a fast connection"),
    Triple(1080, "Up to 1080p", "Sharp on most TVs"),
    Triple(720, "Up to 720p", "Uses less data"),
    Triple(480, "Up to 480p", "For a slow connection"),
)

private fun describe(quality: AudioQuality): Pair<String, String> = when (quality) {
    AudioQuality.HIGH -> "High" to "The best your account gets, up to 256 kbps with Premium"
    AudioQuality.NORMAL -> "Normal" to "About 128 kbps"
    AudioQuality.LOW -> "Low" to "Uses the least data"
}

@Composable
private fun OptionRow(title: String, detail: String, focusKey: String, checked: Boolean, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.focusKey(focusKey).height(60.dp).semantics { selected = checked },
        shape = ClickableSurfaceDefaults.shape(RowShape),
        colors = quietSurface(YMusicColors.SurfaceQuiet),
        border = focusRing(RowShape),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1f),
    ) {
        Row(
            Modifier.fillMaxSize().padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Box(Modifier.size(20.dp)) { if (checked) TvIcon(R.drawable.ic_check, null) }
            Column {
                Text(title, style = MaterialTheme.typography.titleSmall)
                Secondary(detail)
            }
        }
    }
}

@Composable
private fun SignOutDialog(onDismiss: () -> Unit, onConfirm: () -> Unit) {
    TvDialog(onDismiss) {
        Heading("Sign out of this TV?")
        Spacer(Modifier.height(4.dp))
        Secondary("Your phone and other devices stay signed in.", maxLines = 2)
        Spacer(Modifier.height(16.dp))
        val cancel = remember { FocusRequester() }
        LaunchedEffect(Unit) { cancel.tryRequest() }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button(onClick = onDismiss, Modifier.focusRequester(cancel)) { Text("Cancel") }
            Button(onClick = onConfirm) { Text("Sign out") }
        }
    }
}

@Composable
fun PairingScreen() {
    val app = LocalApp.current
    val navigator = LocalNavigator.current
    val model = viewModel {
        PairingViewModel(app.sessionStore, Build.MODEL ?: "Android TV") { app.youtubeRepository.accountProfile() }
    }
    val state by model.state.collectAsStateWithLifecycle()

    // Leaving by the rail keeps the view model alive, so the server has to follow the screen.
    DisposableEffect(model) {
        model.start()
        onDispose { model.stop() }
    }
    // Signing in on the phone takes longer than most screen saver timeouts.
    val view = LocalView.current
    DisposableEffect(view) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }

    val busy = state == PairingState.Starting || state == PairingState.SigningIn
    val defaultKey = when (state) {
        is PairingState.Done -> "done"
        is PairingState.Failed -> RETRY_KEY
        else -> "cancel"
    }
    FocusPane(ready = !busy, defaultKey = defaultKey) {
        when (val current = state) {
            PairingState.Starting -> Notice(R.drawable.ic_device_mobile, "Getting a code", "One moment.")
            PairingState.SigningIn -> Notice(R.drawable.ic_device_mobile, "Signing in", "Your phone has sent the sign-in.")
            is PairingState.Waiting -> Offer(current.offer, onRegenerate = model::start, onCancel = navigator::back)
            is PairingState.Failed -> ErrorNotice(current.message, model::start)
            is PairingState.Done -> SignedIn(current, navigator::openHome)
        }
    }
}

@Composable
private fun Offer(offer: PairingOffer, onRegenerate: () -> Unit, onCancel: () -> Unit) {
    Row(
        Modifier.fillMaxSize().padding(ScreenPadding),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(40.dp),
    ) {
        // One bitmap pixel per screen pixel, 512 at 1080p: scaling makes the modules uneven.
        val qrPx = with(LocalDensity.current) { QrSize.roundToPx() }
        val qr by produceState<Bitmap?>(null, offer, qrPx) {
            value = withContext(Dispatchers.Default) { YMusicFormat.generateQrBitmap(offer.toUri(), qrPx) }
        }
        Box(
            Modifier.clip(RoundedCornerShape(16.dp)).background(Color.White).padding(24.dp).size(QrSize),
        ) {
            qr?.let {
                Image(
                    it.asImageBitmap(),
                    contentDescription = "Pairing QR code",
                    Modifier.fillMaxSize(),
                    filterQuality = FilterQuality.None,
                )
            }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Sign in with your phone", style = MaterialTheme.typography.headlineMedium)
            Secondary(
                "Open yMusic on your phone, choose to sign in a TV and scan this code. Both need to be on the same network.",
                maxLines = 4,
            )
            Secondary("Check that your phone shows this code", Modifier.padding(top = 8.dp))
            Text(
                offer.code,
                fontFamily = FontFamily.Monospace,
                fontSize = 40.sp,
                letterSpacing = 8.sp,
                style = MaterialTheme.typography.headlineLarge,
            )
            Secondary("${offer.host}:${offer.port}")
            Row(Modifier.padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ActionButton("Cancel", R.drawable.ic_x, "cancel", onClick = onCancel)
                ActionButton("New code", R.drawable.ic_refresh, "regenerate", onClick = onRegenerate)
            }
        }
    }
}

@Composable
private fun SignedIn(done: PairingState.Done, onContinue: () -> Unit) {
    LaunchedEffect(Unit) {
        delay(CONFIRMATION_MS)
        onContinue()
    }
    Column(
        Modifier.fillMaxSize().padding(ScreenPadding),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
    ) {
        Avatar(done.avatarUrl, 96.dp)
        Text(
            done.name?.let { "Signed in as $it" } ?: "Signed in",
            style = MaterialTheme.typography.headlineMedium,
        )
        ActionButton("Start listening", R.drawable.ic_check, "done", onClick = onContinue)
    }
}
