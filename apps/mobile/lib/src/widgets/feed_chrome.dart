import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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
    final threadCount = controller.doriThreads.length;
    final activeThread = controller.doriThreadKey != null
        ? controller.doriThreads.where((t) => t.key == controller.doriThreadKey).firstOrNull
        : null;
    Widget tabPill(String label, bool active, VoidCallback onTap, {Key? key}) => InkWell(
          key: key,
          onTap: onTap,
          borderRadius: BorderRadius.circular(7),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: active ? p.tonalWash : Colors.transparent,
              borderRadius: BorderRadius.circular(7),
              border: active ? Border.all(color: p.accent.withValues(alpha: 0.4)) : null,
            ),
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: active ? p.fg : p.dim,
                fontSize: 11.5,
                fontWeight: active ? FontWeight.w600 : FontWeight.w500,
              ),
            ),
          ),
        );

    return Container(
      key: const Key('dori-thread-filter-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(color: p.bg, border: Border(bottom: BorderSide(color: p.hairline))),
      child: activeThread != null
          ? Row(
              children: [
                tabPill('← 스레드 목록', true, () {
                  controller.doriThreadKey = null;
                  controller.doriSourceFilter = 'threads';
                  controller.channels.onDoriThread();
                }, key: const Key('dori-filter-back-threads')),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    '${activeThread.channelName}${activeThread.topic.isNotEmpty ? ' · ${activeThread.topic}' : ''}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600),
                  ),
                ),
                tabPill('다이렉트', false, () => controller.setDoriThreadIsolation(null)),
              ],
            )
          : Row(
              children: [
                tabPill('다이렉트', controller.doriSourceFilter == 'direct', () => controller.setDoriThreadIsolation(null), key: const Key('dori-filter-direct-tab')),
                const SizedBox(width: 4),
                tabPill('스레드 ($threadCount)', controller.doriSourceFilter == 'threads', () {
                  controller.doriThreadKey = null;
                  controller.doriSourceFilter = 'threads';
                  controller.channels.onDoriThread();
                }, key: const Key('dori-filter-threads-tab')),
                const SizedBox(width: 4),
                tabPill('전체 (${controller.turns.length})', controller.doriSourceFilter == 'all', () {
                  controller.doriThreadKey = null;
                  controller.doriSourceFilter = 'all';
                  controller.channels.onDoriThread();
                }, key: const Key('dori-filter-all-tab')),
                const Spacer(),
                if (hcCount > 0) ...[
                  Container(width: 6, height: 6, decoration: BoxDecoration(color: p.green, shape: BoxShape.circle)),
                  const SizedBox(width: 5),
                  Text('HC $hcCount', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600)),
                ],
              ],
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
        : (s.effectiveName.isNotEmpty ? s.effectiveName : '에이전트');
    final phase = controller.channels.feed.value % 3;
    final todoHint = controller.inspector?.activeTodoPreview.trim() ?? '';
    final subWorkingCount = s.children.where((c) => c.status == 'working').length +
        (controller.inspector?.subagents.where((x) {
              final st = '${x['status'] ?? x['state'] ?? ''}'.toLowerCase();
              return st == 'working' || st == 'running' || st == 'active';
            }).length ?? 0);
    final lastTurn = controller.turns.isNotEmpty ? controller.turns.last : null;
    final toolHint = (lastTurn != null && lastTurn.role == 'agent' && lastTurn.work.isNotEmpty)
        ? '${lastTurn.work.last.name} ${lastTurn.work.last.summary}'.trim()
        : '';
    final activityHint = todoHint.isNotEmpty
        ? todoHint
        : (subWorkingCount > 0 ? '서브에이전트 $subWorkingCount개 작업 중…' : toolHint);
    return Padding(
      key: const Key('live-typing-bubble'),
      padding: const EdgeInsets.only(top: 4, bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: s.isDori
                ? DoriAvatarBadge(controller: controller, size: 28, showStatusDot: true)
                : TeammateAvatarBadge(teammate: tm!, size: 28, status: 'working'),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.only(top: 4),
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
                          width: 5,
                          height: 5,
                          margin: EdgeInsets.only(right: i < 2 ? 4 : 0),
                          decoration: BoxDecoration(
                            color: p.muted.withValues(alpha: i == phase ? 0.92 : (i == (phase + 1) % 3 ? 0.52 : 0.24)),
                            shape: BoxShape.circle,
                          ),
                        ),
                      const SizedBox(width: 8),
                      Flexible(
                        child: Text(
                          '$who 입력 중…',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.muted, fontSize: 12.5, fontWeight: FontWeight.w500),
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
              onTap: () {
                HapticFeedback.mediumImpact();
                controller.sendKeys(const ['esc']);
              },
              borderRadius: BorderRadius.circular(999),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4.5),
                decoration: BoxDecoration(
                  color: p.red.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: p.red.withValues(alpha: 0.35)),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.stop_rounded, size: 12.5, color: p.red),
                    const SizedBox(width: 3),
                    Text('중단', style: TextStyle(color: p.red, fontSize: 11, fontWeight: FontWeight.w700)),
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

/// Returns whether [MobileTodoStrip] should be shown (hidden once all todos finish).
bool hasActiveMobileTodoStrip(HerdrAppController c) {
  final s = c.activeSession;
  final st = c.inspector;
  if (s == null || s.isDori || st == null) return false;
  final total = st.todoTotal > 0 ? st.todoTotal : st.todos.length;
  if (total <= 0) return false;
  final done = st.todoDone.clamp(0, total);
  final hasInProgress = st.todos.any((x) => '${x['status'] ?? ''}'.toLowerCase() == 'in_progress');
  return done < total || hasInProgress;
}

/// Compact docked Todo progress hairline matching Desktop's plan-strip above the composer.
/// Automatically hides when all todos are completed so it never blocks the chat feed.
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
    if (!hasActiveMobileTodoStrip(c)) return const SizedBox.shrink();
    final st = c.inspector!;
    final todos = st.todos;
    final total = st.todoTotal > 0 ? st.todoTotal : todos.length;
    final done = st.todoDone.clamp(0, total);
    final p = HerdrPalette.of(context);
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
      width: double.infinity,
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(top: BorderSide(color: p.hairline)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_open && todos.isNotEmpty)
            Container(
              constraints: const BoxConstraints(maxHeight: 168),
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
              decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.hairline))),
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
                        size: 13.5,
                        color: isDone ? p.green : (isRun ? p.fg : p.dim),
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
            onTap: () => setState(() => _open = !_open),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              child: Row(
                children: [
                  Icon(Icons.checklist_rounded, size: 13, color: p.dim),
                  const SizedBox(width: 6),
                  Text(
                    'Todo $done/$total',
                    style: TextStyle(
                      color: p.fg,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                  const SizedBox(width: 7),
                  SizedBox(
                    width: 36,
                    height: 3,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: LinearProgressIndicator(
                        value: pct,
                        backgroundColor: p.hairline,
                        valueColor: AlwaysStoppedAnimation<Color>(p.muted),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      activeTitle.isNotEmpty ? activeTitle : '진행 중인 작업',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 11),
                    ),
                  ),
                  Icon(_open ? Icons.expand_more_rounded : Icons.expand_less_rounded, size: 15, color: p.dim),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
