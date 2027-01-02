import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import '../api_client.dart';
import '../app_controller.dart';
import '../biometric_lock.dart';
import '../desktop_platform.dart';
import '../e2ee_v2.dart';
import '../models.dart';
import '../theme.dart';
import 'media_studio_viewer.dart';

/// Immutable origin context captured once when [CanvasStudioScreen] opens so later
/// session switches cannot misroute canvas mutations or composer handoffs.
class CanvasOriginSnapshot {
  const CanvasOriginSnapshot({
    required this.studio,
    required this.cwd,
    required this.canvasId,
  });

  final StudioOriginSnapshot studio;
  final String cwd;
  final String canvasId;

  GatewayProfile get profile => studio.profile;
  String get address => studio.address;
  bool get demoMode => studio.demoMode;

  factory CanvasOriginSnapshot.capture(
    HerdrAppController controller, {
    String? canvasId,
    String? cwd,
  }) =>
      CanvasOriginSnapshot(
        studio: StudioOriginSnapshot.capture(controller),
        cwd: (cwd ?? controller.activeSession?.cwd ?? '').trim(),
        canvasId: (canvasId ?? '').trim(),
      );

  bool matches(HerdrAppController controller) => studio.matches(controller);
}

/// Pure-Dart handler for the `GildCanvasBridge` WebView JavaScriptChannel.
/// Strictly allowlists `/api/canvas` and `/api/canvas/*` routes, forwards GET/POST
/// (and DELETE for `/api/canvas/approvers/*`) through [HerdrTransport] (transparently
/// using E2EE v2 `/api/e2ee/rpc` on remote hosts), injects workspace `cwd`, handles
/// `send_to_chat` composer handoffs, and bridges hardware biometric approval signing.
class CanvasBridgeHandler {
  CanvasBridgeHandler({
    required this.transport,
    required this.profile,
    this.cwd = '',
    this.isOriginValid,
    this.onSendToChat,
    this.onReply,
    BiometricLockChannel? biometricChannel,
  }) : biometricChannel = biometricChannel ?? const BiometricLockChannel();

  final HerdrTransport transport;
  final GatewayProfile profile;
  final String cwd;
  final bool Function()? isOriginValid;
  final void Function(String text, {bool closeAfterSend})? onSendToChat;
  final Future<void> Function(Map<String, dynamic> reply)? onReply;
  final BiometricLockChannel biometricChannel;

  static String? normalizeCanvasPath(String rawPath) {
    final trimmed = rawPath.trim();
    if (trimmed.isEmpty) return null;
    if (trimmed.contains('\\') ||
        trimmed.contains('\u0000') ||
        trimmed.contains('://') ||
        trimmed.contains('#')) {
      return null;
    }
    if (trimmed.startsWith('//') || !trimmed.startsWith('/')) {
      return null;
    }

    final qIdx = trimmed.indexOf('?');
    final rawPathOnly = qIdx >= 0 ? trimmed.substring(0, qIdx) : trimmed;
    final rawQuery = qIdx >= 0 ? trimmed.substring(qIdx + 1) : '';

    String decodedOnce;
    String decodedTwice;
    try {
      decodedOnce = Uri.decodeFull(rawPathOnly);
      decodedTwice = Uri.decodeFull(decodedOnce);
    } catch (_) {
      return null;
    }

    for (final candidate in [rawPathOnly, decodedOnce, decodedTwice]) {
      if (candidate.contains('\\') ||
          candidate.contains('\u0000') ||
          candidate.contains('..')) {
        return null;
      }
    }

    final segments = rawPathOnly.split('/').skip(1).toList();
    for (final seg in segments) {
      if (seg.isEmpty) return null;
      String decSeg;
      try {
        decSeg = Uri.decodeComponent(seg);
      } catch (_) {
        return null;
      }
      if (decSeg == '.' ||
          decSeg == '..' ||
          decSeg.contains('/') ||
          decSeg.contains('\\') ||
          decSeg.contains('\u0000')) {
        return null;
      }
    }

    final String normalizedPath;
    if (rawPathOnly == '/api/canvas' || rawPathOnly.startsWith('/api/canvas/')) {
      normalizedPath = rawPathOnly;
    } else if (rawPathOnly == '/canvas' || rawPathOnly.startsWith('/canvas/')) {
      normalizedPath = '/api$rawPathOnly';
    } else {
      return null;
    }

    return rawQuery.isEmpty ? normalizedPath : '$normalizedPath?$rawQuery';
  }

