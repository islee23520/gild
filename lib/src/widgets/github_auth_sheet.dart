import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../models.dart';
import '../theme.dart';

Future<bool> showGithubAuthSheet(
  BuildContext context,
  HerdrAppController controller, {
  required GatewayProfile profile,
  GithubAuthClient? client,
}) async {
  final res = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (_) => _GithubAuthSheet(
      controller: controller,
      profile: profile,
      client: client ?? GithubAuthClient(controller.liveTransport),
    ),
  );
  return res == true;
}

class _GithubAuthSheet extends StatefulWidget {
  const _GithubAuthSheet({required this.controller, required this.profile, required this.client});
  final HerdrAppController controller;
  final GatewayProfile profile;
  final GithubAuthClient client;

  @override
  State<_GithubAuthSheet> createState() => _GithubAuthSheetState();
}

class _GithubAuthSheetState extends State<_GithubAuthSheet> {
  bool _loading = true, _polling = false, _needsSetup = false;
  String? _error, _flowId, _verifier, _userCode;
  String _verificationUri = 'https://github.com/login/device';
  int _intervalSec = 5;
  Timer? _pollTimer;

  @override
  void initState() {
    super.initState();
    _startFlow();
  }

  @override
  void dispose() {
    _pollTimer?.cancel();
    super.dispose();
  }

  Future<void> _startFlow() async {
    _pollTimer?.cancel();
    setState(() { _loading = true; _error = null; _needsSetup = false; _userCode = null; });
    final res = await widget.client.startDeviceFlow(widget.profile);
    if (!mounted) return;
    if (res['ok'] == true && '${res['userCode'] ?? ''}'.isNotEmpty) {
      setState(() {
        _loading = false;
        _flowId = '${res['flowId']}';
        _verifier = '${res['verifier']}';
        _userCode = '${res['userCode']}';
        _verificationUri = '${res['verificationUri'] ?? 'https://github.com/login/device'}';
        _intervalSec = (res['interval'] is num) ? (res['interval'] as num).toInt().clamp(1, 30) : 5;
      });
      _schedulePoll();
    } else {
      setState(() {
        _loading = false;
        _needsSetup = res['code'] == 'github_not_configured';
        _error = '${res['error'] ?? 'GitHub Device Flow를 시작할 수 없습니다.'}';
      });
    }
  }

  void _schedulePoll() {
    _pollTimer?.cancel();
    _pollTimer = Timer(Duration(seconds: _intervalSec), _pollOnce);
  }

  Future<void> _pollOnce() async {
    if (!mounted || _polling || _flowId == null || _verifier == null) return;
    _polling = true;
    final res = await widget.client.pollDeviceFlow(widget.profile, flowId: _flowId!, verifier: _verifier!);
    _polling = false;
    if (!mounted) return;
    final st = '${res['status'] ?? ''}';
    if (res['ok'] == true && st == 'authorized' && '${res['token'] ?? ''}'.isNotEmpty) {
      final cleanName = widget.profile.name.trim().isEmpty ? 'GitHub Relay' : widget.profile.name.trim();
      final authed = GatewayProfile(name: cleanName, baseUrl: widget.profile.cleanBaseUrl, token: '${res['token']}');
      final ok = await widget.controller.connectGateway(authed, useDemo: false);
      if (!mounted) return;
      if (ok) {
        Navigator.of(context).pop(true);
      } else {
        setState(() => _error = widget.controller.connectionError ?? '인증 후 게이트웨이 연결에 실패했습니다.');
      }
      return;
    }
    if (res['ok'] == true && st == 'pending') {
      if (res['interval'] is num) _intervalSec = (res['interval'] as num).toInt().clamp(1, 60);
      _schedulePoll();
      return;
    }
    setState(() { _error = '${res['error'] ?? 'GitHub 인증에 실패했습니다.'}'; _userCode = null; });
  }

