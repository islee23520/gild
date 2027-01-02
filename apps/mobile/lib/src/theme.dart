import 'package:flutter/material.dart';
import 'theme_presets.dart';
export 'theme_presets.dart';

class GlassModePreset {
  const GlassModePreset({
    required this.id,
    required this.label,
    required this.bgAlpha,
    required this.chromeAlpha,
    required this.surfaceAlpha,
  });
  final String id;
  final String label;
  final double bgAlpha;
  final double chromeAlpha;
  final double surfaceAlpha;
}

const List<GlassModePreset> kGlassModePresets = [
  GlassModePreset(id: 'off', label: '불투명', bgAlpha: 1.0, chromeAlpha: 1.0, surfaceAlpha: 1.0),
  GlassModePreset(id: 'subtle', label: '약', bgAlpha: 0.98, chromeAlpha: 0.78, surfaceAlpha: 0.94),
  GlassModePreset(id: 'medium', label: '중', bgAlpha: 0.96, chromeAlpha: 0.68, surfaceAlpha: 0.90),
  GlassModePreset(id: 'deep', label: '강', bgAlpha: 0.92, chromeAlpha: 0.56, surfaceAlpha: 0.84),
];

GlassModePreset glassPresetFor(String rawMode) {
  final norm = rawMode.trim().toLowerCase();
  for (final g in kGlassModePresets) {
    if (g.id == norm) return g;
  }
  return kGlassModePresets.first;
}

