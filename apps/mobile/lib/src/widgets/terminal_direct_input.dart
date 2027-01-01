import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// Pure diff result between the previously committed shadow buffer and the latest IME text.
class DirectInputDiff {
  const DirectInputDiff({
    required this.payload,
    required this.nextCommitted,
    required this.composing,
    required this.shouldResetBuffer,
  });

  final String payload;
  final String nextCommitted;
  final String composing;
  final bool shouldResetBuffer;
}

/// Sentinel prefix (8 spaces) so Backspace works smoothly without per-keystroke `setEditingState` IPC stalls.
const String kDirectInputSentinel = '        ';
const int kDirectInputResetMinLen = 4;
const int kDirectInputResetMaxLen = 96;

int _commonPrefixGraphemes(List<String> a, List<String> b) {
  final limit = a.length < b.length ? a.length : b.length;
  var i = 0;
  while (i < limit && a[i] == b[i]) {
    i += 1;
  }
  return i;
}

int _leadingSentinelCount(List<String> clusters) {
  final maxLen = clusters.length < kDirectInputSentinel.length ? clusters.length : kDirectInputSentinel.length;
  var i = 0;
  while (i < maxLen && clusters[i] == ' ') {
    i += 1;
  }
  return i;
}

bool _isNonAsciiComposing(String s) => s.runes.any((r) => r > 0x7F);

bool _isGraphemeAlignedRange(String text, TextRange range) {
  if (!range.isValid || range.isCollapsed) return false;
  if (range.start < 0 || range.end > text.length || range.start >= range.end) return false;
  var offset = 0;
  var startOk = range.start == 0;
  var endOk = false;
  for (final g in text.characters) {
    offset += g.length;
    if (offset == range.start) startOk = true;
    if (offset == range.end) endOk = true;
  }
  return startOk && endOk;
}

int _utf16OffsetToGraphemeIndex(List<String> clusters, int utf16Offset) {
  if (utf16Offset <= 0) return 0;
  var units = 0;
  for (var i = 0; i < clusters.length; i += 1) {
    units += clusters[i].length;
    if (units >= utf16Offset) return i + 1;
  }
  return clusters.length;
}

bool _clustersEqualRange(List<String> a, int aStart, List<String> b, int bStart, int count) {
  for (var i = 0; i < count; i += 1) {
    if (a[aStart + i] != b[bStart + i]) return false;
  }
  return true;
}

