import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../composer_tokens.dart';
import '../theme.dart';
import '../voice_call_controller.dart';
import 'composer_banners.dart';
import 'launch_sheet.dart';
import 'voice_call_overlay.dart';

class ComposerBar extends StatefulWidget {
  const ComposerBar({super.key, required this.controller, this.voiceCall});
  final HerdrAppController controller;
  final MobileVoiceCallController? voiceCall;

  @override
  State<ComposerBar> createState() => _ComposerBarState();
}

class _ComposerBarState extends State<ComposerBar> {
  late final TextEditingController _textCtrl;
  String? _lastSyncedAddr;
  bool _showSlash = false;
  bool _showFiles = false;

  @override
  void initState() {
    super.initState();
    _textCtrl = TextEditingController(text: widget.controller.currentDraft);
    _lastSyncedAddr = widget.controller.activeAddress;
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
  }

  @override
  void dispose() {
    widget.controller.channels.composer.removeListener(_syncFromController);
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
    _textCtrl.clear();
    widget.controller.updateDraft('');
    await widget.controller.sendMessage(txt);
  }

  void _onChanged(String val) {
    widget.controller.updateDraft(val);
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
    final filteredFiles = c.workspaceFiles
        .where((f) => f.toLowerCase().contains(fileQuery))
        .take(8)
        .toList();

    return Container(
      padding: const EdgeInsets.fromLTRB(10, 6, 10, 8),
      decoration: BoxDecoration(
        color: p.chrome,
        border: Border(top: BorderSide(color: p.border)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          ComposerRoutingBanner(controller: c, session: session, lockedThread: lockedThread),
          if (_showSlash && filteredSlash.isNotEmpty)
            Container(
              constraints: const BoxConstraints(maxHeight: 170),
              margin: const EdgeInsets.only(bottom: 6),
              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: filteredSlash.length,
                itemBuilder: (_, idx) {
                  final cmd = filteredSlash[idx];
                  final name = '${cmd['name'] ?? ''}';
                  return ListTile(
                    dense: true,
                    title: Text(name, style: TextStyle(color: p.accent, fontWeight: FontWeight.w700, fontSize: 13)),
                    subtitle: Text('${cmd['description'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5)),
                    onTap: () => _insertToken(name, replaceSlash: true),
                  );
                },
              ),
            ),
          if (_showFiles && filteredFiles.isNotEmpty)
            Container(
              constraints: const BoxConstraints(maxHeight: 170),
              margin: const EdgeInsets.only(bottom: 6),
              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
              child: ListView.builder(
                shrinkWrap: true,
                itemCount: filteredFiles.length,
                itemBuilder: (_, idx) {
                  final fp = filteredFiles[idx];
                  return ListTile(
                    dense: true,
                    leading: Icon(Icons.insert_drive_file_outlined, size: 16, color: p.accent),
                    title: Text(fp, style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace')),
                    onTap: () => _insertToken(fp),
                  );
                },
              ),
            ),
          Container(
            padding: const EdgeInsets.fromLTRB(12, 8, 8, 6),
            decoration: BoxDecoration(
              color: p.raised,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: p.border),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Focus(
                  onKeyEvent: (_, event) {
                    if (event is KeyDownEvent &&
                        (event.logicalKey == LogicalKeyboardKey.enter || event.logicalKey == LogicalKeyboardKey.numpadEnter)) {
                      if (!HardwareKeyboard.instance.isShiftPressed) {
                        _submit();
                        return KeyEventResult.handled;
                      }
                    }
                    return KeyEventResult.ignored;
                  },
                  child: TextField(
                    key: const Key('chat-composer-input'),
                    controller: _textCtrl,
                    minLines: 1,
                    maxLines: 5,
                    onChanged: _onChanged,
                    style: TextStyle(color: p.fg, fontSize: 14.5, height: 1.4),
                    decoration: InputDecoration(
                      hintText: session == null ? '메시지 또는 /명령 입력' : '${session.name}에게 지시하거나 @파일, /명령 입력',
                      hintStyle: TextStyle(color: p.dim, fontSize: 14),
                      isDense: true,
                      border: InputBorder.none,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Row(
                  children: [
                    InkWell(
                      onTap: () => setState(() { _showFiles = !_showFiles; _showSlash = false; }),
                      borderRadius: BorderRadius.circular(8),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                        child: Text('@ 파일', style: TextStyle(color: _showFiles ? p.fg : p.muted, fontSize: 12, fontWeight: FontWeight.w500)),
                      ),
                    ),
                    const SizedBox(width: 4),
                    InkWell(
                      onTap: () => setState(() { _showSlash = !_showSlash; _showFiles = false; }),
                      borderRadius: BorderRadius.circular(8),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                        child: Text('/ 명령', style: TextStyle(color: _showSlash ? p.fg : p.muted, fontSize: 12, fontWeight: FontWeight.w500)),
                      ),
                    ),
                    if (widget.voiceCall != null) ...[
                      const SizedBox(width: 4),
                      VoiceCallToggleChip(voiceCall: widget.voiceCall!),
                    ],
                    const Spacer(),
                    Material(
                      color: c.sending ? p.hover : p.fg,
                      shape: const CircleBorder(),
                      child: InkWell(
                        key: const Key('chat-send-button'),
                        customBorder: const CircleBorder(),
                        onTap: c.sending ? null : _submit,
                        child: SizedBox(
                          width: 34,
                          height: 34,
                          child: c.sending
                              ? Padding(padding: const EdgeInsets.all(9), child: CircularProgressIndicator(strokeWidth: 2, color: p.bg))
                              : Icon(Icons.arrow_upward_rounded, size: 18, color: p.bg),
                        ),
                      ),
                    ),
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
