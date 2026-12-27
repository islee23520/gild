import 'dart:convert';
import 'package:shared_preferences/shared_preferences.dart';
import 'models.dart';

const String _kWorkspaceFoldersKey = 'herdr.workspaceFolders.v1';

String _mKey(String? machine) {
  final s = (machine ?? '').trim();
  return s.isEmpty ? '__local__' : s;
}

bool isUsableFolderPath(String raw) {
  final s = raw.trim();
  if (s.isEmpty || s.contains('\n') || s.contains('\r')) return false;
  return RegExp(r'^(?:/|~(?:[\\/]|$)|[A-Za-z]:[\\/])').hasMatch(s);
}

bool isGenericHomePath(String raw) {
  final s = raw.trim().replaceAll(RegExp(r'[\\/]+$'), '');
  if (s.isEmpty || s == '~' || s == '/root') return true;
  if (RegExp(r'^/(?:home|Users)/[^/]+$').hasMatch(s)) return true;
  if (RegExp(r'^[A-Za-z]:[\\/]Users[\\/][^\\/]+$', caseSensitive: false).hasMatch(s)) return true;
  return false;
}

String shortFolderLabel(String raw) {
  final s = raw.trim().replaceAll(RegExp(r'[\\/]+$'), '');
  if (s.isEmpty) return '';
  final parts = s.split(RegExp(r'[\\/]')).where((p) => p.isNotEmpty).toList();
  return parts.isEmpty ? s : parts.last;
}

String workspaceFolderKey(String? machine, String workspace) {
  final ws = workspace.trim().toLowerCase();
  return ws.isEmpty ? '' : '${_mKey(machine)}::ws::$ws';
}

String machineFolderKey(String? machine) => '${_mKey(machine)}::last';

Future<Map<String, String>> loadSavedWorkspaceFolders() async {
  try {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_kWorkspaceFoldersKey);
    if (raw == null || raw.isEmpty) return <String, String>{};
    final decoded = jsonDecode(raw);
    if (decoded is! Map) return <String, String>{};
    final out = <String, String>{};
    decoded.forEach((k, v) {
      final ks = '$k'.trim();
      final vs = '$v'.trim();
      if (ks.isNotEmpty && isUsableFolderPath(vs)) out[ks] = vs;
    });
    return out;
  } catch (_) {
    return <String, String>{};
  }
}

Future<Map<String, String>> saveWorkspaceFolder({
  String? machine,
  String workspace = '',
  required String cwd,
  Map<String, String>? existing,
}) async {
  final clean = cwd.trim();
  final next = Map<String, String>.from(existing ?? await loadSavedWorkspaceFolders());
  if (!isUsableFolderPath(clean)) return next;
  final wk = workspaceFolderKey(machine, workspace);
  if (wk.isNotEmpty) next[wk] = clean;
  next[machineFolderKey(machine)] = clean;
  try {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_kWorkspaceFoldersKey, jsonEncode(next));
  } catch (_) {}
  return next;
}

String resolveMobileWorkspaceFolder({
  TerminalSession? activeSession,
  required List<TerminalSession> terminals,
  String? machine,
  String workspace = '',
  Map<String, String> saved = const {},
}) {
  final targetM = _mKey(machine);
  final actOnMachine = activeSession != null && !activeSession.isDori && _mKey(activeSession.machine) == targetM;
  final effWs = workspace.trim().isNotEmpty ? workspace.trim() : (actOnMachine ? activeSession.workspace.trim() : '');

  final sameWsSessions = terminals.where((t) =>
      !t.isDori &&
      _mKey(t.machine) == targetM &&
      effWs.isNotEmpty &&
      t.workspace.trim().toLowerCase() == effWs.toLowerCase());

  final wk = workspaceFolderKey(machine, effWs);
  final savedWs = wk.isNotEmpty ? (saved[wk] ?? '') : '';
  final savedMachine = saved[machineFolderKey(machine)] ?? '';

  final nonHome = <String>[
    if (actOnMachine) activeSession.cwd,
    for (final s in sameWsSessions) s.cwd,
    savedWs,
  ].where((p) => isUsableFolderPath(p) && !isGenericHomePath(p)).toList();
  if (nonHome.isNotEmpty) return nonHome.first.trim();

  final anyWs = <String>[
    if (actOnMachine) activeSession.cwd,
    savedWs,
    for (final s in sameWsSessions) s.cwd,
  ].where((p) => isUsableFolderPath(p)).toList();
  if (anyWs.isNotEmpty) return anyWs.first.trim();

  if (isUsableFolderPath(savedMachine)) return savedMachine.trim();
  final anyMachineNonHome = terminals
      .where((t) => !t.isDori && _mKey(t.machine) == targetM && isUsableFolderPath(t.cwd) && !isGenericHomePath(t.cwd))
      .map((t) => t.cwd.trim())
      .toList();
  if (anyMachineNonHome.isNotEmpty) return anyMachineNonHome.first;
  return '';
}

List<({String label, String workspace, String cwd})> workspaceFolderOptionsForMachine({
  required List<TerminalSession> terminals,
  String? machine,
  Map<String, String> saved = const {},
}) {
  final targetM = _mKey(machine);
  final seen = <String>{};
  final out = <({String label, String workspace, String cwd})>[];
  void add(String label, String ws, String cwd) {
    final clean = cwd.trim();
    if (!isUsableFolderPath(clean)) return;
    final key = clean.replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '').toLowerCase();
    if (!seen.add(key)) return;
    out.add((label: label.isNotEmpty ? label : shortFolderLabel(clean), workspace: ws, cwd: clean));
  }

  for (final t in terminals) {
    if (t.isDori || _mKey(t.machine) != targetM) continue;
    if (isUsableFolderPath(t.cwd)) {
      add(t.workspace.trim().isNotEmpty ? t.workspace.trim() : shortFolderLabel(t.cwd), t.workspace.trim(), t.cwd);
    }
  }
  final prefix = '$targetM::ws::';
  saved.forEach((k, v) {
    if (k.startsWith(prefix)) {
      final ws = k.substring(prefix.length);
      add(ws, ws, v);
    }
  });
  return out;
}
