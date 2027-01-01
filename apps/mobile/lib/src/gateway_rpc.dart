import 'api_client.dart';
import 'models.dart';
import 'sidebar_state.dart';

export 'sidebar_state.dart';

class SyncedDesktopSettings {
  const SyncedDesktopSettings({this.theme = 'system', this.verbose, this.viewMode = '', this.mainAgentIcon = '', this.sources = const [], this.syncedAt = 0, this.sidebarState = const DesktopSidebarState()});
  final String theme, viewMode, mainAgentIcon;
  final bool? verbose;
  final List<String> sources;
  final int syncedAt;
  final DesktopSidebarState sidebarState;
  factory SyncedDesktopSettings.fromJson(Map<String, dynamic> j) => SyncedDesktopSettings(theme: '${j['theme'] ?? 'system'}', verbose: j['verbose'] is bool ? j['verbose'] as bool : null, viewMode: '${j['viewMode'] ?? ''}', mainAgentIcon: '${j['mainAgentIcon'] ?? ''}', sources: (j['sources'] is List) ? (j['sources'] as List).map((e) => '$e').where((e) => e.isNotEmpty).toList() : const [], syncedAt: asIntVal(j['syncedAt']), sidebarState: j['sidebarState'] is Map ? DesktopSidebarState.fromJson(Map<String, dynamic>.from(j['sidebarState'] as Map)) : const DesktopSidebarState());
}

class RelayHostInfo {
  const RelayHostInfo({required this.hostId, required this.hostLabel, required this.platform, required this.online});
  final String hostId, hostLabel, platform;
  final bool online;
  factory RelayHostInfo.fromJson(Map<String, dynamic> j) => RelayHostInfo(hostId: '${j['hostId'] ?? ''}', hostLabel: '${j['hostLabel'] ?? j['hostId'] ?? 'Host'}', platform: '${j['platform'] ?? ''}', online: j['online'] != false);
}

class MeshStateSnapshot {
  const MeshStateSnapshot({required this.machines, required this.terminals, required this.doriInfo, this.syncedSettings, this.accountLogin = '', this.multiTenant = false, this.hostConnected = true, this.hosts = const []});
  final List<MachineInfo> machines;
  final List<TerminalSession> terminals;
  final DoriInfo? doriInfo;
  final SyncedDesktopSettings? syncedSettings;
  final String accountLogin;
  final bool multiTenant, hostConnected;
  final List<RelayHostInfo> hosts;

  String? resolveActiveAddress(String? currentAddress, TerminalSession? currentSession) {
    if (currentAddress != null && (currentSession != null || terminals.isEmpty)) {
      return currentAddress;
    }
    final visible = terminals.where((t) => !t.isDoriInternal).toList();
    final firstAgent = visible.where((t) => t.isAgent && !t.isSubAgent).firstOrNull;
    return (firstAgent ?? (visible.isNotEmpty ? visible.first : doriInfo?.toSession()))?.address;
  }
}

class ChatFeedSnapshot {
  const ChatFeedSnapshot({
    required this.turns,
    required this.rawScreen,
    required this.pendingPrompt,
    required this.doriThreads,
    required this.inspector,
    this.sessionTitle = '',
    this.terminalStatus = '',
    this.usingNative = true,
    this.convId = '',
  });

  final List<ChatTurn> turns;
  final String rawScreen;
  final PendingPrompt? pendingPrompt;
  final List<DoriSlackThread> doriThreads;
  final NativeInspectorState? inspector;
  final String sessionTitle;
  final String terminalStatus;
  final bool usingNative;
  final String convId;
}

class SidePanelsSnapshot {
  const SidePanelsSnapshot({
    required this.gitState,
    required this.dagState,
    required this.diffFiles,
    required this.configFields,
    this.configPath = '',
    this.configExtraPaths = const [],
    this.configOrchestrationGraph,
    required this.slashCommands,
    required this.workspaceFiles,
  });

  final GitRepoState gitState;
  final DagWorkspaceState dagState;
  final List<Map<String, dynamic>> diffFiles;
  final List<Map<String, dynamic>> configFields;
  final String configPath;
  final List<String> configExtraPaths;
  final Map<String, dynamic>? configOrchestrationGraph;
  final List<Map<String, dynamic>> slashCommands;
  final List<String> workspaceFiles;
}

