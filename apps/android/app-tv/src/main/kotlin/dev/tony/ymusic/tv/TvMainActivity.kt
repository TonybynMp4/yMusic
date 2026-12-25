package dev.tony.ymusic.tv

import android.annotation.SuppressLint
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import dev.tony.ymusic.tv.playback.handleMediaKey
import dev.tony.ymusic.tv.ui.TvApp

class TvMainActivity : ComponentActivity() {
    private val app: TvApplication
        get() = application as TvApplication

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { TvApp(app) }
    }

    // Activity's own public method. Lint objects because androidx.core overrides it as internal.
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        app.playerActions.handleMediaKey(event) || super.dispatchKeyEvent(event)
}
