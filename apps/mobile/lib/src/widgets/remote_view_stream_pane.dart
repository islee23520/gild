import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';
import '../app_controller.dart';
import '../desktop_platform.dart';
import '../theme.dart';

class RemoteViewStreamPane extends StatefulWidget {
  const RemoteViewStreamPane({
    super.key,
    required this.controller,
    this.machine,
    required this.label,
    required this.onFallbackSnapshot,
  });

  final HerdrAppController controller;
  final String? machine;
  final String label;
  final VoidCallback onFallbackSnapshot;

  @override
  State<RemoteViewStreamPane> createState() => _RemoteViewStreamPaneState();
}

class _RemoteViewStreamPaneState extends State<RemoteViewStreamPane> {
  WebViewController? _web;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _boot();
  }

  @override
  void didUpdateWidget(covariant RemoteViewStreamPane oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.machine != widget.machine) {
      setState(() {
        _web = null;
        _loading = true;
        _error = null;
      });
      _boot();
    }
  }

  Future<void> _boot() async {
    if (!isEmbeddedWebViewSupported) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = '이 OS에서는 스냅샷 스트림 모드로 자동 전환됩니다.';
        });
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) widget.onFallbackSnapshot();
        });
      }
      return;
    }
    try {
      final c = widget.controller;
      final profile = c.activeProfile;
      final base = profile.cleanBaseUrl;
      if (base.isEmpty) {
        if (mounted) setState(() { _loading = false; _error = '연결된 릴레이 서버 주소가 없습니다.'; });
        return;
      }
      final ticket = await c.refreshMediaTicket();
      if (!mounted) return;
      final mach = (widget.machine ?? '').trim();
      final qp = <String, String>{
        if (mach.isNotEmpty) 'machine': mach,
        'label': widget.label,
        'mobile': '1',
        'touchMode': 'trackpad',
        'maxWidth': '1920',
        'fps': '60',
        'bitrate': '10000',
        if (ticket != null && ticket.isNotEmpty) 'ticket': ticket,
      };
      final uri = Uri.parse('$base/api/remote-view/viewer').replace(queryParameters: qp);
      final tok = profile.token.trim();
      final headers = tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
      final allowedOrigin = '${uri.scheme}://${uri.authority}';

      final ctrl = WebViewController()
        ..setJavaScriptMode(JavaScriptMode.unrestricted)
        ..setBackgroundColor(const Color(0xFF090B10))
        ..setNavigationDelegate(
          NavigationDelegate(
            onNavigationRequest: (req) {
              final target = Uri.tryParse(req.url);
              if (target == null) return NavigationDecision.prevent;
              final sameOrigin = '${target.scheme}://${target.authority}' == allowedOrigin;
              final allowedPath = target.path.contains('/api/remote-view/viewer');
              return (sameOrigin && allowedPath) ? NavigationDecision.navigate : NavigationDecision.prevent;
            },
            onPageFinished: (_) {
              if (mounted) setState(() => _loading = false);
            },
            onWebResourceError: (err) {
              if (err.isForMainFrame == false || !mounted) return;
              setState(() {
                _loading = false;
                _error = err.description.isNotEmpty ? err.description : '60fps 스트림 뷰어 로드 실패';
              });
            },
          ),
        );
      await ctrl.loadRequest(uri, headers: headers);
      if (mounted) setState(() => _web = ctrl);
    } catch (err) {
      if (mounted) setState(() { _loading = false; _error = '$err'; });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.wifi_off_rounded, size: 28, color: p.red),
              const SizedBox(height: 10),
              Text('60fps 스트림을 열지 못했습니다', style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: p.muted, fontSize: 12)),
              const SizedBox(height: 14),
              Wrap(
                spacing: 8,
                children: [
                  FilledButton.icon(
                    onPressed: () {
                      setState(() { _loading = true; _error = null; });
                      _boot();
                    },
                    icon: const Icon(Icons.refresh_rounded, size: 15),
                    label: const Text('다시 연결'),
                  ),
                  OutlinedButton.icon(
                    onPressed: widget.onFallbackSnapshot,
                    icon: const Icon(Icons.photo_outlined, size: 15),
                    label: const Text('스냅샷 모드'),
                  ),
                ],
              ),
            ],
          ),
        ),
      );
    }
    return Stack(
      children: [
        if (_web != null) Positioned.fill(child: WebViewWidget(controller: _web!)),
        if (_loading || _web == null)
          Positioned.fill(
            child: Container(
              color: const Color(0xFF090B10),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    CircularProgressIndicator(strokeWidth: 2.2, color: p.accent),
                    const SizedBox(height: 10),
                    Text('${widget.label} 60fps 스트림 연결 중…', style: TextStyle(color: p.muted, fontSize: 12.5)),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}
