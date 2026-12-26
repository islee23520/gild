import 'dart:async';
import 'package:flutter/material.dart';
import 'api_client.dart';
import 'gateway_rpc.dart';
import 'github_auth_client.dart';
import 'input_keys.dart';
import 'main_agent_icon.dart';
import 'models.dart';
import 'notifications.dart';
import 'prefs_store.dart';
import 'state_diff.dart';
import 'ui_channels.dart';

const String kDefaultRelayUrl = String.fromEnvironment('GONOW_DEFAULT_RELAY_URL', defaultValue: 'http://127.0.0.1:4178');
const String _kDefaultRelayName = kDefaultRelayUrl == 'http://127.0.0.1:4178' ? 'Local / Tailscale Gateway' : 'HTTPS Relay Hub';

enum ChatViewMode { chat, terminal }
enum InspectorTab { overview, dag, git, config, diff, todos, subagents, artifacts }

class HerdrAppController extends ChangeNotifier {
  HerdrAppController({HerdrTransport? liveTransport, HerdrTransport? demoTransport, AppIconChannel? appIconChannel, AgentAlertChannel? alertChannel, bool initialDemoMode = true})
      : _liveTransport = liveTransport ?? HttpHerdrTransport(), _demoTransport = demoTransport ?? DemoHerdrTransport(), _appIconChannel = appIconChannel ?? const AppIconChannel(), _alertChannel = alertChannel ?? const AgentAlertChannel(), demoMode = initialDemoMode;

  final HerdrTransport _liveTransport, _demoTransport;
  final AppIconChannel _appIconChannel;
  final AgentAlertChannel _alertChannel;
  final AgentAlertTracker _alertTracker = AgentAlertTracker();
  final UiChannels channels = UiChannels();
  bool demoMode, connecting = false, sending = false, verbose = true, doriReplyExternal = true, alertsEnabled = true;
  bool enterToSend = false, showComposerAuxBar = false;
  List<String> terminalAuxKeyIds = List<String>.from(kDefaultAuxKeyIds);
  double terminalFontSize = 12.0, chatTextScale = 1.0;
  AgentAlertEvent? latestAlert;
  bool gitAllBranches = true, gitShowRemotes = true, loadingCommit = false;
  String? connectionError, activeAddress, doriThreadKey;
  String mainAgentIcon = kDefaultMainAgentIcon;
  AppIconSyncResult? lastAppIconSync;
  List<GatewayProfile> profiles = const [GatewayProfile(name: _kDefaultRelayName, baseUrl: kDefaultRelayUrl)];
  GatewayProfile activeProfile = const GatewayProfile(name: _kDefaultRelayName, baseUrl: kDefaultRelayUrl);
  ThemeMode themeMode = ThemeMode.system;
  InspectorTab inspectorTab = InspectorTab.overview;
  List<MachineInfo> machines = const [];
  List<TerminalSession> terminals = const [];
  List<String> syncSources = const [];
  DesktopSidebarState sidebarState = const DesktopSidebarState();
  List<RelayHostInfo> relayHosts = const [];
  String accountLogin = '';
  bool multiTenant = false, hostConnected = true;
  int _lastDesktopSyncAt = 0, _localPrefTouchAt = 0, _iconSyncSeq = 0;
  DoriInfo? doriInfo;
  final Map<String, ChatViewMode> _viewOverrides = {};
  final Map<String, String> _drafts = {};
  final Map<String, List<OptimisticTurnEntry>> _pendingSent = {};
  List<ChatTurn> turns = const [];
  String? turnsAddress;
  bool chatLoading = false;
  List<DoriSlackThread> doriThreads = const [];
  String doriSourceFilter = 'direct', rawScreen = '', selectedArtifactTitle = '', selectedArtifactPath = '', selectedArtifactContent = '', selectedCommitSha = '';
  PendingPrompt? pendingPrompt;
  NativeInspectorState? inspector;
  GitRepoState gitState = const GitRepoState();
  DagWorkspaceState dagState = const DagWorkspaceState();
  Map<String, dynamic>? selectedCommitDetail;
  List<Map<String, dynamic>> diffFiles = const [], configFields = const [], slashCommands = const [];
  List<String> workspaceFiles = const [];
  Timer? _pollTimer, _draftSaveTimer, _missingRecheckTimer;
  StreamSubscription<Map<String, dynamic>>? _sseSub;
  bool _disposed = false, _stateBusy = false, _chatBusy = false, _pollingEnabled = false, _appActive = true;
  int _chatReqSeq = 0, _sideReqSeq = 0, _stateReqSeq = 0, _missedActivePolls = 0;
  DateTime _lastSelectedAt = DateTime.fromMillisecondsSinceEpoch(0);
  String _lastStateSig = '', _lastChatSig = '', _lastSideSig = '';

