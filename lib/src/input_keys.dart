/// Ovis / Herdr-parity auxiliary key catalog, presets, and composer Enter/modifier rules.
class AuxKeyDef {
  const AuxKeyDef({
    required this.id,
    required this.label,
    required this.seq,
    this.repeatable = false,
    this.isPaste = false,
    this.hcKey = '',
    this.hint = '',
  });

  final String id;
  final String label;
  final String seq;
  final bool repeatable;
  final bool isPaste;
  final String hcKey;
  final String hint;
}

const List<AuxKeyDef> kAllAuxKeys = [
  AuxKeyDef(id: 'esc', label: 'Esc', seq: '\x1b', hcKey: 'esc', hint: '취소 · 에이전트 중단'),
  AuxKeyDef(id: 'tab', label: 'Tab', seq: '\t', hcKey: 'tab', hint: '자동완성'),
  AuxKeyDef(id: 'shift_tab', label: '⇧Tab', seq: '\x1b[Z', hcKey: 'shift-tab', hint: '작업 모드 전환 (Herdr)'),
  AuxKeyDef(id: 'up', label: '↑', seq: '\x1b[A', repeatable: true, hcKey: 'up', hint: '이전 기록 · 위'),
  AuxKeyDef(id: 'down', label: '↓', seq: '\x1b[B', repeatable: true, hcKey: 'down', hint: '다음 기록 · 아래'),
  AuxKeyDef(id: 'left', label: '←', seq: '\x1b[D', repeatable: true, hcKey: 'left', hint: '왼쪽'),
  AuxKeyDef(id: 'right', label: '→', seq: '\x1b[C', repeatable: true, hcKey: 'right', hint: '오른쪽'),
  AuxKeyDef(id: 'ctrl_c', label: '^C', seq: '\x03', hcKey: 'ctrl-c', hint: '실행 중단 (SIGINT)'),
  AuxKeyDef(id: 'ctrl_d', label: '^D', seq: '\x04', hcKey: 'ctrl-d', hint: 'EOF · 셸 종료'),
  AuxKeyDef(id: 'ctrl_l', label: '^L', seq: '\x0c', hcKey: 'ctrl-l', hint: '화면 정리'),
  AuxKeyDef(id: 'ctrl_r', label: '^R', seq: '\x12', hcKey: 'ctrl-r', hint: '명령 기록 검색'),
  AuxKeyDef(id: 'ctrl_z', label: '^Z', seq: '\x1a', hcKey: 'ctrl-z', hint: '일시 중지'),
  AuxKeyDef(id: 'home', label: 'Home', seq: '\x1b[H', hcKey: 'home', hint: '줄 처음'),
  AuxKeyDef(id: 'end', label: 'End', seq: '\x1b[F', hcKey: 'end', hint: '줄 끝'),
  AuxKeyDef(id: 'pgup', label: 'PgUp', seq: '\x1b[5~', repeatable: true, hcKey: 'pageup', hint: '이전 페이지'),
  AuxKeyDef(id: 'pgdn', label: 'PgDn', seq: '\x1b[6~', repeatable: true, hcKey: 'pagedown', hint: '다음 페이지'),
  AuxKeyDef(id: 'slash', label: '/', seq: '/', hint: '슬래시 경로 · 명령'),
  AuxKeyDef(id: 'dash', label: '-', seq: '-', hint: '플래그 대시'),
  AuxKeyDef(id: 'pipe', label: '|', seq: '|', hint: '파이프'),
  AuxKeyDef(id: 'tilde', label: '~', seq: '~', hint: '홈 디렉터리'),
  AuxKeyDef(id: 'paste', label: '붙여넣기', seq: '', isPaste: true, hint: '클립보드 붙여넣기'),
];

const Map<String, List<String>> kAuxKeyPresets = {
  'agent': ['esc', 'tab', 'shift_tab', 'up', 'down', 'left', 'right', 'ctrl_c', 'pgup', 'pgdn', 'paste'],
  'dev': ['esc', 'tab', 'shift_tab', 'up', 'down', 'left', 'right', 'slash', 'dash', 'pipe', 'tilde', 'home', 'end', 'ctrl_c', 'ctrl_d', 'ctrl_l', 'ctrl_r', 'paste'],
  'compact': ['esc', 'tab', 'shift_tab', 'up', 'down', 'ctrl_c', 'paste'],
};