String nextGlassModeId(String current) {
  final idx = kGlassModePresets.indexWhere((g) => g.id == current.trim().toLowerCase());
  return kGlassModePresets[(idx < 0 ? 0 : idx + 1) % kGlassModePresets.length].id;
}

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
    bg: Color(0xFF0C0D10),
    chrome: Color(0xFF111216),
    raised: Color(0xFF15171C),
    hover: Color(0xFF1C1F26),
    border: Color(0xFF21232B),
    fg: Color(0xFFF2F3F5),
    muted: Color(0xFFB4B8C2),
    dim: Color(0xFF8A909D),
    accent: Color(0xFF7AA2F7),
    green: Color(0xFF30A46C),
    yellow: Color(0xFFE5A93C),
    red: Color(0xFFC9353B),
    purple: Color(0xFFA78BFA),
  );

  static const light = HerdrPalette(
    bg: Color(0xFFFFFFFF),
    chrome: Color(0xFFF2F6F8),
    raised: Color(0xFFF4F4F6),
    hover: Color(0xFFEAECEF),
    border: Color(0xFFE5E7EB),
    fg: Color(0xFF131413),
    muted: Color(0xFF4B5563),
    dim: Color(0xFF71717A),
    accent: Color(0xFF0EA5E9),
    green: Color(0xFF10B981),
    yellow: Color(0xFFF59E0B),
    red: Color(0xFFEF4444),
    purple: Color(0xFF7C5CFF),
  );

  bool get isDark => bg.computeLuminance() < 0.35;

  /// Elevated composer / sticky banner surface (`#14161B` on default dark).
  Color get surface => Color.lerp(chrome, raised, 0.75)!;

  /// Secondary button background (`#1C1F26` on default dark).
  Color get secondaryBtn => hover;

  /// Active segmented control thumb (`#23262E` on default dark, crisp surface on light).
  Color get segActive => isDark ? Color.lerp(hover, fg, 0.036)! : bg;

  /// Crisp 1px hairline derived from foreground ink (`rgba(255,255,255,0.08)` on dark).
  Color get hairline => fg.withValues(alpha: isDark ? 0.08 : 0.09);

  /// Quiet tonal wash for active borderless sidebar & list rows.
  Color get tonalWash => fg.withValues(alpha: isDark ? 0.13 : 0.06);

  /// High-contrast active session row highlight clearly legible on dark OLED and light surfaces.
  Color get activeSessionFill => isDark ? Color.alphaBlend(accent.withValues(alpha: 0.22), hover) : fg.withValues(alpha: 0.075);

  /// Crisp active session outline border matching the active accent hue.
  Color get activeSessionBorder => accent.withValues(alpha: isDark ? 0.65 : 0.35);

  /// Subtle 4% wash for low-emphasis chips and secondary strips.
  Color get quietWash => fg.withValues(alpha: isDark ? 0.045 : 0.035);

  /// Borderless user message bubble surface (`#181A20` on default dark, `#F4F4F6` on light paper).
  Color get userBubble => isDark
      ? Color.lerp(raised, hover, 0.42)!
      : raised;

  /// High-contrast monochrome primary CTA fill (`#F2F3F5` on dark, `#0C0D10` on light).
  Color get monoPrimaryBg => fg;

  /// High-contrast monochrome primary CTA text/icon (`#0C0D10` on dark, `#FFFFFF` on light).
  Color get monoPrimaryFg => bg;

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

  /// Applies `herdr-app` `glass-mode.js` translucent alpha hierarchy so native
  /// macOS vibrancy and Hyprland/Omarchy blur shine through cleanly.
  HerdrPalette applyGlass(String rawMode) {
    final g = glassPresetFor(rawMode);
    if (g.id == 'off') return this;
    return copyWith(
      bg: bg.withValues(alpha: g.bgAlpha),
      chrome: chrome.withValues(alpha: g.chromeAlpha),
      raised: raised.withValues(alpha: (g.surfaceAlpha + 0.04).clamp(0.0, 0.95)),
    );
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

/// Ensures [fg] meets WCAG 2.1 [minRatio] (default 4.5:1) against [bg],
/// progressively shifting toward pure black or white while preserving hue as much as possible.
Color ensureContrast(
  Color fg,
  Color bg, {
  double minRatio = 4.5,
}) {
  if (contrastRatio(fg, bg) >= minRatio) return fg;
  final towardWhite = contrastRatio(bg, Colors.white) >= contrastRatio(bg, Colors.black);
  final target = towardWhite ? Colors.white : Colors.black;
  for (var step = 1; step <= 20; step++) {
    final candidate = Color.lerp(fg, target, step / 20.0)!;
    if (contrastRatio(candidate, bg) >= minRatio) return candidate;
  }
  return target;
}

/// Ensures [fg] meets [minRatio] against all provided [surfaces].
Color ensureContrastAgainstSurfaces(
  Color fg,
  List<Color> surfaces, {
  double minRatio = 4.5,
}) {
  bool passesAll(Color c) => surfaces.every((s) => contrastRatio(c, s) >= minRatio);
  if (passesAll(fg)) return fg;
  final avgLum = surfaces.fold<double>(0.0, (acc, s) => acc + s.computeLuminance()) /
      surfaces.length;
  final target = avgLum < 0.4 ? Colors.white : Colors.black;
  for (var step = 1; step <= 20; step++) {
    final candidate = Color.lerp(fg, target, step / 20.0)!;
    if (passesAll(candidate)) return candidate;
  }
  return target;
}

final RegExp _kHexColorRe = RegExp(r'^#[0-9a-fA-F]{6}$');

Color? _parseHexColor(dynamic raw) {
  if (raw is! String) return null;
  final trimmed = raw.trim();
  if (!_kHexColorRe.hasMatch(trimmed)) return null;
  final rgb = int.tryParse(trimmed.substring(1), radix: 16);
  if (rgb == null) return null;
  return Color(0xFF000000 | rgb);
}

/// Parsed `ThemeTokens` v1 payload (`core/spec/theme-tokens-v1.schema.json`)
/// synced from a desktop host `theme.changed` SSE event.
@immutable
class HostThemeTokens {
  const HostThemeTokens({
    required this.schemaVersion,
    required this.name,
    required this.generation,
    required this.mode,
    required this.bg,
    required this.chrome,
    required this.raised,
    required this.fg,
    required this.muted,
    required this.dim,
    required this.border,
    required this.accent,
    required this.accentFg,
    required this.secondary,
    required this.secondaryFg,
    required this.error,
    required this.errorFg,
    required this.green,
    required this.yellow,
    required this.ansi,
    required this.fontBaseSize,
    required this.radius,
    this.source,
    this.hostCoreId = '',
  });

  final int schemaVersion;
  final String name;
  final int generation;
  final String mode;
  final Color bg;
  final Color chrome;
  final Color raised;
  final Color fg;
  final Color muted;
  final Color dim;
  final Color border;
  final Color accent;
  final Color accentFg;
  final Color secondary;
  final Color secondaryFg;
  final Color error;
  final Color errorFg;
  final Color green;
  final Color yellow;
  final List<Color> ansi;
  final double fontBaseSize;
  final double radius;
  final String? source;
  final String hostCoreId;

  bool get isDark => mode == 'dark';
  Brightness get brightness => isDark ? Brightness.dark : Brightness.light;

  /// Parses either a `theme.changed` SSE envelope or a raw `ThemeTokens` v1 map.
  static HostThemeTokens? tryParse(Map<String, dynamic> raw) {
    Map<String, dynamic> tokMap = raw;
    var hostCoreId = '${raw['hostCoreId'] ?? ''}'.trim();
    if (raw['tokens'] is Map) {
      tokMap = Map<String, dynamic>.from(raw['tokens'] as Map);
    }
    final schemaVersion = (tokMap['schemaVersion'] as num?)?.toInt();
    if (schemaVersion != 1) return null;
    final name = '${tokMap['name'] ?? ''}'.trim();
    if (name.isEmpty || name.length > 64) return null;
    final generation = (tokMap['generation'] as num?)?.toInt();
    if (generation == null || generation < 0) return null;
    final mode = '${tokMap['mode'] ?? ''}'.trim().toLowerCase();
    if (mode != 'dark' && mode != 'light') return null;

    final bg = _parseHexColor(tokMap['bg']);
    final chrome = _parseHexColor(tokMap['chrome']);
    final raised = _parseHexColor(tokMap['raised']);
    final fg = _parseHexColor(tokMap['fg']);
    final muted = _parseHexColor(tokMap['muted']);
    final dim = _parseHexColor(tokMap['dim']);
    final border = _parseHexColor(tokMap['border']);
    final accent = _parseHexColor(tokMap['accent']);
    final accentFg = _parseHexColor(tokMap['accentFg']);
    final secondary = _parseHexColor(tokMap['secondary']);
    final secondaryFg = _parseHexColor(tokMap['secondaryFg']);
    final error = _parseHexColor(tokMap['error']);
    final errorFg = _parseHexColor(tokMap['errorFg']);
    final green = _parseHexColor(tokMap['green']);
    final yellow = _parseHexColor(tokMap['yellow']);
    if (bg == null ||
        chrome == null ||
        raised == null ||
        fg == null ||
        muted == null ||
        dim == null ||
        border == null ||
        accent == null ||
        accentFg == null ||
        secondary == null ||
        secondaryFg == null ||
        error == null ||
        errorFg == null ||
        green == null ||
        yellow == null) {
      return null;
    }

    final rawAnsi = tokMap['ansi'];
    if (rawAnsi is! List || rawAnsi.length != 16) return null;
    final ansi = <Color>[];
    for (final item in rawAnsi) {
      final c = _parseHexColor(item);
      if (c == null) return null;
      ansi.add(c);
    }

    final fontBaseSize = (tokMap['fontBaseSize'] as num?)?.toDouble();
    final radius = (tokMap['radius'] as num?)?.toDouble();
    if (fontBaseSize == null || fontBaseSize < 8 || fontBaseSize > 32) return null;
    if (radius == null || radius < 0 || radius > 32) return null;

    final rawSource = tokMap['source'];
    final source = (rawSource is String &&
            (rawSource == 'omarchy' || rawSource == 'static' || rawSource == 'custom'))
        ? rawSource
        : null;

    return HostThemeTokens(
      schemaVersion: schemaVersion!,
      name: name,
      generation: generation,
      mode: mode,
      bg: bg,
      chrome: chrome,
      raised: raised,
      fg: fg,
      muted: muted,
      dim: dim,
      border: border,
      accent: accent,
      accentFg: accentFg,
      secondary: secondary,
      secondaryFg: secondaryFg,
      error: error,
      errorFg: errorFg,
      green: green,
      yellow: yellow,
      ansi: List<Color>.unmodifiable(ansi),
      fontBaseSize: fontBaseSize,
      radius: radius,
      source: source,
      hostCoreId: hostCoreId,
    );
  }

  /// Normalizes all foreground/accent/status pairs against WCAG AA 4.5:1 safeguard.
  HostThemeTokens normalizedForWcagAa() {
    final surfaces = <Color>[bg, chrome, raised];
    final safeFg = ensureContrastAgainstSurfaces(fg, surfaces);
    final safeMuted = ensureContrastAgainstSurfaces(muted, surfaces);
    final safeDim = ensureContrastAgainstSurfaces(dim, surfaces);
    final safeAccentFg = ensureContrast(accentFg, accent);
    final safeSecondaryFg = ensureContrast(secondaryFg, secondary);
    final safeErrorFg = ensureContrast(errorFg, error);
    final safeGreen = ensureContrast(green, bg);
    final safeYellow = ensureContrast(yellow, bg);
    return HostThemeTokens(
      schemaVersion: schemaVersion,
      name: name,
      generation: generation,
      mode: mode,
      bg: bg,
      chrome: chrome,
      raised: raised,
      fg: safeFg,
      muted: safeMuted,
      dim: safeDim,
      border: border,
      accent: accent,
      accentFg: safeAccentFg,
      secondary: secondary,
      secondaryFg: safeSecondaryFg,
      error: error,
      errorFg: safeErrorFg,
      green: safeGreen,
      yellow: safeYellow,
      ansi: ansi,
      fontBaseSize: fontBaseSize,
      radius: radius,
      source: source,
      hostCoreId: hostCoreId,
    );
  }

  HerdrPalette toHerdrPalette() {
    final safe = normalizedForWcagAa();
    final hover = Color.lerp(safe.raised, safe.fg, safe.isDark ? 0.08 : 0.06)!;
    return HerdrPalette(
      bg: safe.bg,
      chrome: safe.chrome,
      raised: safe.raised,
      hover: hover,
      border: safe.border,
      fg: safe.fg,
      muted: safe.muted,
      dim: safe.dim,
      accent: safe.accent,
      green: safe.green,
      yellow: safe.yellow,
      red: safe.error,
      purple: safe.secondary,
    );
  }

  ThemeData toThemeData({String glassMode = 'off'}) {
    final safe = normalizedForWcagAa();
    final p = safe.toHerdrPalette().applyGlass(glassMode);
    final isGlass = glassPresetFor(glassMode).id != 'off';
    final scheme = ColorScheme(
      brightness: safe.brightness,
      primary: p.accent,
      onPrimary: safe.accentFg,
      secondary: p.purple,
      onSecondary: safe.secondaryFg,
      error: p.red,
      onError: safe.errorFg,
      surface: p.chrome,
      onSurface: p.fg,
    );
    return ThemeData(
      useMaterial3: true,
      brightness: safe.brightness,
      colorScheme: scheme,
      scaffoldBackgroundColor: isGlass ? Colors.transparent : p.bg,
      dividerColor: p.hairline,
      appBarTheme: AppBarTheme(
        backgroundColor: p.bg,
        foregroundColor: p.fg,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        shape: Border(bottom: BorderSide(color: p.hairline, width: 1)),
      ),
      drawerTheme: DrawerThemeData(backgroundColor: p.chrome),
      pageTransitionsTheme: const PageTransitionsTheme(
        builders: <TargetPlatform, PageTransitionsBuilder>{
          TargetPlatform.android: PredictiveBackPageTransitionsBuilder(),
        },
      ),
      extensions: <ThemeExtension<dynamic>>[p],
    );
  }
}

ThemeData buildHerdrTheme(
  Brightness brightness, {
  String presetId = kDefaultThemePreset,
  HostThemeTokens? hostTokens,
  bool syncHostTheme = false,
  String glassMode = 'off',
}) {
  if (syncHostTheme && hostTokens != null) {
    return hostTokens.toThemeData(glassMode: glassMode);
  }
  final preset = findThemePreset(presetId);
  final effectiveBrightness = preset?.brightness ?? brightness;
  final base = preset?.palette ?? (effectiveBrightness == Brightness.dark ? HerdrPalette.dark : HerdrPalette.light);
  final p = base.applyGlass(glassMode);
  final isGlass = glassPresetFor(glassMode).id != 'off';
  final darkInk = effectiveBrightness == Brightness.dark ? base.bg : base.fg;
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
    scaffoldBackgroundColor: isGlass ? Colors.transparent : p.bg,
    dividerColor: p.hairline,
    appBarTheme: AppBarTheme(
      backgroundColor: p.bg,
      foregroundColor: p.fg,
      elevation: 0,
      scrolledUnderElevation: 0,
      centerTitle: false,
      shape: Border(bottom: BorderSide(color: p.hairline, width: 1)),
    ),
    drawerTheme: DrawerThemeData(backgroundColor: p.chrome),
    pageTransitionsTheme: const PageTransitionsTheme(
      builders: <TargetPlatform, PageTransitionsBuilder>{
        TargetPlatform.android: PredictiveBackPageTransitionsBuilder(),
      },
    ),
    extensions: <ThemeExtension<dynamic>>[p],
  );
}
