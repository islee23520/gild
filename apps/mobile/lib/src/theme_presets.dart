import 'package:flutter/material.dart';
import 'theme.dart';

const String kDefaultThemePreset = 'auto';

@immutable
class DesktopThemePreset {
  const DesktopThemePreset({
    required this.id,
    required this.label,
    required this.brightness,
    required this.palette,
  });

  final String id;
  final String label;
  final Brightness brightness;
  final HerdrPalette palette;
}

HerdrPalette _derivePalette({
  required int bg,
  required int chrome,
  required int raised,
  required int border,
  required int fg,
  required int accent,
  required int red,
  required int green,
  required int yellow,
  required int purple,
  required bool isDark,
}) {
  final bgC = Color(bg);
  final fgC = Color(fg);
  final raisedC = Color(raised);
  final hoverC = Color.lerp(raisedC, fgC, isDark ? 0.08 : 0.06)!;
  final mutedC = Color.lerp(fgC, bgC, isDark ? 0.30 : 0.34)!;
  final dimC = Color.lerp(fgC, bgC, isDark ? 0.46 : 0.46)!;
  return HerdrPalette(
    bg: bgC,
    chrome: Color(chrome),
    raised: raisedC,
    hover: hoverC,
    border: Color(border),
    fg: fgC,
    muted: mutedC,
    dim: dimC,
    accent: Color(accent),
    green: Color(green),
    yellow: Color(yellow),
    red: Color(red),
    purple: Color(purple),
  );
}

