import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import 'remote_view_page.dart';

Future<void> showRemoteViewQuickSheet(
  BuildContext context,
  HerdrAppController controller, {
  void Function(String? machine, String label)? onOpenInMain,
}) {
  final activeMach = controller.activeSession?.machine?.trim() ?? '';
  final rows = <({String? machine, String label, bool online, bool active})>[];
  final seen = <String>{};

  for (final MachineInfo m in controller.machines) {
    final name = (m.name ?? '').trim();
    if (name.isEmpty || !seen.add(name)) continue;
    final st = m.status.toLowerCase();
    final isOnline = st == 'ready' || st == 'connected' || st == 'loading' || st == 'online';
    rows.add((
      machine: name,
      label: m.label.trim().isNotEmpty ? m.label.trim() : name,
      online: isOnline,
      active: activeMach.isNotEmpty && name == activeMach,
    ));
  }
  rows.sort((a, b) {
    int rank(({String? machine, String label, bool online, bool active}) r) =>
        r.active ? 0 : (r.online ? 1 : 2);
    final c = rank(a).compareTo(rank(b));
    return c != 0 ? c : a.label.compareTo(b.label);
  });
  rows.add((machine: null, label: '로컬 호스트 (기본)', online: true, active: activeMach.isEmpty));

  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetCtx) {
      final p = HerdrPalette.of(sheetCtx);
      return SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 14),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(Icons.desktop_windows_rounded, size: 18, color: p.accent),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '원격 화면 빠른 연결 (60fps)',
                      style: TextStyle(color: p.fg, fontSize: 15, fontWeight: FontWeight.w700),
                    ),
                  ),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    onPressed: () => Navigator.of(sheetCtx).pop(),
                    icon: Icon(Icons.close_rounded, size: 18, color: p.muted),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Flexible(
                child: ListView.separated(
                  shrinkWrap: true,
                  itemCount: rows.length,
                  separatorBuilder: (_, _) => const SizedBox(height: 6),
                  itemBuilder: (_, idx) {
                    final r = rows[idx];
                    return InkWell(
                      key: Key('quick-rv-row-${r.machine ?? 'local'}'),
                      borderRadius: BorderRadius.circular(10),
                      onTap: () {
                        Navigator.of(sheetCtx).pop();
                        if (onOpenInMain != null) {
                          onOpenInMain(r.machine, r.label);
                        } else {
                          openRemoteViewPage(context, controller, machine: r.machine, label: r.label);
                        }
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        decoration: BoxDecoration(
                          color: r.active ? p.accent.withValues(alpha: 0.14) : p.raised,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: r.active ? p.accent : p.hairline),
                        ),
                        child: Row(
                          children: [
                            Container(
                              width: 8,
                              height: 8,
                              decoration: BoxDecoration(
                                color: r.online ? p.green : p.dim,
                                shape: BoxShape.circle,
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    r.label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600),
                                  ),
                                  Text(
                                    r.active
                                        ? '현재 세션 머신 · 60fps H.264 직결'
                                        : (r.online ? '온라인 · 탭하여 원격 화면 열기' : '오프라인'),
                                    style: TextStyle(color: p.dim, fontSize: 11),
                                  ),
                                ],
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(
                                color: p.accent.withValues(alpha: 0.16),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text('60fps', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ),
              ),
            ],
          ),
        ),
      );
    },
  );
}