({String payload, int delCount, String inserted, bool sentinelReplaced}) _buildDiffPayload(
  List<String> prevClusters,
  List<String> nextClusters, {
  int? sentinelLen,
  TextSelection? prevSelection,
}) {
  // No-op when committed text did not change (e.g. Select-All followed by selection collapse).
  if (prevClusters.length == nextClusters.length &&
      _clustersEqualRange(prevClusters, 0, nextClusters, 0, prevClusters.length)) {
    return (payload: '', delCount: 0, inserted: '', sentinelReplaced: false);
  }

  final leadingSentinel = sentinelLen != null
      ? sentinelLen.clamp(0, prevClusters.length)
      : _leadingSentinelCount(prevClusters);

  // When a prior selection or collapsed cursor spanned into the synthetic sentinel (e.g. [6,11),
  // [2,4), Select-All [0,11), or collapsed offset 2 on S+abc), exclude synthetic sentinel indices
  // from both DEL counts and re-emitted suffixes while preserving replacement-leading spaces.
  if (prevSelection != null && prevSelection.isValid) {
    final rawStart = prevSelection.start;
    final rawEnd = prevSelection.end;
    if (rawStart >= 0 && rawEnd >= rawStart) {
      final selStartG = _utf16OffsetToGraphemeIndex(prevClusters, rawStart);
      final selEndG = _utf16OffsetToGraphemeIndex(prevClusters, rawEnd);
      final suffixLen = prevClusters.length - selEndG;
      if (selStartG < leadingSentinel &&
          nextClusters.length >= selStartG + suffixLen &&
          _clustersEqualRange(prevClusters, 0, nextClusters, 0, selStartG) &&
          _clustersEqualRange(prevClusters, selEndG, nextClusters, nextClusters.length - suffixLen, suffixLen)) {
        final repClusters = nextClusters.sublist(selStartG, nextClusters.length - suffixLen);
        if (selEndG <= leadingSentinel && repClusters.isEmpty) {
          return (payload: '', delCount: 0, inserted: '', sentinelReplaced: true);
        }
        final userSuffixStart = selEndG > leadingSentinel ? selEndG : leadingSentinel;
        final suffixClusters = prevClusters.sublist(userSuffixStart);
        final delCount = prevClusters.length - leadingSentinel;
        final inserted = [...repClusters, ...suffixClusters].join().replaceAll('\r\n', '\r').replaceAll('\n', '\r');
        final buf = StringBuffer();
        if (delCount > 0) buf.write('\x7f' * delCount);
        if (inserted.isNotEmpty) buf.write(inserted);
        return (payload: buf.toString(), delCount: delCount, inserted: inserted, sentinelReplaced: true);
      }
      // Collapsed-cursor deletion wholly inside synthetic sentinel (including the inclusive endpoint
      // offset == leadingSentinel when real user text follows, e.g. Backspace at offset 8 on S+" " or
      // S+"abc"): real post-sentinel suffix is intact -> emit nothing and reset sentinel cleanly.
      final userSuffixLen = prevClusters.length - leadingSentinel;
      if (selStartG == selEndG &&
          selStartG > 0 &&
          (selStartG < leadingSentinel || (selStartG == leadingSentinel && userSuffixLen > 0)) &&
          nextClusters.length < prevClusters.length) {
        final remSentinelLen = nextClusters.length - userSuffixLen;
        if (remSentinelLen >= 0 &&
            _clustersEqualRange(prevClusters, leadingSentinel, nextClusters, remSentinelLen, userSuffixLen) &&
            _clustersEqualRange(nextClusters, 0, kDirectInputSentinel.characters.toList(), 0, remSentinelLen)) {
          return (payload: '', delCount: 0, inserted: '', sentinelReplaced: true);
        }
      }
    }
  }

  final common = _commonPrefixGraphemes(prevClusters, nextClusters);
  final inserted = nextClusters.sublist(common).join().replaceAll('\r\n', '\r').replaceAll('\n', '\r');
  int delCount;
  var sentinelReplaced = false;
  if (common >= leadingSentinel) {
    delCount = prevClusters.length - common;
  } else if (inserted.isNotEmpty) {
    // Whole-buffer or sentinel-spanning replacement (e.g. Select-All + type 'q'):
    // only erase real user characters after the synthetic sentinel, never the sentinel spaces.
    delCount = prevClusters.length - leadingSentinel;
    sentinelReplaced = true;
  } else if (nextClusters.isEmpty) {
    // Full buffer clear (e.g. Select-All + Delete): delete real user chars, or at most 1 DEL if empty.
    delCount = prevClusters.length > leadingSentinel ? (prevClusters.length - leadingSentinel) : 1;
    sentinelReplaced = true;
  } else {
    // Normal Backspace eating into the sentinel (e.g. 8 spaces -> 7 spaces).
    delCount = prevClusters.length - common;
  }
  final buf = StringBuffer();
  if (delCount > 0) buf.write('\x7f' * delCount);
  if (inserted.isNotEmpty) buf.write(inserted);
  return (payload: buf.toString(), delCount: delCount, inserted: inserted, sentinelReplaced: sentinelReplaced);
}

