class SystemNoticeTurn {
  const SystemNoticeTurn({
    required this.kind,
    required this.sender,
    required this.summary,
    required this.fullText,
  });

  final String kind;
  final String sender;
  final String summary;
  final String fullText;
}

final _hcEnvRe = RegExp(r'''^\s*<hc\s+from=["']([^"']+)["'][^>]*>([\s\S]*?)</hc>\s*$''', caseSensitive: false);
final _hotReloadRe = RegExp(r'^\s*(?:\[참고\s*반영만[^\]]*\]\s*)?\[omo-native\s+(?:hot-reload|config-hot-reload|dispatch|memory-lifecycle)[^\]]*\]([\s\S]*)$', caseSensitive: false);
final _sysMsgRe = RegExp(r'^\s*<(?:SYSTEM_MESSAGE|hindsight_memories)\b[^>]*>([\s\S]*?)</(?:SYSTEM_MESSAGE|hindsight_memories)>\s*$', caseSensitive: false);
final _notePrefixRe = RegExp(r'^\[참고\s*반영만[^\]]*\]\s*', caseSensitive: false);

String _summarize(String raw, [int maxLen = 100]) {
  final flat = raw.replaceAll(RegExp(r'\s+'), ' ').trim();
  if (flat.isEmpty) return '';
  return flat.length > maxLen ? '${flat.substring(0, maxLen - 1).trimRight()}…' : flat;
}

SystemNoticeTurn? classifySystemNoticeTurn(String rawText) {
  final src = rawText.trim();
  if (src.isEmpty) return null;

  final hcM = _hcEnvRe.firstMatch(src);
  if (hcM != null) {
    final sender = (hcM.group(1) ?? '').trim();
    final body = (hcM.group(2) ?? '').trim();
    final isHot = RegExp(r'\[omo-native\s+hot-reload\]', caseSensitive: false).hasMatch(body);
    return SystemNoticeTurn(
      kind: isHot ? 'system' : 'relay',
      sender: sender,
      summary: _summarize(body.replaceFirst(_notePrefixRe, '')),
      fullText: body.isNotEmpty ? body : src,
    );
  }

  if (_hotReloadRe.hasMatch(src)) {
    return SystemNoticeTurn(
      kind: 'system',
      sender: 'omo-native',
      summary: _summarize(src.replaceFirst(_notePrefixRe, '')),
      fullText: src,
    );
  }

  final sysM = _sysMsgRe.firstMatch(src);
  if (sysM != null) {
    final body = (sysM.group(1) ?? '').trim();
    return SystemNoticeTurn(
      kind: 'system',
      sender: 'system',
      summary: _summarize(body),
      fullText: body.isNotEmpty ? body : src,
    );
  }

  return null;
}