  static String withCwdQuery(String normalizedPath, String cwd) {
    final cleanCwd = cwd.trim();
    if (cleanCwd.isEmpty) return normalizedPath;
    final uri = Uri.parse('http://canvas.local$normalizedPath');
    if ((uri.queryParameters['cwd'] ?? '').trim().isNotEmpty) {
      return normalizedPath;
    }
    final params = Map<String, String>.from(uri.queryParameters)
      ..['cwd'] = cleanCwd;
    final encoded = Uri(queryParameters: params).query;
    return '${uri.path}?$encoded';
  }

  static bool isApproverRevokePath(String normalizedPath) {
    final qIdx = normalizedPath.indexOf('?');
    final pathOnly = qIdx >= 0 ? normalizedPath.substring(0, qIdx) : normalizedPath;
    if (!pathOnly.startsWith('/api/canvas/approvers/')) return false;
    final credId = pathOnly.substring('/api/canvas/approvers/'.length);
    return credId.isNotEmpty && !credId.contains('/');
  }

  static bool isSendToChatPath(String normalizedPath) {
    final qIdx = normalizedPath.indexOf('?');
    final pathOnly = qIdx >= 0 ? normalizedPath.substring(0, qIdx) : normalizedPath;
    if (pathOnly == '/api/canvas/send-to-chat') return true;
    if (!pathOnly.startsWith('/api/canvas/') || !pathOnly.endsWith('/send-to-chat')) {
      return false;
    }
    final middle = pathOnly.substring('/api/canvas/'.length, pathOnly.length - '/send-to-chat'.length);
    return middle.isNotEmpty && !middle.contains('/');
  }

  static String formatCanvasDeltaText(String rawText, {String canvasId = ''}) {
    final trimmed = rawText.trim();
    if (trimmed.isEmpty) {
      final cleanId = canvasId.trim();
      return cleanId.isNotEmpty ? '[Canvas Delta] $cleanId' : '[Canvas Delta]';
    }
    if (trimmed.startsWith('[Canvas Delta]')) return trimmed;
    return '[Canvas Delta] $trimmed';
  }

  static String buildReceiveScript(Map<String, dynamic> reply) =>
      'window.__gildCanvasReceive && window.__gildCanvasReceive(${jsonEncode(reply)});';

  static String _hexColor(Color c) {
    final argb = c.toARGB32();
    final rgb = (argb & 0x00FFFFFF).toRadixString(16).padLeft(6, '0').toUpperCase();
    return '#$rgb';
  }

  static Map<String, String> buildThemeTokens(HerdrPalette p, Brightness brightness) {
    final dark = brightness == Brightness.dark;
    final greenSoft = Color.alphaBlend(p.green.withValues(alpha: dark ? 0.16 : 0.12), p.surface);
    final amberSoft = Color.alphaBlend(p.yellow.withValues(alpha: dark ? 0.18 : 0.14), p.surface);
    return {
      'scheme': dark ? 'dark' : 'light',
      'ground': _hexColor(p.bg),
      'chrome': _hexColor(p.chrome),
      'panel': _hexColor(p.surface),
      'border': _hexColor(p.hairline),
      'borderStrong': _hexColor(p.border),
      'ink': _hexColor(p.fg),
      'ink2': _hexColor(p.muted),
      'inkMuted': _hexColor(p.dim),
      'emerald': _hexColor(p.green),
      'emeraldFill': _hexColor(p.accent),
      'emeraldHover': _hexColor(p.accent),
      'emeraldSoft': _hexColor(greenSoft),
      'emeraldInk': _hexColor(p.green),
      'amber': _hexColor(p.yellow),
      'amberSoft': _hexColor(amberSoft),
      'danger': _hexColor(p.red),
      'white': '#FFFFFF',
    };
  }

