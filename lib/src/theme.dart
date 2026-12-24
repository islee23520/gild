import 'package:flutter/material.dart';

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
    bg: Color(0xFF1A1B26),
    chrome: Color(0xFF16161E),
    raised: Color(0xFF24283B),
    hover: Color(0xFF2F3549),
    border: Color(0xFF343B58),
    fg: Color(0xFFC0CAF5),
    muted: Color(0xFF9AA5CE),
    dim: Color(0xFF565F89),
    accent: Color(0xFF7AA2F7),
    green: Color(0xFF9ECE6A),
    yellow: Color(0xFFE0AF68),
    red: Color(0xFFF7768E),
    purple: Color(0xFFBB9AF7),
  );

  static const light = HerdrPalette(
    bg: Color(0xFFFAF8F5),
    chrome: Color(0xFFF0EDE6),
    raised: Color(0xFFE7E2D8),
    hover: Color(0xFFDDD7CB),
    border: Color(0xFFD0C9BC),
    fg: Color(0xFF1F2335),
    muted: Color(0xFF4C5372),
    dim: Color(0xFF7C839E),
    accent: Color(0xFF2E5CB8),
    green: Color(0xFF2F7D32),
    yellow: Color(0xFFB26A00),
    red: Color(0xFFC62828),
    purple: Color(0xFF6A3EA1),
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

ThemeData buildHerdrTheme(Brightness brightness) {
  final p = brightness == Brightness.dark ? HerdrPalette.dark : HerdrPalette.light;
  final scheme = ColorScheme(
    brightness: brightness,
    primary: p.accent,
    onPrimary: Colors.white,
    secondary: p.purple,
    onSecondary: Colors.white,
    error: p.red,
    onError: Colors.white,
    surface: p.chrome,
    onSurface: p.fg,
  );
  return ThemeData(
    useMaterial3: true,
    brightness: brightness,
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
    extensions: <ThemeExtension<dynamic>>[p],
  );
}
