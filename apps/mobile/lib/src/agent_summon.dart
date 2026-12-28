import 'models.dart';
import 'ui_regions.dart';

class CrossAgentSummonMatch {
  const CrossAgentSummonMatch({
    required this.sigil,
    required this.rawTag,
    required this.prompt,
    required this.targetAddress,
    required this.targetWorkspace,
    required this.targetLabel,
    required this.targetMachine,
  });

  final String sigil;
  final String rawTag;
  final String prompt;
  final String targetAddress;
  final String targetWorkspace;
  final String targetLabel;
  final String targetMachine;
}

String _bareAddress(String addr) {
  final i = addr.indexOf('/');
  return i >= 0 ? addr.substring(i + 1) : addr;
}

String _normKey(String raw) => raw.trim().replaceFirst(RegExp(r'^[#@]+'), '').toLowerCase();

/// Detects `#<session|workspace> <prompt>` or `@<agent|session|workspace> <prompt>`
/// to summon another live coding agent across workspaces or machines and receive
/// its reply inline inside the active chat.
CrossAgentSummonMatch? parseCrossAgentSummon(
  String rawText,
  List<TerminalSession> sessions, {
  String? activeAddress,
}) {
  final text = rawText.trim();
  final m = RegExp(r'^([#@])([^\s#@]+)\s+([\s\S]+)$').firstMatch(text);
  if (m == null) return null;
  final sigil = m.group(1) ?? '#';
  final rawTag = (m.group(2) ?? '').trim();
  final prompt = (m.group(3) ?? '').trim();
  if (rawTag.isEmpty || prompt.isEmpty) return null;
  if (sigil == '@' && rawTag.contains('/') && RegExp(r'\.[a-z0-9]{1,8}$', caseSensitive: false).hasMatch(rawTag)) {
    return null;
  }

  final cur = (activeAddress ?? '').trim();
  final key = _normKey(rawTag);
  final liveAgents = sessions
      .where((s) => !s.isDori && !s.isDoriInternal && s.isAgent && s.address.trim().isNotEmpty && s.address != cur)
      .toList();
  if (liveAgents.isEmpty) return null;

  TerminalSession? hit;
  for (final s in liveAgents) {
    if (_normKey(s.address) == key || _normKey(_bareAddress(s.address)) == key) {
      hit = s;
      break;
    }
  }
  if (hit == null) {
    for (final s in liveAgents) {
      final ws = cleanSpaceName(s.workspace);
      final mach = (s.machine ?? '').trim();
      final machWs = mach.isNotEmpty && ws.isNotEmpty ? '$mach/$ws' : ws;
      if ((machWs.isNotEmpty && _normKey(machWs) == key) || (ws.isNotEmpty && _normKey(ws) == key)) {
        hit = s;
        break;
      }
    }
  }
  if (hit == null) {
    for (final s in liveAgents) {
      if (_normKey(s.displayName) == key || _normKey(s.name) == key) {
        hit = s;
        break;
      }
    }
  }
  if (hit == null) return null;
  final ws = cleanSpaceName(hit.workspace);
  final label = ws.isNotEmpty && ws != hit.address ? '#$ws (${hit.address})' : '#${hit.address}';
  return CrossAgentSummonMatch(
    sigil: sigil,
    rawTag: rawTag,
    prompt: prompt,
    targetAddress: hit.address,
    targetWorkspace: ws,
    targetLabel: label,
    targetMachine: (hit.machine ?? '').trim(),
  );
}
