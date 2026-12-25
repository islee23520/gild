typedef ComposerTokenHit = ({int start, int end, String query});

final _slashEndRe = RegExp(r'/([^\s/]*)$');
final _atEndRe = RegExp(r'@([^\s@]*)$');
final _slashBeforeRe = RegExp(r'[\s(\[{]|[^\x00-\x7F]');
final _emailBeforeRe = RegExp(r'[A-Za-z0-9._%+-]');
final _sepBeforeRe = RegExp(r'[\s(\[{]$');

int clampCursorOffset(String text, int rawOffset) =>
    (rawOffset >= 0 && rawOffset <= text.length) ? rawOffset : text.length;

ComposerTokenHit? matchComposerToken(String text, String sigil, [int? cursorOffset]) {
  final end = clampCursorOffset(text, cursorOffset ?? text.length);
  final prefix = text.substring(0, end);
  final m = (sigil == '/' ? _slashEndRe : _atEndRe).firstMatch(prefix);
  if (m == null) return null;
  final q = m.group(1) ?? '';
  final start = end - q.length - 1;
  if (start > 0) {
    final before = prefix[start - 1];
    final ok = sigil == '/' ? _slashBeforeRe.hasMatch(before) : !_emailBeforeRe.hasMatch(before);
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
