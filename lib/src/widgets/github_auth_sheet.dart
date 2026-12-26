import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../inbox_model.dart';
import '../models.dart';
import '../theme.dart';
export 'auth_devices_sheet.dart';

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
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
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

class _GithubAuthSheetState extends State<_GithubAuthSheet> with WidgetsBindingObserver {
  bool _loading = true, _polling = false, _needsSetup = false, _reconnecting = false, _approvalPending = false;
  String? _error, _flowId, _verifier, _userCode, _pendingLogin;
  String _verificationUri = 'https://github.com/login/device';
  String _verificationUriComplete = 'https://github.com/login/device';
  int _intervalSec = 5;
  Timer? _pollTimer;

  @override
  void initState() { super.initState(); WidgetsBinding.instance.addObserver(this); _startFlow(); }

  @override
  void dispose() { WidgetsBinding.instance.removeObserver(this); _pollTimer?.cancel(); super.dispose(); }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _userCode != null && _flowId != null && !_polling) {
      _pollTimer?.cancel();
      _pollTimer = Timer(const Duration(milliseconds: 300), _pollOnce);
    }
  }

  Future<void> _startFlow() async {
    _pollTimer?.cancel();
    setState(() { _loading = true; _error = null; _needsSetup = false; _approvalPending = false; _pendingLogin = null; _userCode = null; });
    final res = await widget.client.startDeviceFlow(widget.profile);
    if (!mounted) return;
    if (res['ok'] == true && '${res['userCode'] ?? ''}'.isNotEmpty) {
      setState(() {
        _loading = false;
        _flowId = '${res['flowId']}';
        _verifier = '${res['verifier']}';
        _userCode = '${res['userCode']}';
        _verificationUri = '${res['verificationUri'] ?? 'https://github.com/login/device'}';
        _verificationUriComplete = buildDeviceVerificationUri(
          _verificationUri,
          _userCode,
          verificationUriComplete: res['verificationUriComplete'] is String ? res['verificationUriComplete'] as String : null,
        );
        _intervalSec = (res['interval'] is num) ? (res['interval'] as num).toInt().clamp(1, 30) : 5;
      });
      _schedulePoll();
    } else {
      setState(() {
        _loading = false;
        _needsSetup = res['code'] == 'github_not_configured';
        _error = '${res['error'] ?? 'GitHub 기기 인증을 시작할 수 없습니다.'}';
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
      if (_reconnecting) setState(() => _reconnecting = false);
      if (res['interval'] is num) _intervalSec = (res['interval'] as num).toInt().clamp(1, 60);
      _schedulePoll();
      return;
    }
    if (res['transient'] == true && _userCode != null) {
      if (!_reconnecting) setState(() => _reconnecting = true);
      _schedulePoll();
      return;
    }
    if (st == 'approval_pending') {
      setState(() {
        _reconnecting = false;
        _approvalPending = true;
        _pendingLogin = '${res['login'] ?? ''}'.trim();
        _error = '${res['error'] ?? '사용 신청이 접수되었습니다. 운영자 승인 후 로그인할 수 있습니다.'}';
        _userCode = null;
      });
      return;
    }
    setState(() { _reconnecting = false; _approvalPending = false; _error = '${res['error'] ?? 'GitHub 인증에 실패했습니다.'}'; _userCode = null; });
  }

  Future<void> _copyAndOpen(String url, {String? copyText}) async {
    if (copyText != null && copyText.isNotEmpty) {
      try { await Clipboard.setData(ClipboardData(text: copyText)).timeout(const Duration(seconds: 2)); } catch (_) {}
    }
    HapticFeedback.lightImpact();
    final opened = await widget.client.openExternalUrl(url);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(opened ? 'GitHub 승인 페이지를 열었습니다. 코드가 자동 입력되며 승인하면 자동 연결됩니다.' : '코드 복사 완료 ($copyText) — $url 에서 승인하세요.'),
      duration: const Duration(seconds: 3),
    ));
  }

  Widget _otpTile(HerdrPalette p, String chunk) => Expanded(
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 10),
          decoration: BoxDecoration(
            color: p.bg,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: p.border),
          ),
          alignment: Alignment.center,
          child: Text(chunk, style: TextStyle(color: p.fg, fontSize: 26, fontWeight: FontWeight.w800, letterSpacing: 4, fontFamily: 'monospace')),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final setupUrl = '${widget.profile.cleanBaseUrl}/setup/github-app';
    final tiles = _userCode != null ? splitDeviceCodeTiles(_userCode!) : ('', '');

    return SafeArea(
      top: false,
      child: Padding(
        padding: EdgeInsets.fromLTRB(18, 10, 18, MediaQuery.of(context).viewInsets.bottom + 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Center(
              child: Container(width: 38, height: 4, margin: const EdgeInsets.only(bottom: 14), decoration: BoxDecoration(color: p.border, borderRadius: BorderRadius.circular(99))),
            ),
            Row(
              children: [
                Container(
                  width: 26,
                  height: 26,
                  decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(7), border: Border.all(color: p.border)),
                  alignment: Alignment.center,
                  child: Icon(Icons.verified_user_outlined, color: p.fg, size: 15),
                ),
                const SizedBox(width: 10),
                Expanded(child: Text('GitHub 계정으로 계속', style: TextStyle(color: p.fg, fontSize: 17, fontWeight: FontWeight.w800))),
                if (_userCode != null)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(color: (_reconnecting ? p.yellow : p.green).withValues(alpha: 0.14), borderRadius: BorderRadius.circular(999)),
                    child: Text(_reconnecting ? '네트워크 재연결 중' : '자동 확인 중', style: TextStyle(color: _reconnecting ? p.yellow : p.green, fontSize: 11, fontWeight: FontWeight.w700)),
                  ),
                IconButton(onPressed: () => Navigator.of(context).pop(false), icon: Icon(Icons.close, color: p.muted, size: 20)),
              ],
            ),
            Text(widget.profile.cleanBaseUrl, style: TextStyle(color: p.muted, fontSize: 12, fontFamily: 'monospace')),
            const SizedBox(height: 16),
            if (_loading)
              const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator()))
            else if (_userCode != null) ...[
              Row(
                key: const Key('github-otp-tiles'),
                children: [
                  _otpTile(p, tiles.$1),
                  if (tiles.$2.isNotEmpty) ...[const SizedBox(width: 10), _otpTile(p, tiles.$2)],
                ],
              ),
              const SizedBox(height: 8),
              Center(
                child: SelectableText(
                  _userCode!,
                  key: const Key('github-user-code'),
                  style: TextStyle(color: p.muted, fontSize: 12.5, fontFamily: 'monospace', letterSpacing: 1.5),
                ),
              ),
              const SizedBox(height: 14),
              SizedBox(
                width: double.infinity,
                height: 50,
                child: FilledButton.icon(
                  key: const Key('github-open-browser-btn'),
                  style: FilledButton.styleFrom(
                    backgroundColor: p.fg,
                    foregroundColor: p.bg,
                    elevation: 0,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
                  ),
                  onPressed: () => _copyAndOpen(_verificationUriComplete, copyText: _userCode),
                  icon: const Icon(Icons.open_in_new_rounded, size: 18),
                  label: const Text('GitHub에서 바로 승인 (코드 자동 입력)', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                ),
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Text('$_verificationUri · $_intervalSec초 간격', style: TextStyle(color: p.dim, fontSize: 11.5)),
                  const Spacer(),
                  TextButton.icon(onPressed: _pollOnce, icon: const Icon(Icons.refresh_rounded, size: 16), label: const Text('지금 확인')),
                ],
              ),
            ] else ...[
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: (_approvalPending ? p.yellow : p.red).withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: (_approvalPending ? p.yellow : p.red).withValues(alpha: 0.45)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (_approvalPending) ...[
                      Row(
                        children: [
                          Icon(Icons.hourglass_top_rounded, color: p.yellow, size: 17),
                          const SizedBox(width: 6),
                          Text(
                            _pendingLogin != null && _pendingLogin!.isNotEmpty
                                ? '@$_pendingLogin 승인 대기 중'
                                : '운영자 승인 대기 중',
                            style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w800),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6),
                    ],
                    Text(_error ?? '오류가 발생했습니다.', style: TextStyle(color: p.fg, fontSize: 13)),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              if (_needsSetup)
                SizedBox(
                  width: double.infinity,
                  height: 48,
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
      ),
    );
  }
}
