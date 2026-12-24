import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';

class ComposerBar extends StatefulWidget {
  const ComposerBar({super.key, required this.controller});
  final HerdrAppController controller;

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
    widget.controller.addListener(_syncFromController);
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
    widget.controller.removeListener(_syncFromController);
    _textCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final txt = _textCtrl.text.trim();
    if (txt.isEmpty || widget.controller.sending) return;
    HapticFeedback.lightImpact();
    setState(() {
      _showSlash = false;
      _showFiles = false;
    });
    await widget.controller.sendMessage(txt);
    _textCtrl.clear();
    widget.controller.updateDraft('');
  }

  void _onChanged(String val) {
    widget.controller.updateDraft(val);
    final startsSlash = val.startsWith('/') && !val.contains(' ');
    final hasAt = RegExp(r'(?:^|\s)@([^\s]*)$').hasMatch(val);
    if (startsSlash != _showSlash || hasAt != _showFiles) {
      setState(() {
        _showSlash = startsSlash;
        _showFiles = hasAt && !startsSlash;
      });
    }
  }

  void _insertToken(String token, {bool replaceSlash = false}) {
    final cur = _textCtrl.text;
    String next;
    if (replaceSlash) {
      next = '$token ';
    } else {
      final replaced = cur.replaceFirst(RegExp(r'@([^\s]*)$'), '@$token ');
      next = replaced == cur ? '${cur.trimRight()} @$token '.trimLeft() : replaced;
    }
    _textCtrl.value = TextEditingValue(text: next, selection: TextSelection.collapsed(offset: next.length));
    widget.controller.updateDraft(next);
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

    final slashQuery = _textCtrl.text.startsWith('/') ? _textCtrl.text.substring(1).toLowerCase() : '';
    final filteredSlash = c.slashCommands
        .where((cmd) => '${cmd['name']}'.toLowerCase().contains(slashQuery))
        .take(8)
        .toList();

    final atMatch = RegExp(r'@([^\s]*)$').firstMatch(_textCtrl.text);
    final fileQuery = (atMatch?.group(1) ?? '').toLowerCase();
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
          if (lockedThread != null)
            Container(
              margin: const EdgeInsets.only(bottom: 6),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: p.raised,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: p.accent.withValues(alpha: 0.6)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      '${c.doriReplyExternal ? '↗ Slack 스레드 직접 회신' : '💬 스레드 기반 내부 대화'} · ${lockedThread.channelName}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.accent, fontSize: 12, fontWeight: FontWeight.w600),
                    ),
                  ),
                  TextButton(
                    onPressed: () => c.setDoriThreadIsolation(lockedThread.key, replyExternal: !c.doriReplyExternal),
                    child: Text(c.doriReplyExternal ? '내부모드로' : 'Slack회신으로', style: const TextStyle(fontSize: 11.5)),
                  ),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    icon: Icon(Icons.close, size: 16, color: p.muted),
                    onPressed: () => c.setDoriThreadIsolation(null),
                  ),
                ],
              ),
            ),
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
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              IconButton(
                tooltip: '@ 파일 멘션',
                visualDensity: VisualDensity.compact,
                onPressed: () => setState(() { _showFiles = !_showFiles; _showSlash = false; }),
                icon: Text('@', style: TextStyle(color: p.muted, fontSize: 16, fontWeight: FontWeight.w700)),
              ),
              IconButton(
                tooltip: '/ 슬래시 커맨드',
                visualDensity: VisualDensity.compact,
                onPressed: () => setState(() { _showSlash = !_showSlash; _showFiles = false; }),
                icon: Text('/', style: TextStyle(color: p.muted, fontSize: 16, fontWeight: FontWeight.w700)),
              ),
              Expanded(
                child: Focus(
                  onKeyEvent: (_, event) {
                    if (event is KeyDownEvent &&
                        (event.logicalKey == LogicalKeyboardKey.enter || event.logicalKey == LogicalKeyboardKey.numpadEnter)) {
                      final shift = HardwareKeyboard.instance.isShiftPressed;
                      if (!shift) {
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
                    style: TextStyle(color: p.fg, fontSize: 14),
                    decoration: InputDecoration(
                      hintText: session == null ? '세션을 선택하세요' : '${session.name}에 메시지 입력... (/ 커맨드, @ 파일)',
                      hintStyle: TextStyle(color: p.dim, fontSize: 13),
                      filled: true,
                      fillColor: p.bg,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: p.border)),
                      enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: p.border)),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                key: const Key('chat-send-button'),
                style: FilledButton.styleFrom(
                  backgroundColor: p.accent,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                ),
                onPressed: c.sending ? null : _submit,
                child: c.sending
                    ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Icon(Icons.send_rounded, size: 18),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
