package dev.tony.ymusic.tv.ui

import android.graphics.Color as AndroidColor
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.core.graphics.ColorUtils
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import dev.tony.ymusic.design.YMusicColors
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val SAMPLE_PX = 32
private const val MAX_LIGHTNESS = 0.32f

/**
 * The strongest colour of some artwork, dark enough for white text. Averages the pixels, with
 * vivid ones counting for more: a plain average of most covers is brown.
 */
fun backdropColor(pixels: IntArray): Int? {
    var red = 0f
    var green = 0f
    var blue = 0f
    var total = 0f
    val hsl = FloatArray(3)
    for (pixel in pixels) {
        ColorUtils.colorToHSL(pixel, hsl)
        val weight = 0.02f + hsl[1] * (1f - abs(2f * hsl[2] - 1f))
        red += AndroidColor.red(pixel) * weight
        green += AndroidColor.green(pixel) * weight
        blue += AndroidColor.blue(pixel) * weight
        total += weight
    }
    if (total == 0f) return null
    ColorUtils.colorToHSL(
        AndroidColor.rgb((red / total).toInt(), (green / total).toInt(), (blue / total).toInt()),
        hsl,
    )
    hsl[2] = hsl[2].coerceAtMost(MAX_LIGHTNESS)
    return ColorUtils.HSLToColor(hsl)
}

/** Black until the artwork has loaded, and again for one that doesn't. */
@Composable
private fun rememberArtworkColor(url: String?): Color {
    val context = LocalContext.current
    var color by remember { mutableStateOf(YMusicColors.Background) }
    LaunchedEffect(url) {
        val request = ImageRequest.Builder(context).data(url).size(SAMPLE_PX * 2).allowHardware(false).build()
        val image = (SingletonImageLoader.get(context).execute(request) as? SuccessResult)?.image
        color = withContext(Dispatchers.Default) {
            val bitmap = image?.toBitmap(SAMPLE_PX, SAMPLE_PX) ?: return@withContext null
            val pixels = IntArray(SAMPLE_PX * SAMPLE_PX)
            bitmap.getPixels(pixels, 0, SAMPLE_PX, 0, 0, SAMPLE_PX, SAMPLE_PX)
            backdropColor(pixels)?.let { Color(it) }
        } ?: YMusicColors.Background
    }
    return animateColorAsState(color, tween(600), label = "artwork colour").value
}

/** A page's background in the colour of its artwork, fading to black towards the bottom. */
@Composable
fun ArtworkBackdrop(url: String?, strength: Float = 1f) {
    val top = lerp(YMusicColors.Background, rememberArtworkColor(url), strength)
    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(top, YMusicColors.Background))))
}