  void _emit() { if (!_disposed) notifyListeners(); }

  HerdrTransport get _transport => demoMode ? _demoTransport : _liveTransport;
  HerdrTransport get liveTransport => _liveTransport;
  List<TerminalSession> get rootSessions => terminals.where((t) => !t.isSubAgent && !t.isDoriInternal).toList();
  List<TerminalSession> get navigableRootAgents => [if (doriInfo != null) doriInfo!.toSession(), ...terminals.where((t) => t.isAgent && !t.isSubAgent && !t.isDoriInternal)];
  List<TerminalSession> get blockedAgents => terminals.where((t) => t.isAgent && !t.isDoriInternal && t.status == 'blocked').toList();
  TerminalSession? get activeSession => locateSessionByAddress(activeAddress, doriInfo, terminals);
  String get currentDraft => _drafts[activeAddress ?? ''] ?? '';

  ChatViewMode get activeViewMode => (activeSession == null || activeSession!.isDori || activeSession!.isSubAgent) ? ChatViewMode.chat : (_viewOverrides[activeSession!.address] ?? (activeSession!.isAgent ? ChatViewMode.chat : ChatViewMode.terminal));

  Future<void> _save() => persistLocalState(profiles: profiles, activeProfile: activeProfile, demoMode: demoMode, themeMode: themeMode, verbose: verbose, mainAgentIcon: mainAgentIcon, drafts: _drafts, terminalFontSize: terminalFontSize, chatTextScale: chatTextScale, localPrefTouchAt: _localPrefTouchAt, enterToSend: enterToSend, showComposerAuxBar: showComposerAuxBar, terminalAuxKeyIds: terminalAuxKeyIds);

  void setTerminalFontSize(double size) { final next = size.clamp(8.0, 26.0); if ((next - terminalFontSize).abs() < 0.05) return; terminalFontSize = next; _save(); channels.bump(channels.feed); }
  void setChatTextScale(double scale) { final next = scale.clamp(0.8, 1.8); if ((next - chatTextScale).abs() < 0.01) return; chatTextScale = next; _save(); channels.bump(channels.feed); }
  void setEnterToSend(bool enabled) { if (enterToSend == enabled) return; enterToSend = enabled; _save(); channels.bump(channels.composer); channels.bump(channels.chrome); _emit(); }
  void setShowComposerAuxBar(bool enabled) { if (showComposerAuxBar == enabled) return; showComposerAuxBar = enabled; _save(); channels.bump(channels.composer); channels.bump(channels.chrome); _emit(); }
  void setTerminalAuxKeyIds(List<String> ids) { terminalAuxKeyIds = normalizeAuxKeyIds(ids); _save(); channels.bump(channels.feed); channels.bump(channels.chrome); _emit(); }

