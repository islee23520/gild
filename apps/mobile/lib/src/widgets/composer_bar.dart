import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../composer_tokens.dart';
import '../input_keys.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../viewport_layout.dart';
import '../voice_call_controller.dart';
import 'composer_banners.dart';
import 'dori_avatar_badge.dart';
import 'launch_sheet.dart';
import 'voice_call_overlay.dart';

class ComposerBar extends StatefulWidget {
  const ComposerBar({super.key, required this.controller, this.voiceCall, this.viewport});
  final HerdrAppController controller;
  final MobileVoiceCallController? voiceCall;
  final ViewportSpec? viewport;

  @override
  State<ComposerBar> createState() => _ComposerBarState();
}

class _ComposerBarState extends State<ComposerBar> {
  late final TextEditingController _textCtrl;
  final FocusNode _inputFocusNode = FocusNode();
  String? _lastSyncedAddr;
  int _lastQuoteFocusSeq = 0;
  bool _showSlash = false;
  bool _showFiles = false;
  bool _wasComposing = false;
  bool _composingCommittedThisFrame = false;

  bool get _isComposingNow {
    final c = _textCtrl.value.composing;
    return c.isValid && !c.isCollapsed;
  }

  void _trackComposing() {
    final active = _isComposingNow;
    if (_wasComposing && !active) {
      _composingCommittedThisFrame = true;
      WidgetsBinding.instance.addPostFrameCallback((_) { _composingCommittedThisFrame = false; });
    }
    _wasComposing = active;
  }

  void _insertNewlineAtCursor() {
    final val = _textCtrl.value;
    final sel = val.selection;
    final start = sel.isValid ? sel.start : val.text.length;
    final end = sel.isValid ? sel.end : val.text.length;
    final nextText = val.text.replaceRange(start, end, '\n');
    _textCtrl.value = TextEditingValue(
      text: nextText,
      selection: TextSelection.collapsed(offset: start + 1),
    );
    _onChanged(nextText);
  }

  void _onInputFocusChanged() {
    if (_inputFocusNode.hasFocus) widget.controller.requestScrollToBottom();
  }

  @override
  void initState() {
    super.initState();
    _textCtrl = TextEditingController(text: widget.controller.currentDraft);
    _textCtrl.addListener(_trackComposing);
    _inputFocusNode.addListener(_onInputFocusChanged);
    _lastSyncedAddr = widget.controller.activeAddress;
    _lastQuoteFocusSeq = widget.controller.quoteFocusSeq;
    widget.controller.channels.composer.addListener(_syncFromController);
  }

  void _syncFromController() {
    final addr = widget.controller.activeAddress;
    final expected = widget.controller.currentDraft;
    if (addr != _lastSyncedAddr || _textCtrl.text != expected) {
      _lastSyncedAddr = addr;
      if (_textCtrl.text != expected) {
        _textCtrl.value = TextEditingValue(
          text: expected,
          selection: TextSelection.collapsed(offset: expected.length),
        );
      }
    }
    if (widget.controller.quoteFocusSeq != _lastQuoteFocusSeq) {
      _lastQuoteFocusSeq = widget.controller.quoteFocusSeq;
      if (mounted && widget.controller.currentQuote != null) {
        _inputFocusNode.requestFocus();
      }
    }
  }

