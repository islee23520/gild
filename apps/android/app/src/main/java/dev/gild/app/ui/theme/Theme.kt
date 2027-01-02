package dev.gild.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

@Immutable
data class GildColors(
    val isDark: Boolean,
    val bg: Color,
    val chrome: Color,
    val raised: Color,
    val raisedStrong: Color,
    val border: Color,
    val borderStrong: Color,
    val fg: Color,
    val muted: Color,
    val dim: Color,
    val accent: Color,
    val accentSolid: Color,
    val accentFg: Color,
    val accentSoft: Color,
    val accentSoftFg: Color,
    val working: Color,
    val workingSoft: Color,
    val error: Color,
    val errorSolid: Color,
    val errorSoft: Color,
    val errorFg: Color,
    val terminalBg: Color,
    val terminalFg: Color,
)

private val DarkGildColors = GildColors(
    isDark = true,
    bg = Color(0xFF090A0D),
    chrome = Color(0xFF0E1015),
    raised = Color(0xFF15181F),
    raisedStrong = Color(0xFF1C2029),
    border = Color(0xFF222732),
    borderStrong = Color(0xFF313847),
    fg = Color(0xFFF1F4F8),
    muted = Color(0xFFB6C0CE),
    dim = Color(0xFF929DAD),
    accent = Color(0xFF34D399),
    accentSolid = Color(0xFF065F46),
    accentFg = Color(0xFFFFFFFF),
    accentSoft = Color(0xFF0C261E),
    accentSoftFg = Color(0xFF6EE7B7),
    working = Color(0xFFFBBF24),
    workingSoft = Color(0xFF2A200B),
    error = Color(0xFFF87171),
    errorSolid = Color(0xFFB91C1C),
    errorSoft = Color(0xFF2A1215),
    errorFg = Color(0xFFFCA5A5),
    terminalBg = Color(0xFF07080B),
    terminalFg = Color(0xFFE6EDF3),
)

private val LightGildColors = GildColors(
    isDark = false,
    bg = Color(0xFFF6F8FA),
    chrome = Color(0xFFEEF2F6),
    raised = Color(0xFFFFFFFF),
    raisedStrong = Color(0xFFE8EDF3),
    border = Color(0xFFD6DDE6),
    borderStrong = Color(0xFFB8C4D4),
    fg = Color(0xFF0E141B),
    muted = Color(0xFF415061),
    dim = Color(0xFF566577),
    accent = Color(0xFF047857),
    accentSolid = Color(0xFF065F46),
    accentFg = Color(0xFFFFFFFF),
    accentSoft = Color(0xFFD1FAE5),
    accentSoftFg = Color(0xFF065F46),
    working = Color(0xFFB45309),
    workingSoft = Color(0xFFFEF3C7),
    error = Color(0xFFB91C1C),
    errorSolid = Color(0xFFB91C1C),
    errorSoft = Color(0xFFFEE2E2),
    errorFg = Color(0xFF991B1B),
    terminalBg = Color(0xFF0B0E14),
    terminalFg = Color(0xFFE6EDF3),
)

private val GildDarkScheme = darkColorScheme(
    primary = DarkGildColors.accent,
    onPrimary = Color(0xFF04261B),
    primaryContainer = DarkGildColors.accentSolid,
    onPrimaryContainer = DarkGildColors.accentFg,
    secondary = DarkGildColors.accentSoftFg,
    onSecondary = Color(0xFF04261B),
    secondaryContainer = DarkGildColors.accentSoft,
    onSecondaryContainer = DarkGildColors.accentSoftFg,
    background = DarkGildColors.bg,
    onBackground = DarkGildColors.fg,
    surface = DarkGildColors.chrome,
    onSurface = DarkGildColors.fg,
    surfaceVariant = DarkGildColors.raised,
    onSurfaceVariant = DarkGildColors.muted,
    surfaceContainerLowest = DarkGildColors.bg,
    surfaceContainerLow = DarkGildColors.chrome,
    surfaceContainer = DarkGildColors.raised,
    surfaceContainerHigh = DarkGildColors.raisedStrong,
    outline = DarkGildColors.borderStrong,
    outlineVariant = DarkGildColors.border,
    error = DarkGildColors.error,
    onError = Color(0xFFFFFFFF),
    errorContainer = DarkGildColors.errorSoft,
    onErrorContainer = DarkGildColors.errorFg,
)

private val GildLightScheme = lightColorScheme(
    primary = LightGildColors.accent,
    onPrimary = LightGildColors.accentFg,
    primaryContainer = LightGildColors.accentSoft,
    onPrimaryContainer = LightGildColors.accentSoftFg,
    secondary = LightGildColors.accentSolid,
    onSecondary = LightGildColors.accentFg,
    secondaryContainer = LightGildColors.accentSoft,
    onSecondaryContainer = LightGildColors.accentSoftFg,
    background = LightGildColors.bg,
    onBackground = LightGildColors.fg,
    surface = LightGildColors.chrome,
    onSurface = LightGildColors.fg,
    surfaceVariant = LightGildColors.raised,
    onSurfaceVariant = LightGildColors.muted,
    surfaceContainerLowest = LightGildColors.raised,
    surfaceContainerLow = LightGildColors.bg,
    surfaceContainer = LightGildColors.chrome,
    surfaceContainerHigh = LightGildColors.raisedStrong,
    outline = LightGildColors.borderStrong,
    outlineVariant = LightGildColors.border,
    error = LightGildColors.error,
    onError = Color(0xFFFFFFFF),
    errorContainer = LightGildColors.errorSoft,
    onErrorContainer = LightGildColors.errorFg,
)

private val GildTypography = Typography(
    headlineSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 20.sp,
        lineHeight = 26.sp,
        letterSpacing = (-0.2).sp,
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
    ),
    titleSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 21.sp,
    ),
    bodySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 12.sp,
        lineHeight = 17.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 14.sp,
        letterSpacing = 0.2.sp,
    ),
)

val LocalGildColors = staticCompositionLocalOf { DarkGildColors }

object GildTheme {
    val colors: GildColors
        @Composable get() = LocalGildColors.current
}

@Composable
fun GildTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val gildColors = if (darkTheme) DarkGildColors else LightGildColors
    val colorScheme = if (darkTheme) GildDarkScheme else GildLightScheme
    CompositionLocalProvider(LocalGildColors provides gildColors) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = GildTypography,
            content = content,
        )
    }
}
