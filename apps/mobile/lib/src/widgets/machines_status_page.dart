import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../theme.dart';
import 'auth_devices_sheet.dart';
import 'launch_sheet.dart';
import 'machine_metrics_card.dart';
import 'remote_view_page.dart';

String formatTrafficBytes(num? raw) {
  final n = (raw ?? 0).toDouble();
  if (n <= 0) return '0 B';
  if (n < 1024) return '${n.round()} B';
  if (n < 1024 * 1024) return '${(n / 1024).toStringAsFixed(1)} KB';
  if (n < 1024 * 1024 * 1024) return '${(n / (1024 * 1024)).toStringAsFixed(1)} MB';
  if (n < 1024 * 1024 * 1024 * 1024) return '${(n / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
  return '${(n / (1024 * 1024 * 1024 * 1024)).toStringAsFixed(2)} TB';
}

({String label, String uri, String host})? resolveMobileNativeRemote(Map<String, dynamic> m) {
  if (m['isSelf'] == true) return null;
  final metrics = m['metrics'] is Map ? Map<String, dynamic>.from(m['metrics'] as Map) : const <String, dynamic>{};
  final rawPlat = '${metrics['platform'] ?? ''}'.toLowerCase();
  final osStr = '${metrics['os'] ?? ''}'.toLowerCase();
  final plat = rawPlat.isNotEmpty
      ? rawPlat
      : (osStr.contains('mac') || osStr.contains('darwin')
          ? 'darwin'
          : (osStr.contains('win') ? 'windows' : (osStr.contains('linux') ? 'linux' : '')));
  final rawHost = '${metrics['tailscaleIp'] ?? ''}'.trim().isNotEmpty
      ? '${metrics['tailscaleIp']}'.trim()
      : ('${metrics['ip'] ?? ''}'.trim().isNotEmpty ? '${metrics['ip']}'.trim() : '${m['host'] ?? ''}'.trim());
  final host = rawHost.replaceAll(RegExp(r'[^A-Za-z0-9._:-]'), '');
  if (host.isEmpty) return null;
  if (plat == 'darwin') return (label: '화면 공유', uri: 'vnc://$host', host: host);
  if (plat == 'windows') return (label: 'RDP', uri: 'rdp://full%20address=s:${Uri.encodeComponent(host)}', host: host);
  if (plat == 'linux' && metrics['rdpReady'] == true) return (label: 'RDP', uri: 'rdp://full%20address=s:${Uri.encodeComponent(host)}', host: host);
  if (plat == 'linux' && metrics['vncReady'] == true) return (label: 'VNC', uri: 'vnc://$host', host: host);
  return null;
}

String formatRelativeIso(String? iso) {
  if (iso == null || iso.isEmpty) return '';
  final dt = DateTime.tryParse(iso);
  if (dt == null) return '';
  final diff = DateTime.now().toUtc().difference(dt.toUtc());
  if (diff.isNegative || diff.inSeconds < 60) return '방금';
  if (diff.inMinutes < 60) return '${diff.inMinutes}분 전';
  if (diff.inHours < 24) return '${diff.inHours}시간 전';
  return '${diff.inDays}일 전';
}

Future<void> openMachinesStatusPage(BuildContext context, HerdrAppController controller) {
  return Navigator.of(context).push(
    MaterialPageRoute<void>(builder: (_) => MachinesStatusPage(controller: controller)),
  );
}