  Future<void> _copyAndOpen(String url, {String? copyText}) async {
    if (copyText != null && copyText.isNotEmpty) {
      try { await Clipboard.setData(ClipboardData(text: copyText)).timeout(const Duration(seconds: 2)); } catch (_) {}
    }
    final opened = await widget.client.openExternalUrl(url);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(opened ? '코드 복사 완료! 브라우저에서 코드를 붙여넣고 승인하세요.' : '코드 복사 완료 ($copyText) — 브라우저에서 $url 을 열어주세요.'),
      duration: const Duration(seconds: 3),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final setupUrl = '${widget.profile.cleanBaseUrl}/setup/github-app';
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 16, 16, MediaQuery.of(context).viewInsets.bottom + 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.verified_user_outlined, color: p.green, size: 20),
              const SizedBox(width: 8),
              Expanded(child: Text('GitHub App 로그인 (Ovis 방식)', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700))),
              IconButton(onPressed: () => Navigator.of(context).pop(false), icon: Icon(Icons.close, color: p.muted, size: 20)),
            ],
          ),
          Text(widget.profile.cleanBaseUrl, style: TextStyle(color: p.muted, fontSize: 12, fontFamily: 'monospace')),
          const SizedBox(height: 14),
          if (_loading)
            const Center(child: Padding(padding: EdgeInsets.all(20), child: CircularProgressIndicator()))
          else if (_userCode != null) ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 14),
              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(12), border: Border.all(color: p.border)),
              child: Column(
                children: [
                  Text('GitHub 기기 인증 코드', style: TextStyle(color: p.muted, fontSize: 12)),
                  const SizedBox(height: 6),
                  SelectableText(_userCode!, key: const Key('github-user-code'), style: TextStyle(color: p.accent, fontSize: 28, fontWeight: FontWeight.w800, letterSpacing: 3, fontFamily: 'monospace')),
                  const SizedBox(height: 6),
                  Text('$_verificationUri 에서 승인 대기 중 ($_intervalSec초 간격)', style: TextStyle(color: p.muted, fontSize: 11.5)),
                ],
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                key: const Key('github-open-browser-btn'),
                onPressed: () => _copyAndOpen(_verificationUri, copyText: _userCode),
                icon: const Icon(Icons.open_in_new_rounded, size: 18),
                label: const Text('코드 복사 & GitHub 열기'),
              ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                OutlinedButton(onPressed: () => _copyAndOpen(_verificationUri, copyText: _userCode), child: const Text('코드 복사')),
                const Spacer(),
                TextButton.icon(onPressed: _pollOnce, icon: const Icon(Icons.refresh_rounded, size: 16), label: const Text('지금 확인')),
              ],
            ),
          ] else ...[
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: p.red.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10), border: Border.all(color: p.red.withValues(alpha: 0.4))),
              child: Text(_error ?? '오류가 발생했습니다.', style: TextStyle(color: p.fg, fontSize: 12.5)),
            ),
            const SizedBox(height: 12),
            if (_needsSetup)
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const Key('github-open-setup-btn'),
                  onPressed: () => _copyAndOpen(setupUrl),
                  icon: const Icon(Icons.settings_rounded, size: 18),
                  label: const Text('릴레이 허브 GitHub App 1클릭 설정 열기'),
                ),
              ),
            const SizedBox(height: 8),
            Align(alignment: Alignment.centerRight, child: OutlinedButton(onPressed: _startFlow, child: const Text('다시 시도'))),
          ],
        ],
      ),
    );
  }
}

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
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return StatefulBuilder(
        builder: (ctx, setModalState) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('인증된 모바일 기기 관리', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
              const SizedBox(height: 10),
              if (err != null) Text(err, style: TextStyle(color: p.red, fontSize: 12))
              else if (devices.isEmpty) Text('등록된 기기가 없습니다.', style: TextStyle(color: p.muted, fontSize: 13))
              else
                ...devices.map((d) => ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text('${d['deviceName'] ?? 'Device'}${d['current'] == true ? ' (현재 기기)' : ''}', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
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
