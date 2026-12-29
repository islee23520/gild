import 'dart:async';
import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../sidebar_state.dart';
import '../theme.dart';
import 'connection_sheet.dart';
import 'launch_sheet.dart';
import 'main_agent_icon_picker.dart';

/// Desktop-identical two-step confirm close button (`×` -> `닫기?` for 4s -> close).
class ConfirmCloseButton extends StatefulWidget {
  const ConfirmCloseButton({
    super.key,
    required this.onConfirm,
    this.tooltip = '탭 닫기',
    this.confirmLabel = '닫기?',
  });

  final VoidCallback onConfirm;
  final String tooltip;
  final String confirmLabel;

  @override
  State<ConfirmCloseButton> createState() => _ConfirmCloseButtonState();
}

class _ConfirmCloseButtonState extends State<ConfirmCloseButton> {
  bool _confirming = false;
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _tap() {
    if (_confirming) {
      _timer?.cancel();
      setState(() => _confirming = false);
      widget.onConfirm();
      return;
    }
    setState(() => _confirming = true);
    _timer?.cancel();
    _timer = Timer(const Duration(seconds: 4), () {
      if (mounted) setState(() => _confirming = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    if (_confirming) {
      return InkWell(
        onTap: _tap,
        borderRadius: BorderRadius.circular(5),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
          decoration: BoxDecoration(
            color: p.red.withValues(alpha: 0.18),
            borderRadius: BorderRadius.circular(5),
            border: Border.all(color: p.red.withValues(alpha: 0.7)),
          ),
          child: Text(widget.confirmLabel, style: TextStyle(color: p.red, fontSize: 10, fontWeight: FontWeight.w700)),
        ),
      );
    }
    return IconButton(
      padding: EdgeInsets.zero,
      constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
      tooltip: widget.tooltip,
      onPressed: _tap,
      icon: Icon(Icons.close_rounded, size: 14, color: p.dim),
    );
  }
}

void showSessionActionsSheet(BuildContext context, HerdrAppController c, TerminalSession s) {
  final p = HerdrPalette.of(context);
  final archived = !s.isDori && c.sidebarState.archivedKeys.contains(archiveKeyForSession(s));
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: p.chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
    builder: (ctx) => SafeArea(
      child: SingleChildScrollView(
        child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 12, 6),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    s.isDori ? s.name : '${s.isAgent ? '' : '터미널 · '}${s.effectiveName} · ${s.address}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700),
                  ),
                ),
                IconButton(onPressed: () => Navigator.of(ctx).pop(), icon: Icon(Icons.close_rounded, size: 18, color: p.muted)),
              ],
            ),
          ),
          Divider(height: 1, color: p.border),
          if (!s.isDori) ...[
            ListTile(
              key: const Key('session-action-pin-btn'),
              leading: Icon(s.isPinned ? Icons.push_pin_rounded : Icons.push_pin_outlined, size: 20, color: s.isPinned ? p.yellow : p.accent),
              title: Text(s.isPinned ? '고정 해제 (Unpin)' : '상단에 고정 (Pin)', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
              subtitle: Text('데스크톱과 모바일 세션 목록 상단에 함께 동기화', style: TextStyle(color: p.dim, fontSize: 11.5)),
              onTap: () { Navigator.of(ctx).pop(); c.togglePinSession(s); },
            ),
            if (s.isAgent)
              ListTile(
                leading: Icon(Icons.history_rounded, size: 20, color: p.accent),
                title: Text('이전 세션 이어가기 (Resume)', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
                subtitle: Text('AGY · Codex · Claude 이전 대화 바로 이어가기', style: TextStyle(color: p.dim, fontSize: 11.5)),
                onTap: () { Navigator.of(ctx).pop(); showLaunchSessionSheet(context, c, initialTab: 'resume'); },
              ),
            ListTile(
              leading: Icon(archived ? Icons.visibility_outlined : Icons.visibility_off_outlined, size: 20, color: p.muted),
              title: Text(archived ? '아카이브에서 복원' : '목록에서 아카이브 (세션 유지)', style: TextStyle(color: p.fg, fontSize: 13.5)),
              onTap: () { Navigator.of(ctx).pop(); c.toggleArchiveSession(s); },
            ),
            ListTile(
              leading: Icon(Icons.stop_circle_outlined, size: 20, color: p.yellow),
              title: Text('프로세스 종료 (End)', style: TextStyle(color: p.fg, fontSize: 13.5)),
              subtitle: Text('실행 중인 에이전트/터미널 프로세스만 종료', style: TextStyle(color: p.dim, fontSize: 11.5)),
              onTap: () => _confirmAndClose(context, ctx, c, s, mode: 'kill', label: '프로세스 종료'),
            ),
            ListTile(
              leading: Icon(Icons.tab_unselected_rounded, size: 20, color: p.red),
              title: Text('탭 닫기 (Close tab)', style: TextStyle(color: p.red, fontSize: 13.5, fontWeight: FontWeight.w600)),
              subtitle: Text('데스크톱 탭과 터미널을 함께 닫기', style: TextStyle(color: p.dim, fontSize: 11.5)),
              onTap: () => _confirmAndClose(context, ctx, c, s, mode: 'tab', label: '탭 닫기'),
            ),
            Divider(height: 1, color: p.border),
          ],
          ListTile(
            leading: Icon(Icons.hub_outlined, size: 20, color: p.muted),
            title: Text('연결 · 게이트웨이 설정', style: TextStyle(color: p.fg, fontSize: 13.5)),
            onTap: () { Navigator.of(ctx).pop(); showConnectionSheet(context, c); },
          ),
          ListTile(
            leading: Icon(Icons.apps_rounded, size: 20, color: p.muted),
            title: Text('앱 아이콘 프리셋', style: TextStyle(color: p.fg, fontSize: 13.5)),
            onTap: () { Navigator.of(ctx).pop(); showMainAgentIconSheet(context, c); },
          ),
          const SizedBox(height: 6),
        ],
      ),
      ),
    ),
  );
}

Future<void> _confirmAndClose(
  BuildContext rootCtx,
  BuildContext sheetCtx,
  HerdrAppController c,
  TerminalSession s, {
  required String mode,
  required String label,
}) async {
  Navigator.of(sheetCtx).pop();
  final p = HerdrPalette.of(rootCtx);
  final ok = await showDialog<bool>(
    context: rootCtx,
    builder: (dCtx) => AlertDialog(
      backgroundColor: p.chrome,
      title: Text(label, style: TextStyle(color: p.fg, fontSize: 15, fontWeight: FontWeight.w700)),
      content: Text('${s.effectiveName} (${s.address}) 세션을 닫을까요?', style: TextStyle(color: p.muted, fontSize: 13)),
      actions: [
        TextButton(onPressed: () => Navigator.of(dCtx).pop(false), child: Text('취소', style: TextStyle(color: p.muted))),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: p.red, foregroundColor: Colors.white),
          onPressed: () => Navigator.of(dCtx).pop(true),
          child: Text(label),
        ),
      ],
    ),
  );
  if (ok != true) return;
  final done = await c.closeSession(s.address, mode: mode);
  if (!rootCtx.mounted) return;
  ScaffoldMessenger.of(rootCtx).showSnackBar(SnackBar(content: Text(done ? '$label 완료: ${s.address}' : '$label 실패')));
}