  Future<void> init({bool enablePolling = true}) async {
    final saved = await loadSavedLocalState(demoMode);
    if (saved != null) {
      profiles = saved.profiles; activeProfile = saved.activeProfile; demoMode = saved.demoMode;
      themeMode = saved.themeMode; verbose = saved.verbose; mainAgentIcon = saved.mainAgentIcon; terminalFontSize = saved.terminalFontSize; chatTextScale = saved.chatTextScale; _localPrefTouchAt = saved.localPrefTouchAt; enterToSend = saved.enterToSend; showComposerAuxBar = saved.showComposerAuxBar; terminalAuxKeyIds = List<String>.from(saved.terminalAuxKeyIds); _drafts..clear()..addAll(saved.drafts);
      if (kDefaultRelayUrl.startsWith('https://') && activeProfile.token.isEmpty && !activeProfile.cleanBaseUrl.startsWith('https://')) activeProfile = const GatewayProfile(name: _kDefaultRelayName, baseUrl: kDefaultRelayUrl);
    }
    if (saved == null || !saved.hasSavedMainAgentIcon) unawaited(_appIconChannel.getCurrentIcon().then((nat) { if (nat != null && !_disposed && _iconSyncSeq == 0 && nat != mainAgentIcon) { mainAgentIcon = nat; channels.onMainAgentIcon(); _emit(); } }));
    if (alertsEnabled && !demoMode) _alertChannel.requestPermission().ignore();
    await refreshAll(); _pollingEnabled = enablePolling;
    if (enablePolling && _appActive) _startLoops();
  }

  void _startLoops() { _pollTimer?.cancel(); _pollTimer = Timer.periodic(const Duration(seconds: 3), (_) => refreshActiveChat()); _restartSse(); }
  void setAppActive(bool active) { if (_appActive == active || _disposed) return; _appActive = active; if (!active) { _pollTimer?.cancel(); _pollTimer = null; _sseSub?.cancel(); _sseSub = null; } else if (_pollingEnabled) { _startLoops(); refreshAll(); } }
  void _restartSse() { _sseSub?.cancel(); if (!demoMode && _appActive && _pollingEnabled) _sseSub = _transport.subscribeEvents(activeProfile).listen((evt) { if (evt['type'] == 'state') refreshStateOnly(); }); }

  Future<bool> connectGateway(GatewayProfile profile, {bool useDemo = false}) async {
    connecting = true; connectionError = null; _emit();
    try {
      if (!useDemo) { final authErr = await verifyGatewayAccess(_liveTransport, profile); if (authErr != null) { connectionError = authErr; return false; } }
      demoMode = useDemo; activeProfile = profile;
      final idx = profiles.indexWhere((p) => p.cleanBaseUrl == profile.cleanBaseUrl);
      profiles = idx >= 0 ? ([...profiles]..[idx] = profile) : [profile, ...profiles];
      await _save(); _restartSse(); await refreshAll(); return true;
    } catch (err) { connectionError = '$err'; return false; }
    finally { connecting = false; channels.bumpAll(); _emit(); }
  }

  Future<void> refreshAll() async { await refreshStateOnly(); await refreshActiveChat(); await refreshSidePanels(); }
  Future<void> syncDesktopSettingsNow() => refreshStateOnly(forceSync: true);

  void _applySyncedDesktop(SyncedDesktopSettings? syn) {
    if (syn == null) return;
    syncSources = syn.sources;
    if (syn.syncedAt <= _lastDesktopSyncAt || syn.syncedAt <= _localPrefTouchAt) return;
    _lastDesktopSyncAt = syn.syncedAt;
    if (syn.verbose != null && syn.verbose != verbose) { verbose = syn.verbose!; channels.onViewMode(); }
    final ni = syn.mainAgentIcon.isNotEmpty ? normalizeMainAgentIconId(syn.mainAgentIcon) : mainAgentIcon;
    if (ni != mainAgentIcon) { mainAgentIcon = ni; channels.onMainAgentIcon(); }
    sidebarState = syn.sidebarState; _save().ignore();
  }

  void _resetSessionFeed(String? addr) {
    _missingRecheckTimer?.cancel(); _missingRecheckTimer = null;
    _chatReqSeq += 1; _sideReqSeq += 1; _chatBusy = false;
    turnsAddress = addr; chatLoading = addr != null && addr.isNotEmpty;
    turns = const []; rawScreen = ''; pendingPrompt = null; inspector = null;
    selectedCommitSha = ''; selectedCommitDetail = null;
    gitState = const GitRepoState(); dagState = const DagWorkspaceState();
    diffFiles = const []; configFields = const []; slashCommands = const []; workspaceFiles = const [];
    _lastChatSig = ''; _lastSideSig = ''; doriThreadKey = null;
  }