/// Computes the exact PTY byte diff from a `TextEditingValue` update against the shadow buffer
/// on Unicode grapheme cluster boundaries so non-BMP / emoji edits never split UTF-16 surrogates
/// or over-delete adjacent characters, mid-text composition preserves committed suffixes,
/// CR/LF boundaries emit full text once in order, and sentinel-spanning replacements never emit
/// spurious DELs for synthetic sentinel spaces.
DirectInputDiff computeDirectInputDiff(
  String prevCommitted,
  TextEditingValue value, {
  int? sentinelLen,
  TextSelection? prevSelection,
}) {
  final text = value.text;
  final comp = value.composing;
  final hasComposing = _isGraphemeAlignedRange(text, comp);
  final prevClusters = prevCommitted.characters.toList();

  // Any CR/LF anywhere in the editing value (before, inside, or after composing) is a destructive
  // execution boundary: diff the full normalized text so command text and Enter are emitted once in order.
  if (text.contains('\r') || text.contains('\n')) {
    final normalized = text.replaceAll('\r\n', '\r').replaceAll('\n', '\r');
    final nextClusters = normalized.characters.toList();
    final res = _buildDiffPayload(prevClusters, nextClusters, sentinelLen: sentinelLen, prevSelection: prevSelection);
    return DirectInputDiff(
      payload: res.payload,
      nextCommitted: kDirectInputSentinel,
      composing: '',
      shouldResetBuffer: true,
    );
  }

  if (hasComposing) {
    final composingNow = text.substring(comp.start, comp.end);
    // Only defer non-ASCII IME composition (Korean Hangul, CJK, accented IME).
    // Pure ASCII word-underlining from Android/iOS keyboards must stream immediately with 0ms delay.
    if (_isNonAsciiComposing(composingNow)) {
      // Exclude only the validated grapheme-aligned composing range so committed suffixes are preserved.
      final withoutComposing = text.substring(0, comp.start) + text.substring(comp.end);
      // Defer ANY provisional deletion while composing (full-buffer replacement, sentinel-preserved
      // replacement, or mid-text replacement like S+abc -> S+a[한]c) so destructive DEL bytes
      // are never emitted before commitment.
      if (withoutComposing.isEmpty) {
        return DirectInputDiff(
          payload: '',
          nextCommitted: prevCommitted,
          composing: composingNow,
          shouldResetBuffer: false,
        );
      }
      final nextClusters = withoutComposing.characters.toList();
      final res = _buildDiffPayload(prevClusters, nextClusters, sentinelLen: sentinelLen, prevSelection: prevSelection);
      if (res.delCount > 0 || res.sentinelReplaced) {
        return DirectInputDiff(
          payload: '',
          nextCommitted: prevCommitted,
          composing: composingNow,
          shouldResetBuffer: false,
        );
      }
      return DirectInputDiff(
        payload: res.payload,
        nextCommitted: withoutComposing,
        composing: composingNow,
        shouldResetBuffer: false,
      );
    }
  }

  final nextClusters = text.characters.toList();
  final res = _buildDiffPayload(prevClusters, nextClusters, sentinelLen: sentinelLen, prevSelection: prevSelection);
  final shouldReset =
      res.sentinelReplaced ||
      nextClusters.length < kDirectInputResetMinLen ||
      nextClusters.length > kDirectInputResetMaxLen ||
      res.payload.contains('\r');
  return DirectInputDiff(
    payload: res.payload,
    nextCommitted: shouldReset ? kDirectInputSentinel : text,
    composing: '',
    shouldResetBuffer: shouldReset,
  );
}

/// Authoritative generation-gated buffer state machine for `TerminalDirectInput`.
///
/// Every destructive reset increments [generation] (paired with `TextInputConnection` client-ID
/// rotation at the platform channel boundary). Updates tagged with an older generation are
/// deterministically ignored — zero string heuristics, zero command replay, zero dropped repeats.
class DirectInputBufferTracker {
  String _committed = kDirectInputSentinel;
  int _generation = 0;
  int _sentinelLen = kDirectInputSentinel.length;
  TextSelection _prevSelection = const TextSelection.collapsed(offset: kDirectInputSentinel.length);
  bool _wasComposingOnlyReplacement = false;

