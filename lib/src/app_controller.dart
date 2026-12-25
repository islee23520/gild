import 'dart:async';
import 'package:flutter/material.dart';
import 'api_client.dart';
import 'gateway_rpc.dart';
import 'github_auth_client.dart';
import 'models.dart';
import 'prefs_store.dart';

enum ChatViewMode { chat, terminal }
enum InspectorTab { overview, dag, git, config, diff, todos, subagents, artifacts }

class HerdrAppController extends ChangeNotifier {
  HerdrAppController({HerdrTransport? liveTransport, HerdrTransport? demoTransport, bool initialDemoMode = true})
      : _liveTransport = liveTransport ?? HttpHerdrTransport(), _demoTransport = demoTransport ?? DemoHerdrTransport(), demoMode = initialDemoMode;

  final HerdrTransport _liveTransport, _demoTransport;
  bool demoMode, connecting = false, sending = false, verbose = true, doriReplyExternal = true;
  bool gitAllBranches = true, gitShowRemotes = true, loadingCommit = false;
  String? connectionError, activeAddress, doriThreadKey;
  List<GatewayProfile> profiles = const [GatewayProfile(name: 'Local / Tailscale Gateway', baseUrl: 'http://127.0.0.1:4178')];
  GatewayProfile activeProfile = const GatewayProfile(name: 'Local / Tailscale Gateway', baseUrl: 'http://127.0.0.1:4178');
  ThemeMode themeMode = ThemeMode.system;
  InspectorTab inspectorTab = InspectorTab.overview;
  List<MachineInfo> machines = const [];
  List<TerminalSession> terminals = const [];
  DoriInfo? doriInfo;
  final Map<String, ChatViewMode> _viewOverrides = {};
  final Map<String, String> _drafts = {};
  List<ChatTurn> turns = const [];
  List<DoriSlackThread> doriThreads = const [];
  String doriSourceFilter = 'direct', rawScreen = '', selectedArtifactTitle = '', selectedArtifactPath = '', selectedArtifactContent = '', selectedCommitSha = '';
  PendingPrompt? pendingPrompt;
  NativeInspectorState? inspector;
  GitRepoState gitState = const GitRepoState();
  DagWorkspaceState dagState = const DagWorkspaceState();
  Map<String, dynamic>? selectedCommitDetail;
  List<Map<String, dynamic>> diffFiles = const [], configFields = const [], slashCommands = const [];
  List<String> workspaceFiles = const [];
  Timer? _pollTimer, _draftSaveTimer;
  StreamSubscription<Map<String, dynamic>>? _sseSub;
  bool _disposed = false, _stateBusy = false, _chatBusy = false;

  void _emit() { if (!_disposed) notifyListeners(); }

  HerdrTransport get _transport => demoMode ? _demoTransport : _liveTransport;
  HerdrTransport get liveTransport => _liveTransport;
  List<TerminalSession> get rootSessions => terminals.where((t) => !t.isSubAgent).toList();
  List<TerminalSession> get navigableRootAgents => [if (doriInfo != null) doriInfo!.toSession(), ...terminals.where((t) => t.isAgent && !t.isSubAgent)];
  List<TerminalSession> get blockedAgents => terminals.where((t) => t.isAgent && t.status == 'blocked').toList();
  TerminalSession? get activeSession => locateSessionByAddress(activeAddress, doriInfo, terminals);
  String get currentDraft => _drafts[activeAddress ?? ''] ?? '';

  ChatViewMode get activeViewMode {
    final cur = activeSession;
    if (cur == null || cur.isDori || cur.isSubAgent) return ChatViewMode.chat;
    return _viewOverrides[cur.address] ?? (cur.isAgent ? ChatViewMode.chat : ChatViewMode.terminal);
  }

  Future<void> _save() => persistLocalState(profiles: profiles, activeProfile: activeProfile, demoMode: demoMode, themeMode: themeMode, verbose: verbose, drafts: _drafts);

  Future<void> init({bool enablePolling = true}) async {
    final saved = await loadSavedLocalState(demoMode);
    if (saved != null) {
      profiles = saved.profiles;
      activeProfile = saved.activeProfile;
      demoMode = saved.demoMode;
      themeMode = saved.themeMode;
      verbose = saved.verbose;
      _drafts..clear()..addAll(saved.drafts);
    }
    await refreshAll();
    if (enablePolling) {
      _pollTimer?.cancel();
      _pollTimer = Timer.periodic(const Duration(seconds: 3), (_) => refreshActiveChat());
      _restartSse();
    }
  }