  bool _applyLiveSessionTitle(String addr, String nextTitle) {
    if (nextTitle.isEmpty) return false;
    var updated = false;
    final nextTerms = <TerminalSession>[];
    for (final t in terminals) {
      if (t.address == addr && !t.isCustomTitle && t.sessionTitle != nextTitle) {
        nextTerms.add(t.copyWith(sessionTitle: nextTitle)); updated = true;
      } else if (t.children.any((c) => c.address == addr && !c.isCustomTitle && c.sessionTitle != nextTitle)) {
        nextTerms.add(t.copyWith(children: [for (final c in t.children) c.address == addr && !c.isCustomTitle ? c.copyWith(sessionTitle: nextTitle) : c])); updated = true;
      } else {
        nextTerms.add(t);
      }
    }
    if (updated) terminals = nextTerms;
    return updated;
  }

  Future<void> refreshStateOnly({bool forceSync = false}) async {
    if (_stateBusy || _disposed) return;
    _stateBusy = true;
    final reqSeq = ++_stateReqSeq;
    String? switchedTo;
    try {
      final snap = await fetchMeshStateSnapshot(_transport, activeProfile, forceSync: forceSync);
      if (_disposed || reqSeq != _stateReqSeq) return;
      final prevAddr = activeAddress;
      machines = snap.machines; terminals = snap.terminals; doriInfo = snap.doriInfo;
      accountLogin = snap.accountLogin; multiTenant = snap.multiTenant; hostConnected = snap.hostConnected; relayHosts = snap.hosts;
      final stillPresent = prevAddr != null && prevAddr.isNotEmpty && locateSessionByAddress(prevAddr, doriInfo, terminals) != null;
      if (stillPresent) { _missedActivePolls = 0; _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; activeAddress = prevAddr; }
      else if (prevAddr != null && prevAddr.isNotEmpty && terminals.isNotEmpty) {
        _missedActivePolls += 1;
        if (_missedActivePolls < 2 || DateTime.now().difference(_lastSelectedAt).inSeconds < 5) {
          activeAddress = prevAddr;
          _missingRecheckTimer ??= Timer(const Duration(seconds: 5), () { _missingRecheckTimer = null; if (!_disposed) refreshStateOnly(); });
        } else { _missedActivePolls = 0; _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; activeAddress = snap.resolveActiveAddress(null, null); }
      } else { _missedActivePolls = 0; _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; activeAddress = snap.resolveActiveAddress(prevAddr, activeSession); }
      if (activeAddress != prevAddr) { switchedTo = activeAddress; _resetSessionFeed(activeAddress); }
      _applySyncedDesktop(snap.syncedSettings);
      if (alertsEnabled && !demoMode) {
        for (final ev in _alertTracker.inspect(terminals)) { latestAlert = ev; _alertChannel.notify(ev).ignore(); channels.bump(channels.chrome); }
      }
      connectionError = null;
    } catch (err) { connectionError = '$err'; } finally { _stateBusy = false; }
    final sig = '${meshStateSignature(machines, terminals, doriInfo, activeAddress, connectionError)}|${syncSources.join(",")}|$_lastDesktopSyncAt';
    if (switchedTo != null) { _lastStateSig = sig; channels.bumpAll(); _emit(); }
    else if (sig != _lastStateSig) { _lastStateSig = sig; channels.onState(); _emit(); }
    if (switchedTo != null && switchedTo.isNotEmpty) { unawaited(refreshActiveChat(force: true)); unawaited(refreshSidePanels()); }
  }

  bool hasPendingReply(String? address) {
    final list = address == null ? null : _pendingSent[address];
    if (list == null || list.isEmpty) return false;
    final now = DateTime.now().millisecondsSinceEpoch;
    return list.any((e) => now - e.atMs <= 30000);
  }