class MachinesStatusPage extends StatefulWidget {
  const MachinesStatusPage({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<MachinesStatusPage> createState() => _MachinesStatusPageState();
}

class _MachinesStatusPageState extends State<MachinesStatusPage> {
  Map<String, dynamic>? _data;
  bool _loading = true;
  String? _error;
  bool _showRevoked = false;

  @override
  void initState() {
    super.initState();
    _load(force: false);
  }

  Future<void> _load({required bool force}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.controller.fetchMachinesStatus(force: force);
      if (mounted) setState(() { _data = res; _loading = false; });
    } catch (err) {
      if (mounted) setState(() { _error = '$err'; _loading = false; });
    }
  }

  (String, Color) _lineStyle(HerdrPalette p, String line) {
    switch (line.toLowerCase()) {
      case 'self': return ('본인 (로컬)', p.green);
      case 'connected': return ('연결됨', p.green);
      case 'connecting': return ('연결 중', p.yellow);
      case 'absent': return ('오프라인', p.dim);
      case 'unreachable': return ('연결 불가', p.red);
      case 'hc_missing': return ('hc 미설치', p.red);
      case 'incompatible': return ('버전 불일치', p.red);
      default: return (line.isEmpty ? '알 수 없음' : line, p.dim);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final d = _data ?? const <String, dynamic>{};
    final uplink = d['uplink'] is Map ? Map<String, dynamic>.from(d['uplink'] as Map) : const <String, dynamic>{};
    final summary = d['summary'] is Map ? Map<String, dynamic>.from(d['summary'] as Map) : const <String, dynamic>{};
    final traffic = d['todayTraffic'] is Map ? Map<String, dynamic>.from(d['todayTraffic'] as Map) : const <String, dynamic>{};
    final machines = (d['machines'] is List ? d['machines'] as List : const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final devices = (d['devices'] is List ? d['devices'] as List : const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final revoked = (d['revoked'] is List ? d['revoked'] as List : const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final uplinkState = '${uplink['state'] ?? (d['hostAvailable'] == true ? 'unknown' : 'local-only')}';
    final relayHost = '${d['relayUrl'] ?? ''}'.replaceFirst(RegExp(r'^(wss?|https?)://'), '').replaceFirst(RegExp(r'/.*$'), '');

    return Scaffold(
      key: const Key('machines-status-page'),
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.chrome,
        foregroundColor: p.fg,
        elevation: 0,
        title: const Text('머신 · 메시 연결 상태', style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700)),
        actions: [
          IconButton(
            tooltip: '새로고침',
            onPressed: _loading ? null : () => _load(force: true),
            icon: _loading
                ? SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: p.accent))
                : Icon(Icons.refresh_rounded, color: p.muted),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => _load(force: true),
        child: ListView(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 28),
          children: [
            Row(
              children: [
                Expanded(child: _statBox(p, 'RELAY UPLINK', uplinkState == 'up' ? '연결됨' : (uplinkState == 'local-only' ? '로컬 전용' : uplinkState), relayHost.isNotEmpty ? '$relayHost · ${formatRelativeIso('${uplink['since'] ?? ''}')}' : '${d['hostVersion'] ?? 'doriface-host'}', uplinkState == 'up' ? p.green : p.yellow)),
                const SizedBox(width: 8),
                Expanded(child: _statBox(p, 'MESH', '${summary['connected'] ?? machines.length} / ${summary['total'] ?? machines.length} 연결', '에이전트 ${summary['activeAgents'] ?? 0} · 오늘 ↓${formatTrafficBytes(traffic['received'] as num?)}', (summary['issues'] ?? 0) > 0 ? p.red : p.accent)),
              ],
            ),
            if (_error != null)
              Container(
                margin: const EdgeInsets.only(top: 10),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: p.red.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10), border: Border.all(color: p.red.withValues(alpha: 0.45))),
                child: Text(_error!, style: TextStyle(color: p.red, fontSize: 12)),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(2, 14, 2, 6),
              child: Row(
                children: [
                  Text('연결된 머신 (${machines.length})', style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w700)),
                  const Spacer(),
                  if ('${d['hcVersion'] ?? ''}'.isNotEmpty) Text('${d['hcVersion']}', style: TextStyle(color: p.dim, fontSize: 11)),
                ],
              ),
            ),
            for (final m in machines) _machineCard(context, p, m),
            Padding(
              padding: const EdgeInsets.fromLTRB(2, 14, 2, 6),
              child: Row(
                children: [
                  Text('페어링된 기기 (${devices.length})', style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w700)),
                  const Spacer(),
                  TextButton.icon(
                    key: const Key('paired_devices_manage_browsers_btn'),
                    style: TextButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      minimumSize: Size.zero,
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    onPressed: () => showAuthDevicesSheet(context, widget.controller, browserOnly: true),
                    icon: Icon(Icons.public_rounded, size: 14, color: p.accent),
                    label: Text('브라우저 연결 관리', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w600)),
                  ),
                ],
              ),
            ),
            if (devices.isNotEmpty) ...[
              for (final dev in devices)
                Container(
                  margin: const EdgeInsets.only(bottom: 6),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
                  child: Row(
                    children: [
                      Icon(Icons.devices_rounded, size: 16, color: p.accent),
                      const SizedBox(width: 8),
                      Expanded(child: Text('${dev['name'] ?? 'Device'}', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600))),
                      Text('${dev['pairedAt'] ?? ''}'.length >= 10 ? '${dev['pairedAt']}'.substring(0, 10) : '', style: TextStyle(color: p.dim, fontSize: 11)),
                    ],
                  ),
                ),
            ],
            if (revoked.isNotEmpty) ...[
              InkWell(
                onTap: () => setState(() => _showRevoked = !_showRevoked),
                borderRadius: BorderRadius.circular(8),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2),
                  child: Row(
                    children: [
                      Icon(_showRevoked ? Icons.expand_more : Icons.chevron_right, size: 16, color: p.dim),
                      const SizedBox(width: 4),
                      Text('폐기된 멤버 (${revoked.length})', style: TextStyle(color: p.dim, fontSize: 11.5, fontWeight: FontWeight.w700)),
                    ],
                  ),
                ),
              ),
              if (_showRevoked)
                for (final r in revoked)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4, left: 6, right: 6),
                    child: Row(
                      children: [
                        Expanded(child: Text('${r['name'] ?? ''}', style: TextStyle(color: p.dim, fontSize: 11.5))),
                        Text('${r['reason'] ?? 'revoke'}', style: TextStyle(color: p.dim, fontSize: 10.5)),
                      ],
                    ),
                  ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _statBox(HerdrPalette p, String label, String val, String sub, Color tone) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(12), border: Border.all(color: p.border)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Container(width: 7, height: 7, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
              const SizedBox(width: 6),
              Text(label, style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w800)),
            ]),
            const SizedBox(height: 5),
            Text(val, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 15, fontWeight: FontWeight.w800)),
            const SizedBox(height: 2),
            Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10.5)),
          ],
        ),
      );

  Widget _machineCard(BuildContext context, HerdrPalette p, Map<String, dynamic> m) {
    final line = '${m['line'] ?? 'unknown'}';
    final (lineLabel, tone) = _lineStyle(p, line);
    final isSelf = m['isSelf'] == true;
    final healthy = line == 'self' || line == 'connected';
    final spaces = (m['spaces'] is List ? m['spaces'] as List : const []).map((e) => '$e').where((e) => e.isNotEmpty).toList();
    final ag = m['agents'] is Map ? Map<String, dynamic>.from(m['agents'] as Map) : const <String, dynamic>{};
    final rx = m['received'] as num?, tx = m['sent'] as num?;
    final syncRel = formatRelativeIso(m['lastSync'] as String?);
    final reason = '${m['lineReason'] ?? ''}'.trim();
    final metrics = m['metrics'] is Map ? Map<String, dynamic>.from(m['metrics'] as Map) : null;
    final meta = [
      if ('${m['host'] ?? ''}'.isNotEmpty && '${m['host']}' != '${m['label']}') '${m['host']}',
      if ('${m['hcVersion'] ?? ''}'.isNotEmpty) 'hc ${m['hcVersion']}',
      if (syncRel.isNotEmpty) '동기화 $syncRel',
      if ((rx ?? 0) > 0 || (tx ?? 0) > 0) '↓${formatTrafficBytes(rx)} ↑${formatTrafficBytes(tx)}',
    ].join(' · ');

    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: isSelf ? p.accent.withValues(alpha: 0.45) : (tone == p.red ? p.red.withValues(alpha: 0.5) : p.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(width: 8, height: 8, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
              const SizedBox(width: 8),
              Expanded(child: Text('${m['label'] ?? 'machine'}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700))),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(color: tone.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(999)),
                child: Text(lineLabel, style: TextStyle(color: tone, fontSize: 10.5, fontWeight: FontWeight.w700)),
              ),
              const SizedBox(width: 5),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(5), border: Border.all(color: p.border)),
                child: Text('${m['transport'] ?? 'Mesh'}', style: TextStyle(color: p.muted, fontSize: 10)),
              ),
            ],
          ),
          if (meta.isNotEmpty) ...[
            const SizedBox(height: 5),
            Text(meta, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11)),
          ],
          if (metrics != null) ...[
            const SizedBox(height: 8),
            MachineMetricsBlock(metrics: metrics),
          ],
          if (spaces.isNotEmpty || healthy) ...[
            const SizedBox(height: 7),
            Row(
              children: [
                Expanded(
                  child: Wrap(
                    spacing: 5,
                    runSpacing: 4,
                    children: [
                      for (final sp in spaces.take(6))
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(5), border: Border.all(color: p.border)),
                          child: Text('# $sp', style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600)),
                        ),
                      if ((ag['total'] ?? 0) > 0)
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(5)),
                          child: Text('에이전트 ${ag['total']}', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
                        ),
                    ],
                  ),
                ),
                if (healthy) ...[
                  if (resolveMobileNativeRemote(m) != null)
                    Builder(
                      builder: (btnCtx) {
                        final nr = resolveMobileNativeRemote(m)!;
                        return TextButton.icon(
                          key: Key('machine-native-remote-${m['key'] ?? m['label']}'),
                          style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4)),
                          onPressed: () async {
                            final ok = await GithubAuthClient(widget.controller.liveTransport).openExternalUrl(nr.uri);
                            if (!ok) {
                              await Clipboard.setData(ClipboardData(text: nr.host));
                              if (btnCtx.mounted) {
                                ScaffoldMessenger.of(btnCtx).showSnackBar(
                                  SnackBar(content: Text('${nr.label} 앱을 열 수 없어 주소(${nr.host})를 복사했습니다.'), duration: const Duration(seconds: 3)),
                                );
                              }
                            }
                          },
                          icon: Icon(nr.label == 'RDP' ? Icons.computer_rounded : Icons.screen_share_rounded, size: 14, color: p.accent),
                          label: Text(nr.label, style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                        );
                      },
                    ),
                  TextButton.icon(
                    key: Key('machine-remote-view-${m['key'] ?? m['label']}'),
                    style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4)),
                    onPressed: () => openRemoteViewPage(
                      context,
                      widget.controller,
                      machine: isSelf ? null : (m['name'] as String?),
                      label: '${m['label'] ?? 'machine'}',
                    ),
                    icon: Icon(Icons.desktop_windows_rounded, size: 14, color: p.accent),
                    label: Text('원격 화면', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                  TextButton.icon(
                    style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4)),
                    onPressed: () { Navigator.of(context).pop(); showLaunchSessionSheet(context, widget.controller); },
                    icon: Icon(Icons.add_rounded, size: 15, color: p.accent),
                    label: Text('새 작업', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                ],
              ],
            ),
          ],
          if (reason.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text('진단: $reason', style: TextStyle(color: p.red, fontSize: 11)),
          ],
        ],
      ),
    );
  }
}