  void _restartSse() {
    _sseSub?.cancel();
    if (!demoMode) {
      _sseSub = _transport.subscribeEvents(activeProfile).listen((evt) { if (evt['type'] == 'state') refreshStateOnly(); });
    }
  }

  Future<bool> connectGateway(GatewayProfile profile, {bool useDemo = false}) async {
    connecting = true;
    connectionError = null;
    notifyListeners();
    try {
      if (!useDemo) {
        final authErr = await verifyGatewayAccess(_liveTransport, profile);
        if (authErr != null) { connectionError = authErr; return false; }
      }
      demoMode = useDemo;
      activeProfile = profile;
      final idx = profiles.indexWhere((p) => p.cleanBaseUrl == profile.cleanBaseUrl);
      profiles = idx >= 0 ? ([...profiles]..[idx] = profile) : [profile, ...profiles];
      await _save();
      _restartSse();
      await refreshAll();
      return true;
    } catch (err) {
      connectionError = '$err';
      return false;
    } finally {
      connecting = false;
      notifyListeners();
    }
  }

  Future<void> refreshAll() async { await refreshStateOnly(); await refreshActiveChat(); await refreshSidePanels(); }

  Future<void> refreshStateOnly() async {
    if (_stateBusy || _disposed) return;
    _stateBusy = true;
    try {
      final snap = await fetchMeshStateSnapshot(_transport, activeProfile);
      if (_disposed) return;
      machines = snap.machines; terminals = snap.terminals; doriInfo = snap.doriInfo;
      activeAddress = snap.resolveActiveAddress(activeAddress, activeSession);
      connectionError = null;
    } catch (err) { connectionError = '$err'; } finally { _stateBusy = false; }
    _emit();
  }

  Future<void> refreshActiveChat({bool force = false}) async {
    final addr = activeAddress;
    if (addr == null || addr.isEmpty || _disposed || (!force && _chatBusy)) return;
    _chatBusy = true;
    try {
      final snap = await fetchChatFeedSnapshot(_transport, activeProfile, address: addr, fallbackProvider: activeSession?.provider ?? 'generic', previousDoriThreads: doriThreads);
      if (_disposed || activeAddress != addr) return;
      turns = snap.turns; rawScreen = snap.rawScreen; pendingPrompt = snap.pendingPrompt; doriThreads = snap.doriThreads; inspector = snap.inspector;
      _emit();
    } catch (_) {} finally { _chatBusy = false; }
  }

  Future<void> refreshSidePanels() async {
    final cur = activeSession;
    if (cur == null || cur.isDori || _disposed) return;
    final addr = cur.address;
    try {
      final snap = await fetchSidePanelsSnapshot(_transport, activeProfile, addr, allBranches: gitAllBranches, showRemotes: gitShowRemotes);
      if (_disposed || activeAddress != addr) return;
      gitState = snap.gitState; dagState = snap.dagState; diffFiles = snap.diffFiles; configFields = snap.configFields; slashCommands = snap.slashCommands; workspaceFiles = snap.workspaceFiles;
      _emit();
    } catch (_) {}
  }

  Future<void> setGitGraphFilter({bool? allBranches, bool? showRemotes}) async {
    if (allBranches != null) gitAllBranches = allBranches;
    if (showRemotes != null) gitShowRemotes = showRemotes;
    notifyListeners();
    await refreshSidePanels();
  }

  Future<void> inspectGitCommit(String sha) async {
    if (sha.isEmpty || sha == '*' || selectedCommitSha == sha) {
      selectedCommitSha = ''; selectedCommitDetail = null; notifyListeners(); return;
    }
    final addr = activeSession?.address;
    if (addr == null) return;
    selectedCommitSha = sha; loadingCommit = true; notifyListeners();
    try {
      final detail = await fetchGitCommitDetail(_transport, activeProfile, address: addr, sha: sha);
      if (!_disposed && activeAddress == addr && selectedCommitSha == sha) selectedCommitDetail = detail;
    } catch (err) {
      if (!_disposed && activeAddress == addr && selectedCommitSha == sha) selectedCommitDetail = {'hash': sha, 'error': '$err'};
    } finally { loadingCommit = false; _emit(); }
  }

