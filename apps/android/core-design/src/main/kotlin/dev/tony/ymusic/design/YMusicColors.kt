package dev.tony.ymusic.design

import androidx.compose.ui.graphics.Color

/**
 * YouTube Music's dark palette, matching `apps/desktop/src/styles.css`:
 * nearly black background (#030303), stepped grey surfaces (#0f0f0f, #212121, #2a2a2a),
 * white primary actions, and red (#ff0000) reserved for progress and playing state.
 */
object YMusicColors {
    val Background = Color(0xFF030303)
    val SurfaceQuiet = Color(0xFF0F0F0F)
    val SurfaceElevated = Color(0xFF212121)
    val SurfaceHover = Color(0xFF2A2A2A)
    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xFFAAAAAA)
    val BrandRed = Color(0xFFFF0000)
    val BorderSubtle = Color(0x1FFFFFFF)
    val FocusRing = Color(0xFFFFFFFF)
}
