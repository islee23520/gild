import 'package:flutter/material.dart';
import 'theme.dart';

typedef ComposerTokenHit = ({int start, int end, String query});

/// Derived Crafted Edition design tokens for the Pro Composer and sticky banners.
/// Always derived from [HerdrPalette] so Omarchy live sync and light themes stay accessible.
@immutable
class CraftedComposerTokens {
  const CraftedComposerTokens({
    required this.canvasBg,
    required this.surfaceBg,
    required this.secondaryBg,
    required this.hairline,
    required this.controlInk,
    required this.activeControlInk,
    required this.contextInk,
    required this.sendBg,
    required this.sendFg,
    required this.approvalBar,
    required this.quoteBar,
    required this.inputRadius,
    required this.coverPillRadius,
  });

  factory CraftedComposerTokens.fromPalette(HerdrPalette p) => CraftedComposerTokens(
        canvasBg: p.bg,
        surfaceBg: p.isDark ? p.surface : p.bg,
        secondaryBg: p.secondaryBtn,
        hairline: p.hairline,
        controlInk: p.dim,
        activeControlInk: p.fg,
        contextInk: p.dim,
        sendBg: p.monoPrimaryBg,
        sendFg: p.monoPrimaryFg,
        approvalBar: p.yellow,
        quoteBar: p.accent,
        inputRadius: 20.0,
        coverPillRadius: 22.0,
      );

  final Color canvasBg;
  final Color surfaceBg;
  final Color secondaryBg;
  final Color hairline;
  final Color controlInk;
  final Color activeControlInk;
  final Color contextInk;
  final Color sendBg;
  final Color sendFg;
  final Color approvalBar;
  final Color quoteBar;
  final double inputRadius;
  final double coverPillRadius;
}

final _slashEndRe = RegExp(r'/([^\s/]*)$');
final _atEndRe = RegExp(r'@([^\s@]*)$');
final _hashEndRe = RegExp(r'#([^\s#]*)$');
final _slashBeforeRe = RegExp(r'[\s(\[{]|[^\x00-\x7F]');
final _emailBeforeRe = RegExp(r'[A-Za-z0-9._%+-]');
final _sepBeforeRe = RegExp(r'[\s(\[{]$');

int clampCursorOffset(String text, int rawOffset) =>
    (rawOffset >= 0 && rawOffset <= text.length) ? rawOffset : text.length;

ComposerTokenHit? matchComposerToken(String text, String sigil, [int? cursorOffset]) {
  final end = clampCursorOffset(text, cursorOffset ?? text.length);
  final prefix = text.substring(0, end);
  final re = sigil == '/' ? _slashEndRe : (sigil == '#' ? _hashEndRe : _atEndRe);
  final m = re.firstMatch(prefix);
  if (m == null) return null;
  final q = m.group(1) ?? '';
  final start = end - q.length - 1;
  if (start > 0) {
    final before = prefix[start - 1];
    final ok = (sigil == '/' || sigil == '#') ? _slashBeforeRe.hasMatch(before) : !_emailBeforeRe.hasMatch(before);
    if (!ok) return null;
  }
  return (start: start, end: end, query: q);
}

({String text, int cursor}) spliceComposerToken(String current, String token, String sigil, [int? cursorOffset]) {
  final hit = matchComposerToken(current, sigil, cursorOffset);
  final clean = token.startsWith(sigil) ? token : '$sigil$token';
  if (hit != null) {
    final before = current.substring(0, hit.start), after = current.substring(hit.end);
    final trail = after.startsWith(' ') ? '' : ' ';
    return (text: '$before$clean$trail$after', cursor: before.length + clean.length + 1);
  }
  final pos = clampCursorOffset(current, cursorOffset ?? current.length);
  final before = current.substring(0, pos), after = current.substring(pos);
  final sep = before.isNotEmpty && !_sepBeforeRe.hasMatch(before) ? ' ' : '';
  final trail = after.startsWith(' ') ? '' : ' ';
  return (text: '$before$sep$clean$trail$after', cursor: before.length + sep.length + clean.length + 1);
}
