import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';

Future<void> showConnectionSheet(BuildContext context, HerdrAppController controller) async {
  final nameCtrl = TextEditingController(text: controller.activeProfile.name);
  final urlCtrl = TextEditingController(text: controller.activeProfile.baseUrl);
  final tokCtrl = TextEditingController(text: controller.activeProfile.token);

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return Padding(
        padding: EdgeInsets.fromLTRB(16, 16, 16, MediaQuery.of(ctx).viewInsets.bottom + 20),
        child: AnimatedBuilder(
          animation: controller,
          builder: (_, _) => Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Text('hc 모바일 게이트웨이 연결', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
                  const Spacer(),
                  if (controller.demoMode)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                      decoration: BoxDecoration(color: p.yellow.withValues(alpha: 0.2), borderRadius: BorderRadius.circular(6)),
                      child: Text('DEMO 미리보기', style: TextStyle(color: p.yellow, fontSize: 11, fontWeight: FontWeight.w700)),
                    ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                '호스트에서 `node gateway/server/index.mjs` 실행 후 Tailscale HTTPS(`tailscale serve --bg 4178`) 또는 LAN 주소를 입력하세요.',
                style: TextStyle(color: p.muted, fontSize: 12),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: nameCtrl,
                style: TextStyle(color: p.fg, fontSize: 13.5),
                decoration: const InputDecoration(labelText: '프로필 이름', isDense: true, border: OutlineInputBorder()),
              ),
              const SizedBox(height: 10),
              TextField(
                key: const Key('gateway-url-input'),
                controller: urlCtrl,
                keyboardType: TextInputType.url,
                style: TextStyle(color: p.fg, fontSize: 13.5, fontFamily: 'monospace'),
                decoration: const InputDecoration(
                  labelText: 'Gateway URL (예: https://host.tailnet.ts.net 또는 http://10.0.2.2:4178)',
                  isDense: true,
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: tokCtrl,
                obscureText: true,
                style: TextStyle(color: p.fg, fontSize: 13.5, fontFamily: 'monospace'),
                decoration: const InputDecoration(
                  labelText: 'Bearer Token (선택: HERDR_MOBILE_TOKEN)',
                  isDense: true,
                  border: OutlineInputBorder(),
                ),
              ),
              if (controller.connectionError != null) ...[
                const SizedBox(height: 8),
                Text(controller.connectionError!, style: TextStyle(color: p.red, fontSize: 12)),
              ],
              const SizedBox(height: 14),
              Row(
                children: [
                  OutlinedButton(
                    onPressed: controller.connecting
                        ? null
                        : () async {
                            final prof = GatewayProfile(name: nameCtrl.text.trim(), baseUrl: urlCtrl.text.trim(), token: tokCtrl.text.trim());
                            await controller.connectGateway(prof, useDemo: true);
                            if (ctx.mounted) Navigator.of(ctx).pop();
                          },
                    child: const Text('오프라인 데모 모드'),
                  ),
                  const Spacer(),
                  FilledButton.icon(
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
                    icon: const Icon(Icons.link_rounded, size: 18),
                    label: Text(controller.connecting ? '연결 중...' : '실시간 연결'),
                  ),
                ],
              ),
            ],
          ),
        ),
      );
    },
  );
}
