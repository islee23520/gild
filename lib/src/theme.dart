import 'package:flutter/material.dart';
import 'theme_presets.dart';
export 'theme_presets.dart';

@immutable
class HerdrPalette extends ThemeExtension<HerdrPalette> {
  const HerdrPalette({
    required this.bg,
    required this.chrome,
    required this.raised,
    required this.hover,
    required this.border,
    required this.fg,
    required this.muted,
    required this.dim,
    required this.accent,
    required this.green,
    required this.yellow,
    required this.red,
    required this.purple,
  });

  final Color bg;
  final Color chrome;
  final Color raised;
  final Color hover;
  final Color border;
  final Color fg;
  final Color muted;
  final Color dim;
  final Color accent;
  final Color green;
  final Color yellow;
  final Color red;
  final Color purple;

  static const dark = HerdrPalette(
    bg: Color(0xFF09090B),
    chrome: Color(0xFF0E0E10),
    raised: Color(0xFF18181B),
    hover: Color(0xFF222226),
    border: Color(0xFF232329),
    fg: Color(0xFFECECEE),
    muted: Color(0xFFA1A1AA),
    dim: Color(0xFF63636B),
    accent: Color(0xFF60A5FA),
    green: Color(0xFF6EE7B7),
    yellow: Color(0xFFFCD34D),
    red: Color(0xFFFCA5A5),
    purple: Color(0xFFC4B5FD),
  );

  static const light = HerdrPalette(
    bg: Color(0xFFFFFFFF),
    chrome: Color(0xFFFAFAFA),
    raised: Color(0xFFF4F4F5),
    hover: Color(0xFFE4E4E7),
    border: Color(0xFFE4E4E7),
    fg: Color(0xFF09090B),
    muted: Color(0xFF52525B),
    dim: Color(0xFF71717A),
    accent: Color(0xFF2563EB),
    green: Color(0xFF059669),
    yellow: Color(0xFFD97706),
    red: Color(0xFFDC2626),
    purple: Color(0xFF7C3AED),
  );

  static HerdrPalette of(BuildContext context) =>
      Theme.of(context).extension<HerdrPalette>() ??
      (Theme.of(context).brightness == Brightness.dark ? dark : light);

  Color statusColor(String? status) {
    switch (status) {
      case 'blocked':
        return red;
      case 'working':
        return yellow;
      case 'done':
        return green;
      default:
        return dim;
    }
  }

  Color quotaColor(int pct) {
    if (pct <= 15) return red;
    if (pct <= 35) return yellow;
    return green;
  }

  Color ctxColor(double pct) {
    if (pct >= 85) return red;
    if (pct >= 65) return yellow;
    return green;
  }

  @override
  HerdrPalette copyWith({
    Color? bg,
    Color? chrome,
    Color? raised,
    Color? hover,
    Color? border,
    Color? fg,
    Color? muted,
    Color? dim,
    Color? accent,
    Color? green,
    Color? yellow,
    Color? red,
    Color? purple,
  }) =>
      HerdrPalette(
        bg: bg ?? this.bg,
        chrome: chrome ?? this.chrome,
        raised: raised ?? this.raised,
        hover: hover ?? this.hover,
        border: border ?? this.border,
        fg: fg ?? this.fg,
        muted: muted ?? this.muted,
        dim: dim ?? this.dim,
        accent: accent ?? this.accent,
        green: green ?? this.green,
        yellow: yellow ?? this.yellow,
        red: red ?? this.red,
        purple: purple ?? this.purple,
      );

  @override
  HerdrPalette lerp(ThemeExtension<HerdrPalette>? other, double t) {
    if (other is! HerdrPalette) return this;
    return HerdrPalette(
      bg: Color.lerp(bg, other.bg, t)!,
      chrome: Color.lerp(chrome, other.chrome, t)!,
      raised: Color.lerp(raised, other.raised, t)!,
      hover: Color.lerp(hover, other.hover, t)!,
      border: Color.lerp(border, other.border, t)!,
      fg: Color.lerp(fg, other.fg, t)!,
      muted: Color.lerp(muted, other.muted, t)!,
      dim: Color.lerp(dim, other.dim, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      green: Color.lerp(green, other.green, t)!,
      yellow: Color.lerp(yellow, other.yellow, t)!,
      red: Color.lerp(red, other.red, t)!,
      purple: Color.lerp(purple, other.purple, t)!,
    );
  }
}

/// Computes WCAG 2.1 contrast ratio between two opaque colors (1.0..21.0).
double contrastRatio(Color a, Color b) {
  final la = a.computeLuminance();
  final lb = b.computeLuminance();
  final lighter = la >= lb ? la : lb;
  final darker = la >= lb ? lb : la;
  return (lighter + 0.05) / (darker + 0.05);
}

/// Picks whichever of [darkInk] or [lightInk] yields higher WCAG 2.1 contrast
/// against [bg], falling back to pure black/white if neither meets [minRatio].
Color pickAccessibleForeground(
  Color bg,
  Color darkInk,
  Color lightInk, {
  double minRatio = 4.5,
}) {
  final darkRatio = contrastRatio(bg, darkInk);
  final lightRatio = contrastRatio(bg, lightInk);
  final best = darkRatio >= lightRatio ? darkInk : lightInk;
  final bestRatio = darkRatio >= lightRatio ? darkRatio : lightRatio;
  if (bestRatio >= minRatio) return best;
  return contrastRatio(bg, Colors.black) >= contrastRatio(bg, Colors.white) ? Colors.black : Colors.white;
}

ThemeData buildHerdrTheme(Brightness brightness, {String presetId = kDefaultThemePreset}) {
  final preset = findThemePreset(presetId);
  final effectiveBrightness = preset?.brightness ?? brightness;
  final p = preset?.palette ?? (effectiveBrightness == Brightness.dark ? HerdrPalette.dark : HerdrPalette.light);
  final darkInk = effectiveBrightness == Brightness.dark ? p.bg : p.fg;
  const lightInk = Colors.white;
  final scheme = ColorScheme(
    brightness: effectiveBrightness,
    primary: p.accent,
    onPrimary: pickAccessibleForeground(p.accent, darkInk, lightInk),
    secondary: p.purple,
    onSecondary: pickAccessibleForeground(p.purple, darkInk, lightInk),
    error: p.red,
    onError: pickAccessibleForeground(p.red, darkInk, lightInk),
    surface: p.chrome,
    onSurface: p.fg,
  );
  return ThemeData(
    useMaterial3: true,
    brightness: effectiveBrightness,
    colorScheme: scheme,
    scaffoldBackgroundColor: p.bg,
    dividerColor: p.border,
    appBarTheme: AppBarTheme(
      backgroundColor: p.chrome,
      foregroundColor: p.fg,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
    ),
    drawerTheme: DrawerThemeData(backgroundColor: p.chrome),
    pageTransitionsTheme: const PageTransitionsTheme(
      builders: <TargetPlatform, PageTransitionsBuilder>{
        TargetPlatform.android: PredictiveBackPageTransitionsBuilder(),
        TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
        TargetPlatform.macOS: CupertinoPageTransitionsBuilder(),
      },
    ),
    extensions: <ThemeExtension<dynamic>>[p],
  );
}
