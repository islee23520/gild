import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../main_agent_icon.dart';
import '../theme.dart';
import 'dori_avatar_badge.dart';
import 'main_agent_icon_badge.dart';

export 'main_agent_icon_badge.dart';

class MainAgentIconPickerSection extends StatelessWidget {
  const MainAgentIconPickerSection({super.key, required this.controller, this.compact = false});
  final HerdrAppController controller;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final activeId = controller.mainAgentIcon;
    final sync = controller.lastAppIconSync;
    return Container(
      key: const Key('main-agent-icon-picker-section'),
      width: double.infinity,
      padding: EdgeInsets.all(compact ? 10 : 12),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              MainAgentIconBadge(presetId: activeId, size: 18),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  '메인 에이전트 · 앱 아이콘',
                  style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                ),
              ),
              Text(
                mainAgentIconPresetOf(activeId).label,
                style: TextStyle(color: mainAgentIconPresetOf(activeId).accentColor, fontSize: 11.5, fontWeight: FontWeight.w700),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final preset in kMainAgentIconPresets)
                _PresetPill(
                  preset: preset,
                  selected: preset.id == activeId,
                  palette: p,
                  onTap: () => controller.setMainAgentIcon(preset.id),
                ),
            ],
          ),
          if (sync != null) ...[
            const SizedBox(height: 7),
            Text(
              sync.message,
              key: const Key('app-icon-sync-message'),
              style: TextStyle(color: sync.ok ? p.muted : p.red, fontSize: 11),
            ),
          ],
        ],
      ),
    );
  }
}

class _PresetPill extends StatelessWidget {
  const _PresetPill({required this.preset, required this.selected, required this.palette, required this.onTap});
  final MainAgentIconPresetInfo preset;
  final bool selected;
  final HerdrPalette palette;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      key: ValueKey('main-agent-icon-chip-${preset.id}'),
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? preset.accentColor.withValues(alpha: 0.18) : palette.chrome,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: selected ? preset.accentColor : palette.border),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            MainAgentIconBadge(presetId: preset.id, size: 18),
            const SizedBox(width: 6),
            Text(
              preset.label,
              style: TextStyle(color: selected ? palette.fg : palette.muted, fontSize: 11.5, fontWeight: FontWeight.w700),
            ),
          ],
        ),
      ),
    );
  }
}

Future<void> showMainAgentIconSheet(BuildContext context, HerdrAppController controller) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(22))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 10, 18, 20),
          child: AnimatedBuilder(
            animation: controller,
            builder: (_, _) {
              final activeId = controller.mainAgentIcon;
              final sync = controller.lastAppIconSync;
              return SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Center(
                      child: Container(
                        width: 38,
                        height: 4,
                        margin: const EdgeInsets.only(bottom: 14),
                        decoration: BoxDecoration(color: p.border, borderRadius: BorderRadius.circular(99)),
                      ),
                    ),
                    Row(
                      children: [
                        DoriAvatarBadge(controller: controller, size: 36),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('다이렉트 봇 아바타 · 앱 아이콘', style: TextStyle(color: p.fg, fontSize: 15.5, fontWeight: FontWeight.w800)),
                              Text('커스텀 사진 업로드 시 모든 머신·모바일에 자동 동기화됩니다.', style: TextStyle(color: p.muted, fontSize: 11.5)),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Container(
                      key: const Key('custom-dori-avatar-card'),
                      width: double.infinity,
                      padding: const EdgeInsets.all(12),
                      margin: const EdgeInsets.only(bottom: 12),
                      decoration: BoxDecoration(
                        color: p.raised,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: p.border),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              DoriAvatarBadge(controller: controller, size: 42),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text('커스텀 다이렉트 봇 사진', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
                                    Text(
                                      controller.customDoriAvatarVersion > 0
                                          ? '사용자 업로드 사진 적용 중 · 전 머신 동기화'
                                          : '${mainAgentIconPresetOf(activeId).label} 프리셋 적용 중 · 앱 아이콘 + 얼굴 동기화',
                                      style: TextStyle(color: p.muted, fontSize: 11),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 10),
                          Row(
                            children: [
                              Expanded(
                                child: FilledButton.tonalIcon(
                                  key: const Key('custom-dori-avatar-upload-btn'),
                                  onPressed: controller.uploadingCustomAvatar ? null : () => controller.pickAndUploadCustomDoriAvatar(),
                                  icon: const Icon(Icons.photo_library_outlined, size: 16),
                                  label: Text(controller.uploadingCustomAvatar ? '업로드 중…' : '사진 / 아이콘 업로드', style: const TextStyle(fontSize: 12)),
                                ),
                              ),
                              if (controller.customDoriAvatarVersion > 0) ...[
                                const SizedBox(width: 8),
                                OutlinedButton(
                                  key: const Key('custom-dori-avatar-reset-btn'),
                                  onPressed: controller.uploadingCustomAvatar ? null : () => controller.resetCustomDoriAvatar(),
                                  child: const Text('Gild 기본', style: TextStyle(fontSize: 12)),
                                ),
                              ],
                            ],
                          ),
                          if (controller.customAvatarMessage != null) ...[
                            const SizedBox(height: 6),
                            Text(controller.customAvatarMessage!, style: TextStyle(color: p.accent, fontSize: 11)),
                          ],
                        ],
                      ),
                    ),
                    Text('홈 화면 앱 아이콘 프리셋', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 8),
                    for (final preset in kMainAgentIconPresets) ...[
                      InkWell(
                        key: ValueKey('main-agent-icon-option-${preset.id}'),
                        borderRadius: BorderRadius.circular(12),
                        onTap: () => controller.setMainAgentIcon(preset.id),
                        child: Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                          decoration: BoxDecoration(
                            color: preset.id == activeId ? preset.accentColor.withValues(alpha: 0.14) : p.raised,
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: preset.id == activeId ? preset.accentColor : p.border),
                          ),
                          child: Row(
                            children: [
                              MainAgentIconBadge(presetId: preset.id, size: 34),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(preset.label, style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700)),
                                    Text(preset.description, style: TextStyle(color: p.muted, fontSize: 11.5)),
                                  ],
                                ),
                              ),
                              if (preset.id == activeId)
                                Icon(Icons.check_circle_rounded, color: preset.accentColor, size: 20)
                              else
                                Text(preset.id, style: TextStyle(color: p.dim, fontSize: 11, fontFamily: 'monospace')),
                            ],
                          ),
                        ),
                      ),
                    ],
                    if (sync != null)
                      Container(
                        key: const Key('app-icon-sheet-feedback'),
                        width: double.infinity,
                        margin: const EdgeInsets.only(top: 4),
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: (sync.ok ? p.accent : p.red).withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: (sync.ok ? p.accent : p.red).withValues(alpha: 0.35)),
                        ),
                        child: Text(sync.message, style: TextStyle(color: sync.ok ? p.fg : p.red, fontSize: 12)),
                      ),
                  ],
                ),
              );
            },
          ),
        ),
      );
    },
  );
}