  Future<void> refreshActiveChat({bool force = false}) async {
    final addr = activeAddress;
    if (addr == null || addr.isEmpty || _disposed || (!force && _chatBusy)) return;
    final reqSeq = ++_chatReqSeq;
    _chatBusy = true;
    try {
      final snap = await fetchChatFeedSnapshot(_transport, activeProfile, address: addr, fallbackProvider: activeSession?.provider ?? 'generic', previousDoriThreads: doriThreads, force: force);
      if (_disposed || reqSeq != _chatReqSeq || activeAddress != addr) return;
      final mergedTurns = mergeOptimisticTurns(snap.turns, _pendingSent[addr] ?? const []);
      final titleUpdated = _applyLiveSessionTitle(addr, snap.sessionTitle);
      final sig = '$addr|${chatFeedSignature(turns: mergedTurns, rawScreen: snap.rawScreen, pendingPrompt: snap.pendingPrompt, doriThreads: snap.doriThreads, inspector: snap.inspector)}';
      final wasLoading = chatLoading;
      chatLoading = false; turnsAddress = addr;
      if (sig == _lastChatSig && !titleUpdated && !wasLoading) return;
      final threadsChanged = snap.doriThreads.length != doriThreads.length;
      _lastChatSig = sig;
      turns = mergedTurns; rawScreen = snap.rawScreen; pendingPrompt = snap.pendingPrompt; doriThreads = snap.doriThreads; inspector = snap.inspector;
      if (titleUpdated) channels.onState();
      channels.onChat(threadsChanged: threadsChanged); _emit();
    } catch (_) { if (!_disposed && reqSeq == _chatReqSeq && chatLoading) { chatLoading = false; channels.onChat(); _emit(); } }
    finally { if (reqSeq == _chatReqSeq) _chatBusy = false; }
  }

  Future<void> refreshSidePanels() async {
    final cur = activeSession; if (cur == null || cur.isDori || _disposed) return;
    final addr = cur.address;
    final sideSeq = ++_sideReqSeq;
    try {
      final snap = await fetchSidePanelsSnapshot(_transport, activeProfile, addr, allBranches: gitAllBranches, showRemotes: gitShowRemotes);
      if (_disposed || sideSeq != _sideReqSeq || activeAddress != addr) return;
      final sig = '$addr|${sidePanelsSignature(gitState: snap.gitState, dagState: snap.dagState, diffFiles: snap.diffFiles, configFields: snap.configFields, slashCommands: snap.slashCommands, workspaceFiles: snap.workspaceFiles)}';
      if (sig == _lastSideSig) return;
      final compChanged = snap.slashCommands.length != slashCommands.length || snap.workspaceFiles.length != workspaceFiles.length;
      _lastSideSig = sig; gitState = snap.gitState; dagState = snap.dagState; diffFiles = snap.diffFiles; configFields = snap.configFields; slashCommands = snap.slashCommands; workspaceFiles = snap.workspaceFiles;
      channels.onSide(composerChanged: compChanged); _emit();
    } catch (_) {}
  }