Future<MeshStateSnapshot> fetchMeshStateSnapshot(
  HerdrTransport transport,
  GatewayProfile profile, {
  bool forceSync = false,
}) async {
  final st = await transport.getJson(profile, forceSync ? '/api/state?forceSync=1' : '/api/state');
  final machines = ((st['machines'] as List?) ?? const [])
      .map((e) => MachineInfo.fromJson(Map<String, dynamic>.from(e as Map)))
      .toList();
  final terminals = ((st['terminals'] as List?) ?? const [])
      .map((e) => TerminalSession.fromJson(Map<String, dynamic>.from(e as Map)))
      .where((t) => !t.isDoriInternal)
      .toList();
  final doriRaw = st['dori'];
  final doriInfo = (doriRaw is Map && doriRaw['detected'] == true)
      ? DoriInfo.fromJson(Map<String, dynamic>.from(doriRaw))
      : null;
  final syncRaw = st['syncedSettings'] ?? st['prefs'];
  final syncedSettings = syncRaw is Map ? SyncedDesktopSettings.fromJson(Map<String, dynamic>.from(syncRaw)) : null;
  final hosts = ((st['hosts'] as List?) ?? const []).map((e) => RelayHostInfo.fromJson(Map<String, dynamic>.from(e as Map))).toList();
  return MeshStateSnapshot(
    machines: machines,
    terminals: terminals,
    doriInfo: doriInfo,
    syncedSettings: syncedSettings,
    accountLogin: '${st['accountLogin'] ?? ''}',
    multiTenant: st['multiTenant'] == true,
    hostConnected: st['hostConnected'] != false,
    hosts: hosts,
  );
}