  @override
  void dispose() {
    widget.controller.channels.composer.removeListener(_syncFromController);
    _inputFocusNode.removeListener(_onInputFocusChanged);
    _inputFocusNode.dispose();
    _textCtrl.removeListener(_trackComposing);
    _textCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final txt = _textCtrl.text.trim();
    if (txt.isEmpty || widget.controller.sending) return;
    HapticFeedback.lightImpact();
    setState(() { _showSlash = false; _showFiles = false; });
    final low = txt.toLowerCase();
    if (low == '/resume') {
      _textCtrl.clear(); widget.controller.updateDraft('');
      await showLaunchSessionSheet(context, widget.controller, initialTab: 'resume');
      return;
    }
    if (widget.voiceCall != null && (low == '/call' || low == '/voice live' || low == '/voice call')) {
      _textCtrl.clear(); widget.controller.updateDraft('');
      if (widget.voiceCall!.active) { await widget.voiceCall!.endCall(); } else { await widget.voiceCall!.startCall(); }
      return;
    }
    if (widget.voiceCall != null && (low == '/hangup' || low == '/call stop' || low == '/call end')) {
      _textCtrl.clear(); widget.controller.updateDraft('');
      await widget.voiceCall!.endCall();
      return;
    }
    final targetAddr = _lastSyncedAddr;
    if (targetAddr == null || targetAddr.isEmpty || targetAddr != widget.controller.activeAddress) return;
    final active = widget.controller.activeSession;
    final summon = (active != null && !active.isDori && widget.controller.doriInfo != null)
        ? parseDoriSummonCommand(txt, doriLabel: widget.controller.doriInfo?.label)
        : null;
    _textCtrl.clear();
    widget.controller.updateDraft('');
    widget.controller.requestScrollToBottom(instant: true);
    if (summon != null) {
      await widget.controller.summonDoriInSession(targetAddr, summon.prompt, handle: summon.handle);
      return;
    }
    await widget.controller.sendMessage(txt, targetAddr);
  }

  void _onChanged(String val) {
    widget.controller.updateDraft(val);
    if (val.isNotEmpty) widget.controller.requestScrollToBottom();
    final off = _textCtrl.selection.baseOffset;
    final hasSlash = matchComposerToken(val, '/', off) != null;
    final hasAt = !hasSlash && matchComposerToken(val, '@', off) != null;
    if (hasSlash != _showSlash || hasAt != _showFiles) {
      setState(() {
        _showSlash = hasSlash;
        _showFiles = hasAt;
      });
    }
  }