  Future<void> setGitGraphFilter({bool? allBranches, bool? showRemotes}) async { if (allBranches != null) gitAllBranches = allBranches; if (showRemotes != null) gitShowRemotes = showRemotes; channels.bump(channels.inspector); await refreshSidePanels(); }
  Future<void> inspectGitCommit(String sha) async {
    if (sha.isEmpty || sha == '*' || selectedCommitSha == sha) { selectedCommitSha = ''; selectedCommitDetail = null; channels.bump(channels.inspector); return; }
    final addr = activeSession?.address; if (addr == null) return;
    selectedCommitSha = sha; loadingCommit = true; channels.bump(channels.inspector);
    try { final detail = await fetchGitCommitDetail(_transport, activeProfile, address: addr, sha: sha); if (!_disposed && activeAddress == addr && selectedCommitSha == sha) selectedCommitDetail = detail; }
    catch (err) { if (!_disposed && activeAddress == addr && selectedCommitSha == sha) selectedCommitDetail = {'hash': sha, 'error': '$err'}; }
    finally { loadingCommit = false; channels.bump(channels.inspector); }
  }
  Future<void> invalidateDagRun(String runKey, {String target = 'failed'}) async { final addr = activeSession?.address; if (addr == null || runKey.isEmpty) return; await dispatchDagInvalidate(_transport, activeProfile, address: addr, runKey: runKey, target: target); await refreshSidePanels(); }
  Future<void> selectSession(String address, {ChatViewMode? forceMode}) async {
    final changed = activeAddress != address;
    activeAddress = address; _lastSelectedAt = DateTime.now(); _missedActivePolls = 0;
    selectedCommitSha = ''; selectedCommitDetail = null;
    if (forceMode != null) _viewOverrides[address] = forceMode;
    if (changed || turnsAddress != address) { _resetSessionFeed(address); }
    else { _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; }
    channels.bumpAll(); _emit();
    await Future.wait([refreshActiveChat(force: true), refreshSidePanels()]);
  }
  void setViewMode(ChatViewMode mode) { if (activeAddress != null) { _viewOverrides[activeAddress!] = mode; channels.onViewMode(); } }
  void setInspectorTab(InspectorTab tab) { if (inspectorTab != tab) { inspectorTab = tab; channels.bump(channels.inspector); } }
  Future<void> stepRootAgent(int delta) async { final list = navigableRootAgents; if (list.isEmpty) return; final curIdx = list.indexWhere((t) => t.address == activeAddress); await selectSession(list[curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length].address); }
  void updateDraft(String text) { if (activeAddress == null) return; _drafts[activeAddress!] = text; _draftSaveTimer?.cancel(); _draftSaveTimer = Timer(const Duration(milliseconds: 400), () { if (!_disposed) _save(); }); channels.bump(channels.composer); }
  void quoteIntoComposer(String snippet) => updateDraft(currentDraft.trim().isEmpty ? '$snippet ' : '${currentDraft.trim()}\n$snippet ');

  Future<bool> sendMessage([String? explicitText, String? expectedAddress]) async {
    final addr = activeAddress, text = (explicitText ?? currentDraft).trim();
    if (addr == null || text.isEmpty || sending) return false;
    if (expectedAddress != null && expectedAddress.isNotEmpty && expectedAddress != addr) return false;
    final th = (addr.startsWith('dori://') && doriThreadKey != null) ? doriThreads.where((t) => t.key == doriThreadKey).firstOrNull : null;
    final entry = OptimisticTurnEntry(turn: ChatTurn(role: 'user', text: text, at: DateTime.now().toIso8601String(), threadKey: th?.key ?? ''), atMs: DateTime.now().millisecondsSinceEpoch);
    final bucket = _pendingSent.putIfAbsent(addr, () => <OptimisticTurnEntry>[])..add(entry);
    if (bucket.length > 10) bucket.removeRange(0, bucket.length - 10);
    if (turnsAddress == null || turnsAddress == addr) {
      turnsAddress = addr;
      turns = [...turns, entry.turn];
    }
    _lastChatSig = ''; sending = true;
    if (explicitText == null) { _drafts.remove(addr); _save().ignore(); }
    channels.onChat(); channels.bump(channels.composer); _emit();
    try {
      await dispatchChatMessage(_transport, activeProfile, address: addr, text: text, threadTarget: th, replyExternal: doriReplyExternal);
      if (activeAddress == addr) await refreshActiveChat(force: true);
      return true;
    } catch (_) {
      bucket.remove(entry);
      if (turnsAddress == addr) turns = turns.where((t) => !identical(t, entry.turn)).toList();
      _lastChatSig = ''; channels.onChat(); _emit(); rethrow;
    } finally { sending = false; channels.bump(channels.composer); channels.bump(channels.feed); }
  }

  Future<void> sendKeys(List<String> keys) async { if (activeAddress == null || activeAddress!.startsWith('dori://') || keys.isEmpty) return; await dispatchTerminalKeys(_transport, activeProfile, activeAddress!, keys); await refreshActiveChat(); }
  Future<void> updateConfigField(String key, dynamic value) async { if (activeAddress == null) return; await dispatchConfigField(_transport, activeProfile, activeAddress!, key, value); await refreshActiveChat(); await refreshSidePanels(); }

