package dev.gild.app.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.gild.app.ui.theme.GildTheme
import java.util.Locale

@Composable
fun GildBrandMark(
    size: Dp = 28.dp,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    Canvas(modifier = modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        drawCircle(color = colors.accentSoft)
        val outer = Path().apply {
            moveTo(w * 0.5f, h * 0.16f)
            lineTo(w * 0.82f, h * 0.5f)
            lineTo(w * 0.5f, h * 0.84f)
            lineTo(w * 0.18f, h * 0.5f)
            close()
        }
        drawPath(path = outer, color = colors.accent)
        val inner = Path().apply {
            moveTo(w * 0.5f, h * 0.30f)
            lineTo(w * 0.68f, h * 0.5f)
            lineTo(w * 0.5f, h * 0.70f)
            lineTo(w * 0.32f, h * 0.5f)
            close()
        }
        drawPath(path = inner, color = colors.accentSolid)
        drawCircle(
            color = Color(0xFFECFDF5),
            radius = w * 0.09f,
        )
    }
}

@Composable
fun StatusBadge(
    status: String,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    val norm = status.trim().lowercase(Locale.ROOT)
    val (bg, fg, dot) = when (norm) {
        "blocked", "failed", "error" -> Triple(colors.errorSoft, colors.errorFg, colors.error)
        "working", "running" -> Triple(colors.workingSoft, colors.working, colors.working)
        "completed", "done", "ok", "online" -> Triple(colors.accentSoft, colors.accentSoftFg, colors.accent)
        else -> Triple(colors.raisedStrong, colors.muted, colors.dim)
    }
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(6.dp),
        color = bg,
        border = BorderStroke(1.dp, dot.copy(alpha = 0.25f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(6.dp)
                    .background(dot, CircleShape),
            )
            Text(
                text = norm.ifBlank { "idle" },
                style = MaterialTheme.typography.labelSmall,
                color = fg,
            )
        }
    }
}

@Composable
fun InlineBanner(
    message: String,
    isError: Boolean,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    val bg = if (isError) colors.errorSoft else colors.accentSoft
    val fg = if (isError) colors.errorFg else colors.accentSoftFg
    val border = if (isError) colors.error.copy(alpha = 0.4f) else colors.accent.copy(alpha = 0.35f)
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = bg,
        border = BorderStroke(1.dp, border),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 12.dp, top = 6.dp, bottom = 6.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = if (isError) Icons.Rounded.ErrorOutline else Icons.Rounded.Info,
                contentDescription = null,
                tint = fg,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(8.dp))
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = fg,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = onDismiss) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = "닫기",
                    tint = fg,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Composable
fun EmptyStatePanel(
    title: String,
    description: String,
    modifier: Modifier = Modifier,
    action: (@Composable () -> Unit)? = null,
) {
    val colors = GildTheme.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(14.dp),
        color = colors.raised,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(
            modifier = Modifier.padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = colors.fg,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = description,
                style = MaterialTheme.typography.bodyMedium,
                color = colors.muted,
            )
            if (action != null) {
                Spacer(Modifier.height(4.dp))
                action()
            }
        }
    }
}