Future<ChatFeedSnapshot> fetchChatFeedSnapshot(
  HerdrTransport transport,
  GatewayProfile profile, {
  required String address,
  required String fallbackProvider,
  required List<DoriSlackThread> previousDoriThreads,
  bool force = false,
}) async {
  final qp = Uri(queryParameters: {'address': address, if (force) 'force': '1'}).query;
  final res = await transport.getJson(profile, '/api/chat?$qp');
  final turns = ((res['turns'] as List?) ?? const [])
      .map((e) => ChatTurn.fromJson(Map<String, dynamic>.from(e as Map)))
      .toList();
  final rawScreen = '${res['rawScreen'] ?? ''}';
  final pp = res['pendingPrompt'];
  final pendingPrompt = pp is Map ? PendingPrompt.fromJson(Map<String, dynamic>.from(pp)) : null;
  final termMap = res['terminal'] is Map ? Map<String, dynamic>.from(res['terminal'] as Map) : null;
  final terminalStatus = '${termMap?['status'] ?? ''}'.trim();
  if (address.startsWith('dori://')) {
    final threads = ((res['threads'] as List?) ?? const [])
        .map((e) => DoriSlackThread.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
    return ChatFeedSnapshot(
      turns: turns,
      rawScreen: rawScreen,
      pendingPrompt: pendingPrompt,
      doriThreads: threads,
      inspector: null,
      terminalStatus: terminalStatus,
    );
  }
  final nat = res['native'];
  final inspector = nat is Map
      ? NativeInspectorState.fromJson(Map<String, dynamic>.from(nat), fallbackProvider)
      : null;
  final rawTitle = '${res['convTitle'] ?? (nat is Map ? nat['convTitle'] : '') ?? ''}'.trim();
  final cleanConvTitle = RegExp(r'(?:resume\s+conversation|conversation)\s+[0-9a-f-]{8,}', caseSensitive: false).hasMatch(rawTitle) ? '' : rawTitle;
  final usingNative = res['usingNative'] == true;
  final convId = nat is Map ? '${nat['convId'] ?? ''}'.trim() : '';
  return ChatFeedSnapshot(
    turns: turns,
    rawScreen: rawScreen,
    pendingPrompt: pendingPrompt,
    doriThreads: previousDoriThreads,
    inspector: inspector,
    sessionTitle: cleanConvTitle,
    terminalStatus: terminalStatus,
    usingNative: usingNative,
    convId: convId,
  );
}

Future<SidePanelsSnapshot> fetchSidePanelsSnapshot(
  HerdrTransport transport,
  GatewayProfile profile,
  String address, {
  bool allBranches = true,
  bool showRemotes = true,
  String subRepo = '',
}) async {
  final qp = Uri(queryParameters: {'address': address}).query;
  final gitQp = Uri(queryParameters: {
    'address': address,
    'scope': allBranches ? 'all' : 'current',
    'remotes': showRemotes ? '1' : '0',
    if (subRepo.trim().isNotEmpty) 'subRepo': subRepo.trim(),
  }).query;
  final r = await Future.wait([
    transport.getJson(profile, '/api/git?$gitQp').catchError((_) => <String, dynamic>{}),
    transport.getJson(profile, '/api/diff?$qp').catchError((_) => <String, dynamic>{}),
    transport.getJson(profile, '/api/config?$qp').catchError((_) => <String, dynamic>{}),
    transport.getJson(profile, '/api/slash?$qp').catchError((_) => <String, dynamic>{}),
    transport.getJson(profile, '/api/files?$qp').catchError((_) => <String, dynamic>{}),
    transport.getJson(profile, '/api/dags?$qp').catchError((_) => <String, dynamic>{}),
  ]);
  final cfgRaw = r[2];
  final orchRaw = cfgRaw['orchestrationGraph'];
  return SidePanelsSnapshot(
    gitState: GitRepoState.fromJson(r[0]),
    diffFiles: asListVal(r[1]['files']),
    configFields: asListVal(cfgRaw['fields']),
    configPath: '${cfgRaw['configPath'] ?? ''}'.trim(),
    configExtraPaths: ((cfgRaw['extraPaths'] as List?) ?? const []).map((e) => '$e').where((e) => e.isNotEmpty).toList(),
    configOrchestrationGraph: orchRaw is Map ? Map<String, dynamic>.from(orchRaw) : null,
    slashCommands: asListVal(r[3]['commands']),
    workspaceFiles: ((r[4]['files'] as List?) ?? const []).map((e) => '$e').toList(),
    dagState: DagWorkspaceState.fromJson(r[5]),
  );
}

Future<Map<String, dynamic>> fetchGitCommitDetail(
  HerdrTransport transport,
  GatewayProfile profile, {
  required String address,
  required String sha,
  String subRepo = '',
}) {
  final qp = Uri(queryParameters: {
    'address': address,
    'sha': sha,
    if (subRepo.trim().isNotEmpty) 'subRepo': subRepo.trim(),
  }).query;
  return transport.getJson(profile, '/api/git/commit?$qp');
}

Future<Map<String, dynamic>> dispatchDagInvalidate(
  HerdrTransport transport,
  GatewayProfile profile, {
  required String address,
  required String runKey,
  String target = 'failed',
}) =>
    transport.postJson(profile, '/api/dags/invalidate', {'address': address, 'key': runKey, 'target': target});

Future<void> dispatchChatMessage(
  HerdrTransport transport,
  GatewayProfile profile, {
  required String address,
  required String text,
  required DoriSlackThread? threadTarget,
  required bool replyExternal,
  String? replyMode,
}) async {
  final effMode = (replyMode == 'external' || replyMode == 'fork' || replyMode == 'discuss')
      ? replyMode!
      : (replyExternal ? 'external' : 'discuss');
  await transport.postJson(profile, '/api/send', {
    'address': address,
    'text': text,
    'force': true,
    if (threadTarget != null)
      'replyTarget': {
        'source': threadTarget.source,
        'channel': threadTarget.channel,
        'channelName': threadTarget.channelName,
        'thread': threadTarget.thread,
        'mode': effMode,
      },
  });
}

Future<String> fetchArtifactContent(
  HerdrTransport transport,
  GatewayProfile profile, {
  required String path,
  String? machine,
}) async {
  final qp = Uri(queryParameters: {'path': path, 'machine': ?machine}).query;
  final res = await transport.getJson(profile, '/api/artifact?$qp');
  return '${res['content'] ?? res['error'] ?? ''}';
}

Future<void> dispatchTerminalKeys(HerdrTransport t, GatewayProfile p, String address, List<String> keys) async {
  await t.postJson(p, '/api/keys', {'address': address, 'keys': keys});
  await Future<void>.delayed(const Duration(milliseconds: 220));
}

Future<void> dispatchConfigField(HerdrTransport t, GatewayProfile p, String address, String key, dynamic value) =>
    t.postJson(p, '/api/config', {'address': address, 'key': key, 'value': value});

Future<Map<String, dynamic>> dispatchLaunchSession(HerdrTransport t, GatewayProfile p, {String? machine, String cwd = '', List<String>? argv}) =>
    t.postJson(p, '/api/launch', {if (machine != null && machine.isNotEmpty) 'machine': machine, if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(), if (argv != null && argv.isNotEmpty) 'argv': argv});

Future<Map<String, dynamic>> fetchHealthRpc(HerdrTransport t, GatewayProfile p) =>
    t.getJson(p, '/api/health');

class FleetSessionHistorySnapshot {
  const FleetSessionHistorySnapshot({
    required this.items,
    this.machines = const [],
    this.supportedAll = false,
  });

  final List<Map<String, dynamic>> items;
  final List<Map<String, dynamic>> machines;
  final bool supportedAll;
}

Future<FleetSessionHistorySnapshot> fetchAllMachineSessionHistoryRpc(
  HerdrTransport t,
  GatewayProfile p, {
  String provider = 'all',
}) async {
  final qp = Uri(queryParameters: {
    'machine': 'all',
    if (provider.isNotEmpty && provider != 'all') 'provider': provider,
  }).query;
  final res = await t.getJson(p, '/api/sessions/history?$qp');
  final items = [
    for (final it in (res['items'] as List? ?? const []))
      if (it is Map) Map<String, dynamic>.from(it),
  ];
  final machines = [
    for (final m in (res['machines'] as List? ?? const []))
      if (m is Map) Map<String, dynamic>.from(m),
  ];
  final supportedAll = res['machine'] == 'all' || machines.isNotEmpty;
  return FleetSessionHistorySnapshot(items: items, machines: machines, supportedAll: supportedAll);
}

Future<List<Map<String, dynamic>>> fetchSessionHistoryRpc(HerdrTransport t, GatewayProfile p, {String? machine, String cwd = '', String provider = 'all'}) async {
  final qp = Uri(queryParameters: {
    if (machine != null && machine.isNotEmpty) 'machine': machine,
    if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
    if (provider.isNotEmpty && provider != 'all') 'provider': provider,
  }).query;
  final res = await t.getJson(p, qp.isEmpty ? '/api/sessions/history' : '/api/sessions/history?$qp');
  return [for (final it in (res['items'] as List? ?? const [])) if (it is Map) Map<String, dynamic>.from(it)];
}

String archiveKeyForFleetSession(Map<String, dynamic> it) {
  final rawMach = it['machine'];
  final machStr = rawMach == null ? '' : '$rawMach'.trim();
  final isLocal = it['isLocal'] == true || machStr.isEmpty || machStr == '__local__';
  final mach = isLocal ? 'local' : machStr;
  final rawProv = '${it['provider'] ?? ''}'.trim().toLowerCase();
  final prov = rawProv.isEmpty ? 'agy' : rawProv;
  final id = '${it['id'] ?? ''}'.trim().toLowerCase();
  if (id.isEmpty) return '';
  return 'session:$mach:$prov:$id';
}

Future<Map<String, dynamic>> dispatchResumeSession(
  HerdrTransport t,
  GatewayProfile p, {
  required String provider,
  required String id,
  String? machine,
  String cwd = '',
  String sessionFile = '',
}) =>
    t.postJson(p, '/api/sessions/resume', {
      'provider': provider,
      'id': id,
      if (machine != null && machine.isNotEmpty) 'machine': machine,
      if (cwd.trim().isNotEmpty) 'cwd': cwd.trim(),
      if (sessionFile.trim().isNotEmpty) 'sessionFile': sessionFile.trim(),
    });

TerminalSession? locateSessionByAddress(String? address, DoriInfo? doriInfo, List<TerminalSession> terminals) {
  if (address == null) return null;
  if (address.startsWith('dori://') && doriInfo != null) return doriInfo.toSession();
  for (final t in terminals) {
    if (t.address == address) return t;
    for (final ch in t.children) {
      if (ch.address == address) return ch;
    }
  }
  return null;
}