  static String buildInitialConfigScript({
    required String canvasId,
    required String cwd,
    String mode = 'hybrid',
    String avatarBaseUrl = '../avatars',
    Map<String, String>? theme,
  }) {
    final cfg = <String, dynamic>{
      'avatarBaseUrl': avatarBaseUrl,
      'canvasId': canvasId,
      'cwd': cwd,
      'mode': mode,
      'transport': 'bridge',
      if (theme != null && theme.isNotEmpty) 'theme': theme,
    };
    final encoded = jsonEncode(cfg);
    return '(function(){'
        'var cfg=$encoded;'
        'window.__GILD_CANVAS_CONFIG__=cfg;'
        'var el=document.getElementById("studio-config");'
        'if(el){el.textContent=JSON.stringify(cfg);}'
        'if(typeof window.__gildCanvasApplyConfig==="function"){window.__gildCanvasApplyConfig(cfg);}'
        'var tab=document.querySelector(".mode-tab[data-mode=\\"" + cfg.mode + "\\"]");'
        'if(tab&&tab.getAttribute("aria-selected")!=="true"){tab.click();}'
        '})();';
  }

  Future<Map<String, dynamic>> _emitReply(
    String reqId,
    Map<String, dynamic> payload,
  ) async {
    final reply = <String, dynamic>{
      if (reqId.isNotEmpty) 'id': reqId,
      if (reqId.isNotEmpty) 'reqId': reqId,
      ...payload,
    };
    if (onReply != null) {
      await onReply!(reply);
    }
    return reply;
  }

  Future<Map<String, dynamic>> handleMessage(String raw) async {
    String reqId = '';
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) {
        return _emitReply('', const {
          'ok': false,
          'code': 'INVALID_JSON',
          'error': 'INVALID_JSON',
        });
      }
      final msg = Map<String, dynamic>.from(decoded);
      final rawId = msg['id'] ?? msg['reqId'];
      reqId = rawId == null ? '' : '$rawId'.trim();

      if (isOriginValid != null && !isOriginValid!()) {
        return _emitReply(reqId, const {
          'ok': false,
          'code': 'ORIGIN_CHANGED',
          'error': 'ORIGIN_CHANGED',
        });
      }

      final type = '${msg['type'] ?? ''}'.trim().toLowerCase();
      if (type == 'send_to_chat' || type == 'canvas.send_to_chat') {
        final rawText = '${msg['summary'] ?? msg['text'] ?? ''}';
        final cid = '${msg['canvasId'] ?? ''}';
        final formatted = formatCanvasDeltaText(rawText, canvasId: cid);
        final closeAfter = msg['closeAfterSend'] == true;
        onSendToChat?.call(formatted, closeAfterSend: closeAfter);
        return _emitReply(reqId, {
          'ok': true,
          'data': {'ok': true, 'quoted': formatted},
        });
      }

      if (type == 'enroll_approval_key' || type == 'canvas.enroll_approval_key') {
        final challenge = '${msg['challenge'] ?? ''}'.trim();
        if (challenge.isEmpty) {
          return _emitReply(reqId, const {
            'ok': false,
            'code': 'MISSING_CHALLENGE',
            'error': 'MISSING_CHALLENGE',
          });
        }
        final principalId = '${msg['principalId'] ?? ''}'.trim();
        final rawTag = '${msg['keyTag'] ?? ''}'.trim();
        final rawReason = '${msg['reason'] ?? ''}'.trim();
        final enrolled = await biometricChannel.enrollApprovalKey(
          keyTag: rawTag.isEmpty ? null : rawTag,
          challenge: challenge,
          principalId: principalId,
          reason: rawReason.isEmpty
              ? '고위험 워크플로 승인용 하드웨어 생체 서명 키를 등록합니다.'
              : rawReason,
        );
        if (!enrolled.ok ||
            enrolled.credentialId.isEmpty ||
            enrolled.publicKeySpkiPem.isEmpty ||
            enrolled.enrollmentSignature.trim().isEmpty) {
          return _emitReply(reqId, {
            'ok': false,
            'code': 'BIOMETRIC_ENROLL_FAILED',
            'error': enrolled.error.isNotEmpty
                ? enrolled.error
                : 'BIOMETRIC_ENROLL_FAILED',
          });
        }
        return _emitReply(reqId, {
          'ok': true,
          'data': {
            'credentialId': enrolled.credentialId,
            'platform': enrolled.platform,
            'publicKeySpkiPem': enrolled.publicKeySpkiPem,
            'enrollmentSignature': enrolled.enrollmentSignature,
            if (enrolled.attestation != null) 'attestation': enrolled.attestation,
          },
        });
      }

