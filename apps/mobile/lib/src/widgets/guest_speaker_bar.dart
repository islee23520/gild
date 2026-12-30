import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';
import '../workspace_guests.dart';
import 'dori_avatar_badge.dart';

Future<void> showGuestInviteSheet(BuildContext context, HerdrAppController controller) async {
  final session = controller.activeSession;
  if (session == null || session.isDori) return;
  final addr = session.address;
  final p = HerdrPalette.of(context);
  await showModalBottomSheet<void>(
    context: context,
    backgroundColor: p.chrome,
    isScrollControlled: true,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) => SafeArea(
      top: false,
      child: ListenableBuilder(
        listenable: controller.channels.feed,
        builder: (context, _) {
          final guests = controller.guestsFor(addr);
          final candidates = buildMobileGuestCandidates(
            doriInfo: controller.doriInfo,
            terminals: controller.terminals,
            currentAddress: addr,
            existingGuests: guests,
          );
          return Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 18),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.group_add_outlined, size: 18, color: p.accent),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        '이 대화에 화자 초대 (${guests.length}명 참여 중)',
                        style: TextStyle(color: p.fg, fontSize: 14.5, fontWeight: FontWeight.w800),
                      ),
                    ),
                    IconButton(
                      visualDensity: VisualDensity.compact,
                      icon: Icon(Icons.close_rounded, size: 18, color: p.dim),
                      onPressed: () => Navigator.of(ctx).pop(),
                    ),
                  ],
                ),
                Text(
                  '초대한 화자는 방의 새 대화 맥락(델타)을 이어받으며 언제든 내보낼 수 있습니다.',
                  style: TextStyle(color: p.muted, fontSize: 11.5),
                ),
                const SizedBox(height: 12),
                if (candidates.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    child: Text('초대 가능한 다른 활성 에이전트가 없습니다.', style: TextStyle(color: p.dim, fontSize: 12.5)),
                  )
                else
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxHeight: 340),
                    child: ListView.separated(
                      shrinkWrap: true,
                      itemCount: candidates.length,
                      separatorBuilder: (_, _) => Divider(height: 1, color: p.hairline),
                      itemBuilder: (_, i) {
                        final cand = candidates[i];
                        final g = cand.guest;
                        final busy = cand.status == 'working';
                        return ListTile(
                          key: Key('guest-invite-cand-$i'),
                          contentPadding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                          leading: g.isDori
                              ? DoriAvatarBadge(controller: controller, size: 28)
                              : CircleAvatar(
                                  radius: 14,
                                  backgroundColor: (busy ? p.yellow : p.accent).withValues(alpha: 0.16),
                                  child: Icon(Icons.smart_toy_outlined, size: 15, color: busy ? p.yellow : p.accent),
                                ),
                          title: Text(g.label, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
                          subtitle: Text(
                            [if (g.machine.isNotEmpty) g.machine, busy ? '작업 중 · 턴 완료 시 응답' : g.role].join(' · '),
                            style: TextStyle(color: busy ? p.yellow : p.muted, fontSize: 11),
                          ),
                          trailing: TextButton(
                            key: Key('guest-invite-action-$i'),
                            onPressed: () async {
                              HapticFeedback.selectionClick();
                              if (cand.joined) {
                                await controller.kickWorkspaceGuest(addr, g.id);
                              } else {
                                await controller.inviteWorkspaceGuest(addr, g, selectAsSpeaker: false);
                              }
                            },
                            style: TextButton.styleFrom(
                              backgroundColor: (cand.joined ? p.red : p.accent).withValues(alpha: 0.14),
                              foregroundColor: cand.joined ? p.red : p.accent,
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                              minimumSize: const Size(0, 30),
                            ),
                            child: Text(cand.joined ? '내보내기' : '초대', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700)),
                          ),
                        );
                      },
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    ),
  );
}

class WorkspaceGuestBar extends StatelessWidget {
  const WorkspaceGuestBar({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final session = controller.activeSession;
    if (session == null || session.isDori) return const SizedBox.shrink();
    final addr = session.address;
    final guests = controller.guestsFor(addr);
    if (guests.isEmpty) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);
    final activeId = controller.activeGuestSpeakerFor(addr);

    Widget pill({
      required Key key,
      required String label,
      required bool active,
      required Color color,
      required VoidCallback onTap,
      Widget? trailing,
    }) =>
        InkWell(
          key: key,
          borderRadius: BorderRadius.circular(7),
          onTap: () {
            HapticFeedback.selectionClick();
            onTap();
          },
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: active ? color.withValues(alpha: 0.2) : p.surface,
              borderRadius: BorderRadius.circular(7),
              border: Border.all(color: active ? color : p.hairline),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  label,
                  style: TextStyle(
                    color: active ? color : p.fg,
                    fontSize: 11,
                    fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                  ),
                ),
                if (trailing != null) ...[const SizedBox(width: 5), trailing],
              ],
            ),
          ),
        );

    return Container(
      key: const Key('workspace-guest-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: p.chrome.withValues(alpha: 0.7),
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            Text('화자', style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w700)),
            const SizedBox(width: 6),
            pill(
              key: const Key('guest-bar-host'),
              label: '메인',
              active: activeId.isEmpty,
              color: p.fg,
              onTap: () => controller.setActiveGuestSpeaker(addr, ''),
            ),
            const SizedBox(width: 6),
            for (var i = 0; i < guests.length; i++) ...[
              pill(
                key: Key('guest-bar-chip-$i'),
                label: guests[i].label,
                active: activeId == guests[i].id,
                color: guests[i].isDori ? p.green : p.accent,
                onTap: () => controller.setActiveGuestSpeaker(addr, activeId == guests[i].id ? '' : guests[i].id),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    GestureDetector(
                      key: Key('guest-bar-auto-$i'),
                      onTap: () => controller.toggleWorkspaceGuestAutoAssist(addr, guests[i].id),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                        decoration: BoxDecoration(
                          color: (guests[i].autoAssist ? p.yellow : p.dim).withValues(alpha: 0.18),
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Text(
                          guests[i].autoAssist ? '듣기ON' : '듣기',
                          style: TextStyle(color: guests[i].autoAssist ? p.yellow : p.dim, fontSize: 9, fontWeight: FontWeight.w700),
                        ),
                      ),
                    ),
                    const SizedBox(width: 4),
                    GestureDetector(
                      key: Key('guest-bar-kick-$i'),
                      onTap: () => controller.kickWorkspaceGuest(addr, guests[i].id),
                      child: Icon(Icons.close_rounded, size: 13, color: p.dim),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
            ],
            pill(
              key: const Key('guest-bar-all'),
              label: '전체 (${guests.length + 1})',
              active: activeId == '__all__',
              color: p.yellow,
              onTap: () => controller.setActiveGuestSpeaker(addr, activeId == '__all__' ? '' : '__all__'),
            ),
            const SizedBox(width: 6),
            pill(
              key: const Key('guest-bar-add'),
              label: '+ 초대',
              active: false,
              color: p.accent,
              onTap: () => showGuestInviteSheet(context, controller),
            ),
          ],
        ),
      ),
    );
  }
}
