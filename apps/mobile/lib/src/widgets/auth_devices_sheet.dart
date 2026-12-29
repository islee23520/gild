import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../browser_device_revoke.dart';
import '../github_auth_client.dart';
import '../models.dart';
import '../theme.dart';

String _resolveVerifiedOwnerLogin(String accountLogin, List<Map<String, dynamic>> devices) {
  final clean = accountLogin.trim().toLowerCase();
  if (clean.isNotEmpty && clean != '__local__') return clean;
  // Backwards-compatible fallback ONLY when the server explicitly marked the caller's current device.
  final currentLogins = devices
      .where((d) => d['current'] == true)
      .map((d) => '${d['login'] ?? ''}'.trim().toLowerCase())
      .where((l) => l.isNotEmpty && l != '__local__')
      .toSet();
  if (currentLogins.length == 1) return currentLogins.first;
  return '';
}

Future<bool> _confirmDeviceRevokeDialog(
  BuildContext context, {
  required List<Map<String, dynamic>> targets,
  required bool isBrowserBulk,
  required bool isBrowserScope,
}) async {
  final p = HerdrPalette.of(context);
  final includesCurrent = targets.any((d) => d['current'] == true);
  final preview = targets.take(5).toList();
  final extraCount = targets.length - preview.length;
  final title = isBrowserBulk
      ? '브라우저 전체 연결 해제'
      : (isBrowserScope ? '브라우저 연결 해제' : '인증 기기 해제');

  final confirmed = await showDialog<bool>(
    context: context,
    builder: (dCtx) => AlertDialog(
      backgroundColor: p.chrome,
      title: Text(title, style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              isBrowserScope
                  ? '해제 대상: ${targets.length}개 브라우저 연결'
                  : '해제 대상: ${targets.length}개 기기',
              style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
            ...preview.map((d) {
              final name = '${d['deviceName'] ?? 'Device'}';
              final isCur = d['current'] == true;
              final lastUsed = formatDeviceLastUsed('${d['lastUsedAt'] ?? d['createdAt'] ?? ''}');
              return Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(
                  '• $name${isCur ? ' (현재 기기)' : ''} · 마지막 사용: $lastUsed',
                  style: TextStyle(color: p.muted, fontSize: 12),
                ),
              );
            }),
            if (extraCount > 0)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text('외 $extraCount개', style: TextStyle(color: p.muted, fontSize: 12)),
              ),
            if (includesCurrent) ...[
              const SizedBox(height: 8),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: p.red.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: p.red.withValues(alpha: 0.4)),
                ),
                child: Text(
                  '현재 사용 중인 기기가 포함되어 있어 해제 직후 이 세션도 종료됩니다.',
                  style: TextStyle(color: p.red, fontSize: 12, fontWeight: FontWeight.w600),
                ),
              ),
            ],
            const SizedBox(height: 10),
            Text(
              isBrowserScope
                  ? '해제된 브라우저의 기존 연결은 즉시 종료되며, 다시 접속하려면 GitHub 재로그인이 필요합니다.'
                  : '해제된 기기는 즉시 연결이 종료되며, 다시 사용하려면 GitHub 재로그인이 필요합니다.',
              style: TextStyle(color: p.muted, fontSize: 12.5, height: 1.4),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(dCtx).pop(false),
          child: const Text('취소'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: p.red, foregroundColor: Colors.white),
          onPressed: () => Navigator.of(dCtx).pop(true),
          child: Text(targets.length > 1 ? '${targets.length}개 해제 확인' : '해제 확인'),
        ),
      ],
    ),
  );
  return confirmed == true;
}

