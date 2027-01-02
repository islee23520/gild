import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import 'github_auth_sheet.dart';
import 'main_agent_icon_picker.dart';
import 'setup_onboarding_screen.dart';

/// Agent-native Connection Hub sheet: prioritizes 1-tap GitHub Device Flow and
/// connected mesh overview while tucking manual URL/token inputs under an
/// expandable advanced section.
Future<void> showConnectionSheet(BuildContext context, HerdrAppController controller) async {
  final nameCtrl = TextEditingController(text: controller.activeProfile.name);
  final urlCtrl = TextEditingController(text: controller.activeProfile.baseUrl);
  final tokCtrl = TextEditingController(text: controller.activeProfile.token);
  var showManual = controller.activeProfile.cleanBaseUrl.contains('127.0.0.1');

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return StatefulBuilder(
        builder: (ctx, setSheetState) => SafeArea(
          top: false,
          child: Padding(
            padding: EdgeInsets.fromLTRB(18, 10, 18, MediaQuery.of(ctx).viewInsets.bottom + 20),
            child: AnimatedBuilder(
              animation: controller,
              builder: (_, _) => SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Center(
                      child: Container(width: 38, height: 4, margin: const EdgeInsets.only(bottom: 14), decoration: BoxDecoration(color: p.border, borderRadius: BorderRadius.circular(99))),
                    ),
                    Row(
                      children: [
                        MainAgentIconBadge(presetId: controller.mainAgentIcon, size: 30),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('Gild 메시 연결', style: TextStyle(color: p.fg, fontSize: 16.5, fontWeight: FontWeight.w800)),
                              Text(urlCtrl.text.trim(), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5, fontFamily: 'monospace')),
                            ],
                          ),
                        ),
                        Builder(builder: (_) {
                          final isLocalDirect = !controller.demoMode &&
                              controller.activeProfile.isLoopback &&
                              controller.connectionError == null &&
                              !controller.hasAuthError;
                          final needsAuth = !controller.demoMode &&
                              !isLocalDirect &&
                              (controller.connectionError != null || controller.activeProfile.token.isEmpty);
                          final badgeColor = controller.demoMode ? p.muted : (needsAuth ? p.yellow : p.green);
                          final badgeText = controller.demoMode
                              ? 'DEMO'
                              : (isLocalDirect ? '로컬 연결됨' : (needsAuth ? '인증 필요' : '연결됨'));
                          return Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            decoration: BoxDecoration(
                              color: badgeColor.withValues(alpha: 0.16),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(badgeText, style: TextStyle(color: badgeColor, fontSize: 11, fontWeight: FontWeight.w700)),
                          );
                        }),
                      ],
                    ),
                    if (controller.machines.isNotEmpty) ...[
                      const SizedBox(height: 12),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: controller.machines.map((m) => Container(
                          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                          decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Container(width: 7, height: 7, decoration: BoxDecoration(color: m.status == 'ready' ? p.green : p.dim, shape: BoxShape.circle)),
                              const SizedBox(width: 6),
                              Text(m.name ?? m.hostName ?? m.label, style: TextStyle(color: p.fg, fontSize: 12, fontFamily: 'monospace')),
                            ],
                          ),
                        )).toList(),
                      ),
                    ],
                    if (controller.connectionError != null) ...[
                      const SizedBox(height: 10),
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(color: p.red.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
                        child: Text(
                          controller.connectionError!.contains('401') || controller.connectionError!.contains('Unauthorized')
                              ? 'GitHub 계정 인증이 필요합니다. 아래 버튼으로 바로 연결하세요.'
                              : controller.connectionError!,
                          style: TextStyle(color: p.red, fontSize: 12),
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    MainAgentIconPickerSection(controller: controller, compact: true),
                    const SizedBox(height: 14),
                    SizedBox(
                      width: double.infinity,
                      height: 50,
                      child: FilledButton.icon(
                        key: const Key('gateway-github-login-btn'),
                        style: FilledButton.styleFrom(
                          backgroundColor: p.fg,
                          foregroundColor: p.bg,
                          elevation: 0,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
                        ),
                        onPressed: controller.connecting
                            ? null
                            : () async {
                                final prof = GatewayProfile(
                                  name: nameCtrl.text.trim().isEmpty ? 'GitHub Relay' : nameCtrl.text.trim(),
                                  baseUrl: urlCtrl.text.trim(),
                                );
                                final ok = await showGithubAuthSheet(ctx, controller, profile: prof);
                                if (ok && ctx.mounted) Navigator.of(ctx).pop();
                              },
                        icon: const Icon(Icons.verified_user_outlined, size: 18),
                        label: const Text('GitHub 계정으로 계속', style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700)),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        TextButton.icon(
                          key: const Key('toggle-manual-relay-btn'),
                          onPressed: () => setSheetState(() => showManual = !showManual),
                          icon: Icon(showManual ? Icons.expand_less : Icons.tune_rounded, size: 16),
                          label: Text(showManual ? '고급 설정 접기' : '다른 릴레이 주소 · 토큰'),
                        ),
                        const Spacer(),
                        TextButton(
                          key: const Key('connection-open-guide-btn'),
                          onPressed: () {
                            Navigator.of(ctx).pop();
                            openSetupGuideScreen(context, controller);
                          },
                          child: const Text('설정 가이드'),
                        ),
                        if (!controller.demoMode && controller.activeProfile.token.isNotEmpty)
                          TextButton(onPressed: () => showAuthDevicesSheet(ctx, controller), child: const Text('기기 관리')),
                        TextButton(
                          onPressed: controller.connecting
                              ? null
                              : () async {
                                  final prof = GatewayProfile(name: nameCtrl.text.trim(), baseUrl: urlCtrl.text.trim(), token: tokCtrl.text.trim());
                                  await controller.connectGateway(prof, useDemo: true);
                                  if (ctx.mounted) Navigator.of(ctx).pop();
                                },
                          child: const Text('데모'),
                        ),
                      ],
                    ),
                    if (showManual) ...[
                      const SizedBox(height: 8),
                      TextField(
                        key: const Key('gateway-url-input'),
                        controller: urlCtrl,
                        keyboardType: TextInputType.url,
                        style: TextStyle(color: p.fg, fontSize: 13.5, fontFamily: 'monospace'),
                        decoration: const InputDecoration(
                          labelText: '릴레이 허브 URL (예: https://host.tailnet.ts.net)',
                          isDense: true,
                          border: OutlineInputBorder(),
                        ),
                      ),
                      const SizedBox(height: 10),
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: nameCtrl,
                              style: TextStyle(color: p.fg, fontSize: 13),
                              decoration: const InputDecoration(labelText: '이름', isDense: true, border: OutlineInputBorder()),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: TextField(
                              controller: tokCtrl,
                              obscureText: true,
                              style: TextStyle(color: p.fg, fontSize: 13, fontFamily: 'monospace'),
                              decoration: const InputDecoration(labelText: '토큰 (선택)', isDense: true, border: OutlineInputBorder()),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Align(
                        alignment: Alignment.centerRight,
                        child: FilledButton.tonalIcon(
                          onPressed: controller.connecting
                              ? null
                              : () async {
                                  final prof = GatewayProfile(
                                    name: nameCtrl.text.trim().isEmpty ? 'Gateway' : nameCtrl.text.trim(),
                                    baseUrl: urlCtrl.text.trim(),
                                    token: tokCtrl.text.trim(),
                                  );
                                  final ok = await controller.connectGateway(prof, useDemo: false);
                                  if (ok && ctx.mounted) Navigator.of(ctx).pop();
                                },
                          icon: const Icon(Icons.link_rounded, size: 17),
                          label: Text(controller.connecting ? '연결 중...' : '직접 연결'),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      );
    },
  );
}
