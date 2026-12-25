import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../theme.dart';

Future<void> showAuthDevicesSheet(BuildContext context, HerdrAppController controller, {GithubAuthClient? client}) async {
  final auth = client ?? GithubAuthClient(controller.liveTransport);
  List<Map<String, dynamic>> devices = const [];
  String? err;
  try {
    devices = await auth.listDevices(controller.activeProfile);
  } catch (e) {
    err = '$e';
  }
  if (!context.mounted) return;
  await showModalBottomSheet<void>(
    context: context,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(22))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return StatefulBuilder(
        builder: (ctx, setModalState) => Padding(
          padding: const EdgeInsets.fromLTRB(18, 16, 18, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('인증된 모바일 기기 관리', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
              const SizedBox(height: 10),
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
                      subtitle: Text('@${d['login'] ?? ''} · ${d['id'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11.5)),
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
      );
    },
  );
}
