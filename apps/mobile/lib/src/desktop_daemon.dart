import 'dart:async';
import 'dart:convert';
import 'dart:io';

class DesktopDaemonHandle {
  const DesktopDaemonHandle({
    required this.baseUrl,
    required this.managed,
    this.pid,
    this.binaryPath,
  });

  final String baseUrl;
  final bool managed;
  final int? pid;
  final String? binaryPath;
}

typedef DaemonHealthProbe = Future<bool> Function(String baseUrl, Duration timeout);
typedef DaemonBinaryResolver = String? Function();
typedef DaemonProcessStarter = Future<Process> Function(
  String binary,
  List<String> args, {
  Map<String, String>? environment,
});
typedef DaemonPortPicker = Future<int> Function(String host, int preferredPort);

/// Manages local Gild Desktop loopback runtime discovery, optional auto-spawn,
/// and zero-zombie shutdown across macOS, Linux, and Windows.
///
/// Prefers the full-feature local Gild Gateway (`services/relay/server/index.mjs`
/// on `127.0.0.1:4178` in zero-auth loopback mode, providing Direct Bot across
/// the `hc` mesh, remote-machine transcripts, avatars, slash/config, history,
/// Canvas/Studio, Remote View, and PTY/Voice WS) and falls back cleanly to
/// standalone Rust `core/gildd` (`127.0.0.1:8787`).
class DesktopDaemonManager {
  DesktopDaemonManager({
    DaemonHealthProbe? healthProbe,
    DaemonBinaryResolver? binaryResolver,
    DaemonBinaryResolver? gatewayScriptResolver,
    DaemonBinaryResolver? nodeResolver,
    DaemonProcessStarter? processStarter,
    DaemonPortPicker? portPicker,
    Duration pollInterval = const Duration(milliseconds: 150),
    Duration startupTimeout = const Duration(seconds: 6),
  })  : _healthProbe = healthProbe ?? defaultHealthProbe,
        _binaryResolver = binaryResolver ?? defaultResolveBinary,
        _gatewayScriptResolver = gatewayScriptResolver ?? defaultResolveGatewayScript,
        _nodeResolver = nodeResolver ?? defaultResolveNodeBinary,
        _processStarter = processStarter ?? _defaultStartProcess,
        _portPicker = portPicker ?? defaultPickLoopbackPort,
        _pollInterval = pollInterval,
        _startupTimeout = startupTimeout;

  final DaemonHealthProbe _healthProbe;
  final DaemonBinaryResolver _binaryResolver;
  final DaemonBinaryResolver _gatewayScriptResolver;
  final DaemonBinaryResolver _nodeResolver;
  final DaemonProcessStarter _processStarter;
  final DaemonPortPicker _portPicker;
  final Duration _pollInterval;
  final Duration _startupTimeout;

  Process? _managedProcess;
  DesktopDaemonHandle? _activeHandle;

  DesktopDaemonHandle? get activeHandle => _activeHandle;

  static Future<bool> defaultHealthProbe(String baseUrl, Duration timeout) async {
    final client = HttpClient()..connectionTimeout = timeout;
    try {
      final uri = Uri.parse('${baseUrl.replaceAll(RegExp(r'/+$'), '')}/api/health');
      final req = await client.getUrl(uri).timeout(timeout);
      final res = await req.close().timeout(timeout);
      if (res.statusCode != 200) return false;
      final body = await res.transform(utf8.decoder).join().timeout(timeout);
      final decoded = jsonDecode(body);
      return decoded is Map && decoded['ok'] == true && decoded['authRequired'] != true;
    } catch (_) {
      return false;
    } finally {
      client.close(force: true);
    }
  }

  static Future<int> defaultPickLoopbackPort(String host, int preferredPort) async {
    try {
      final srv = await ServerSocket.bind(host, preferredPort, shared: false);
      final port = srv.port;
      await srv.close();
      return port;
    } catch (_) {
      final srv = await ServerSocket.bind(host, 0, shared: false);
      final port = srv.port;
      await srv.close();
      return port;
    }
  }

  static Future<Process> _defaultStartProcess(
    String binary,
    List<String> args, {
    Map<String, String>? environment,
  }) =>
      Process.start(
        binary,
        args,
        environment: environment,
        mode: ProcessStartMode.normal,
      );