      if (type == 'sign_approval_challenge' ||
          type == 'canvas.sign_approval_challenge') {
        final credId = '${msg['credentialId'] ?? ''}'.trim();
        final payloadCanonical = '${msg['payloadCanonical'] ?? ''}';
        if (credId.isEmpty || payloadCanonical.trim().isEmpty) {
          return _emitReply(reqId, const {
            'ok': false,
            'code': 'BIOMETRIC_SIGN_FAILED',
            'error': 'credentialId and payloadCanonical are required',
          });
        }
        final rawReason = '${msg['reason'] ?? ''}'.trim();
        final signed = await biometricChannel.signApprovalChallenge(
          credentialId: credId,
          payloadCanonical: payloadCanonical,
          reason: rawReason.isEmpty
              ? '워크플로 승인 요청에 하드웨어 생체 서명합니다.'
              : rawReason,
        );
        if (!signed.ok || signed.signatureB64.trim().isEmpty) {
          return _emitReply(reqId, {
            'ok': false,
            'code': 'BIOMETRIC_SIGN_FAILED',
            'error': signed.error.isNotEmpty
                ? signed.error
                : 'BIOMETRIC_SIGN_FAILED',
          });
        }
        return _emitReply(reqId, {
          'ok': true,
          'data': {
            'credentialId':
                signed.credentialId.isNotEmpty ? signed.credentialId : credId,
            'platform': signed.platform,
            'signatureB64': signed.signatureB64,
          },
        });
      }

      if (type == 'revoke_approval_key' ||
          type == 'canvas.revoke_approval_key') {
        final credId = '${msg['credentialId'] ?? ''}'.trim();
        if (credId.isEmpty) {
          return _emitReply(reqId, const {
            'ok': false,
            'code': 'BIOMETRIC_REVOKE_FAILED',
            'error': 'credentialId is required',
          });
        }
        final revoked = await biometricChannel.revokeApprovalKey(
          credentialId: credId,
        );
        if (!revoked.ok) {
          return _emitReply(reqId, {
            'ok': false,
            'code': 'BIOMETRIC_REVOKE_FAILED',
            'error': revoked.error.isNotEmpty
                ? revoked.error
                : 'BIOMETRIC_REVOKE_FAILED',
          });
        }
        return _emitReply(reqId, {
          'ok': true,
          'data': {'ok': true, 'credentialId': credId},
        });
      }

      final rawPath = '${msg['path'] ?? ''}';
      final normalizedPath = normalizeCanvasPath(rawPath);
      if (normalizedPath == null) {
        return _emitReply(reqId, const {
          'ok': false,
          'code': 'FORBIDDEN_PATH',
          'error': 'FORBIDDEN_PATH',
        });
      }

      final method = '${msg['method'] ?? ''}'.trim().toUpperCase();
      if (method == 'POST' && isSendToChatPath(normalizedPath)) {
        final rawBody = msg['body'];
        final bodyMap = rawBody is Map
            ? Map<String, dynamic>.from(rawBody)
            : const <String, dynamic>{};
        final rawText = '${bodyMap['summary'] ?? bodyMap['text'] ?? ''}';
        final cid = '${bodyMap['canvasId'] ?? ''}';
        final formatted = formatCanvasDeltaText(rawText, canvasId: cid);
        final closeAfter = bodyMap['closeAfterSend'] == true;
        onSendToChat?.call(formatted, closeAfterSend: closeAfter);
        return _emitReply(reqId, {
          'ok': true,
          'data': {'ok': true, 'quoted': formatted},
        });
      }

      if (method == 'DELETE') {
        if (!isApproverRevokePath(normalizedPath)) {
          return _emitReply(reqId, const {
            'ok': false,
            'code': 'METHOD_NOT_ALLOWED',
            'error': 'METHOD_NOT_ALLOWED',
          });
        }
        final pathWithCwd = withCwdQuery(normalizedPath, cwd);
        final data = await transport.deleteJson(profile, pathWithCwd);
        return _emitReply(reqId, {'ok': true, 'data': data});
      }