  Future<String> readArtifactPreview(String path, {String? machine}) => fetchArtifactContent(_transport, activeProfile, path: path, machine: machine ?? activeSession?.machine);
  Future<Map<String, dynamic>> fetchMachinesStatus({bool force = false}) => _transport.getJson(activeProfile, force ? '/api/machines/status?force=1' : '/api/machines/status');
  Future<void> setSessionTitle(String address, String title) async { if (address.isEmpty || address.startsWith('dori://')) return; await _transport.postJson(activeProfile, '/api/session/title', {'address': address, 'title': title.trim()}); await refreshStateOnly(forceSync: true); }

  Future<void> _syncSidebar(DesktopSidebarState next, Map<String, dynamic> body) async {
    sidebarState = next; channels.onState(); _emit();
    if (demoMode) return;
    final synced = await dispatchSidebarArchive(_transport, activeProfile, body).catchError((_) => null);
    if (synced != null && !_disposed) { sidebarState = synced; channels.onState(); _emit(); }
  }
  Future<void> setSidebarViewMode(String mode) => _syncSidebar(DesktopSidebarState(viewMode: mode == 'machines' ? 'machines' : 'projects', archived: sidebarState.archived), {'action': 'setViewMode', 'viewMode': mode == 'machines' ? 'machines' : 'projects'});
  Future<void> toggleArchiveSession(TerminalSession s) => _syncSidebar(applyLocalToggleArchive(sidebarState, s), {'action': 'toggle', 'entry': SidebarArchiveEntry(key: archiveKeyForSession(s), kind: 'item', id: s.address, label: s.workspace.isNotEmpty ? s.workspace : s.effectiveName, folder: s.cwd).toJson()});
  Future<void> unarchiveSidebarKey(String key) => _syncSidebar(DesktopSidebarState(viewMode: sidebarState.viewMode, archived: sidebarState.archived.where((e) => e.key != key).toList()), {'action': 'unarchive', 'key': key});
  Future<void> archiveCompletedSessions(List<TerminalSession> list) => _syncSidebar(applyLocalArchiveCompleted(sidebarState, list), {'action': 'archiveCompleted', 'entries': [for (final s in list.where((x) => x.status == 'idle' || x.status == 'done' || x.status == null)) {'key': archiveKeyForSession(s), 'kind': 'item', 'id': s.address, 'label': s.workspace.isNotEmpty ? s.workspace : s.effectiveName, 'folder': s.cwd, 'status': 'done'}]});
  Future<bool> submitArtifactReview({required String action, required String artifactName, required String artifactPath, String comment = ''}) async {
    final addr = activeAddress;
    if (addr == null || addr.startsWith('dori://')) return false;
    final res = await dispatchArtifactReview(_transport, activeProfile, address: addr, action: action, artifactName: artifactName, artifactPath: artifactPath, comment: comment);
    await refreshActiveChat(force: true); return res['ok'] == true;
  }
  Future<bool> closeSession(String address, {String mode = 'tab'}) async {
    if (address.isEmpty || address.startsWith('dori://')) return false;
    final res = demoMode ? {'ok': true, 'via': 'demo'} : await dispatchSessionClose(_transport, activeProfile, address: address, mode: mode).catchError((_) => {'ok': false});
    if (res['ok'] != true) return false;
    terminals = terminals.where((t) => t.address != address).map((t) => t.children.any((c) => c.address == address) ? TerminalSession(address: t.address, machine: t.machine, name: t.name, workspace: t.workspace, tabLabel: t.tabLabel, displayName: t.displayName, role: t.role, sessionTitle: t.sessionTitle, isCustomTitle: t.isCustomTitle, title: t.title, cwd: t.cwd, provider: t.provider, status: t.status, parent: t.parent, isAgent: t.isAgent, isSubAgent: t.isSubAgent, isDori: t.isDori, isDoriInternal: t.isDoriInternal, isPinned: t.isPinned, children: t.children.where((c) => c.address != address).toList()) : t).toList();
    final closedActive = activeAddress == address;
    if (closedActive) {
      final next = navigableRootAgents.firstOrNull;
      activeAddress = next?.address;
      _resetSessionFeed(activeAddress);
    }
    channels.bumpAll(); _emit();
    if (closedActive && activeAddress != null && activeAddress!.isNotEmpty) { unawaited(refreshActiveChat(force: true)); unawaited(refreshSidePanels()); }
    if (!demoMode) unawaited(refreshStateOnly(forceSync: true));
    return true;
  }

