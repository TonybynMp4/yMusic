package dev.tony.ymusic.tv.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Border
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.LocalContentColor
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.darkColorScheme
import dev.tony.ymusic.design.YMusicColors
import dev.tony.ymusic.tv.TvApplication

val LocalApp = staticCompositionLocalOf<TvApplication> { error("LocalApp not provided") }

/** TVs crop the picture's edges, so nothing sits closer to them than this. */
object Overscan {
    val Horizontal = 48.dp
    val Vertical = 27.dp
}

val ArtworkShape = RoundedCornerShape(6.dp)
val RowShape = RoundedCornerShape(8.dp)

private val TvColorScheme = darkColorScheme(
    primary = YMusicColors.TextPrimary,
    onPrimary = YMusicColors.Background,
    secondaryContainer = YMusicColors.SurfaceElevated,
    onSecondaryContainer = YMusicColors.TextPrimary,
    background = YMusicColors.Background,
    onBackground = YMusicColors.TextPrimary,
    surface = YMusicColors.SurfaceQuiet,
    onSurface = YMusicColors.TextPrimary,
    surfaceVariant = YMusicColors.SurfaceElevated,
    onSurfaceVariant = YMusicColors.TextPrimary,
    inverseSurface = YMusicColors.TextPrimary,
    inverseOnSurface = YMusicColors.Background,
    border = YMusicColors.FocusRing,
    borderVariant = YMusicColors.BorderSubtle,
)

@Composable
fun TvTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = TvColorScheme) {
        // Only Surface sets this, and it defaults to black.
        CompositionLocalProvider(LocalContentColor provides YMusicColors.TextPrimary, content = content)
    }
}

@Composable
fun focusRing(shape: Shape) = ClickableSurfaceDefaults.border(
    focusedBorder = Border(BorderStroke(2.dp, YMusicColors.FocusRing), shape = shape),
    pressedBorder = Border(BorderStroke(2.dp, YMusicColors.FocusRing), shape = shape),
)

/** Colours for rows and art: they stay dark under focus, and the ring does the work. */
@Composable
fun quietSurface(container: Color = Color.Transparent) = ClickableSurfaceDefaults.colors(
    containerColor = container,
    contentColor = YMusicColors.TextPrimary,
    focusedContainerColor = YMusicColors.SurfaceHover,
    focusedContentColor = YMusicColors.TextPrimary,
    pressedContainerColor = YMusicColors.SurfaceHover,
    pressedContentColor = YMusicColors.TextPrimary,
    disabledContainerColor = container,
    disabledContentColor = YMusicColors.TextSecondary,
)

fun artworkShape(circle: Boolean): Shape = if (circle) CircleShape else ArtworkShape