  String get committed => _committed;
  int get generation => _generation;
  int get sentinelLen => _sentinelLen;
  TextSelection get prevSelection => _prevSelection;

  int rotateGeneration() {
    _generation += 1;
    _committed = kDirectInputSentinel;
    _sentinelLen = kDirectInputSentinel.length;
    _prevSelection = const TextSelection.collapsed(offset: kDirectInputSentinel.length);
    _wasComposingOnlyReplacement = false;
    return _generation;
  }

  DirectInputDiff? apply(TextEditingValue value, {int? generation}) {
    if (generation != null && generation != _generation) {
      return null;
    }
    // Canceling a composition-only replacement (e.g. sentinel -> '한'[0,1) -> '')
    // restores the sentinel without emitting a spurious DEL byte.
    if (_wasComposingOnlyReplacement && value.text.isEmpty) {
      rotateGeneration();
      return const DirectInputDiff(
        payload: '',
        nextCommitted: kDirectInputSentinel,
        composing: '',
        shouldResetBuffer: true,
      );
    }
    final diff = computeDirectInputDiff(
      _committed,
      value,
      sentinelLen: _sentinelLen,
      prevSelection: _prevSelection,
    );
    if (diff.shouldResetBuffer) {
      rotateGeneration();
    } else {
      _committed = diff.nextCommitted;
      final intactSentinel = _commonPrefixGraphemes(
        _committed.characters.toList(),
        kDirectInputSentinel.characters.toList(),
      );
      if (intactSentinel < _sentinelLen) {
        _sentinelLen = intactSentinel;
      }
      if (diff.composing.isEmpty) {
        _prevSelection = value.selection;
      }
      final comp = value.composing;
      _wasComposingOnlyReplacement = diff.composing.isNotEmpty &&
          comp.isValid &&
          comp.start == 0 &&
          comp.end == value.text.length;
    }
    return diff;
  }
}

/// Maps hardware `KeyEvent` to a terminal escape/control sequence using `logicalKey` first
/// (so Ctrl combos work reliably even when `event.character` is `null` on Android/iOS/desktop).
String? resolveDirectHardwareKeySequence(
  KeyEvent event, {
  required bool ctrlPressed,
  required bool altPressed,
  required bool shiftPressed,
}) {
  if (event is! KeyDownEvent && event is! KeyRepeatEvent) return null;
  final key = event.logicalKey;

  if (key == LogicalKeyboardKey.escape) return '\x1b';
  if (key == LogicalKeyboardKey.backspace) return '\x7f';
  if (key == LogicalKeyboardKey.enter || key == LogicalKeyboardKey.numpadEnter) return '\r';
  if (key == LogicalKeyboardKey.tab) return shiftPressed ? '\x1b[Z' : '\t';
  if (key == LogicalKeyboardKey.arrowUp) return '\x1b[A';
  if (key == LogicalKeyboardKey.arrowDown) return '\x1b[B';
  if (key == LogicalKeyboardKey.arrowRight) return '\x1b[C';
  if (key == LogicalKeyboardKey.arrowLeft) return '\x1b[D';
  if (key == LogicalKeyboardKey.home) return '\x1b[H';
  if (key == LogicalKeyboardKey.end) return '\x1b[F';
  if (key == LogicalKeyboardKey.pageUp) return '\x1b[5~';
  if (key == LogicalKeyboardKey.pageDown) return '\x1b[6~';
  if (key == LogicalKeyboardKey.delete) return '\x1b[3~';

  if (ctrlPressed) {
    final id = key.keyId;
    if (id >= LogicalKeyboardKey.keyA.keyId && id <= LogicalKeyboardKey.keyZ.keyId) {
      return String.fromCharCode((id - LogicalKeyboardKey.keyA.keyId) + 1);
    }
    if (key == LogicalKeyboardKey.space) return '\x00';
    if (key == LogicalKeyboardKey.bracketLeft) return '\x1b';
    if (key == LogicalKeyboardKey.backslash) return '\x1c';
    if (key == LogicalKeyboardKey.bracketRight) return '\x1d';
    if (key == LogicalKeyboardKey.digit6) return '\x1e';
    if (key == LogicalKeyboardKey.minus) return '\x1f';
    final ch = event.character;
    if (ch != null && ch.length == 1) {
      final code = ch.toUpperCase().codeUnitAt(0);
      if (code >= 65 && code <= 90) {
        return String.fromCharCode(code - 64);
      }
    }
    return null;
  }

  if (altPressed) {
    final id = key.keyId;
    if (id >= LogicalKeyboardKey.keyA.keyId && id <= LogicalKeyboardKey.keyZ.keyId) {
      final ch = String.fromCharCode((shiftPressed ? 65 : 97) + (id - LogicalKeyboardKey.keyA.keyId));
      return '\x1b$ch';
    }
    final ch = event.character;
    if (ch != null && ch.isNotEmpty) {
      return '\x1b$ch';
    }
  }
  return null;
}