  Future<void> invalidateDagRun(String runKey, {String target = 'failed'}) async {
    final addr = activeSession?.address;
    if (addr == null || runKey.isEmpty) return;
    await dispatchDagInvalidate(_transport, activeProfile, address: addr, runKey: runKey, target: target);
    await refreshSidePanels();
  }

  Future<void> selectSession(String address, {ChatViewMode? forceMode}) async {
    activeAddress = address; selectedCommitSha = ''; selectedCommitDetail = null;
    if (forceMode != null) _viewOverrides[address] = forceMode;
    _emit();
    await Future.wait([refreshActiveChat(force: true), refreshSidePanels()]);
  }

  void setViewMode(ChatViewMode mode) { if (activeAddress != null) { _viewOverrides[activeAddress!] = mode; notifyListeners(); } }

  Future<void> stepRootAgent(int delta) async {
    final list = navigableRootAgents;
    if (list.isEmpty) return;
    final curIdx = list.indexWhere((t) => t.address == activeAddress);
    await selectSession(list[curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length].address);
  }

  void updateDraft(String text) {
    if (activeAddress == null) return;
    _drafts[activeAddress!] = text;
    _draftSaveTimer?.cancel();
    _draftSaveTimer = Timer(const Duration(milliseconds: 400), () { if (!_disposed) _save(); });
    _emit();
  }
  void quoteIntoComposer(String snippet) => updateDraft(currentDraft.trim().isEmpty ? '$snippet ' : '${currentDraft.trim()}\n$snippet ');

  Future<bool> sendMessage([String? explicitText]) async {
    final addr = activeAddress, text = (explicitText ?? currentDraft).trim();
    if (addr == null || text.isEmpty || sending) return false;
    sending = true;
    notifyListeners();
    try {
      final th = (addr.startsWith('dori://') && doriThreadKey != null) ? doriThreads.where((t) => t.key == doriThreadKey).firstOrNull : null;
      await dispatchChatMessage(_transport, activeProfile, address: addr, text: text, threadTarget: th, replyExternal: doriReplyExternal);
      if (explicitText == null) { _drafts.remove(addr); await _save(); }
      await refreshActiveChat();
      return true;
    } finally {
      sending = false;
      notifyListeners();
    }
  }

  Future<void> sendKeys(List<String> keys) async {
    if (activeAddress == null || activeAddress!.startsWith('dori://') || keys.isEmpty) return;
    await dispatchTerminalKeys(_transport, activeProfile, activeAddress!, keys);
    await refreshActiveChat();
  }

  Future<void> updateConfigField(String key, dynamic value) async {
    if (activeAddress == null) return;
    await dispatchConfigField(_transport, activeProfile, activeAddress!, key, value);
    await refreshActiveChat();
    await refreshSidePanels();
  }

  Future<void> loadArtifact(String title, String path) async {
    selectedArtifactTitle = title; selectedArtifactPath = path; selectedArtifactContent = '불러오는 중...';
    inspectorTab = InspectorTab.artifacts;
    notifyListeners();
    try { selectedArtifactContent = await fetchArtifactContent(_transport, activeProfile, path: path, machine: activeSession?.machine); }
    catch (err) { selectedArtifactContent = '오류: $err'; }
    notifyListeners();
  }

  Future<void> launchSession({String? machine, String cwd = '', List<String>? argv}) async {
    await dispatchLaunchSession(_transport, activeProfile, machine: machine, cwd: cwd, argv: argv);
    await refreshAll();
  }

  void setThemeMode(ThemeMode mode) {
    themeMode = mode; _save();
    _transport.postJson(activeProfile, '/api/prefs', {'theme': mode == ThemeMode.dark ? 'dark' : (mode == ThemeMode.light ? 'light' : 'system')}).ignore();
    notifyListeners();
  }

  void toggleVerbose() {
    verbose = !verbose; _save();
    _transport.postJson(activeProfile, '/api/prefs', {'verbose': verbose}).ignore();
    notifyListeners();
  }

  void setDoriThreadIsolation(String? threadKey, {bool? replyExternal}) {
    doriThreadKey = threadKey; doriSourceFilter = threadKey == null ? 'direct' : 'thread';
    if (replyExternal != null) doriReplyExternal = replyExternal;
    notifyListeners();
  }

  @override
  void dispose() { _disposed = true; _pollTimer?.cancel(); _draftSaveTimer?.cancel(); _sseSub?.cancel(); super.dispose(); }
}