final List<DesktopThemePreset> kDesktopThemePresets = List.unmodifiable([
  const DesktopThemePreset(id: 'gild-obsidian', label: 'Gild Obsidian', brightness: Brightness.dark, palette: HerdrPalette.dark),
  DesktopThemePreset(
    id: 'gild-optical-dark',
    label: 'Optical Glass Dark',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF0B0B10, chrome: 0xFF13131B, raised: 0xFF1C1C28, border: 0xFF282838, fg: 0xFFF8FAFC, accent: 0xFFA78BFA, red: 0xFFFB7185, green: 0xFF34D399, yellow: 0xFFFBBF24, purple: 0xFFF472B6, isDark: true),
  ),
  DesktopThemePreset(
    id: 'tokyo-night',
    label: 'Tokyo Night',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF1A1B26, chrome: 0xFF16161E, raised: 0xFF24283B, border: 0xFF3B4261, fg: 0xFFC0CAF5, accent: 0xFF7AA2F7, red: 0xFFF7768E, green: 0xFF9ECE6A, yellow: 0xFFE0AF68, purple: 0xFFBB9AF7, isDark: true),
  ),
  DesktopThemePreset(
    id: 'catppuccin',
    label: 'Catppuccin',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF1E1E2E, chrome: 0xFF161622, raised: 0xFF313244, border: 0xFF585B70, fg: 0xFFCDD6F4, accent: 0xFF89B4FA, red: 0xFFF38BA8, green: 0xFFA6E3A1, yellow: 0xFFF9E2AF, purple: 0xFFF5C2E7, isDark: true),
  ),
  DesktopThemePreset(
    id: 't3-obsidian',
    label: 'T3 Obsidian',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF090A0D, chrome: 0xFF0E1015, raised: 0xFF13151B, border: 0xFF20242E, fg: 0xFFF1F4F8, accent: 0xFF34D399, red: 0xFFD94148, green: 0xFF34D399, yellow: 0xFFE5A93C, purple: 0xFFA78BFA, isDark: true),
  ),
  DesktopThemePreset(
    id: 'atom-one-dark',
    label: 'Atom One Dark',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF21252B, chrome: 0xFF1B1F24, raised: 0xFF323844, border: 0xFF3E4451, fg: 0xFFABB2BF, accent: 0xFF61AFEF, red: 0xFFE06C75, green: 0xFF98C379, yellow: 0xFFE5C07B, purple: 0xFFC678DD, isDark: true),
  ),
  DesktopThemePreset(
    id: 'nord',
    label: 'Nord',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF2E3440, chrome: 0xFF222730, raised: 0xFF3B4252, border: 0xFF4C566A, fg: 0xFFD8DEE9, accent: 0xFF81A1C1, red: 0xFFBF616A, green: 0xFFA3BE8C, yellow: 0xFFEBCB8B, purple: 0xFFB48EAD, isDark: true),
  ),
  DesktopThemePreset(
    id: 'gruvbox',
    label: 'Gruvbox',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF282828, chrome: 0xFF1E1E1E, raised: 0xFF3C3836, border: 0xFF665C54, fg: 0xFFD4BE98, accent: 0xFF7DAEA3, red: 0xFFEA6962, green: 0xFFA9B665, yellow: 0xFFD8A657, purple: 0xFFD3869B, isDark: true),
  ),
  DesktopThemePreset(
    id: 'everforest',
    label: 'Everforest',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF2D353B, chrome: 0xFF21272C, raised: 0xFF3D484D, border: 0xFF475258, fg: 0xFFD3C6AA, accent: 0xFF7FBBB3, red: 0xFFE67E80, green: 0xFFA7C080, yellow: 0xFFDBBC7F, purple: 0xFFD699B6, isDark: true),
  ),
  DesktopThemePreset(
    id: 'kanagawa',
    label: 'Kanagawa',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF1F1F28, chrome: 0xFF17171E, raised: 0xFF2A2A37, border: 0xFF54546D, fg: 0xFFDCD7BA, accent: 0xFF7E9CD8, red: 0xFFC34043, green: 0xFF76946A, yellow: 0xFFC0A36E, purple: 0xFF957FB8, isDark: true),
  ),
  DesktopThemePreset(
    id: 'starship',
    label: 'Starship',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF1C1C1E, chrome: 0xFF161618, raised: 0xFF2C2C2E, border: 0xFF48484A, fg: 0xFFF5F5F7, accent: 0xFFFF9F0A, red: 0xFFFF5F4A, green: 0xFF30D158, yellow: 0xFFFFC27A, purple: 0xFFFF8FA3, isDark: true),
  ),
  DesktopThemePreset(
    id: 'ethereal',
    label: 'Ethereal',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF060B1E, chrome: 0xFF040816, raised: 0xFF182040, border: 0xFF4B5A94, fg: 0xFFFFCEAD, accent: 0xFF7D82D9, red: 0xFFED5B5A, green: 0xFF92A593, yellow: 0xFFE9BB4F, purple: 0xFFC89DC1, isDark: true),
  ),
  DesktopThemePreset(
    id: 'hackerman',
    label: 'Hackerman',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF0B0C16, chrome: 0xFF080910, raised: 0xFF1A1F33, border: 0xFF2D3450, fg: 0xFFDDF7FF, accent: 0xFF82FB9C, red: 0xFFFF6B81, green: 0xFF4FE88F, yellow: 0xFF50F7D4, purple: 0xFF86A7DF, isDark: true),
  ),
  DesktopThemePreset(
    id: 'jade-horse',
    label: 'Jade Horse',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF142620, chrome: 0xFF0F1E19, raised: 0xFF224037, border: 0xFF4D6E62, fg: 0xFFDFEDE5, accent: 0xFF8BCBB1, red: 0xFFD88D91, green: 0xFF8BCBB1, yellow: 0xFFC5CC91, purple: 0xFFB7A1C8, isDark: true),
  ),
  DesktopThemePreset(
    id: 'lumon',
    label: 'Lumon',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF16242D, chrome: 0xFF101B21, raised: 0xFF203445, border: 0xFF304860, fg: 0xFFD6E2EE, accent: 0xFF8BC9EB, red: 0xFFE07A7A, green: 0xFF6BC4A6, yellow: 0xFF9ECAE1, purple: 0xFF8BC9EB, isDark: true),
  ),
  DesktopThemePreset(
    id: 'matte-black',
    label: 'Matte Black',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF121212, chrome: 0xFF0D0D0D, raised: 0xFF222222, border: 0xFF333333, fg: 0xFFD4D4D4, accent: 0xFFE68E0D, red: 0xFFD35F5F, green: 0xFF86EFAC, yellow: 0xFFFFC107, purple: 0xFFC4B5FD, isDark: true),
  ),
  DesktopThemePreset(
    id: 'ristretto',
    label: 'Ristretto',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF2C2525, chrome: 0xFF211B1B, raised: 0xFF3A3436, border: 0xFF5D5355, fg: 0xFFE6D9DB, accent: 0xFFF38D70, red: 0xFFFD6883, green: 0xFFADDA78, yellow: 0xFFF9CC6C, purple: 0xFFA8A9EB, isDark: true),
  ),
  DesktopThemePreset(
    id: 'retro-82',
    label: 'Retro 82',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF05182E, chrome: 0xFF031222, raised: 0xFF0E3947, border: 0xFF2A6B78, fg: 0xFFF6DCAC, accent: 0xFFFAA968, red: 0xFFF85525, green: 0xFF2EC4B6, yellow: 0xFFE97B3C, purple: 0xFF72B5A4, isDark: true),
  ),
  DesktopThemePreset(
    id: 'miasma',
    label: 'Miasma',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF222222, chrome: 0xFF191919, raised: 0xFF323232, border: 0xFF555555, fg: 0xFFC2C2B0, accent: 0xFF8C9A57, red: 0xFFB86B52, green: 0xFF6F9A6F, yellow: 0xFFC98A55, purple: 0xFFBB7744, isDark: true),
  ),
  DesktopThemePreset(
    id: 'last-horizon',
    label: 'Last Horizon',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF0C0B0C, chrome: 0xFF090809, raised: 0xFF242022, border: 0xFF473E41, fg: 0xFFFAFCFB, accent: 0xFFB59790, red: 0xFFC38B7B, green: 0xFF87A9B0, yellow: 0xFFD2B48C, purple: 0xFFC4D8E2, isDark: true),
  ),
  DesktopThemePreset(
    id: 'solitude',
    label: 'Solitude',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF101315, chrome: 0xFF0C0E10, raised: 0xFF21272A, border: 0xFF3D4449, fg: 0xFFCACCCC, accent: 0xFF8A9BA3, red: 0xFFDE6145, green: 0xFF9FA5A9, yellow: 0xFFC9C2B4, purple: 0xFFAEAEAE, isDark: true),
  ),
  DesktopThemePreset(
    id: 'vantablack',
    label: 'Vantablack',
    brightness: Brightness.dark,
    palette: _derivePalette(bg: 0xFF000000, chrome: 0xFF090909, raised: 0xFF161616, border: 0xFF3A3A3A, fg: 0xFFFFFFFF, accent: 0xFFB6B6B6, red: 0xFFEF4444, green: 0xFF22C55E, yellow: 0xFFEAB308, purple: 0xFFC084FC, isDark: true),
  ),
  const DesktopThemePreset(id: 'gild-paper-light', label: 'Grok Paper Light', brightness: Brightness.light, palette: HerdrPalette.light),
  const DesktopThemePreset(id: 'default-light', label: 'Clean Light', brightness: Brightness.light, palette: HerdrPalette.light),
  DesktopThemePreset(
    id: 'catppuccin-latte',
    label: 'Catppuccin Latte',
    brightness: Brightness.light,
    palette: _derivePalette(bg: 0xFFEFF1F5, chrome: 0xFFE6E9EF, raised: 0xFFDCE0E8, border: 0xFFBCC0CC, fg: 0xFF4C4F69, accent: 0xFF1E66F5, red: 0xFFD20F39, green: 0xFF40A02B, yellow: 0xFFDF8E1D, purple: 0xFF8839EF, isDark: false),
  ),
  DesktopThemePreset(
    id: 'rose-pine',
    label: 'Rosé Pine Dawn',
    brightness: Brightness.light,
    palette: _derivePalette(bg: 0xFFFAF4ED, chrome: 0xFFF2E9E1, raised: 0xFFEAE0D7, border: 0xFFDFDAD9, fg: 0xFF575279, accent: 0xFF56949F, red: 0xFFB4637A, green: 0xFF286983, yellow: 0xFFEA9D34, purple: 0xFF907AA9, isDark: false),
  ),
  DesktopThemePreset(
    id: 'flexoki-light',
    label: 'Flexoki Light',
    brightness: Brightness.light,
    palette: _derivePalette(bg: 0xFFFFFCF0, chrome: 0xFFF2F0E5, raised: 0xFFE6E4D9, border: 0xFFCECDC3, fg: 0xFF100F0F, accent: 0xFF205EA6, red: 0xFFD14D41, green: 0xFF66800B, yellow: 0xFFAD8301, purple: 0xFFA02F6F, isDark: false),
  ),
  DesktopThemePreset(
    id: 'lupine',
    label: 'Lupine Light',
    brightness: Brightness.light,
    palette: _derivePalette(bg: 0xFFFAFAFA, chrome: 0xFFECECEC, raised: 0xFFE0E0E0, border: 0xFFBDBDBD, fg: 0xFF212121, accent: 0xFF3264EB, red: 0xFFC900C4, green: 0xFF2E7D32, yellow: 0xFF026FDE, purple: 0xFF8A4AD7, isDark: false),
  ),
  DesktopThemePreset(
    id: 'white',
    label: 'Pure White',
    brightness: Brightness.light,
    palette: _derivePalette(bg: 0xFFFFFFFF, chrome: 0xFFF5F5F5, raised: 0xFFEAEAEA, border: 0xFFD0D0D0, fg: 0xFF000000, accent: 0xFF404040, red: 0xFFDC2626, green: 0xFF16A34A, yellow: 0xFFCA8A04, purple: 0xFF6B21A8, isDark: false),
  ),
  DesktopThemePreset(
    id: 'win98',
    label: 'Classic 98',
    brightness: Brightness.light,
    palette: _derivePalette(bg: 0xFFD4D0C8, chrome: 0xFFC0C0C0, raised: 0xFFDFDFDF, border: 0xFF808080, fg: 0xFF000000, accent: 0xFF000080, red: 0xFFAA0000, green: 0xFF008000, yellow: 0xFF808000, purple: 0xFF800080, isDark: false),
  ),
]);

String normalizeThemePresetId(String? raw) {
  final clean = (raw ?? '').trim().toLowerCase();
  if (clean.isEmpty || clean == kDefaultThemePreset) return kDefaultThemePreset;
  if (clean == 'gild-crafted') return 'gild-obsidian';
  for (final p in kDesktopThemePresets) {
    if (p.id == clean) return p.id;
  }
  return kDefaultThemePreset;
}

DesktopThemePreset? findThemePreset(String? id) {
  final clean = normalizeThemePresetId(id);
  if (clean == kDefaultThemePreset) return null;
  for (final p in kDesktopThemePresets) {
    if (p.id == clean) return p;
  }
  return null;
}
