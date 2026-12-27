import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import 'dori_avatar_badge.dart';

class DoriThreadFilterBar extends StatelessWidget {
  const DoriThreadFilterBar({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final hcCount = controller.doriInfo?.hcCount ?? controller.doriHcSessions.length;
    return Container(
      key: const Key('dori-thread-filter-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.border))),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            ChoiceChip(
              label: const Text('다이렉트', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
              selected: controller.doriSourceFilter == 'direct',
              onSelected: (_) => controller.setDoriThreadIsolation(null),
            ),
            const SizedBox(width: 6),
            ChoiceChip(
              label: Text('전체 (${controller.turns.length})', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
              selected: controller.doriSourceFilter == 'all',
              onSelected: (_) {
                controller.doriThreadKey = null;
                controller.doriSourceFilter = 'all';
                controller.refreshActiveChat();
              },
            ),
            if (hcCount > 0) ...[
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
                decoration: BoxDecoration(
                  color: p.green.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: p.green.withValues(alpha: 0.45)),
                ),
                child: Text('HC $hcCount', style: TextStyle(color: p.green, fontSize: 11, fontWeight: FontWeight.w700)),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Messenger-style animated 3-dot typing bubble using real GoNow avatar for Direct Bot
/// and the assigned Julian Opie teammate portrait for all other agent sessions.
class LiveWorkingActivityBox extends StatelessWidget {
  const LiveWorkingActivityBox({super.key, required this.controller, required this.session});
  final HerdrAppController controller;
  final TerminalSession session;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final s = session;
    final tm = s.isDori ? null : teammateForSession(s);
    final who = s.isDori
        ? (s.effectiveName.isNotEmpty ? s.effectiveName : 'Direct Bot')
        : (tm != null ? tm.name : (s.effectiveName.isNotEmpty ? s.effectiveName : '에이전트'));
    final phase = controller.channels.feed.value % 3;
    final accent = s.isDori ? p.green : (tm?.accentColor ?? p.accent);
    final todoHint = controller.inspector?.activeTodoPreview.trim() ?? '';
    final lastTurn = controller.turns.isNotEmpty ? controller.turns.last : null;
    final toolHint = (lastTurn != null && lastTurn.role == 'agent' && lastTurn.work.isNotEmpty)
        ? '${lastTurn.work.last.name} ${lastTurn.work.last.summary}'.trim()
        : '';
    final activityHint = todoHint.isNotEmpty ? todoHint : toolHint;
    return Padding(
      key: const Key('live-typing-bubble'),
      padding: const EdgeInsets.only(top: 4, bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          if (s.isDori)
            DoriAvatarBadge(controller: controller, size: 28, showStatusDot: true)
          else
            TeammateAvatarBadge(teammate: tm!, size: 28, status: 'working'),
          const SizedBox(width: 8),
          Flexible(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: p.raised,
                borderRadius: const BorderRadius.only(
                  topLeft: Radius.circular(6),
                  topRight: Radius.circular(16),
                  bottomLeft: Radius.circular(16),
                  bottomRight: Radius.circular(16),
                ),
                border: Border.all(color: accent.withValues(alpha: 0.42)),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (var i = 0; i < 3; i++)
                        AnimatedContainer(
                          duration: const Duration(milliseconds: 240),
                          width: 6,
                          height: 6,
                          margin: EdgeInsets.only(right: i < 2 ? 4 : 0),
                          decoration: BoxDecoration(
                            color: accent.withValues(alpha: i == phase ? 0.96 : (i == (phase + 1) % 3 ? 0.58 : 0.28)),
                            shape: BoxShape.circle,
                          ),
                        ),
                      const SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          '$who 입력 중…',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w600),
                        ),
                      ),
                    ],
                  ),
                  if (activityHint.isNotEmpty) ...[
                    const SizedBox(height: 3),
                    Text(
                      activityHint,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 11),
                    ),
                  ],
                ],
              ),
            ),
          ),
          if (!s.isDori && s.address.isNotEmpty) ...[
            const SizedBox(width: 6),
            InkWell(
              key: const Key('live-typing-stop-btn'),
              onTap: () => controller.sendKeys(const ['esc']),
              borderRadius: BorderRadius.circular(8),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 5),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.stop_rounded, size: 12, color: p.dim),
                    const SizedBox(width: 2),
                    Text('중단', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600)),
                  ],
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Compact docked Todo progress strip matching Desktop's plan-strip above the composer.
class MobileTodoStrip extends StatefulWidget {
  const MobileTodoStrip({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<MobileTodoStrip> createState() => _MobileTodoStripState();
}

class _MobileTodoStripState extends State<MobileTodoStrip> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final s = c.activeSession;
    final st = c.inspector;
    if (s == null || s.isDori || st == null) return const SizedBox.shrink();
    final todos = st.todos;
    final total = st.todoTotal > 0 ? st.todoTotal : todos.length;
    if (total <= 0) return const SizedBox.shrink();
    final done = st.todoDone.clamp(0, total);
    final finished = done >= total;
    final p = HerdrPalette.of(context);
    final accent = finished ? p.green : p.accent;
    String activeTitle = st.activeTodoPreview.trim();
    if (activeTitle.isEmpty && todos.isNotEmpty) {
      final cur = todos.firstWhere(
        (x) => '${x['status'] ?? ''}' == 'in_progress',
        orElse: () => todos.firstWhere(
          (x) => '${x['status'] ?? ''}' != 'done' && '${x['status'] ?? ''}' != 'completed',
          orElse: () => todos.last,
        ),
      );
      activeTitle = '${cur['title'] ?? cur['text'] ?? ''}'.trim();
    }
    final pct = total > 0 ? (done / total).clamp(0.0, 1.0) : 0.0;

    return Container(
      key: const Key('mobile-todo-strip'),
      margin: const EdgeInsets.fromLTRB(10, 4, 10, 4),
      decoration: BoxDecoration(
        color: p.chrome.withValues(alpha: 0.92),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: p.border.withValues(alpha: 0.85)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_open && todos.isNotEmpty)
            Container(
              constraints: const BoxConstraints(maxHeight: 168),
              padding: const EdgeInsets.fromLTRB(10, 8, 10, 6),
              decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.border.withValues(alpha: 0.6)))),
              child: ListView.separated(
                shrinkWrap: true,
                itemCount: todos.length.clamp(0, 12),
                separatorBuilder: (_, _) => const SizedBox(height: 5),
                itemBuilder: (_, idx) {
                  final item = todos[idx];
                  final status = '${item['status'] ?? 'pending'}'.toLowerCase();
                  final isDone = status == 'done' || status == 'completed';
                  final isRun = status == 'in_progress';
                  return Row(
                    children: [
                      Icon(
                        isDone
                            ? Icons.check_circle_rounded
                            : (isRun ? Icons.timelapse_rounded : Icons.radio_button_unchecked_rounded),
                        size: 14,
                        color: isDone ? p.green : (isRun ? p.accent : p.dim),
                      ),
                      const SizedBox(width: 7),
                      Expanded(
                        child: Text(
                          '${item['title'] ?? item['text'] ?? ''}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: isDone ? p.dim : (isRun ? p.fg : p.muted),
                            fontSize: 11.5,
                            fontWeight: isRun ? FontWeight.w600 : FontWeight.w400,
                            decoration: isDone ? TextDecoration.lineThrough : null,
                          ),
                        ),
                      ),
                    ],
                  );
                },
              ),
            ),
          InkWell(
            key: const Key('mobile-todo-strip-toggle'),
            borderRadius: BorderRadius.circular(10),
            onTap: () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
              child: Row(
                children: [
                  Icon(finished ? Icons.check_circle_rounded : Icons.checklist_rounded, size: 14, color: accent),
                  const SizedBox(width: 6),
                  Text(
                    finished ? '$total/$total 완료' : 'Todo $done/$total',
                    style: TextStyle(color: finished ? p.green : p.fg, fontSize: 11, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(width: 7),
                  SizedBox(
                    width: 42,
                    height: 4,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: LinearProgressIndicator(
                        value: pct,
                        backgroundColor: p.border,
                        valueColor: AlwaysStoppedAnimation<Color>(accent),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      finished ? '모든 작업 완료' : (activeTitle.isNotEmpty ? activeTitle : '진행 중인 작업'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.muted, fontSize: 11.5),
                    ),
                  ),
                  Icon(_open ? Icons.expand_more_rounded : Icons.expand_less_rounded, size: 16, color: p.dim),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