/// Generation-tagged `TextInputClient` proxy so each destructive reset binds a fresh
/// `TextInputConnection` client ID and drops stale async IPC callbacks from prior generations.
class _GenTextInputProxy with TextInputClient {
  _GenTextInputProxy(this._owner, this.generation);

  final TerminalDirectInputState _owner;
  final int generation;

  @override
  TextEditingValue? get currentTextEditingValue => _owner._currentValueForGen(generation);

  @override
  AutofillScope? get currentAutofillScope => null;

  @override
  void updateEditingValue(TextEditingValue value) => _owner._onEditingValueForGen(generation, value);

  @override
  void performAction(TextInputAction action) => _owner._onPerformActionForGen(generation, action);

  @override
  void connectionClosed() => _owner._onConnectionClosedForGen(generation);

  @override
  void updateFloatingCursor(RawFloatingCursorPoint point) {}

  @override
  void showAutocorrectionPromptRect(int start, int end) {}

  @override
  void performPrivateCommand(String action, Map<String, dynamic> data) {}

  @override
  void insertTextPlaceholder(Size size) {}

  @override
  void removeTextPlaceholder() {}

  @override
  void showToolbar() {}
}

/// Zero-stall native `TextInputClient` bridge for Direct Terminal Input on Android (Samsung Keyboard) & iOS.
///
/// Keeps `TerminalView` in `hardwareKeyboardOnly: true` mode so `xterm` never mounts its slow
/// `CustomTextEdit` and never rebuilds the terminal grid on every Hangul jamo keystroke.
class TerminalDirectInput extends StatefulWidget {
  const TerminalDirectInput({
    super.key,
    required this.enabled,
    required this.focusNode,
    required this.onOutput,
    required this.composingNotifier,
    required this.child,
    this.hardwareKeyboard = true,
    this.consumeStickyModifiers,
    this.onKeyboardClosed,
    this.autofocus = false,
    this.paused = false,
    this.keyboardAppearance = Brightness.dark,
  });

  final bool enabled;
  final bool hardwareKeyboard;
  final FocusNode focusNode;
  final ValueChanged<String> onOutput;
  final ValueNotifier<String> composingNotifier;
  final Widget child;
  final String Function(String raw)? consumeStickyModifiers;
  final VoidCallback? onKeyboardClosed;
  final bool autofocus;
  final bool paused;
  final Brightness keyboardAppearance;

  @override
  State<TerminalDirectInput> createState() => TerminalDirectInputState();
}

