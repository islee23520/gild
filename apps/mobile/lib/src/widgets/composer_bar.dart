import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../agent_summon.dart';
import '../workspace_guests.dart';
import 'guest_speaker_bar.dart';
import '../app_controller.dart';
import '../composer_layout.dart';
import '../composer_tokens.dart';
import '../input_keys.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../ui_regions.dart';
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
  int _lastComposerFocusSeq = 0;
  bool _showSlash = false;
  bool _showFiles = false;
  bool _showSessions = false;
  bool _hasNonEmptyText = false;
  bool _expandedEditor = false;
  bool _wasSlimDraft = true;
  String? _lastSessionStatus;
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
    if (mounted) setState(() {});
    if (_inputFocusNode.hasFocus) widget.controller.requestScrollToBottom();
  }

  @override
  void initState() {
    super.initState();
    _textCtrl = TextEditingController(text: widget.controller.currentDraft);
    _hasNonEmptyText = _textCtrl.text.trim().isNotEmpty;
    _lastSessionStatus = widget.controller.activeSession?.status;
    _textCtrl.addListener(_trackComposing);
    _inputFocusNode.addListener(_onInputFocusChanged);
    _lastSyncedAddr = widget.controller.activeAddress;
    _lastQuoteFocusSeq = widget.controller.quoteFocusSeq;
    _lastComposerFocusSeq = widget.controller.composerFocusSeq;
    widget.controller.channels.composer.addListener(_syncFromController);
    widget.controller.channels.status.addListener(_syncSessionStatus);
  }

  @override
  void didUpdateWidget(covariant ComposerBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.channels.composer.removeListener(_syncFromController);
      oldWidget.controller.channels.status.removeListener(_syncSessionStatus);
      widget.controller.channels.composer.addListener(_syncFromController);
      widget.controller.channels.status.addListener(_syncSessionStatus);
      _lastSessionStatus = widget.controller.activeSession?.status;
      _syncFromController();
    }
  }

  void _syncSessionStatus() {
    final nextStatus = widget.controller.activeSession?.status;
    if (nextStatus != _lastSessionStatus) {
      _lastSessionStatus = nextStatus;
      if (mounted) setState(() {});
    }
  }

  void _syncFromController() {
    final addr = widget.controller.activeAddress;
    final expected = widget.controller.currentDraft;
    var needsRebuild = false;
    if (addr != _lastSyncedAddr || _textCtrl.text != expected) {
      _lastSyncedAddr = addr;
      if (_textCtrl.text != expected) {
        _textCtrl.value = TextEditingValue(
          text: expected,
          selection: TextSelection.collapsed(offset: expected.length),
        );
      }
      needsRebuild = true;
    }
    final nonEmpty = _textCtrl.text.trim().isNotEmpty;
    if (nonEmpty != _hasNonEmptyText) {
      _hasNonEmptyText = nonEmpty;
      needsRebuild = true;
    }
    final nextStatus = widget.controller.activeSession?.status;
    if (nextStatus != _lastSessionStatus) {
      _lastSessionStatus = nextStatus;
      needsRebuild = true;
    }
    if (needsRebuild && mounted) setState(() {});
    if (widget.controller.quoteFocusSeq != _lastQuoteFocusSeq) {
      _lastQuoteFocusSeq = widget.controller.quoteFocusSeq;
      if (mounted && widget.controller.currentQuote != null) {
        _inputFocusNode.requestFocus();
      }
    }
    if (widget.controller.composerFocusSeq != _lastComposerFocusSeq) {
      _lastComposerFocusSeq = widget.controller.composerFocusSeq;
      if (mounted) {
        _inputFocusNode.requestFocus();
      }
    }
  }

  @override
  void dispose() {
    widget.controller.channels.composer.removeListener(_syncFromController);
    widget.controller.channels.status.removeListener(_syncSessionStatus);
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
    setState(() { _showSlash = false; _showFiles = false; _showSessions = false; _expandedEditor = false; _wasSlimDraft = true; });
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
    if (active != null && !active.isDori) {
      final guests = widget.controller.guestsFor(targetAddr);
      final cands = buildMobileGuestCandidates(
        doriInfo: widget.controller.doriInfo,
        terminals: widget.controller.terminals,
        currentAddress: targetAddr,
        existingGuests: guests,
      );
      final slash = parseMobileGuestSlashCommand(txt, cands, guests);
      if (slash != null) {
        _textCtrl.clear();
        if (_hasNonEmptyText) setState(() => _hasNonEmptyText = false);
        widget.controller.updateDraft('');
        if (slash.openPicker) {
          await showGuestInviteSheet(context, widget.controller);
          return;
        }
        if (slash.action == 'invite' && slash.match != null) {
          await widget.controller.inviteWorkspaceGuest(targetAddr, slash.match!, selectAsSpeaker: false);
          return;
        }
        if (slash.action == 'kick' && slash.match != null) {
          await widget.controller.kickWorkspaceGuest(targetAddr, slash.match!.id);
          return;
        }
        return;
      }
    }
    final summon = (active != null && !active.isDori && widget.controller.doriInfo != null)
        ? parseDoriSummonCommand(txt, doriLabel: widget.controller.doriInfo?.label)
        : null;
    final crossAgent = (summon == null && active != null && !active.isDori)
        ? parseCrossAgentSummon(txt, widget.controller.terminals, activeAddress: targetAddr)
        : null;
    _textCtrl.clear();
    if (_hasNonEmptyText) setState(() => _hasNonEmptyText = false);
    widget.controller.updateDraft('');
    widget.controller.requestScrollToBottom(instant: true);
    if (summon != null) {
      final dInfo = widget.controller.doriInfo;
      final dGuest = WorkspaceGuest(
        id: dInfo?.address.trim().isNotEmpty == true ? dInfo!.address.trim() : 'dori://local',
        kind: 'dori',
        label: dInfo?.label.trim().isNotEmpty == true ? dInfo!.label.trim() : 'Direct Bot',
        handle: summon.handle,
        machine: dInfo?.machine ?? '',
        role: '총괄 · 외부 연동',
        invitedAt: DateTime.now().millisecondsSinceEpoch,
      );
      await widget.controller.inviteWorkspaceGuest(targetAddr, dGuest);
      await widget.controller.dispatchPromptToWorkspaceGuest(targetAddr, widget.controller.guestsFor(targetAddr).firstWhere((g) => g.id == dGuest.id, orElse: () => dGuest), summon.prompt);
      return;
    }
    if (crossAgent != null) {
      final aGuest = WorkspaceGuest(
        id: crossAgent.targetAddress,
        kind: 'agent',
        label: crossAgent.targetLabel,
        handle: crossAgent.targetAddress,
        workspace: crossAgent.targetWorkspace,
        machine: crossAgent.targetMachine,
        role: '협업 · 리뷰',
        invitedAt: DateTime.now().millisecondsSinceEpoch,
      );
      await widget.controller.inviteWorkspaceGuest(targetAddr, aGuest);
      await widget.controller.dispatchPromptToWorkspaceGuest(targetAddr, widget.controller.guestsFor(targetAddr).firstWhere((g) => g.id == aGuest.id, orElse: () => aGuest), crossAgent.prompt);
      return;
    }
    final speakerId = (active != null && !active.isDori) ? widget.controller.activeGuestSpeakerFor(targetAddr) : '';
    if (speakerId.isNotEmpty && speakerId != '__all__') {
      final targetGuest = widget.controller.activeGuestTargetFor(targetAddr);
      widget.controller.setActiveGuestSpeaker(targetAddr, '');
      if (targetGuest != null) {
        await widget.controller.dispatchPromptToWorkspaceGuest(targetAddr, targetGuest, txt);
        return;
      }
    }
    if (speakerId == '__all__' && active != null && !active.isDori) {
      widget.controller.setActiveGuestSpeaker(targetAddr, '');
      for (final g in widget.controller.guestsFor(targetAddr)) {
        await widget.controller.dispatchPromptToWorkspaceGuest(targetAddr, g, txt);
      }
    }
    await widget.controller.sendMessage(txt, targetAddr);
  }

  void _onChanged(String val) {
    widget.controller.updateDraft(val);
    if (val.isNotEmpty) widget.controller.requestScrollToBottom();
    final off = _textCtrl.selection.baseOffset;
    final hasSlash = matchComposerToken(val, '/', off) != null;
    final hasHash = !hasSlash && matchComposerToken(val, '#', off) != null;
    final hasAt = !hasSlash && !hasHash && matchComposerToken(val, '@', off) != null;
    final nonEmpty = val.trim().isNotEmpty;
    final slimDraft = !val.contains('\n') && val.length < kMobileSlimComposerMaxLen;
    final clearExpanded = val.isEmpty && _expandedEditor;
    if (hasSlash != _showSlash || hasAt != _showFiles || hasHash != _showSessions || nonEmpty != _hasNonEmptyText || slimDraft != _wasSlimDraft || clearExpanded) {
      setState(() {
        _showSlash = hasSlash;
        _showFiles = hasAt;
        _showSessions = hasHash;
        _hasNonEmptyText = nonEmpty;
        _wasSlimDraft = slimDraft;
        if (clearExpanded) _expandedEditor = false;
      });
    }
  }

  void _insertToken(String token, {bool replaceSlash = false, String? sigil}) {
    final effSigil = sigil ?? (replaceSlash ? '/' : '@');
    final res = spliceComposerToken(_textCtrl.text, token, effSigil, _textCtrl.selection.baseOffset);
    _textCtrl.value = TextEditingValue(text: res.text, selection: TextSelection.collapsed(offset: res.cursor));
    widget.controller.updateDraft(res.text);
    setState(() {
      _showSlash = false;
      _showFiles = false;
      _showSessions = false;
      _hasNonEmptyText = res.text.trim().isNotEmpty;
    });
  }

  void _openQuickActionsSheet(HerdrPalette p, HerdrAppController c, bool isDori) {
    HapticFeedback.selectionClick();
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.chrome,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              key: const Key('composer-action-slash'),
              leading: Icon(Icons.terminal_rounded, size: 18, color: p.muted),
              title: Text('슬래시 명령어', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
              subtitle: Text('입력창에 / 입력 시에도 자동 완성됩니다', style: TextStyle(color: p.dim, fontSize: 11.5)),
              onTap: () {
                Navigator.of(ctx).pop();
                setState(() { _showSlash = true; _showFiles = false; });
                _inputFocusNode.requestFocus();
              },
            ),
            ListTile(
              key: const Key('composer-action-mention'),
              leading: Icon(Icons.alternate_email_rounded, size: 18, color: p.muted),
              title: Text('파일 · 에이전트 호출', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
              subtitle: Text('입력창에 @ 입력 시에도 자동 완성됩니다', style: TextStyle(color: p.dim, fontSize: 11.5)),
              onTap: () {
                Navigator.of(ctx).pop();
                setState(() { _showFiles = true; _showSlash = false; });
                _inputFocusNode.requestFocus();
              },
            ),
            ListTile(
              key: const Key('composer-action-session-tag'),
              leading: Icon(Icons.tag_rounded, size: 18, color: p.muted),
              title: Text('다른 HC 세션 태그 (#)', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
              subtitle: Text('입력창에 # 입력 시 전체 머신 라이브 세션을 태그합니다', style: TextStyle(color: p.dim, fontSize: 11.5)),
              onTap: () {
                Navigator.of(ctx).pop();
                setState(() { _showSessions = true; _showFiles = false; _showSlash = false; });
                _inputFocusNode.requestFocus();
              },
            ),
            ListTile(
              key: const Key('composer-action-resume'),
              leading: Icon(Icons.history_rounded, size: 18, color: p.muted),
              title: Text('이전 세션 재개', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
              onTap: () {
                Navigator.of(ctx).pop();
                showLaunchSessionSheet(context, c, initialTab: 'resume');
              },
            ),
            if (!isDori)
              ListTile(
                key: const Key('composer-action-aux-toggle'),
                leading: Icon(Icons.keyboard_command_key_rounded, size: 18, color: p.muted),
                title: Text(c.showComposerAuxBar ? '빠른 보조키 바 숨기기' : '빠른 보조키 바 표시', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
                onTap: () {
                  Navigator.of(ctx).pop();
                  c.setShowComposerAuxBar(!c.showComposerAuxBar);
                },
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final session = c.activeSession;
    final lockedThread = session?.isDori == true ? c.activeDoriReplyThread : null;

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
        (fileQuery.isEmpty || doriHandle.toLowerCase().contains(fileQuery) || 'dori'.contains(fileQuery) || '도리'.contains(fileQuery) || 'direct'.contains(fileQuery));
    final hashQuery = (matchComposerToken(_textCtrl.text, '#', off)?.query ?? '').toLowerCase();
    final filteredSessions = c.terminals
        .where((s) => !s.isDori && !s.isDoriInternal && s.isAgent && s.address.trim().isNotEmpty)
        .where((s) {
          if (hashQuery.isEmpty) return true;
          final hay = '${s.address} ${s.name} ${s.workspace} ${s.machine ?? 'local'} ${s.cwd}'.toLowerCase();
          return hay.contains(hashQuery);
        })
        .take(10)
        .toList();
    final filteredAtAgents = c.terminals
        .where((s) => !s.isDori && !s.isDoriInternal && s.isAgent && s.address.trim().isNotEmpty && s.address != session?.address)
        .where((s) {
          if (fileQuery.isEmpty) return true;
          final hay = '${s.address} ${s.name} ${s.displayName} ${s.workspace} ${s.machine ?? 'local'}'.toLowerCase();
          return hay.contains(fileQuery);
        })
        .take(6)
        .toList();
    final filteredFiles = c.workspaceFiles
        .where((f) => f.toLowerCase().contains(fileQuery))
        .take(8)
        .toList();
    final recipientName = session == null
        ? ''
        : (session.isDori ? doriLabel : (session.effectiveName.isNotEmpty ? session.effectiveName : session.name));
    final spaceName = session == null ? '' : cleanSpaceName(session.workspace);
    final channelHint = spaceName.isNotEmpty ? '#$spaceName' : recipientName;

    final vp = widget.viewport ?? ViewportSpec.of(context);
    final isCover = vp.singleRowComposer;
    final coverTyping = isCover && vp.keyboardVisible;
    final effectiveMaxLines = resolveMobileComposerMaxLines(
      isCover: isCover,
      isCompactLandscape: vp.isCompactLandscape,
      keyboardVisible: vp.keyboardVisible,
      expandedEditor: _expandedEditor,
    );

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
        minLines: _expandedEditor && !isCover ? 3 : 1,
        maxLines: effectiveMaxLines,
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
                      ? '$recipientName에게 말 걸기…'
                      : '$channelHint 메시지 입력…')),
          hintMaxLines: 1,
          hintStyle: TextStyle(color: p.dim, fontSize: vp.compactComposer ? 12.5 : 13.5),
          isDense: true,
          border: InputBorder.none,
          contentPadding: EdgeInsets.symmetric(horizontal: 2, vertical: isCover ? 4 : (vp.compactComposer ? 2 : 3)),
        ),
      ),
    );

    final tok = CraftedComposerTokens.fromPalette(p);
    final st = c.inspector;
    final leftTelemetryParts = <String>[
      if (st != null && st.compactModel.isNotEmpty) st.compactModel,
      if (st != null && st.cycleMode.isNotEmpty) st.cycleMode,
    ];
    final leftTelemetry = (session != null && !session.isDori) ? leftTelemetryParts.join(' · ') : '';
    final rightTelemetry = (session != null && !session.isDori && st?.ctxPct != null) ? 'Ctx ${st!.ctxPct!.round()}%' : '';
    final hasTelemetry = leftTelemetry.isNotEmpty || rightTelemetry.isNotEmpty;

    final canStopRunning = session != null &&
        !session.isDori &&
        session.status == 'working' &&
        _textCtrl.text.trim().isEmpty &&
        !c.sending;
    final btnSize = vp.compactComposer ? 30.0 : 34.0;

    final stopButton = Tooltip(
      message: '에이전트 실행 중단 (Esc)',
      child: Material(
        color: p.red.withValues(alpha: 0.18),
        shape: CircleBorder(side: BorderSide(color: p.red.withValues(alpha: 0.65), width: 1.2)),
        child: InkWell(
          key: const Key('chat-stop-agent-button'),
          customBorder: const CircleBorder(),
          onTap: () {
            HapticFeedback.mediumImpact();
            c.sendKeys(const ['esc']);
          },
          child: SizedBox(
            width: btnSize,
            height: btnSize,
            child: Icon(Icons.stop_rounded, size: vp.compactComposer ? 17 : 19, color: p.red),
          ),
        ),
      ),
    );

    final sendButton = Material(
      color: c.sending ? p.secondaryBtn : tok.sendBg,
      shape: const CircleBorder(),
      child: InkWell(
        key: const Key('chat-send-button'),
        customBorder: const CircleBorder(),
        onTap: c.sending ? null : _submit,
        child: SizedBox(
          width: btnSize,
          height: btnSize,
          child: c.sending
              ? Padding(padding: const EdgeInsets.all(8), child: CircularProgressIndicator(strokeWidth: 2, color: p.fg))
              : Icon(Icons.arrow_upward_rounded, size: vp.compactComposer ? 16 : 18, color: tok.sendFg),
        ),
      ),
    );
    final actionButton = canStopRunning ? stopButton : sendButton;

    return Container(
      padding: isCover
          ? const EdgeInsets.fromLTRB(6, 3, 6, 4)
          : (vp.keyboardVisible ? const EdgeInsets.fromLTRB(10, 4, 10, 6) : const EdgeInsets.fromLTRB(12, 5, 12, 8)),
      decoration: BoxDecoration(
        color: tok.canvasBg,
        border: Border(top: BorderSide(color: tok.hairline)),
      ),
      child: Center(
        heightFactor: 1.0,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 800),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
          if (!coverTyping) ComposerRoutingBanner(controller: c, session: session, lockedThread: lockedThread),
          ComposerReviewCommentsBanner(controller: c, compact: isCover),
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
          if (_showSessions && filteredSessions.isNotEmpty)
            Container(
              key: const Key('composer-session-tag-menu'),
              constraints: BoxConstraints(maxHeight: isCover ? 96 : 190),
              margin: const EdgeInsets.only(bottom: 4),
              decoration: BoxDecoration(color: tok.surfaceBg, borderRadius: BorderRadius.circular(10), border: Border.all(color: tok.hairline)),
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: filteredSessions.length,
                itemBuilder: (_, idx) {
                  final s = filteredSessions[idx];
                  final mach = (s.machine ?? '').trim().isNotEmpty ? s.machine!.trim() : 'local';
                  final isCur = s.address == session?.address;
                  final dotColor = s.status == 'blocked' ? p.red : (s.status == 'working' ? p.yellow : p.green);
                  return ListTile(
                    key: ValueKey('composer-session-tag-${s.address}'),
                    dense: true,
                    leading: Container(width: 8, height: 8, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                    title: Row(
                      children: [
                        Text('#${s.address}', style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                          decoration: BoxDecoration(color: p.tonalWash, borderRadius: BorderRadius.circular(4)),
                          child: Text(mach, style: TextStyle(color: p.muted, fontSize: 10, fontFamily: 'monospace')),
                        ),
                        if (isCur) ...[
                          const SizedBox(width: 4),
                          Text('현재', style: TextStyle(color: p.accent, fontSize: 10, fontWeight: FontWeight.w700)),
                        ],
                      ],
                    ),
                    subtitle: Text(
                      [s.name, if (s.workspace.isNotEmpty && s.workspace != s.name) s.workspace, if (s.cwd.isNotEmpty) s.cwd].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 11),
                    ),
                    onTap: () => _insertToken(s.address, sigil: '#'),
                  );
                },
              ),
            ),
          if (_showFiles && (canSummonDori || filteredAtAgents.isNotEmpty || filteredFiles.isNotEmpty))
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
                  for (final ag in filteredAtAgents)
                    ListTile(
                      key: ValueKey('composer-mention-agent-${ag.address}'),
                      dense: true,
                      leading: Icon(Icons.smart_toy_outlined, size: 17, color: p.accent),
                      title: Text(
                        '@${ag.address}${cleanSpaceName(ag.workspace).isNotEmpty ? ' · #${cleanSpaceName(ag.workspace)}' : ''}',
                        style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600),
                      ),
                      subtitle: Text(
                        '${(ag.machine ?? '').isNotEmpty ? ag.machine : 'local'} · 다른 에이전트에게 요청하고 여기서 응답 받기',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.dim, fontSize: 11),
                      ),
                      onTap: () => _insertToken(ag.address),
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
          if (!isCover && widget.voiceCall != null)
            ComposerVoiceCallOverlayStrip(call: widget.voiceCall!),
          if (isCover)
            Container(
              key: const Key('cover-single-row-composer'),
              padding: const EdgeInsets.fromLTRB(10, 3, 4, 3),
              decoration: BoxDecoration(
                color: tok.surfaceBg,
                borderRadius: BorderRadius.circular(tok.coverPillRadius),
                border: Border.all(color: tok.hairline),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(child: inputFocus),
                  if (widget.voiceCall != null) ...[
                    const SizedBox(width: 4),
                    ComposerInlineHangupButton(call: widget.voiceCall!),
                  ],
                  if (canStopRunning) ...[
                    const SizedBox(width: 4),
                    stopButton,
                  ],
                  const SizedBox(width: 6),
                  sendButton,
                ],
              ),
            )
          else
            ListenableBuilder(
              listenable: widget.voiceCall ?? ValueNotifier<int>(0),
              builder: (context, _) {
                final callActive = widget.voiceCall?.active == true;
                final slimMode = shouldUseSlimMobileComposer(
                  text: _textCtrl.text,
                  expandedEditor: _expandedEditor,
                  callActive: callActive,
                  menuOpen: _showSlash || _showFiles || _showSessions,
                  isCover: isCover,
                );
                final callBorderColor = callActive
                    ? ((widget.voiceCall?.muted == true ? p.red : p.green).withValues(alpha: 0.72))
                    : (_inputFocusNode.hasFocus ? p.accent.withValues(alpha: 0.72) : p.border);
                final expandToggleBtn = Tooltip(
                  message: _expandedEditor ? '입력창 축소' : '긴 글 입력창 확장',
                  child: InkWell(
                    key: const Key('composer-expand-btn'),
                    onTap: () {
                      HapticFeedback.selectionClick();
                      setState(() => _expandedEditor = !_expandedEditor);
                      _inputFocusNode.requestFocus();
                    },
                    borderRadius: BorderRadius.circular(8),
                    child: SizedBox(
                      width: 28,
                      height: 28,
                      child: Icon(
                        _expandedEditor ? Icons.close_fullscreen_rounded : Icons.open_in_full_rounded,
                        size: 14,
                        color: _expandedEditor ? p.accent : tok.controlInk,
                      ),
                    ),
                  ),
                );
                if (slimMode) {
                  final slimTelemetry = rightTelemetry.isNotEmpty ? rightTelemetry : leftTelemetry;
                  return Container(
                    key: const Key('slim-single-row-composer'),
                    padding: const EdgeInsets.fromLTRB(6, 4, 6, 4),
                    decoration: BoxDecoration(
                      color: tok.surfaceBg,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(color: callBorderColor, width: 1.0),
                      boxShadow: p.isDark
                          ? [BoxShadow(color: Colors.black.withValues(alpha: 0.24), blurRadius: 12, offset: const Offset(0, 4))]
                          : null,
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        InkWell(
                          key: const Key('composer-plus-btn'),
                          onTap: () => _openQuickActionsSheet(p, c, session?.isDori == true),
                          borderRadius: BorderRadius.circular(8),
                          child: SizedBox(
                            width: 30,
                            height: 30,
                            child: Icon(Icons.add_rounded, size: 19, color: tok.controlInk),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Expanded(child: inputFocus),
                        if (!_hasNonEmptyText && !vp.isPad && slimTelemetry.isNotEmpty) ...[
                          const SizedBox(width: 4),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(color: p.quietWash, borderRadius: BorderRadius.circular(999)),
                            child: Text(
                              slimTelemetry,
                              key: const Key('composer-inline-context'),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: p.muted,
                                fontSize: 10,
                                fontWeight: FontWeight.w600,
                                fontFeatures: const [FontFeature.tabularFigures()],
                              ),
                            ),
                          ),
                        ],
                        const SizedBox(width: 2),
                        expandToggleBtn,
                        if (widget.voiceCall != null) ...[
                          const SizedBox(width: 2),
                          VoiceCallToggleChip(voiceCall: widget.voiceCall!),
                        ],
                        const SizedBox(width: 5),
                        actionButton,
                      ],
                    ),
                  );
                }
                return Container(
                  decoration: BoxDecoration(
                    color: tok.surfaceBg,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: callBorderColor, width: callActive ? 1.4 : 1.0),
                    boxShadow: p.isDark
                        ? [BoxShadow(color: Colors.black.withValues(alpha: 0.28), blurRadius: 16, offset: const Offset(0, 6))]
                        : null,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (widget.voiceCall != null) ComposerVoiceStatusStrip(call: widget.voiceCall!),
                      Padding(
                        padding: EdgeInsets.fromLTRB(14, vp.compactComposer ? 7 : 9, 14, vp.compactComposer ? 5 : 6),
                        child: inputFocus,
                      ),
                  Container(
                    padding: const EdgeInsets.fromLTRB(7, 4, 7, 5),
                    decoration: BoxDecoration(
                      border: Border(top: BorderSide(color: tok.hairline.withValues(alpha: 0.7))),
                    ),
                    child: LayoutBuilder(
                      builder: (ctx, box) {
                        final showModePill = box.maxWidth >= 290 && session != null && !session.isDori && st != null && st.cycleMode.isNotEmpty;
                        return Row(
                          children: [
                            InkWell(
                              key: const Key('composer-plus-btn'),
                              onTap: () => _openQuickActionsSheet(p, c, session?.isDori == true),
                              borderRadius: BorderRadius.circular(8),
                              child: SizedBox(
                                width: vp.compactComposer ? 28 : 32,
                                height: vp.compactComposer ? 28 : 32,
                                child: Icon(Icons.add_rounded, size: vp.compactComposer ? 18 : 20, color: tok.controlInk),
                              ),
                            ),
                            if (showModePill) ...[
                              const SizedBox(width: 4),
                              InkWell(
                                key: const Key('composer-mode-cycle-pill'),
                                onTap: () {
                                  HapticFeedback.selectionClick();
                                  c.sendKeys(const ['shift-tab']);
                                },
                                borderRadius: BorderRadius.circular(999),
                                child: Container(
                                  constraints: const BoxConstraints(maxWidth: 108),
                                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                                  decoration: BoxDecoration(
                                    color: p.accent.withValues(alpha: 0.12),
                                    borderRadius: BorderRadius.circular(999),
                                    border: Border.all(color: p.accent.withValues(alpha: 0.3)),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Container(width: 5, height: 5, decoration: BoxDecoration(color: p.accent, shape: BoxShape.circle)),
                                      const SizedBox(width: 4),
                                      Flexible(
                                        child: Text(
                                          st.cycleMode,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(color: p.accent, fontSize: 10, fontWeight: FontWeight.w600),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ],
                            const SizedBox(width: 6),
                            Expanded(
                              child: hasTelemetry && !vp.isPad
                                  ? Row(
                                      children: [
                                        if (leftTelemetry.isNotEmpty && (!showModePill || box.maxWidth >= 340))
                                          Expanded(
                                            child: Text(
                                              leftTelemetry,
                                              key: const Key('composer-inline-context'),
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                              style: TextStyle(color: tok.contextInk, fontSize: 11, fontWeight: FontWeight.w500),
                                            ),
                                          )
                                        else
                                          const Spacer(),
                                        if (rightTelemetry.isNotEmpty) ...[
                                          const SizedBox(width: 6),
                                          Container(
                                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                            decoration: BoxDecoration(color: p.quietWash, borderRadius: BorderRadius.circular(999)),
                                            child: Text(
                                              rightTelemetry,
                                              key: (leftTelemetry.isEmpty || (showModePill && box.maxWidth < 340)) ? const Key('composer-inline-context') : null,
                                              maxLines: 1,
                                              style: TextStyle(
                                                color: p.muted,
                                                fontSize: 10,
                                                fontWeight: FontWeight.w600,
                                                fontFeatures: const [FontFeature.tabularFigures()],
                                              ),
                                            ),
                                          ),
                                        ],
                                      ],
                                    )
                                  : const SizedBox.shrink(),
                            ),
                            expandToggleBtn,
                            if (widget.voiceCall != null) ...[
                              const SizedBox(width: 4),
                              VoiceCallToggleChip(voiceCall: widget.voiceCall!),
                            ],
                            const SizedBox(width: 6),
                            actionButton,
                          ],
                        );
                      },
                    ),
                  ),
                ],
              ),
            );
          },
        ),
        ],
          ),
        ),
      ),
    );
  }
}