      if (method != 'GET' && method != 'POST') {
        return _emitReply(reqId, const {
          'ok': false,
          'code': 'METHOD_NOT_ALLOWED',
          'error': 'METHOD_NOT_ALLOWED',
        });
      }

      final pathWithCwd = withCwdQuery(normalizedPath, cwd);
      if (method == 'GET') {
        final data = await transport.getJson(profile, pathWithCwd);
        return _emitReply(reqId, {'ok': true, 'data': data});
      }

      final rawBody = msg['body'];
      final Map<String, dynamic> bodyMap;
      if (rawBody == null) {
        bodyMap = const <String, dynamic>{};
      } else if (rawBody is Map) {
        bodyMap = Map<String, dynamic>.from(rawBody);
      } else {
        return _emitReply(reqId, const {
          'ok': false,
          'code': 'INVALID_BODY',
          'error': 'INVALID_BODY',
        });
      }

      final data = await transport.postJson(profile, pathWithCwd, bodyMap);
      return _emitReply(reqId, {'ok': true, 'data': data});
    } on E2eeV2Exception catch (err) {
      return _emitReply(reqId, {
        'ok': false,
        'code': err.code,
        'error': err.message,
        if (err.statusCode != null) 'status': err.statusCode,
      });
    } catch (err) {
      return _emitReply(reqId, {
        'ok': false,
        'code': 'RPC_ERROR',
        'error': '$err',
      });
    }
  }
}

class CanvasStudioScreen extends StatefulWidget {
  const CanvasStudioScreen({
    super.key,
    required this.controller,
    this.origin,
    this.canvasId,
    this.cwd,
    this.transport,
    this.biometricChannel,
    this.onClose,
  });

  final HerdrAppController controller;
  final CanvasOriginSnapshot? origin;
  final String? canvasId;
  final String? cwd;
  final HerdrTransport? transport;
  final BiometricLockChannel? biometricChannel;
  final VoidCallback? onClose;

  static MaterialPageRoute<void> route(
    HerdrAppController controller, {
    String? canvasId,
    String? cwd,
  }) {
    final snapshot = CanvasOriginSnapshot.capture(
      controller,
      canvasId: canvasId,
      cwd: cwd,
    );
    return MaterialPageRoute<void>(
      builder: (_) => CanvasStudioScreen(
        controller: controller,
        origin: snapshot,
        canvasId: snapshot.canvasId,
        cwd: snapshot.cwd,
      ),
    );
  }

  @override
  State<CanvasStudioScreen> createState() => _CanvasStudioScreenState();
}

class _CanvasStudioScreenState extends State<CanvasStudioScreen> {
  static const String _kCanvasAssetPath = 'assets/canvas/canvas.html';

  WebViewController? _web;
  bool _loading = true;
  bool _ioOpen = false;
  String? _error;
  String _lastThemeSig = '';
  final TextEditingController _quickReplyCtrl = TextEditingController();
  late final CanvasOriginSnapshot _origin;
  late final CanvasBridgeHandler _bridge;

  @override
  void dispose() {
    _quickReplyCtrl.dispose();
    super.dispose();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final web = _web;
    if (web == null) return;
    final p = HerdrPalette.of(context);
    final br = Theme.of(context).brightness;
    final tokens = CanvasBridgeHandler.buildThemeTokens(p, br);
    final sig = '${tokens['scheme']}|${tokens['ground']}|${tokens['emeraldFill']}';
    if (sig != _lastThemeSig) {
      _lastThemeSig = sig;
      web.setBackgroundColor(p.bg);
      web.runJavaScript('window.__gildCanvasApplyTheme && window.__gildCanvasApplyTheme(${jsonEncode(tokens)});');
    }
  }

  bool get _hasNativeWebView => WebViewPlatform.instance != null;

  bool _isOriginCurrent() => _origin.matches(widget.controller);

  @override
  void initState() {
    super.initState();
    _origin = widget.origin ??
        CanvasOriginSnapshot.capture(
          widget.controller,
          canvasId: widget.canvasId,
          cwd: widget.cwd,
        );
    _bridge = CanvasBridgeHandler(
      transport: widget.transport ??
          (_origin.demoMode
              ? DemoHerdrTransport()
              : widget.controller.liveTransport),
      profile: _origin.profile,
      cwd: _origin.cwd,
      isOriginValid: _isOriginCurrent,
      onSendToChat: _handleSendToChat,
      onReply: _sendReplyToWebView,
      biometricChannel: widget.biometricChannel,
    );
    if (_hasNativeWebView) {
      _bootCanvasWebView();
    } else {
      _loading = false;
    }
  }