const List<String> kDefaultAuxKeyIds = ['esc', 'tab', 'shift_tab', 'up', 'down', 'left', 'right', 'ctrl_c', 'pgup', 'pgdn', 'paste'];

const List<AuxKeyDef> kChatQuickAuxKeys = [
  AuxKeyDef(id: 'esc', label: 'Esc', seq: '\x1b', hcKey: 'esc'),
  AuxKeyDef(id: 'shift_tab', label: '⇧Tab', seq: '\x1b[Z', hcKey: 'shift-tab'),
  AuxKeyDef(id: 'up', label: '↑', seq: '\x1b[A', hcKey: 'up'),
  AuxKeyDef(id: 'down', label: '↓', seq: '\x1b[B', hcKey: 'down'),
  AuxKeyDef(id: 'ctrl_c', label: '^C', seq: '\x03', hcKey: 'ctrl-c'),
];

final Map<String, AuxKeyDef> _kAuxById = {for (final k in kAllAuxKeys) k.id: k};

List<String> normalizeAuxKeyIds(List<String>? raw) {
  if (raw == null) return List<String>.from(kDefaultAuxKeyIds);
  final seen = <String>{};
  final out = <String>[];
  for (final id in raw) {
    final clean = id.trim();
    if (_kAuxById.containsKey(clean) && seen.add(clean)) out.add(clean);
  }
  return out.isEmpty ? List<String>.from(kDefaultAuxKeyIds) : out;
}

List<AuxKeyDef> resolveAuxKeys(List<String> ids) => [
      for (final id in normalizeAuxKeyIds(ids))
        if (_kAuxById[id] != null) _kAuxById[id]!,
    ];

String detectAuxPresetId(List<String> ids) {
  final norm = normalizeAuxKeyIds(ids);
  for (final entry in kAuxKeyPresets.entries) {
    if (entry.value.length == norm.length &&
        List.generate(norm.length, (i) => norm[i] == entry.value[i]).every((ok) => ok)) {
      return entry.key;
    }
  }
  return 'custom';
}

/// Decides whether an Enter key event in the chat composer submits the message or inserts a newline.
/// - Ctrl+Enter / Cmd+Enter ALWAYS submits.
/// - Shift+Enter ALWAYS inserts a newline.
/// - Plain Enter submits only when [enterToSend] is true (mobile defaults to false: use Send button).
bool shouldSubmitComposerEnter({
  required bool enterToSend,
  required bool isShift,
  required bool isCtrl,
  required bool isMeta,
  bool isComposing = false,
}) {
  if (isComposing) return false;
  if (isCtrl || isMeta) return true;
  if (isShift) return false;
  return enterToSend;
}

const Map<String, String> _kSeqToHcKey = {
  '\r': 'enter',
  '\n': 'enter',
  '\x1b': 'esc',
  '\t': 'tab',
  '\x1b[Z': 'shift-tab',
  '\x1b[A': 'up',
  '\x1b[B': 'down',
  '\x1b[C': 'right',
  '\x1b[D': 'left',
  '\x1b[H': 'home',
  '\x1b[F': 'end',
  '\x1b[5~': 'pageup',
  '\x1b[6~': 'pagedown',
  '\x03': 'ctrl-c',
  '\x04': 'ctrl-d',
  '\x0c': 'ctrl-l',
  '\x12': 'ctrl-r',
  '\x1a': 'ctrl-z',
};

String? resolveHcKeyForTerminalSeq(String seq) => _kSeqToHcKey[seq];

bool isControlOrEscapeSeq(String data) {
  if (data.isEmpty) return false;
  if (data.startsWith('\x1b')) return true;
  final code = data.codeUnitAt(0);
  return code < 0x20 || code == 0x7f;
}
