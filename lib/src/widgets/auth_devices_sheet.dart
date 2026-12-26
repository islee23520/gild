import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../theme.dart';

Future<void> showAuthDevicesSheet(BuildContext context, HerdrAppController controller, {GithubAuthClient? client}) async {
  final auth = client ?? GithubAuthClient(controller.liveTransport);
  List<Map<String, dynamic>> devices = const [];
  List<Map<String, dynamic>> trustedHosts = const [];
  bool requireDoriHost = true;
  String? err;
  String pairingCode = '';
  try {
    devices = await auth.listDevices(controller.activeProfile);
    final hRes = await controller.liveTransport.getJson(controller.activeProfile, '/api/hosts/trusted').catchError((_) => <String, dynamic>{});
    trustedHosts = [for (final h in (hRes['hosts'] as List? ?? const [])) if (h is Map) Map<String, dynamic>.from(h)];
    requireDoriHost = hRes['requireDoriHost'] != false;
  } catch (e) {
    err = '$e';
  }
  if (!context.mounted) return;
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(22))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return StatefulBuilder(
        builder: (ctx, setModalState) => SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('인증 기기 및 도리 호스트 보안 관리', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
                const SizedBox(height: 4),
                Text(
                  requireDoriHost ? '도리 호스트(hc) 검증 + GitHub 계정 화이트리스트 활성화됨' : 'GitHub 계정 인증 활성화됨',
                  style: TextStyle(color: p.green, fontSize: 11.5, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Text('신규 호스트 페어링 코드', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
                    const Spacer(),
                    FilledButton.tonal(
                      onPressed: () async {
                        try {
                          final res = await controller.liveTransport.postJson(controller.activeProfile, '/api/hosts/pairing-code', const {});
                          final code = '${res['code'] ?? ''}';
                          if (code.isNotEmpty) {
                            setModalState(() => pairingCode = code);
                            await Clipboard.setData(ClipboardData(text: code));
                          }
                        } catch (_) {}
                      },
                      child: const Text('6자리 코드 발급', style: TextStyle(fontSize: 12)),
                    ),
                  ],
                ),
                if (pairingCode.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.accent)),
                    child: Text('페어링 코드: $pairingCode (5분 유효 · 복사됨)\nPC에서 gild-host start --pair $pairingCode 로 연결하세요.', style: TextStyle(color: p.fg, fontSize: 12)),
                  ),
                ],
                if (trustedHosts.isNotEmpty) ...[
                  const SizedBox(height: 14),
                  Text('등록된 도리 호스트 (${trustedHosts.length})', style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w700)),
                  ...trustedHosts.map((h) {
                    final approved = h['approved'] == true;
                    return ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text('${h['hostLabel'] ?? h['hostId'] ?? 'Host'}', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                      subtitle: Text('${h['hcVersion'] ?? 'hc'} · ${approved ? '승인됨' : '승인 대기'}', style: TextStyle(color: approved ? p.green : p.yellow, fontSize: 11)),
                      trailing: approved
                          ? Icon(Icons.verified_user_rounded, size: 18, color: p.green)
                          : TextButton(
                              onPressed: () async {
                                final r = await controller.liveTransport.postJson(controller.activeProfile, '/api/hosts/approve', {'hostId': h['hostId']});
                                if (r['ok'] == true) {
                                  setModalState(() {
                                    trustedHosts = trustedHosts.map((x) => x['hostId'] == h['hostId'] ? {...x, 'approved': true} : x).toList();
                                  });
                                }
                              },
                              child: const Text('승인'),
                            ),
                    );
                  }),
                ],
                const Divider(height: 22),
                Text('인증된 모바일/클라이언트 기기', style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w700)),
                const SizedBox(height: 6),
                if (err != null)
                  Text(err, style: TextStyle(color: p.red, fontSize: 12))
                else if (devices.isEmpty)
                  Text('등록된 기기가 없습니다.', style: TextStyle(color: p.muted, fontSize: 13))
                else
                  ...devices.map((d) => ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text(
                          '${d['deviceName'] ?? 'Device'}${d['current'] == true ? ' (현재 기기)' : ''}',
                          style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600),
                        ),
                        subtitle: Text('@${d['login'] ?? ''} · ${d['kind'] ?? 'client'} · ${d['id'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11.5)),
                        trailing: TextButton(
                          onPressed: () async {
                            final ok = await auth.revokeDevice(controller.activeProfile, '${d['id'] ?? ''}');
                            if (ok) setModalState(() => devices = devices.where((x) => x['id'] != d['id']).toList());
                          },
                          child: Text('해제', style: TextStyle(color: p.red)),
                        ),
                      )),
              ],
            ),
          ),
        ),
      );
    },
  );
}