  void _insertToken(String token, {bool replaceSlash = false}) {
    final res = spliceComposerToken(_textCtrl.text, token, replaceSlash ? '/' : '@', _textCtrl.selection.baseOffset);
    _textCtrl.value = TextEditingValue(text: res.text, selection: TextSelection.collapsed(offset: res.cursor));
    widget.controller.updateDraft(res.text);
    setState(() {
      _showSlash = false;
      _showFiles = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final session = c.activeSession;
    final lockedThread = (session?.isDori == true && c.doriThreadKey != null)
        ? c.doriThreads.where((t) => t.key == c.doriThreadKey).firstOrNull
        : null;

    final off = _textCtrl.selection.baseOffset;
    final slashQuery = (matchComposerToken(_textCtrl.text, '/', off)?.query ?? '').toLowerCase();
    final filteredSlash = c.slashCommands
        .where((cmd) => '${cmd['name']}'.toLowerCase().contains(slashQuery))
        .take(8)
        .toList();

    final fileQuery = (matchComposerToken(_textCtrl.text, '@', off)?.query ?? '').toLowerCase();
    final doriLabel = (c.doriInfo?.label.trim().isNotEmpty == true) ? c.doriInfo!.label.trim() : 'Direct Bot';
    final doriHandle = doriLabel.replaceAll(RegExp(r'\s+'), '');
    final canSummonDori = session != null && !session.isDori && c.doriInfo != null &&
        (fileQuery.isEmpty || doriHandle.toLowerCase().contains(fileQuery) || 'dori'.contains(fileQuery) || '도리'.contains(fileQuery) || 'Direct Bot'.contains(fileQuery));
    final filteredFiles = c.workspaceFiles
        .where((f) => f.toLowerCase().contains(fileQuery))
        .take(8)
        .toList();
    final teammate = (session != null && !session.isDori) ? teammateForSession(session) : null;
    final recipientName = session == null ? '' : (session.isDori ? doriLabel : (teammate?.name ?? session.name));

    final vp = widget.viewport ?? ViewportSpec.of(context);
    final isCover = vp.singleRowComposer;
    final coverTyping = isCover && vp.keyboardVisible;

    final inputFocus = Focus(
      onKeyEvent: (_, event) {
        if (event is! KeyDownEvent) return KeyEventResult.ignored;
        if (_isComposingNow || _composingCommittedThisFrame) return KeyEventResult.ignored;
        final hw = HardwareKeyboard.instance;
        final isCtrl = hw.isControlPressed, isMeta = hw.isMetaPressed, isShift = hw.isShiftPressed;
        if (event.logicalKey == LogicalKeyboardKey.enter || event.logicalKey == LogicalKeyboardKey.numpadEnter) {
          if (shouldSubmitComposerEnter(enterToSend: c.enterToSend, isShift: isShift, isCtrl: isCtrl, isMeta: isMeta, isComposing: _isComposingNow)) {
            _submit();
            return KeyEventResult.handled;
          }
          if (c.enterToSend && isShift && !isCtrl && !isMeta) {
            _insertNewlineAtCursor();
            return KeyEventResult.handled;
          }
          return KeyEventResult.ignored;
        }
        if ((isCtrl || isMeta) && isShift && event.logicalKey == LogicalKeyboardKey.keyR) {
          showLaunchSessionSheet(context, c, initialTab: 'resume');
          return KeyEventResult.handled;
        }
        if (isShift && !isCtrl && !isMeta && event.logicalKey == LogicalKeyboardKey.tab && _textCtrl.text.trim().isEmpty && session != null && !session.isDori) {
          c.sendKeys(const ['shift-tab']);
          return KeyEventResult.handled;
        }
        if (event.logicalKey == LogicalKeyboardKey.escape && _textCtrl.text.trim().isEmpty && session != null && !session.isDori && session.status == 'working') {
          c.sendKeys(const ['esc']);
          return KeyEventResult.handled;
        }
        return KeyEventResult.ignored;
      },
      child: TextField(
        key: const Key('chat-composer-input'),
        controller: _textCtrl,
        focusNode: _inputFocusNode,
        minLines: 1,
        maxLines: vp.composerMaxLines,
        keyboardType: TextInputType.multiline,
        textInputAction: c.enterToSend ? TextInputAction.send : TextInputAction.newline,
        onSubmitted: c.enterToSend
            ? (_) {
                if (_isComposingNow || _composingCommittedThisFrame) return;
                _submit();
              }
            : null,
        onChanged: _onChanged,
        style: TextStyle(color: p.fg, fontSize: vp.compactComposer ? 13.5 : 14.5, height: 1.35),
        decoration: InputDecoration(
          hintText: session == null
              ? '메시지 또는 /명령 입력'
              : (isCover
                  ? '$recipientName에게 메시지 입력'
                  : (session.isDori
                      ? '$recipientName에게 바로 말 걸기…'
                      : (c.enterToSend ? '$recipientName에게 입력 (@$doriHandle 합류 가능)' : '$recipientName에게 입력 (↑ 전송 · @$doriHandle 합류)'))),
          hintStyle: TextStyle(color: p.dim, fontSize: vp.compactComposer ? 12.5 : 13.5),
          isDense: true,
          border: InputBorder.none,
          contentPadding: EdgeInsets.symmetric(horizontal: 2, vertical: isCover ? 4 : (vp.compactComposer ? 2 : 4)),
        ),
      ),
    );

    final tok = CraftedComposerTokens.fromPalette(p);
    final st = c.inspector;
    final ctxParts = <String>[
      if (st != null && st.cycleMode.isNotEmpty) st.cycleMode,
      if (st != null && st.compactModel.isNotEmpty) st.compactModel,
      if (st?.ctxPct != null) 'Ctx ${st!.ctxPct!.round()}%',
    ];
    final contextSummary = (session != null && !session.isDori && ctxParts.isNotEmpty) ? ctxParts.join(' · ') : '';

    final sendButton = Material(
      color: c.sending ? p.secondaryBtn : tok.sendBg,
      shape: const CircleBorder(),
      child: InkWell(
        key: const Key('chat-send-button'),
        customBorder: const CircleBorder(),
        onTap: c.sending ? null : _submit,
        child: SizedBox(
          width: vp.compactComposer ? 30 : 34,
          height: vp.compactComposer ? 30 : 34,
          child: c.sending
              ? Padding(padding: const EdgeInsets.all(8), child: CircularProgressIndicator(strokeWidth: 2, color: p.fg))
              : Icon(Icons.arrow_upward_rounded, size: vp.compactComposer ? 16 : 18, color: tok.sendFg),
        ),
      ),
    );

    return Container(
      padding: isCover ? const EdgeInsets.fromLTRB(6, 3, 6, 4) : const EdgeInsets.fromLTRB(12, 6, 12, 8),
      decoration: BoxDecoration(
        color: tok.canvasBg,
        border: Border(top: BorderSide(color: tok.hairline)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (!coverTyping) ComposerRoutingBanner(controller: c, session: session, lockedThread: lockedThread),
          ComposerQuoteBanner(controller: c, compact: isCover),
          if (_showSlash && filteredSlash.isNotEmpty)
            Container(
              constraints: BoxConstraints(maxHeight: isCover ? 84 : 170),
              margin: const EdgeInsets.only(bottom: 4),
              decoration: BoxDecoration(color: tok.surfaceBg, borderRadius: BorderRadius.circular(10), border: Border.all(color: tok.hairline)),
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: filteredSlash.length,
                itemBuilder: (_, idx) {
                  final cmd = filteredSlash[idx];
                  final name = '${cmd['name'] ?? ''}';
                  return ListTile(
                    dense: true,
                    title: Text(name, style: TextStyle(color: p.fg, fontWeight: FontWeight.w600, fontSize: 13)),
                    subtitle: Text('${cmd['description'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5)),
                    onTap: () => _insertToken(name, replaceSlash: true),
                  );
                },
              ),
            ),
          if (_showFiles && (canSummonDori || filteredFiles.isNotEmpty))
            Container(
              constraints: BoxConstraints(maxHeight: isCover ? 96 : 190),
              margin: const EdgeInsets.only(bottom: 4),
              decoration: BoxDecoration(color: tok.surfaceBg, borderRadius: BorderRadius.circular(10), border: Border.all(color: tok.hairline)),
              child: ListView(
                shrinkWrap: true,
                children: [
                  if (canSummonDori)
                    ListTile(
                      key: const Key('composer-mention-dori'),
                      dense: true,
                      leading: DoriAvatarBadge(controller: c, size: 24, showStatusDot: true),
                      title: Text('@$doriHandle · Direct 합류', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600)),
                      subtitle: Text('이 채팅방에 $doriLabel을 불러와 함께 대화합니다', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11)),
                      onTap: () => _insertToken('$doriHandle '),
                    ),
                  for (final fp in filteredFiles)
                    ListTile(
                      dense: true,
                      leading: Icon(Icons.insert_drive_file_outlined, size: 15, color: p.dim),
                      title: Text(fp, style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace')),
                      onTap: () => _insertToken(fp),
                    ),
                ],
              ),
            ),
          if (!coverTyping && c.showComposerAuxBar && session != null && !session.isDori)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: SizedBox(
                height: 28,
                child: ListView(
                  key: const Key('composer-quick-aux-bar'),
                  scrollDirection: Axis.horizontal,
                  children: [
                    for (final k in kChatQuickAuxKeys)
                      Padding(
                        padding: const EdgeInsets.only(right: 5),
                        child: InkWell(
                          key: Key('composer-aux-${k.id}'),
                          onTap: () { HapticFeedback.selectionClick(); c.sendKeys([k.hcKey]); },
                          borderRadius: BorderRadius.circular(7),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                            alignment: Alignment.center,
                            decoration: BoxDecoration(color: tok.surfaceBg, borderRadius: BorderRadius.circular(7), border: Border.all(color: tok.hairline)),
                            child: Text(k.label, style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w600)),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
          if (isCover)
            Container(
              key: const Key('cover-single-row-composer'),
              padding: const EdgeInsets.fromLTRB(8, 3, 4, 3),
              decoration: BoxDecoration(
                color: tok.surfaceBg,
                borderRadius: BorderRadius.circular(tok.coverPillRadius),
                border: Border.all(color: tok.hairline),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  if (!coverTyping) ...[
                    InkWell(
                      onTap: () => setState(() { _showFiles = !_showFiles; _showSlash = false; }),
                      borderRadius: BorderRadius.circular(8),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 6),
                        child: Text('@', style: TextStyle(color: _showFiles ? tok.activeControlInk : tok.controlInk, fontSize: 13, fontWeight: FontWeight.w600)),
                      ),
                    ),
                    InkWell(
                      onTap: () => setState(() { _showSlash = !_showSlash; _showFiles = false; }),
                      borderRadius: BorderRadius.circular(8),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 6),
                        child: Text('/', style: TextStyle(color: _showSlash ? tok.activeControlInk : tok.controlInk, fontSize: 13, fontWeight: FontWeight.w600)),
                      ),
                    ),
                    const SizedBox(width: 2),
                  ],
                  Expanded(child: inputFocus),
                  const SizedBox(width: 6),
                  sendButton,
                ],
              ),
            )
          else
            Container(
              padding: const EdgeInsets.fromLTRB(12, 8, 8, 6),
              decoration: BoxDecoration(
                color: tok.surfaceBg,
                borderRadius: BorderRadius.circular(tok.inputRadius),
                border: Border.all(color: tok.hairline),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  inputFocus,
                  SizedBox(height: vp.compactComposer ? 3 : 6),
                  Row(
                    children: [
                      InkWell(
                        onTap: () => setState(() { _showFiles = !_showFiles; _showSlash = false; }),
                        borderRadius: BorderRadius.circular(7),
                        child: Padding(
                          padding: EdgeInsets.symmetric(horizontal: 7, vertical: vp.compactComposer ? 3 : 5),
                          child: Text('@', style: TextStyle(color: _showFiles ? tok.activeControlInk : tok.controlInk, fontSize: 13.5, fontWeight: FontWeight.w600)),
                        ),
                      ),
                      const SizedBox(width: 2),
                      InkWell(
                        onTap: () => setState(() { _showSlash = !_showSlash; _showFiles = false; }),
                        borderRadius: BorderRadius.circular(7),
                        child: Padding(
                          padding: EdgeInsets.symmetric(horizontal: 7, vertical: vp.compactComposer ? 3 : 5),
                          child: Text('/', style: TextStyle(color: _showSlash ? tok.activeControlInk : tok.controlInk, fontSize: 13.5, fontWeight: FontWeight.w600)),
                        ),
                      ),
                      if (widget.voiceCall != null) ...[
                        const SizedBox(width: 2),
                        VoiceCallToggleChip(voiceCall: widget.voiceCall!),
                      ],
                      const SizedBox(width: 8),
                      Expanded(
                        child: contextSummary.isNotEmpty
                            ? Align(
                                alignment: Alignment.centerRight,
                                child: Text(
                                  contextSummary,
                                  key: const Key('composer-inline-context'),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(color: tok.contextInk, fontSize: 11, fontWeight: FontWeight.w500),
                                ),
                              )
                            : const SizedBox.shrink(),
                      ),
                      const SizedBox(width: 8),
                      sendButton,
                    ],
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