  Future<void> loadArtifact(String title, String path) async {
    selectedArtifactTitle = title; selectedArtifactPath = path; selectedArtifactContent = '불러오는 중...'; inspectorTab = InspectorTab.artifacts; channels.bump(channels.inspector);
    try { selectedArtifactContent = await fetchArtifactContent(_transport, activeProfile, path: path, machine: activeSession?.machine); } catch (err) { selectedArtifactContent = '오류: $err'; }
    channels.bump(channels.inspector);
  }
  Future<String> launchSession({String? machine, String cwd = '', List<String>? argv}) async {
    final res = await dispatchLaunchSession(_transport, activeProfile, machine: machine, cwd: cwd, argv: argv);
    final addr = '${res['address'] ?? ''}'.trim();
    await refreshAll();
    if (addr.isNotEmpty) await selectSession(addr);
    return addr;
  }

  Future<List<Map<String, dynamic>>> fetchSessionHistory({String? machine, String cwd = '', String provider = 'all'}) =>
      fetchSessionHistoryRpc(_transport, activeProfile, machine: machine, cwd: cwd, provider: provider);

  Future<Map<String, dynamic>> resumeSession({required String provider, required String id, String? machine, String cwd = ''}) async {
    final res = await dispatchResumeSession(_transport, activeProfile, provider: provider, id: id, machine: machine, cwd: cwd);
    final addr = '${res['address'] ?? ''}'.trim();
    if (res['ok'] == true) {
      await refreshAll();
      if (addr.isNotEmpty) await selectSession(addr);
    }
    return res;
  }
  void setThemeMode(ThemeMode mode) { _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch; themeMode = mode; _save(); channels.onTheme(); _emit(); }
  void toggleVerbose() { _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch; verbose = !verbose; _save(); _transport.postJson(activeProfile, '/api/prefs', {'verbose': verbose}).ignore(); channels.onViewMode(); }
  void dismissAlert() { if (latestAlert != null) { latestAlert = null; channels.bump(channels.chrome); } }
  Future<void> toggleAlerts() async { alertsEnabled = !alertsEnabled; if (alertsEnabled) await _alertChannel.requestPermission(); channels.bump(channels.chrome); _emit(); }
  Future<AppIconSyncResult> setMainAgentIcon(String presetId) async {
    _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch; final seq = ++_iconSyncSeq, target = normalizeMainAgentIconId(presetId);
    mainAgentIcon = target; channels.onMainAgentIcon(); _emit(); await _save(); _transport.postJson(activeProfile, '/api/prefs', {'mainAgentIcon': target}).ignore();
    final res = await _appIconChannel.applyPreset(target);
    if (!_disposed && seq == _iconSyncSeq) { lastAppIconSync = res; channels.onMainAgentIcon(); _emit(); }
    return res;
  }

  void setDoriThreadIsolation(String? threadKey, {bool? replyExternal}) { doriThreadKey = threadKey; doriSourceFilter = threadKey == null ? 'direct' : 'thread'; if (replyExternal != null) doriReplyExternal = replyExternal; channels.onDoriThread(); }

  @override
  void dispose() { _disposed = true; _pollTimer?.cancel(); _draftSaveTimer?.cancel(); _missingRecheckTimer?.cancel(); _sseSub?.cancel(); _liveTransport.close(); channels.dispose(); super.dispose(); }
}