  Future<void> _sendReplyToWebView(Map<String, dynamic> reply) async {
    final web = _web;
    if (web == null || !mounted) return;
    try {
      await web
          .runJavaScript(CanvasBridgeHandler.buildReceiveScript(reply))
          .timeout(const Duration(seconds: 3));
    } catch (_) {}
  }

  void _handleSendToChat(String text, {bool closeAfterSend = false}) {
    if (!mounted || !_isOriginCurrent()) return;
    widget.controller.quoteIntoComposer(text);
    HapticFeedback.mediumImpact();
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      const SnackBar(
        content: Text('캔버스 변경 요약이 채팅 컴포저에 추가되었습니다'),
        duration: Duration(seconds: 2),
      ),
    );
    if (closeAfterSend) {
      if (widget.onClose != null) {
        widget.onClose!();
      } else {
        Navigator.of(context).maybePop();
      }
    }
  }

  Future<void> _bootCanvasWebView() async {
    if (!isEmbeddedWebViewSupported) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = '현재 OS에서는 내장 웹뷰 대신 우측 Factory 2D 파이프라인 캔버스를 사용하세요.';
        });
      }
      return;
    }
    final ctrl = WebViewController();
    ctrl
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(mounted ? HerdrPalette.of(context).bg : const Color(0xFF090A0D))
      ..addJavaScriptChannel(
        'GildCanvasBridge',
        onMessageReceived: (msg) => _bridge.handleMessage(msg.message),
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (req) {
            final url = req.url;
            final isLocalAsset = url.startsWith('file://') || url == 'about:blank';
            return isLocalAsset
                ? NavigationDecision.navigate
                : NavigationDecision.prevent;
          },
          onPageFinished: (_) async {
            if (!mounted) return;
            final p = HerdrPalette.of(context);
            final themeTokens = CanvasBridgeHandler.buildThemeTokens(p, Theme.of(context).brightness);
            _lastThemeSig = '${themeTokens['scheme']}|${themeTokens['ground']}|${themeTokens['emeraldFill']}';
            final cfgJs = CanvasBridgeHandler.buildInitialConfigScript(
              canvasId: _origin.canvasId,
              cwd: _origin.cwd,
              mode: 'hybrid',
              avatarBaseUrl: '../avatars',
              theme: themeTokens,
            );
            try {
              await ctrl
                  .runJavaScript(cfgJs)
                  .timeout(const Duration(seconds: 3));
            } catch (_) {}
            if (mounted) setState(() => _loading = false);
          },
          onWebResourceError: (err) {
            if (err.isForMainFrame == false || !mounted) return;
            setState(() {
              _loading = false;
              _error = err.description;
            });
          },
        ),
      );

    await ctrl.loadFlutterAsset(_kCanvasAssetPath);
    if (!mounted) return;
    setState(() => _web = ctrl);
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isE2ee = !_origin.demoMode && widget.controller.isE2eeMediaActive;
    final badge = _origin.demoMode
        ? 'OFFLINE DEMO'
        : (isE2ee ? 'E2EE v2' : 'OFFLINE BRIDGE');

    return Scaffold(
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.chrome,
        foregroundColor: p.fg,
        elevation: 0,
        titleSpacing: 8,
        title: Row(
          children: [
            Flexible(
              child: Text(
                _origin.canvasId.isNotEmpty
                    ? 'Gild Canvas · ${_origin.canvasId}'
                    : 'Gild Canvas Studio',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: p.fg,
                  fontSize: 15,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              decoration: BoxDecoration(
                color: p.green.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(4),
                border: Border.all(color: p.green.withValues(alpha: 0.4)),
              ),
              child: Text(
                badge,
                style: TextStyle(
                  color: p.green,
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
        ),
        actions: [
          if (!_origin.demoMode && widget.controller.activeSession != null)
            IconButton(
              key: const Key('canvas-studio-io-toggle'),
              tooltip: _ioOpen ? '하단 결과·입력 숨기기' : '하단 결과·입력 열기',
              onPressed: () => setState(() => _ioOpen = !_ioOpen),
              icon: Icon(
                Icons.chat_bubble_outline_rounded,
                size: 18,
                color: _ioOpen ? p.accent : p.muted,
              ),
            ),
          if (_web != null)
            IconButton(
              tooltip: '다시 로드',
              onPressed: () {
                setState(() {
                  _loading = true;
                  _error = null;
                });
                _web!.loadFlutterAsset(_kCanvasAssetPath);
              },
              icon: const Icon(Icons.refresh_rounded, size: 19),
            ),
        ],
      ),
      bottomNavigationBar: (_ioOpen && !_origin.demoMode && widget.controller.activeSession != null)
          ? _buildLiveReplyDock(p)
          : null,
      body: _web != null
          ? Stack(
              key: const Key('canvas-studio-webview-pane'),
              children: [
                Positioned.fill(child: WebViewWidget(controller: _web!)),
                if (_loading)
                  Positioned(
                    top: 0,
                    left: 0,
                    right: 0,
                    child: LinearProgressIndicator(
                      minHeight: 2,
                      color: p.accent,
                      backgroundColor: p.hairline,
                    ),
                  ),
                if (_error != null)
                  Positioned(
                    left: 12,
                    right: 12,
                    bottom: 12,
                    child: Container(
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: p.surface,
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: p.red),
                      ),
                      child: Text(
                        '캔버스 로드 오류: $_error',
                        style: TextStyle(color: p.fg, fontSize: 12),
                      ),
                    ),
                  ),
              ],
            )
          : Center(
              key: const Key('canvas-studio-headless-fallback'),
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.account_tree_rounded, size: 42, color: p.accent),
                    const SizedBox(height: 10),
                    Text(
                      'Gild Canvas Studio',
                      style: TextStyle(
                        color: p.fg,
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'OmO DAG × AGY Swarm 오프라인 캔버스 ($badge)',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: p.muted, fontSize: 12),
                    ),
                    if (_origin.cwd.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        _origin.cwd,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.dim, fontSize: 11),
                      ),
                    ],
                  ],
                ),
              ),
            ),
    );
  }

  Widget _buildLiveReplyDock(HerdrPalette p) {
    final c = widget.controller;
    final session = c.activeSession;
    final latestAgent = c.turns.reversed.where((t) => t.role == 'agent' && t.text.trim().isNotEmpty).firstOrNull;
    final preview = latestAgent?.text.trim().replaceAll(RegExp(r'\s+'), ' ') ?? '${session?.effectiveName ?? '에이전트'}의 최신 응답이 표시됩니다.';
    Future<void> submit() async {
      final text = _quickReplyCtrl.text.trim();
      if (text.isEmpty || !_isOriginCurrent()) return;
      _quickReplyCtrl.clear();
      await c.sendMessage(text, _origin.address);
      if (mounted) setState(() {});
    }
    return SafeArea(
      top: false,
      child: Container(
        key: const Key('canvas-studio-live-dock'),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        decoration: BoxDecoration(
          color: p.chrome,
          border: Border(top: BorderSide(color: p.hairline)),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.bolt_rounded, size: 13, color: session?.status == 'working' ? p.yellow : p.green),
                const SizedBox(width: 5),
                Expanded(
                  child: Text(
                    preview,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.muted, fontSize: 12),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Container(
              padding: const EdgeInsets.fromLTRB(12, 2, 4, 2),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: p.border),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _quickReplyCtrl,
                      minLines: 1,
                      maxLines: 2,
                      textInputAction: TextInputAction.send,
                      onSubmitted: (_) => submit(),
                      style: TextStyle(color: p.fg, fontSize: 14),
                      decoration: InputDecoration(
                        hintText: '${session?.effectiveName ?? '에이전트'}에게 바로 답장…',
                        hintStyle: TextStyle(color: p.dim, fontSize: 13),
                        border: InputBorder.none,
                        isDense: true,
                      ),
                    ),
                  ),
                  IconButton(
                    key: const Key('canvas-studio-quick-send'),
                    visualDensity: VisualDensity.compact,
                    onPressed: submit,
                    icon: Icon(Icons.arrow_upward_rounded, size: 18, color: p.accent),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