class TerminalDirectInputState extends State<TerminalDirectInput> {
  TextInputConnection? _connection;
  final DirectInputBufferTracker _tracker = DirectInputBufferTracker();
  TextEditingValue _currentValue = const TextEditingValue(
    text: kDirectInputSentinel,
    selection: TextSelection.collapsed(offset: kDirectInputSentinel.length),
  );

  static const TextEditingValue _kInitState = TextEditingValue(
    text: kDirectInputSentinel,
    selection: TextSelection.collapsed(offset: kDirectInputSentinel.length),
  );

  bool get hasInputConnection => _connection != null && _connection!.attached;
  bool get _softKeyboardActive => widget.enabled && !widget.paused;
  bool get _hardwareKeyActive => widget.hardwareKeyboard && !widget.paused;
  bool get _canDispatch => _softKeyboardActive || _hardwareKeyActive;
  int get inputGeneration => _tracker.generation;

  TextInputConfiguration get _inputConfig => TextInputConfiguration(
        inputType: TextInputType.text,
        inputAction: TextInputAction.send,
        keyboardAppearance: widget.keyboardAppearance,
        autocorrect: false,
        enableSuggestions: false,
        enableIMEPersonalizedLearning: false,
        smartDashesType: SmartDashesType.disabled,
        smartQuotesType: SmartQuotesType.disabled,
      );

