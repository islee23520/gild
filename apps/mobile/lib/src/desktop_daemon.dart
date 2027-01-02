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
typedef DaemonProcessStarter = Future<Process> Function(String binary, List<String> args);
typedef DaemonPortPicker = Future<int> Function(String host, int preferredPort);

/// Manages local `core/gildd` discovery, optional auto-spawn, and zero-zombie
/// shutdown for Gild's Flutter Universal Desktop runtime (macOS/Linux/Windows).
class DesktopDaemonManager {
  DesktopDaemonManager({
    DaemonHealthProbe? healthProbe,
    DaemonBinaryResolver? binaryResolver,
    DaemonProcessStarter? processStarter,
    DaemonPortPicker? portPicker,
    Duration pollInterval = const Duration(milliseconds: 150),
    Duration startupTimeout = const Duration(seconds: 4),
  })  : _healthProbe = healthProbe ?? defaultHealthProbe,
        _binaryResolver = binaryResolver ?? defaultResolveBinary,
        _processStarter = processStarter ?? _defaultStartProcess,
        _portPicker = portPicker ?? defaultPickLoopbackPort,
        _pollInterval = pollInterval,
        _startupTimeout = startupTimeout;

  final DaemonHealthProbe _healthProbe;
  final DaemonBinaryResolver _binaryResolver;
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
      return decoded is Map && decoded['ok'] == true;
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

  static Future<Process> _defaultStartProcess(String binary, List<String> args) =>
      Process.start(binary, args, mode: ProcessStartMode.normal);

  static String? defaultResolveBinary() {
    final ext = Platform.isWindows ? '.exe' : '';
    final binName = 'gildd$ext';
    final candidates = <String>[];

    final envBin = (Platform.environment['GILD_DAEMON_BIN'] ?? '').trim();
    if (envBin.isNotEmpty) candidates.add(envBin);

    try {
      final exeDir = File(Platform.resolvedExecutable).parent;
      candidates.add('${exeDir.path}${Platform.pathSeparator}$binName');
      // Walk up a few directories to support dev runs from a repo checkout.
      var cur = exeDir;
      for (var i = 0; i < 8; i++) {
        candidates.add('${cur.path}${Platform.pathSeparator}core${Platform.pathSeparator}target${Platform.pathSeparator}release${Platform.pathSeparator}$binName');
        candidates.add('${cur.path}${Platform.pathSeparator}core${Platform.pathSeparator}target${Platform.pathSeparator}debug${Platform.pathSeparator}$binName');
        final parent = cur.parent;
        if (parent.path == cur.path) break;
        cur = parent;
      }
    } catch (_) {}

    final home = Platform.environment['HOME'] ?? Platform.environment['USERPROFILE'] ?? '';
    if (home.isNotEmpty) {
      candidates.add('$home${Platform.pathSeparator}.local${Platform.pathSeparator}bin${Platform.pathSeparator}$binName');
      candidates.add('$home${Platform.pathSeparator}.cargo${Platform.pathSeparator}bin${Platform.pathSeparator}$binName');
    }

    final pathEnv = Platform.environment['PATH'] ?? '';
    for (final dir in pathEnv.split(Platform.isWindows ? ';' : ':')) {
      final d = dir.trim();
      if (d.isNotEmpty) candidates.add('$d${Platform.pathSeparator}$binName');
    }

    for (final c in candidates) {
      try {
        if (File(c).existsSync()) return c;
      } catch (_) {}
    }
    return null;
  }

  /// Ensures a local loopback `gildd` (or compatible local Relay) is reachable.
  /// Reuses any already-healthy daemon without spawning a duplicate; otherwise
  /// launches `gildd start --bind <host>:<port>` and waits for `/api/health`.
  Future<DesktopDaemonHandle?> ensureLocalDaemon({
    String host = '127.0.0.1',
    int preferredPort = 8787,
  }) async {
    final existing = _activeHandle;
    if (existing != null) {
      if (await _healthProbe(existing.baseUrl, const Duration(milliseconds: 600))) {
        return existing;
      }
    }

    final probePorts = <int>{preferredPort, 8787, 4178};
    for (final candidatePort in probePorts) {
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
    final proc = await _processStarter(bin, ['start', '--bind', '$host:$port']);
    _managedProcess = proc;

    // Drain stdio so the child never blocks on a full pipe buffer.
    unawaited(proc.stdout.drain<void>().catchError((_) {}));
    unawaited(proc.stderr.drain<void>().catchError((_) {}));

    final deadline = DateTime.now().add(_startupTimeout);
    while (DateTime.now().isBefore(deadline)) {
      if (await _healthProbe(baseUrl, const Duration(milliseconds: 500))) {
        _activeHandle = DesktopDaemonHandle(
          baseUrl: baseUrl,
          managed: true,
          pid: proc.pid,
          binaryPath: bin,
        );
        return _activeHandle;
      }
      await Future<void>.delayed(_pollInterval);
    }

    await shutdown();
    return null;
  }

  /// Terminates ONLY the child `gildd` process spawned by this manager.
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
