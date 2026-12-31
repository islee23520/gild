import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../theme.dart';

const List<String> _kHarnessOrder = ['agy', 'codex', 'claude', 'omo', 'grok'];

/// Per-machine AI CLI login / installation / update status panel (schemaVersion: 1).
/// Consumes Relay `/api/harnesses/status`, `/api/harnesses/login`, and `/api/harnesses/action`
/// backed by `agy-omo harnesses` (`agy-omo-plugins v4.9.0+`).
class HarnessAccountsCard extends StatefulWidget {
  const HarnessAccountsCard({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<HarnessAccountsCard> createState() => _HarnessAccountsCardState();
}

class _HarnessAccountsCardState extends State<HarnessAccountsCard> {
  bool _loading = false;
  String? _busyKey;
  String? _feedback;
  String? _lastAuthUrl;
  String? _lastDeviceCode;
  String? _error;
  List<Map<String, dynamic>> _machines = const [];

  @override
  void initState() {
    super.initState();
    _load(refresh: false);
  }

  Future<void> _load({required bool refresh}) async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.controller.fetchHarnessesStatus(refresh: refresh);
      final rawMachines = res['machines'];
      final list = rawMachines is List
          ? rawMachines.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
          : <Map<String, dynamic>>[];
      if (!mounted) return;
      setState(() {
        _machines = list;
        _error = res['ok'] == false ? '${res['error'] ?? '상태를 불러오지 못했습니다.'}' : null;
        _loading = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = '$err';
        _loading = false;
      });
    }
  }

  Future<void> _startLogin(String machine, String tool, Map<String, dynamic> info) async {
    final key = '$machine:$tool:login';
    if (_busyKey != null) return;
    setState(() {
      _busyKey = key;
      _feedback = null;
      _lastAuthUrl = null;
      _lastDeviceCode = null;
    });
    try {
      final isRemote = machine != 'local';
      final rawCmd = (isRemote && info['remoteLoginCommand'] is List)
          ? info['remoteLoginCommand']
          : info['loginCommand'];
      final cmd = rawCmd is List ? rawCmd.map((e) => '$e').where((s) => s.isNotEmpty).toList() : null;
      final res = await widget.controller.launchHarnessLogin(
        machine: machine,
        tool: tool,
        command: cmd,
      );
      final authUrl = '${res['authUrl'] ?? ''}'.trim();
      final deviceCode = '${res['deviceCode'] ?? ''}'.trim();
      var opened = false;
      if (res['ok'] == true) {
        if (deviceCode.isNotEmpty) {
          try {
            await Clipboard.setData(ClipboardData(text: deviceCode)).timeout(const Duration(seconds: 2));
          } catch (_) {}
        }
        if (authUrl.startsWith('http://') || authUrl.startsWith('https://')) {
          try {
            opened = await GithubAuthClient(widget.controller.liveTransport).openExternalUrl(authUrl);
          } catch (_) {}
        }
      }
      if (!mounted) return;
      setState(() {
        _busyKey = null;
        _lastAuthUrl = authUrl.isNotEmpty ? authUrl : null;
        _lastDeviceCode = deviceCode.isNotEmpty ? deviceCode : null;
        if (res['ok'] != true) {
          _feedback = '로그인 실행 실패: ${res['error'] ?? '알 수 없는 오류'}';
        } else if (opened) {
          _feedback = deviceCode.isNotEmpty
              ? '$machine · $tool 로그인 페이지를 열었습니다. 코드($deviceCode)를 클립보드에 복사했습니다.'
              : '$machine · $tool 공식 로그인 페이지를 열었습니다. 완료 후 새로고침하세요.';
        } else if (authUrl.isNotEmpty) {
          _feedback = deviceCode.isNotEmpty
              ? '$machine · $tool 인증 준비 완료 (코드: $deviceCode 복사됨). 아래 버튼으로 로그인 페이지를 여세요.'
              : '$machine · $tool 인증 링크가 준비되었습니다. 아래 버튼으로 로그인 페이지를 여세요.';
        } else {
          _feedback = '$machine · $tool 공식 로그인 터미널을 열었습니다. 완료 후 새로고침하세요.';
        }
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyKey = null;
        _feedback = '로그인 실행 실패: $err';
      });
    }
  }