  @override
  void initState() {
    super.initState();
    widget.focusNode.addListener(_onFocusChange);
    if (_softKeyboardActive && widget.autofocus) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _softKeyboardActive) requestKeyboard();
      });
    }
  }

  @override
  void didUpdateWidget(covariant TerminalDirectInput oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.focusNode != widget.focusNode) {
      oldWidget.focusNode.removeListener(_onFocusChange);
      widget.focusNode.addListener(_onFocusChange);
    }
    final wasSoftActive = oldWidget.enabled && !oldWidget.paused;
    final wasHardwareActive = oldWidget.hardwareKeyboard && !oldWidget.paused;
    if (!_softKeyboardActive && wasSoftActive) {
      _closeConnection(deferComposingClear: true);
      if (!_hardwareKeyActive && widget.focusNode.hasFocus) {
        widget.focusNode.unfocus();
      }
    } else if (_softKeyboardActive && !wasSoftActive && (widget.autofocus || widget.focusNode.hasFocus)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _softKeyboardActive) requestKeyboard();
      });
    }
    if (!_hardwareKeyActive && wasHardwareActive && !_softKeyboardActive && widget.focusNode.hasFocus) {
      widget.focusNode.unfocus();
    }
  }

  @override
  void dispose() {
    widget.focusNode.removeListener(_onFocusChange);
    _closeConnection();
    super.dispose();
  }

  void requestKeyboard() {
    if (!_softKeyboardActive || !mounted) return;
    if (!widget.focusNode.hasFocus) {
      widget.focusNode.requestFocus();
    }
    _openConnection();
  }

  void closeKeyboard({bool unfocus = false}) {
    _closeConnection();
    if ((unfocus || !_hardwareKeyActive) && widget.focusNode.hasFocus) {
      widget.focusNode.unfocus();
    }
  }

  /// Rotates the active `TextInputConnection` client ID + generation without hiding the soft
  /// keyboard so any in-flight async platform IPC from the prior generation is deterministically
  /// ignored by both Flutter's `TextInput` router and `_GenTextInputProxy`.
  void _rotateConnectionForReset() {
    final nextGen = _tracker.rotateGeneration();
    _currentValue = _kInitState;
    if (widget.composingNotifier.value.isNotEmpty) {
      widget.composingNotifier.value = '';
    }
    if (_softKeyboardActive && hasInputConnection) {
      _connection = TextInput.attach(_GenTextInputProxy(this, nextGen), _inputConfig);
      _connection!.setEditingState(_kInitState);
      _connection!.show();
    }
  }

  /// Resets the shadow buffer and discards any active IME composition (e.g. on Escape or reconnect).
  void resetBuffer() {
    _rotateConnectionForReset();
  }

  /// Computes the exact PTY diff needed to commit any pending IME composition at its real
  /// cursor position (preserving mid-text suffixes like `a[X]b` -> `\x7fXb` instead of `abX`).
  String _computePendingCompositionCommitPayload() {
    if (widget.composingNotifier.value.isEmpty) return '';
    final diff = computeDirectInputDiff(
      _tracker.committed,
      TextEditingValue(text: _currentValue.text),
      sentinelLen: _tracker.sentinelLen,
      prevSelection: _tracker.prevSelection,
    );
    return diff.payload;
  }

  String _applySticky(String raw) => widget.consumeStickyModifiers?.call(raw) ?? raw;

  bool get _needsNativeBufferReset =>
      widget.composingNotifier.value.isNotEmpty ||
      _tracker.committed != kDirectInputSentinel ||
      _currentValue.text != kDirectInputSentinel ||
      (_currentValue.composing.isValid && !_currentValue.composing.isCollapsed);

  /// Centralized dispatch for hardware keys, auxiliary keybar buttons, and clipboard paste
  /// so composition cancel/commit, sticky modifiers, and destructive buffer rotation behave
  /// identically across every input source.
  void dispatchSequence(String seq, {bool applySticky = false}) {
    if (!_canDispatch || seq.isEmpty) return;
    final out = applySticky ? _applySticky(seq) : seq;
    if (out.isEmpty) return;
    if (out == '\r' || out == '\n') {
      submitEnter();
      return;
    }
    if (out == '\x1b' || out == '\x03') {
      cancelCompositionAndSend(out);
      return;
    }
    final hadComp = widget.composingNotifier.value.isNotEmpty;
    final needsReset = _needsNativeBufferReset;
    final commitPayload = hadComp ? _computePendingCompositionCommitPayload() : '';
    if (hadComp) {
      widget.composingNotifier.value = '';
    }
    widget.onOutput('$commitPayload$out');
    if (hasInputConnection && needsReset) {
      _rotateConnectionForReset();
    }
  }

  /// Flushes any pending Hangul/IME composition at its exact cursor position before emitting `\r`
  /// and rotating the buffer cleanly. Shared by IME `performAction`, keybar Enter, and hardware Enter.
  void submitEnter() {
    if (!_canDispatch) return;
    final needsReset = _needsNativeBufferReset;
    final commitPayload = _computePendingCompositionCommitPayload();
    if (widget.composingNotifier.value.isNotEmpty) {
      widget.composingNotifier.value = '';
    }
    widget.onOutput('$commitPayload\r');
    if (hasInputConnection && needsReset) {
      _rotateConnectionForReset();
    }
  }

  /// Commits any pending Hangul/IME composition at its exact cursor position before sending
  /// navigation/Ctrl/Tab/CR/LF keys, and rotates the connection at any destructive boundary.
  void flushCompositionAndSend(String seq) => dispatchSequence(seq);

  /// Cancels any pending composition (without committing it) and emits Escape/Ctrl-C cleanly.
  void cancelCompositionAndSend(String seq) {
    if (!_canDispatch) return;
    final hadComp = widget.composingNotifier.value.isNotEmpty;
    final needsReset = _needsNativeBufferReset;
    if (hasInputConnection && (hadComp || needsReset)) {
      _rotateConnectionForReset();
    }
    widget.onOutput(seq);
  }

  void _onFocusChange() {
    if (!_softKeyboardActive) {
      if (hasInputConnection) _closeConnection();
      return;
    }
    if (widget.focusNode.hasFocus) {
      _openConnection();
    } else {
      _closeConnection();
    }
  }

  void _openConnection() {
    if (!_softKeyboardActive) return;
    if (hasInputConnection) {
      _connection!.show();
      return;
    }
    final nextGen = _tracker.rotateGeneration();
    _currentValue = _kInitState;
    _connection = TextInput.attach(_GenTextInputProxy(this, nextGen), _inputConfig);
    _connection!.setEditingState(_kInitState);
    _connection!.show();
  }

  void _closeConnection({bool deferComposingClear = false}) {
    final conn = _connection;
    _connection = null;
    _tracker.rotateGeneration();
    if (conn != null && conn.attached) {
      conn.close();
    }
    _currentValue = _kInitState;
    if (widget.composingNotifier.value.isNotEmpty) {
      if (deferComposingClear) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && widget.composingNotifier.value.isNotEmpty) {
            widget.composingNotifier.value = '';
          }
        });
      } else {
        widget.composingNotifier.value = '';
      }
    }
  }

  TextEditingValue? _currentValueForGen(int gen) => gen == _tracker.generation ? _currentValue : null;

  void _onEditingValueForGen(int gen, TextEditingValue value) {
    if (!_softKeyboardActive || gen != _tracker.generation) return;
    _currentValue = value;
    final diff = _tracker.apply(value, generation: gen);
    if (diff == null) return;
    if (widget.composingNotifier.value != diff.composing) {
      widget.composingNotifier.value = diff.composing;
    }
    final out = diff.payload.isNotEmpty ? _applySticky(diff.payload) : '';
    final stickyTransformed = out != diff.payload;
    if (out.isNotEmpty) {
      widget.onOutput(out);
    }
    if (diff.shouldResetBuffer) {
      _currentValue = _kInitState;
      if (hasInputConnection) {
        _connection = TextInput.attach(_GenTextInputProxy(this, _tracker.generation), _inputConfig);
        _connection!.setEditingState(_kInitState);
        _connection!.show();
      }
    } else if (stickyTransformed) {
      _rotateConnectionForReset();
    }
  }

  void _onPerformActionForGen(int gen, TextInputAction action) {
    if (!_softKeyboardActive || gen != _tracker.generation) return;
    dispatchSequence('\r', applySticky: true);
  }

  void _onConnectionClosedForGen(int gen) {
    if (gen != _tracker.generation) return;
    _connection = null;
    _tracker.rotateGeneration();
    _currentValue = _kInitState;
    if (widget.composingNotifier.value.isNotEmpty) {
      widget.composingNotifier.value = '';
    }
    widget.onKeyboardClosed?.call();
  }

  KeyEventResult _handleHardwareKey(FocusNode node, KeyEvent event) {
    if (!_hardwareKeyActive) return KeyEventResult.ignored;
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
    final key = event.logicalKey;
    // During active IME composition, let IME own Backspace so jamo deletion works naturally.
    if (key == LogicalKeyboardKey.backspace && widget.composingNotifier.value.isNotEmpty) {
      return KeyEventResult.ignored;
    }
    final ctrl = HardwareKeyboard.instance.isControlPressed;
    final alt = HardwareKeyboard.instance.isAltPressed;
    final shift = HardwareKeyboard.instance.isShiftPressed;
    final meta = HardwareKeyboard.instance.isMetaPressed;
    final seq = resolveDirectHardwareKeySequence(
      event,
      ctrlPressed: ctrl,
      altPressed: alt,
      shiftPressed: shift,
    );
    if (seq != null) {
      dispatchSequence(seq, applySticky: true);
      return KeyEventResult.handled;
    }
    // Without an attached soft TextInputConnection, forward printable physical keys directly to PTY.
    if (!hasInputConnection && !ctrl && !alt && !meta) {
      final ch = event.character;
      if (ch != null && ch.isNotEmpty && ch.runes.every((r) => r >= 0x20 && r != 0x7f)) {
        dispatchSequence(ch, applySticky: true);
        return KeyEventResult.handled;
      }
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    return Focus(
      focusNode: widget.focusNode,
      autofocus: _canDispatch && widget.autofocus,
      onKeyEvent: _handleHardwareKey,
      child: widget.child,
    );
  }
}