  static String? defaultResolveGatewayScript() {
    final sep = Platform.pathSeparator;
    final candidates = <String>[];
    final envScript = (Platform.environment['GILD_GATEWAY_SCRIPT'] ?? '').trim();
    if (envScript.isNotEmpty) candidates.add(envScript);

    for (final start in <Directory?>[
      (() {
        try {
          return File(Platform.resolvedExecutable).parent;
        } catch (_) {
          return null;
        }
      })(),
      (() {
        try {
          return Directory.current;
        } catch (_) {
          return null;
        }
      })(),
    ]) {
      var cur = start;
      for (var i = 0; i < 14 && cur != null; i++) {
        candidates.add('${cur.path}${sep}services${sep}relay${sep}server${sep}index.mjs');
        final parent = cur.parent;
        if (parent.path == cur.path) break;
        cur = parent;
      }
    }

    final home = Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'] ?? '';
    if (home.isNotEmpty) {
      candidates.add('$home$sep.local${sep}share${sep}gild${sep}relay${sep}server${sep}index.mjs');
    }

    for (final c in candidates) {
      try {
        final f = File(c);
        if (f.existsSync()) {
          try {
            return f.resolveSymbolicLinksSync();
          } catch (_) {
            return c;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  static String? defaultResolveNodeBinary() {
    final sep = Platform.pathSeparator;
    final ext = Platform.isWindows ? '.exe' : '';
    final binName = 'node$ext';
    final candidates = <String>[];

    final envNode = (Platform.environment['GILD_NODE_BIN'] ?? '').trim();
    if (envNode.isNotEmpty) candidates.add(envNode);

    final home = Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'] ?? '';
    if (!Platform.isWindows) {
      candidates.add('/opt/homebrew/bin/$binName');
      candidates.add('/usr/local/bin/$binName');
      candidates.add('/usr/bin/$binName');
      if (home.isNotEmpty) {
        candidates.add('$home/.local/bin/$binName');
        candidates.add('$home/.local/share/mise/shims/$binName');
        candidates.add('$home/.asdf/shims/$binName');
      }
    }

    final pathEnv = Platform.environment['PATH'] ?? '';
    for (final dir in pathEnv.split(Platform.isWindows ? ';' : ':')) {
      final d = dir.trim();
      if (d.isNotEmpty) candidates.add('$d$sep$binName');
    }

    for (final c in candidates) {
      try {
        final f = File(c);
        if (f.existsSync()) {
          try {
            return f.resolveSymbolicLinksSync();
          } catch (_) {
            return c;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  static String? defaultResolveBinary() {
    final sep = Platform.pathSeparator;
    final ext = Platform.isWindows ? '.exe' : '';
    final binName = 'gildd$ext';
    final candidates = <String>[];

    final envBin = (Platform.environment['GILD_DAEMON_BIN'] ?? '').trim();
    if (envBin.isNotEmpty) candidates.add(envBin);

    try {
      final exeDir = File(Platform.resolvedExecutable).parent;
      candidates.add('${exeDir.path}$sep$binName');
      var cur = exeDir;
      for (var i = 0; i < 14; i++) {
        candidates.add('${cur.path}${sep}core${sep}target${sep}release$sep$binName');
        candidates.add('${cur.path}${sep}core${sep}target${sep}debug$sep$binName');
        final parent = cur.parent;
        if (parent.path == cur.path) break;
        cur = parent;
      }
    } catch (_) {}

    final home = Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'] ?? '';
    if (home.isNotEmpty) {
      candidates.add('$home$sep.local${sep}bin$sep$binName');
      candidates.add('$home$sep.cargo${sep}bin$sep$binName');
    }

    final pathEnv = Platform.environment['PATH'] ?? '';
    for (final dir in pathEnv.split(Platform.isWindows ? ';' : ':')) {
      final d = dir.trim();
      if (d.isNotEmpty) candidates.add('$d$sep$binName');
    }

    for (final c in candidates) {
      try {
        final f = File(c);
        if (f.existsSync()) {
          try {
            return f.resolveSymbolicLinksSync();
          } catch (_) {
            return c;
          }
        }
      } catch (_) {}
    }
    return null;
  }

  static Map<String, String> _buildLocalGatewayEnv(String host, int port) {
    final env = Map<String, String>.from(Platform.environment);
    final home = env['HOME'] ?? env['USERPROFILE'] ?? '';
    final sep = Platform.pathSeparator;
    if (!Platform.isWindows && home.isNotEmpty) {
      final existingPath = env['PATH'] ?? '';
      final extra = <String>[
        '$home/.local/bin',
        '$home/.local/share/mise/shims',
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
      ];
      final parts = <String>[
        ...extra,
        ...existingPath.split(':').where((s) => s.trim().isNotEmpty),
      ];
      final deduped = <String>[];
      for (final p in parts) {
        if (!deduped.contains(p)) deduped.add(p);
      }
      env['PATH'] = deduped.join(':');
    }
    env['HOST'] = host;
    env['PORT'] = '$port';
    env['HERDR_MOBILE_TOKEN'] = '';
    env['HERDR_WEB_TOKEN'] = '';
    env['HERDR_GITHUB_CLIENT_ID'] = '';
    env['SAAS_RELAY_ONLY'] = '';
    env['PYTHONDONTWRITEBYTECODE'] = '1';
    if (home.isNotEmpty) {
      env['HERDR_MOBILE_DATA'] = '$home$sep.local${sep}state${sep}gild-desktop-gateway';
    }
    return env;
  }

  Future<DesktopDaemonHandle?> _spawnAndWait({
    required String binary,
    required List<String> args,
    required String baseUrl,
    required String handlePath,
    Map<String, String>? environment,
  }) async {
    final proc = await _processStarter(binary, args, environment: environment);
    _managedProcess = proc;

    unawaited(proc.stdout.drain<void>().catchError((_) {}));
    unawaited(proc.stderr.drain<void>().catchError((_) {}));

    final deadline = DateTime.now().add(_startupTimeout);
    while (DateTime.now().isBefore(deadline)) {
      if (await _healthProbe(baseUrl, const Duration(milliseconds: 500))) {
        _activeHandle = DesktopDaemonHandle(
          baseUrl: baseUrl,
          managed: true,
          pid: proc.pid,
          binaryPath: handlePath,
        );
        return _activeHandle;
      }
      await Future<void>.delayed(_pollInterval);
    }

    await shutdown();
    return null;
  }

  /// Ensures a local loopback Gild Gateway (preferred: full `services/relay/server/index.mjs`
  /// on port `4178`, fallback: Rust `core/gildd` on `8787`) is reachable without login.
  Future<DesktopDaemonHandle?> ensureLocalDaemon({
    String host = '127.0.0.1',
    int preferredPort = 4178,
  }) async {
    final existing = _activeHandle;
    if (existing != null) {
      if (await _healthProbe(existing.baseUrl, const Duration(milliseconds: 600))) {
        return existing;
      }
    }

    // 1. Reuse already-running full local gateway on preferredPort (4178).
    final primaryUrl = 'http://$host:$preferredPort';
    if (await _healthProbe(primaryUrl, const Duration(milliseconds: 700))) {
      _activeHandle = DesktopDaemonHandle(baseUrl: primaryUrl, managed: false);
      return _activeHandle;
    }

    // 2. Auto-spawn full local gateway (Direct Bot, remote probes, avatars, Canvas/Studio).
    final gwScript = _gatewayScriptResolver();
    final nodeBin = gwScript != null && gwScript.trim().isNotEmpty ? _nodeResolver() : null;
    if (gwScript != null && gwScript.trim().isNotEmpty && nodeBin != null && nodeBin.trim().isNotEmpty) {
      final port = await _portPicker(host, preferredPort);
      final baseUrl = 'http://$host:$port';
      final spawned = await _spawnAndWait(
        binary: nodeBin,
        args: [gwScript],
        baseUrl: baseUrl,
        handlePath: gwScript,
        environment: _buildLocalGatewayEnv(host, port),
      );
      if (spawned != null) return spawned;
    }

    // 3. Fallback: reuse existing local gildd (8787) or spawn Rust gildd binary.
    for (final candidatePort in <int>{8787, 4178}) {
      if (candidatePort == preferredPort) continue;
      final candidateUrl = 'http://$host:$candidatePort';
      if (await _healthProbe(candidateUrl, const Duration(milliseconds: 700))) {
        _activeHandle = DesktopDaemonHandle(baseUrl: candidateUrl, managed: false);
        return _activeHandle;
      }
    }

    final bin = _binaryResolver();
    if (bin == null || bin.trim().isEmpty) return null;

    final port = await _portPicker(host, preferredPort);
    final baseUrl = 'http://$host:$port';
    return _spawnAndWait(
      binary: bin,
      args: ['start', '--bind', '$host:$port'],
      baseUrl: baseUrl,
      handlePath: bin,
    );
  }

  /// Terminates ONLY the child daemon/gateway process spawned by this manager.
  /// Never touches pre-existing daemons or Relays (`managed == false`).
  Future<void> shutdown() async {
    final proc = _managedProcess;
    _managedProcess = null;
    if (_activeHandle?.managed == true) {
      _activeHandle = null;
    }
    if (proc == null) return;
    try {
      proc.kill(ProcessSignal.sigterm);
    } catch (_) {}
  }
}