Widget _buildCurrentBadge(HerdrPalette p) {
  return Container(
    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
    decoration: BoxDecoration(
      color: p.accent.withValues(alpha: 0.16),
      borderRadius: BorderRadius.circular(6),
      border: Border.all(color: p.accent.withValues(alpha: 0.5)),
    ),
    child: Text('현재 기기', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
  );
}

Future<void> showAuthDevicesSheet(
  BuildContext context,
  HerdrAppController controller, {
  GithubAuthClient? client,
  bool browserOnly = false,
}) async {
  final auth = client ?? GithubAuthClient(controller.liveTransport);
  final initialProfile = controller.activeProfile;
  List<Map<String, dynamic>> devices = const [];
  String accountLogin = '';
  List<Map<String, dynamic>> trustedHosts = const [];
  bool requireDoriHost = true;
  String? err;
  String pairingCode = '';
  try {
    final snap = await auth.listDevicesSnapshot(initialProfile);
    devices = snap.devices;
    accountLogin = snap.accountLogin;
    final hRes = await controller.liveTransport.getJson(initialProfile, '/api/hosts/trusted').catchError((_) => <String, dynamic>{});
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
      var busy = false;
      String? statusMessage;
      var statusIsError = false;

      return StatefulBuilder(
        builder: (ctx, setModalState) {
          final verifiedOwner = _resolveVerifiedOwnerLogin(accountLogin, devices);
          final ownerVerified = verifiedOwner.isNotEmpty;
          final browserDevices = ownerVerified
              ? devices.where((d) => isStrictBrowserDevice(d, ownerLogin: verifiedOwner)).toList()
              : const <Map<String, dynamic>>[];
          final browserIds = browserDevices.map((d) => '${d['id'] ?? ''}').toSet();
          final otherClientDevices = ownerVerified
              ? devices.where((d) {
                  final id = '${d['id'] ?? ''}';
                  if (browserIds.contains(id)) return false;
                  final type = classifyDeviceClient(d);
                  if (type == AuthDeviceClientType.host) return false;
                  return isOwnedByAccount(d, ownerLogin: verifiedOwner);
                }).toList()
              : const <Map<String, dynamic>>[];

          Future<({bool ok, Object? error})> fetchFreshDevices({
            required GatewayProfile profile,
            Set<String> fallbackRemovedIds = const {},
          }) async {
            try {
              final fresh = await auth.listDevicesSnapshot(profile);
              if (!ctx.mounted) return (ok: true, error: null);
              setModalState(() {
                devices = fresh.devices;
                accountLogin = fresh.accountLogin;
                err = null;
              });
              return (ok: true, error: null);
            } catch (refreshErr) {
              if (!ctx.mounted) return (ok: false, error: refreshErr);
              setModalState(() {
                if (fallbackRemovedIds.isNotEmpty) {
                  devices = devices.where((x) => !fallbackRemovedIds.contains('${x['id'] ?? ''}')).toList();
                }
              });
              return (ok: false, error: refreshErr);
            }
          }

          Future<void> handleManualRefresh() async {
            if (busy) return;
            final profile = controller.activeProfile;
            setModalState(() => busy = true);
            final ref = await fetchFreshDevices(profile: profile);
            if (!ctx.mounted) return;
            setModalState(() {
              busy = false;
              if (ref.ok) {
                statusMessage = null;
                statusIsError = false;
              } else {
                statusIsError = true;
                statusMessage = '목록 갱신에 실패했습니다. 네트워크 또는 인증 상태를 확인하세요 (${ref.error}).';
              }
            });
          }

          Future<void> handleBrowserRevoke(List<Map<String, dynamic>> targets, {required bool isBulk}) async {
            if (busy || !ownerVerified || targets.isEmpty) return;
            final confirmed = await _confirmDeviceRevokeDialog(
              ctx,
              targets: targets,
              isBrowserBulk: isBulk,
              isBrowserScope: true,
            );
            if (!confirmed || !ctx.mounted) return;

            final profile = controller.activeProfile;
            setModalState(() {
              busy = true;
              statusMessage = null;
              statusIsError = false;
            });

            final result = await revokeBrowserDevicesBatch(
              targets: targets,
              ownerLogin: verifiedOwner,
              revokeFn: (id) => auth.revokeDevice(profile, id, scope: 'browser'),
            );
            if (!ctx.mounted) return;

            final ref = await fetchFreshDevices(
              profile: profile,
              fallbackRemovedIds: result.succeededIds.toSet(),
            );
            if (!ctx.mounted) return;

            final succeeded = result.succeededIds.length;
            final failed = result.failed.length;
            final failedNames = result.failed.map((f) => f.deviceName).join(', ');
            String msg;
            var isErr = false;

            if (result.allSucceeded) {
              if (ref.ok) {
                msg = '브라우저 연결 $succeeded건을 해제하고 목록을 갱신했습니다.';
                if (result.revokedCurrent) {
                  msg += ' 현재 기기가 포함되어 다시 사용하려면 GitHub 재로그인이 필요합니다.';
                }
              } else if (result.revokedCurrent) {
                msg = '브라우저 연결 $succeeded건을 해제했습니다. 현재 기기가 종료되어 다시 사용하려면 GitHub 재로그인이 필요합니다.';
              } else {
                isErr = true;
                msg = '브라우저 연결 $succeeded건을 해제했으나 서버 목록 갱신에 실패했습니다(임시 반영됨 · 새로고침 필요).';
              }
            } else if (result.isPartialFailure) {
              isErr = true;
              final String tail;
              if (!ref.ok && result.revokedCurrent) {
                tail = '현재 기기가 종료되어 다시 사용하려면 GitHub 재로그인이 필요합니다.';
              } else if (ref.ok && result.revokedCurrent) {
                tail = '목록을 갱신했으며 현재 기기가 포함되어 GitHub 재로그인이 필요합니다.';
              } else if (ref.ok) {
                tail = '목록을 갱신했습니다.';
              } else {
                tail = '서버 목록 갱신에도 실패했습니다(임시 반영됨 · 새로고침 필요).';
              }
              msg = '브라우저 $succeeded건 해제 완료 · $failed건 실패 ($failedNames). $tail';
            } else {
              isErr = true;
              final tail = ref.ok ? '목록을 갱신했습니다.' : '서버 목록 갱신에도 실패했습니다.';
              msg = '브라우저 연결 해제에 실패했습니다 ($failed건 실패${failedNames.isNotEmpty ? ': $failedNames' : ''}). $tail';
            }

            setModalState(() {
              statusMessage = msg;
              statusIsError = isErr;
              busy = false;
            });
          }

          Future<void> handleOtherDeviceRevoke(Map<String, dynamic> device) async {
            if (busy || !ownerVerified) return;
            final confirmed = await _confirmDeviceRevokeDialog(
              ctx,
              targets: [device],
              isBrowserBulk: false,
              isBrowserScope: false,
            );
            if (!confirmed || !ctx.mounted) return;

            final profile = controller.activeProfile;
            setModalState(() {
              busy = true;
              statusMessage = null;
              statusIsError = false;
            });
            final id = '${device['id'] ?? ''}'.trim();
            var ok = false;
            Object? failure;
            try {
              ok = id.isNotEmpty && await auth.revokeDevice(profile, id, scope: 'device');
            } catch (e) {
              failure = e;
            }
            if (!ctx.mounted) return;
            final ref = await fetchFreshDevices(
              profile: profile,
              fallbackRemovedIds: ok ? {id} : const {},
            );
            if (!ctx.mounted) return;
            final name = '${device['deviceName'] ?? 'Device'}';
            setModalState(() {
              busy = false;
              if (ok && ref.ok) {
                statusIsError = false;
                statusMessage = '$name 연결을 해제하고 목록을 갱신했습니다.';
              } else if (ok && !ref.ok) {
                statusIsError = device['current'] != true;
                statusMessage = device['current'] == true
                    ? '$name 연결을 해제했습니다. 현재 기기가 종료되어 다시 사용하려면 GitHub 재로그인이 필요합니다.'
                    : '$name 연결을 해제했으나 서버 목록 갱신에 실패했습니다(임시 반영됨 · 새로고침 필요).';
              } else {
                statusIsError = true;
                statusMessage = '기기 해제에 실패했습니다${failure != null ? ': $failure' : '.'}';
              }
            });
          }

          return SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(18, 16, 18, 24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text('인증 기기 및 도리 호스트 보안 관리', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
                      ),
                      IconButton(
                        key: const Key('refresh_auth_devices_btn'),
                        tooltip: '목록 새로고침',
                        onPressed: busy ? null : handleManualRefresh,
                        icon: Icon(Icons.refresh_rounded, size: 20, color: p.muted),
                      ),
                    ],
                  ),
                  Text(
                    requireDoriHost ? '도리 호스트(hc) 검증 + GitHub 계정 화이트리스트 활성화됨' : 'GitHub 계정 인증 활성화됨',
                    style: TextStyle(color: p.green, fontSize: 11.5, fontWeight: FontWeight.w600),
                  ),
                  if (statusMessage != null && statusMessage!.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    Container(
                      key: const Key('auth_devices_status_banner'),
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                      decoration: BoxDecoration(
                        color: (statusIsError ? p.red : p.green).withValues(alpha: 0.12),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: (statusIsError ? p.red : p.green).withValues(alpha: 0.45)),
                      ),
                      child: Text(
                        statusMessage!,
                        style: TextStyle(color: statusIsError ? p.red : p.green, fontSize: 12, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Text('신규 호스트 페어링 코드', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
                      const Spacer(),
                      FilledButton.tonal(
                        onPressed: busy
                            ? null
                            : () async {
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
                                onPressed: busy
                                    ? null
                                    : () async {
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
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '브라우저 연결 (Web Console) (${browserDevices.length})',
                          style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
                        ),
                      ),
                      TextButton(
                        key: const Key('revoke_all_browsers_btn'),
                        onPressed: (busy || !ownerVerified || browserDevices.isEmpty)
                            ? null
                            : () => handleBrowserRevoke(browserDevices, isBulk: true),
                        child: Text(
                          '브라우저 전체 해제 (${browserDevices.length})',
                          style: TextStyle(
                            color: (busy || !ownerVerified || browserDevices.isEmpty) ? p.muted : p.red,
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                  Text(
                    '본인 계정의 확인된 브라우저 연결만 대상이며, 모바일·데스크톱 앱·호스트·식별 불명 기기는 제외됩니다.',
                    style: TextStyle(color: p.muted, fontSize: 11),
                  ),
                  const SizedBox(height: 6),
                  if (err != null)
                    Text(err!, style: TextStyle(color: p.red, fontSize: 12))
                  else if (!ownerVerified)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Text('검증된 계정 식별 정보가 없어 브라우저 해제가 비활성화되었습니다.', style: TextStyle(color: p.muted, fontSize: 12.5)),
                    )
                  else if (browserDevices.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Text('연결된 브라우저(Web Console)가 없습니다.', style: TextStyle(color: p.muted, fontSize: 12.5)),
                    )
                  else
                    ...browserDevices.map((d) {
                      final id = '${d['id'] ?? ''}';
                      final isCur = d['current'] == true;
                      final lastUsed = formatDeviceLastUsed('${d['lastUsedAt'] ?? d['createdAt'] ?? ''}');
                      return ListTile(
                        key: Key('browser_device_tile_$id'),
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(Icons.public_rounded, size: 18, color: p.accent),
                        title: Wrap(
                          spacing: 6,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(
                              '${d['deviceName'] ?? 'Gild Web Console'}',
                              style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600),
                            ),
                            if (isCur) _buildCurrentBadge(p),
                          ],
                        ),
                        subtitle: Text(
                          '마지막 사용: $lastUsed · @${d['login'] ?? ''} · $id',
                          style: TextStyle(color: p.muted, fontSize: 11.5),
                        ),
                        trailing: TextButton(
                          key: Key('revoke_browser_$id'),
                          onPressed: busy ? null : () => handleBrowserRevoke([d], isBulk: false),
                          child: Text('해제', style: TextStyle(color: busy ? p.muted : p.red)),
                        ),
                      );
                    }),
                  const Divider(height: 22),
                  Text(
                    '기타 인증 기기 (모바일 · 데스크톱 · 기타) (${otherClientDevices.length})',
                    style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  if (err == null && otherClientDevices.isEmpty)
                    Text('등록된 기타 인증 기기가 없습니다.', style: TextStyle(color: p.muted, fontSize: 12.5))
                  else if (err == null)
                    ...otherClientDevices.map((d) {
                      final id = '${d['id'] ?? ''}';
                      final isCur = d['current'] == true;
                      final typeLabel = deviceClientTypeLabel(classifyDeviceClient(d));
                      final lastUsed = formatDeviceLastUsed('${d['lastUsedAt'] ?? d['createdAt'] ?? ''}');
                      return ListTile(
                        key: Key('other_device_tile_$id'),
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Wrap(
                          spacing: 6,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(
                              '${d['deviceName'] ?? 'Device'}',
                              style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600),
                            ),
                            if (isCur) _buildCurrentBadge(p),
                          ],
                        ),
                        subtitle: Text(
                          '$typeLabel · 마지막 사용: $lastUsed · @${d['login'] ?? ''} · $id',
                          style: TextStyle(color: p.muted, fontSize: 11.5),
                        ),
                        trailing: browserOnly
                            ? Text('제외됨', style: TextStyle(color: p.muted, fontSize: 11.5))
                            : TextButton(
                                key: Key('revoke_other_$id'),
                                onPressed: busy ? null : () => handleOtherDeviceRevoke(d),
                                child: Text('해제', style: TextStyle(color: busy ? p.muted : p.red)),
                              ),
                      );
                    }),
                ],
              ),
            ),
          );
        },
      );
    },
  );
}