  Future<void> _runAction(String machine, String tool, String action) async {
    final key = '$machine:$tool:$action';
    if (_busyKey != null) return;
    setState(() {
      _busyKey = key;
      _feedback = null;
    });
    try {
      final res = await widget.controller.runHarnessAction(
        machine: machine,
        tool: tool,
        action: action,
      );
      if (!mounted) return;
      setState(() {
        _busyKey = null;
        _feedback = res['ok'] == true
            ? '$machine · $tool ${action == 'install' ? '설치' : '업데이트'} 완료'
            : '${action == 'install' ? '설치' : '업데이트'} 실패: ${res['error'] ?? '오류'}';
      });
      if (res['ok'] == true) await _load(refresh: true);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _busyKey = null;
        _feedback = '${action == 'install' ? '설치' : '업데이트'} 실패: $err';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Column(
      key: const Key('settings-harnesses-card'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Icon(Icons.terminal_rounded, size: 18, color: p.accent),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                '머신별 AI CLI 로그인 · 설치 · 업데이트',
                style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
              ),
            ),
            IconButton(
              key: const Key('settings-harnesses-refresh-btn'),
              visualDensity: VisualDensity.compact,
              tooltip: '최신 CLI 로그인·버전 상태 새로고침',
              onPressed: _loading ? null : () => _load(refresh: true),
              icon: _loading
                  ? SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: p.accent))
                  : Icon(Icons.refresh_rounded, size: 18, color: p.muted),
            ),
          ],
        ),
        if (_feedback != null) ...[
          const SizedBox(height: 6),
          Text(_feedback!, style: TextStyle(color: p.accent, fontSize: 11.5)),
          if (_lastAuthUrl != null || _lastDeviceCode != null) ...[
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                if (_lastAuthUrl != null)
                  OutlinedButton.icon(
                    key: const Key('settings-harnesses-open-login-url-btn'),
                    style: OutlinedButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    ),
                    onPressed: () => GithubAuthClient(widget.controller.liveTransport).openExternalUrl(_lastAuthUrl!),
                    icon: const Icon(Icons.open_in_new_rounded, size: 14),
                    label: const Text('로그인 페이지 열기', style: TextStyle(fontSize: 11.5)),
                  ),
                if (_lastDeviceCode != null)
                  OutlinedButton.icon(
                    key: const Key('settings-harnesses-copy-code-btn'),
                    style: OutlinedButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    ),
                    onPressed: () => Clipboard.setData(ClipboardData(text: _lastDeviceCode!)),
                    icon: const Icon(Icons.copy_rounded, size: 14),
                    label: Text('코드 복사 (${_lastDeviceCode!})', style: const TextStyle(fontSize: 11.5, fontFamily: 'monospace')),
                  ),
              ],
            ),
          ],
        ],
        if (_error != null) ...[
          const SizedBox(height: 6),
          Text(_error!, style: TextStyle(color: p.yellow, fontSize: 11.5)),
        ],
        if (_machines.isEmpty && !_loading) ...[
          const SizedBox(height: 6),
          Text(
            '조회된 머신 CLI 상태가 없습니다. 새로고침을 눌러 agy-omo harnesses 상태를 확인하세요.',
            style: TextStyle(color: p.dim, fontSize: 11.5),
          ),
        ],
        for (final m in _machines) ...[
          const SizedBox(height: 10),
          _buildMachineBlock(p, m),
        ],
      ],
    );
  }

  Widget _buildMachineBlock(HerdrPalette p, Map<String, dynamic> m) {
    final machineName = '${m['machine'] ?? 'local'}';
    final state = '${m['state'] ?? 'connected'}';
    final rawHarnesses = m['harnesses'];
    final harnesses = rawHarnesses is Map ? Map<String, dynamic>.from(rawHarnesses) : const <String, dynamic>{};
    final keys = [
      for (final k in _kHarnessOrder)
        if (harnesses.containsKey(k)) k,
      for (final k in harnesses.keys)
        if (!_kHarnessOrder.contains(k)) k,
    ];

    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: p.bg,
        borderRadius: BorderRadius.circular(11),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 7,
                height: 7,
                decoration: BoxDecoration(
                  color: state == 'connected' ? p.green : p.yellow,
                  shape: BoxShape.circle,
                ),
              ),
              const SizedBox(width: 6),
              Text(machineName, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700)),
              const SizedBox(width: 6),
              Text(state, style: TextStyle(color: p.dim, fontSize: 10.5)),
            ],
          ),
          const SizedBox(height: 8),
          for (final tool in keys)
            if (harnesses[tool] is Map)
              _buildToolRow(p, machineName, tool, Map<String, dynamic>.from(harnesses[tool] as Map)),
        ],
      ),
    );
  }

  Widget _buildToolRow(HerdrPalette p, String machine, String tool, Map<String, dynamic> info) {
    final installed = info['installed'] == true;
    final authReady = info['authReady'] == true;
    final disabled = info['disabled'] == true;
    final updateAvailable = info['updateAvailable'] == true;
    final rawVersion = '${info['version'] ?? ''}'.trim();
    final rawLatest = '${info['latest'] ?? ''}'.trim();
    final semverRe = RegExp(r'^v?\d+\.(?:\d+|x)(?:\.(?:\d+|x))?(?:[-+][A-Za-z0-9._-]+)?$', caseSensitive: false);
    final version = semverRe.hasMatch(rawVersion) ? rawVersion.replaceFirst(RegExp(r'^[vV]'), '') : '';
    final latest = semverRe.hasMatch(rawLatest) ? rawLatest.replaceFirst(RegExp(r'^[vV]'), '') : '';
    final hasInstall = info['installCommand'] != null && '${info['installCommand']}'.trim().isNotEmpty;

    final (String statusLabel, Color statusColor) = disabled
        ? ('비활성', p.dim)
        : (!installed
            ? ('미설치', p.red)
            : (authReady ? ('로그인됨', p.green) : ('로그인 필요', p.yellow)));

    final busyLogin = _busyKey == '$machine:$tool:login';
    final busyInstall = _busyKey == '$machine:$tool:install';
    final busyUpdate = _busyKey == '$machine:$tool:update';
    final paceChip = _buildPaceChip(p, machine, tool, info);

    final mainRow = Row(
      children: [
        SizedBox(
          width: 56,
          child: Text(
            tool,
            style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700, fontFamily: 'monospace'),
          ),
        ),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
          decoration: BoxDecoration(
            color: statusColor.withValues(alpha: 0.14),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: statusColor.withValues(alpha: 0.45)),
          ),
          child: Text(statusLabel, style: TextStyle(color: statusColor, fontSize: 10, fontWeight: FontWeight.w700)),
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            version.isNotEmpty
                ? (updateAvailable && latest.isNotEmpty ? 'v$version → v$latest' : 'v$version')
                : '${info['reason'] ?? ''}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: updateAvailable ? p.accent : p.muted, fontSize: 10.5),
          ),
        ),
        if (!installed && !disabled && hasInstall)
          OutlinedButton(
            key: Key('harness-install-$machine-$tool'),
            style: OutlinedButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            onPressed: _busyKey != null ? null : () => _runAction(machine, tool, 'install'),
            child: Text(busyInstall ? '설치 중…' : '설치', style: const TextStyle(fontSize: 10.5)),
          ),
        if (installed && !disabled && updateAvailable) ...[
          const SizedBox(width: 4),
          OutlinedButton(
            key: Key('harness-update-$machine-$tool'),
            style: OutlinedButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            onPressed: _busyKey != null ? null : () => _runAction(machine, tool, 'update'),
            child: Text(busyUpdate ? '업데이트…' : '업데이트', style: const TextStyle(fontSize: 10.5)),
          ),
        ],
        if (installed && !disabled) ...[
          const SizedBox(width: 4),
          FilledButton.tonal(
            key: Key('harness-login-$machine-$tool'),
            style: FilledButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            onPressed: _busyKey != null ? null : () => _startLogin(machine, tool, info),
            child: Text(
              busyLogin ? '실행 중…' : (authReady ? '재로그인' : '계정 로그인'),
              style: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ],
    );

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: paceChip == null
          ? mainRow
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                mainRow,
                const SizedBox(height: 4),
                paceChip,
              ],
            ),
    );
  }

  num? _asNum(dynamic v) {
    if (v is num) return v.isFinite ? v : null;
    if (v is String) return num.tryParse(v.trim());
    return null;
  }

  String _formatPaceHours(num hours) {
    final s = hours.toStringAsFixed(1);
    return s.endsWith('.0') ? s.substring(0, s.length - 2) : s;
  }

  String? _formatPaceWindow(String label, num? pct, Map<String, dynamic>? win) {
    if (pct == null && win == null) return null;
    final prefix = pct != null ? '$label ${pct.round()}%' : label;
    if (win != null) {
      if (win['exhausted'] == true) return '$prefix · 소진됨';
      if (win['lasts'] == true) return '$prefix · 리셋 전 여유';
      final eta = _asNum(win['etaHours']);
      if (eta != null) return '$prefix · 약 ${_formatPaceHours(eta)}h 후 소진';
      final st = '${win['paceStatus'] ?? ''}';
      if (st == 'critical') return '$prefix · 한도 임박';
      if (st == 'warn') return '$prefix · 사용량 주의';
      return '$prefix · 리셋 전 여유';
    }
    if (pct! >= 100) return '$prefix · 소진됨';
    if (pct >= 90) return '$prefix · 한도 임박';
    if (pct >= 75) return '$prefix · 사용량 주의';
    return '$prefix · 리셋 전 여유';
  }

  String _resolvePaceStatus(
    Map<String, dynamic>? pace,
    Map<String, dynamic>? w5h,
    Map<String, dynamic>? w7d,
    num? pct5h,
    num? pct7d,
  ) {
    const rank = {'safe': 0, 'warn': 1, 'critical': 2};
    final summary = '${pace?['summaryStatus'] ?? ''}'.trim();
    if (rank.containsKey(summary)) return summary;
    String? worst;
    for (final w in [w5h, w7d]) {
      final st = '${w?['paceStatus'] ?? ''}'.trim();
      if (rank.containsKey(st)) {
        if (worst == null || rank[st]! > rank[worst]!) worst = st;
      }
    }
    if (worst != null) return worst;
    final maxPct = [pct5h, pct7d].whereType<num>().fold<num>(0, (a, b) => b > a ? b : a);
    if (maxPct >= 90) return 'critical';
    if (maxPct >= 75) return 'warn';
    return 'safe';
  }

  Widget? _buildPaceChip(HerdrPalette p, String machine, String tool, Map<String, dynamic> info) {
    final quota = info['quota'] is Map ? Map<String, dynamic>.from(info['quota'] as Map) : null;
    final pace = info['pace'] is Map ? Map<String, dynamic>.from(info['pace'] as Map) : null;
    final pct5h = _asNum(quota?['pct5h'] ?? info['quotaPct5h']);
    final pct7d = _asNum(quota?['pct7d'] ?? info['quotaPct7d']);
    final w5h = pace?['window5h'] is Map ? Map<String, dynamic>.from(pace!['window5h'] as Map) : null;
    final w7d = pace?['window7d'] is Map ? Map<String, dynamic>.from(pace!['window7d'] as Map) : null;

    final segments = <String>[
      ?_formatPaceWindow('5h', pct5h, w5h),
      ?_formatPaceWindow('7d', pct7d, w7d),
    ];
    if (segments.isEmpty) return null;

    final paceStatus = _resolvePaceStatus(pace, w5h, w7d, pct5h, pct7d);
    final paceColor = switch (paceStatus) {
      'critical' => p.red,
      'warn' => p.yellow,
      _ => p.green,
    };

    return Padding(
      padding: const EdgeInsets.only(left: 56),
      child: Container(
        key: Key('harness-pace-$machine-$tool'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        decoration: BoxDecoration(
          color: paceColor.withValues(alpha: 0.10),
          borderRadius: BorderRadius.circular(6),
          border: Border.all(color: paceColor.withValues(alpha: 0.35)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 5,
              height: 5,
              decoration: BoxDecoration(color: paceColor, shape: BoxShape.circle),
            ),
            const SizedBox(width: 5),
            Flexible(
              child: Text(
                segments.join('  |  '),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: paceColor, fontSize: 10, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
