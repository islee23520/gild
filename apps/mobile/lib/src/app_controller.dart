import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;
import 'dart:math';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'agent_summon.dart';
import 'answer_card_layout.dart';
import 'app_updater.dart';
import 'biometric_lock.dart';
import 'browser_session_state.dart';
import 'desktop_platform.dart';
import 'dori_inbox_policy.dart';
import 'workspace_guests.dart';
import 'api_client.dart';
import 'gateway_rpc.dart';
import 'gemini_usage_tracker.dart';
import 'github_auth_client.dart';
import 'gonow_attribution.dart';
import 'i18n.dart';
import 'input_keys.dart';
import 'main_agent_icon.dart';
import 'media_e2ee_cache.dart';
import 'models.dart';
import 'notifications.dart';
import 'prefs_store.dart';
import 'pty_answer_sender.dart';
import 'secure_store.dart';
import 'sse_client.dart';
import 'state_diff.dart';
import 'theme.dart';
import 'ui_channels.dart';
import 'viewport_layout.dart';

const String kAppVersion = '0.2.95';
const int kAppBuildNumber = 108;

final RegExp _kStrictAppVersionRe = RegExp(r'^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:\+(\d{1,9}))?$');

/// Compares a candidate app version (e.g. `v0.2.71`, `0.2.71+85`, `v0.2.72+86`)
/// against [currentVersion] + [currentBuild]. Strictly validates case-sensitive
/// `^v?\d{1,9}\.\d{1,9}\.\d{1,9}(?:\+\d{1,9})?$` without overflow or exceptions.
bool isNewerAppVersion(
  String candidate, {
  String currentVersion = kAppVersion,
  int currentBuild = kAppBuildNumber,
}) {
  final mCand = _kStrictAppVersionRe.firstMatch(candidate.trim());
  final mCur = _kStrictAppVersionRe.firstMatch(currentVersion.trim());
  if (mCand == null || mCur == null) return false;

  final candSemver = [int.tryParse(mCand.group(1)!), int.tryParse(mCand.group(2)!), int.tryParse(mCand.group(3)!)];
  final curSemver = [int.tryParse(mCur.group(1)!), int.tryParse(mCur.group(2)!), int.tryParse(mCur.group(3)!)];
  if (candSemver.any((n) => n == null) || curSemver.any((n) => n == null)) return false;
  if (candSemver.every((n) => n == 0)) return false;

  for (var i = 0; i < 3; i++) {
    if (candSemver[i]! != curSemver[i]!) return candSemver[i]! > curSemver[i]!;
  }
  final candBuild = mCand.group(4) != null ? int.tryParse(mCand.group(4)!) : null;
  final curBuild = mCur.group(4) != null ? (int.tryParse(mCur.group(4)!) ?? currentBuild) : currentBuild;
  if (candBuild != null) return candBuild > curBuild;
  return false;
}
const String _kGildRelayEnv = String.fromEnvironment('GILD_DEFAULT_RELAY_URL', defaultValue: '');
const String _kLegacyRelayEnv = String.fromEnvironment('GONOW_DEFAULT_RELAY_URL', defaultValue: 'http://127.0.0.1:4178');
const String kDefaultRelayUrl = _kGildRelayEnv != '' ? _kGildRelayEnv : _kLegacyRelayEnv;
const String _kDefaultRelayName = kDefaultRelayUrl == 'http://127.0.0.1:4178' ? 'Local / Tailscale Gateway' : 'Gild Relay';

enum ChatViewMode { chat, terminal }
enum InspectorTab { overview, dag, git, config, diff, todos, subagents, tools, artifacts, browser }

String _turnAnchorKey(ChatTurn t) {
  final sid = t.invocationId.trim();
  return '$sid\x1f${t.role.trim()}\x1f${t.at.trim()}\x1f${t.text.trim()}\x1f${t.workSummary.trim()}\x1f${t.work.length}';
}

bool _sameAgentTurnIdentity(ChatTurn a, ChatTurn b, {bool anchored = false}) {
  if (a.role.trim() != 'agent' || b.role.trim() != 'agent') return false;
  final sidA = a.invocationId.trim();
  final sidB = b.invocationId.trim();
  if (sidA.isNotEmpty && sidB.isNotEmpty) return sidA == sidB;
  final atA = a.at.trim();
  final atB = b.at.trim();
  if (atA.isNotEmpty && atB.isNotEmpty && atA != atB) return anchored;
  return true;
}

bool _isStreamingGrowth(ChatTurn prevTurn, ChatTurn nextTurn, {bool anchored = false}) {
  if (!_sameAgentTurnIdentity(prevTurn, nextTurn, anchored: anchored)) return false;
  final prevText = prevTurn.text.trim();
  final nextText = nextTurn.text.trim();
  return (nextText.length > prevText.length && (prevText.isEmpty || nextText.startsWith(prevText))) ||
      (nextText == prevText && nextTurn.work.length > prevTurn.work.length);
}

bool _isStreamingRegression(ChatTurn prevTurn, ChatTurn nextTurn, {bool anchored = false}) {
  if (!_sameAgentTurnIdentity(prevTurn, nextTurn, anchored: anchored)) return false;
  final prevText = prevTurn.text.trim();
  final nextText = nextTurn.text.trim();
  return (prevText.length > nextText.length && (nextText.isEmpty || prevText.startsWith(nextText))) ||
      (nextText == prevText && prevTurn.work.length > nextTurn.work.length);
}

bool _isWorkCapUpdate(ChatTurn prevTurn, ChatTurn nextTurn, {bool anchored = false}) {
  if (!_sameAgentTurnIdentity(prevTurn, nextTurn, anchored: anchored)) return false;
  return prevTurn.text.trim() == nextTurn.text.trim() &&
      prevTurn.work.isNotEmpty &&
      prevTurn.work.length == nextTurn.work.length;
}

/// Merges incoming native turns monotonically within the same conversation so
/// transient empty, stale, or shorter-window polls never drop older loaded
/// history or recently delivered messages.
List<ChatTurn> mergeNativeTurnsMonotonic({
  required List<ChatTurn> previous,
  required List<ChatTurn> incoming,
  bool sameConversation = true,
  String prevConvId = '',
  String nextConvId = '',
  bool sameSessionGeneration = true,
}) {
  final prevId = prevConvId.trim();
  final nextId = nextConvId.trim();

  if (!sameConversation || !sameSessionGeneration) return incoming;
  if (prevId.isNotEmpty && nextId.isNotEmpty && prevId != nextId) return incoming;
  if (prevId.isNotEmpty && nextId.isEmpty && incoming.isNotEmpty) return incoming;

  // Case 0: empty previous or transient empty incoming (within verified same session).
  if (previous.isEmpty) return incoming;
  if (incoming.isEmpty) return previous;

  final prevKeys = [for (final t in previous) _turnAnchorKey(t)];
  final nextKeys = [for (final t in incoming) _turnAnchorKey(t)];
  final prevLen = prevKeys.length;
  final nextLen = nextKeys.length;

  int? bestOffset;
  var bestExact = -1;
  var bestOverlap = -1;
  var bestStream = 1 << 30;
  var bestRelaxed = 1 << 30;
  for (var offset = -(nextLen - 1); offset <= prevLen - 1; offset++) {
    final startJ = max(0, -offset);
    final endJ = min(nextLen, prevLen - offset);
    final overlapLen = endJ - startJ;
    if (overlapLen <= 0) continue;
    var exactCount = 0;
    var streamCount = 0;
    var relaxedStreamCount = 0;
    var valid = true;
    for (var j = startJ; j < endJ; j++) {
      if (prevKeys[offset + j] == nextKeys[j]) {
        exactCount += 1;
      } else {
        final p = previous[offset + j];
        final n = incoming[j];
        if (_isStreamingGrowth(p, n) || _isStreamingRegression(p, n) || _isWorkCapUpdate(p, n)) {
          streamCount += 1;
        } else if (_isStreamingGrowth(p, n, anchored: true) ||
            _isStreamingRegression(p, n, anchored: true) ||
            _isWorkCapUpdate(p, n, anchored: true)) {
          streamCount += 1;
          relaxedStreamCount += 1;
        } else {
          valid = false;
          break;
        }
      }
    }
    if (valid && relaxedStreamCount > 0 && exactCount == 0) {
      valid = false;
    }
    if (!valid) continue;
    final better = bestOffset == null ||
        exactCount > bestExact ||
        (exactCount == bestExact && overlapLen > bestOverlap) ||
        (exactCount == bestExact && overlapLen == bestOverlap && streamCount < bestStream) ||
        (exactCount == bestExact &&
            overlapLen == bestOverlap &&
            streamCount == bestStream &&
            relaxedStreamCount < bestRelaxed) ||
        (exactCount == bestExact &&
            overlapLen == bestOverlap &&
            streamCount == bestStream &&
            relaxedStreamCount == bestRelaxed &&
            offset > bestOffset);
    if (better) {
      bestOffset = offset;
      bestExact = exactCount;
      bestOverlap = overlapLen;
      bestStream = streamCount;
      bestRelaxed = relaxedStreamCount;
    }
  }

  if (bestOffset == null) return incoming;

  final startJ = max(0, -bestOffset);
  final endJ = min(nextLen, prevLen - bestOffset);
  final prefix = bestOffset > 0
      ? previous.sublist(0, bestOffset)
      : (bestOffset < 0 ? incoming.sublist(0, -bestOffset) : const <ChatTurn>[]);
  final overlap = <ChatTurn>[
    for (var j = startJ; j < endJ; j++)
      _isStreamingRegression(previous[bestOffset + j], incoming[j], anchored: bestExact > 0)
          ? previous[bestOffset + j]
          : incoming[j],
  ];
  final suffix = (bestOffset + nextLen < prevLen)
      ? previous.sublist(bestOffset + nextLen)
      : ((bestOffset + nextLen > prevLen) ? incoming.sublist(prevLen - bestOffset) : const <ChatTurn>[]);
  return [...prefix, ...overlap, ...suffix];
}

class _ScopedPendingTurn {
  const _ScopedPendingTurn({
    required this.entry,
    required this.sessionGen,
    required this.convId,
  });
  final OptimisticTurnEntry entry;
  final String sessionGen;
  final String convId;
}

class _CachedFeedSnapshot {
  const _CachedFeedSnapshot({
    required this.turns,
    required this.rawScreen,
    required this.cachedAtMs,
    this.gatewayKey = '',
    this.sessionGeneration = '',
    this.fgPid = 0,
    this.usingNative = true,
    this.convId = '',
    this.pendingPrompt,
    this.inspector,
    this.totalTurns = 0,
    this.hasMoreOlder = false,
  });
  final List<ChatTurn> turns;
  final String rawScreen;
  final int cachedAtMs;
  final String gatewayKey;
  final String sessionGeneration;
  final int fgPid;
  final bool usingNative;
  final String convId;
  final PendingPrompt? pendingPrompt;
  final NativeInspectorState? inspector;
  final int totalTurns;
  final bool hasMoreOlder;
}

class HerdrAppController extends ChangeNotifier {
  HerdrAppController({
    HerdrTransport? liveTransport,
    HerdrTransport? demoTransport,
    AppIconChannel? appIconChannel,
    AgentAlertChannel? alertChannel,
    MediaE2eeCache? mediaCache,
    MediaChunkFetcher? mediaChunkFetcher,
    PtyAnswerDispatcher? ptyAnswerDispatcher,
    SecureStoreChannel? secureStore,
    BiometricLockChannel? biometricLock,
    Duration sseInitialBackoff = const Duration(seconds: 2),
    bool initialDemoMode = true,
    bool showOnboardingIfFresh = false,
  })  : _liveTransport = liveTransport ?? HttpHerdrTransport(),
        _demoTransport = demoTransport ?? DemoHerdrTransport(),
        _appIconChannel = appIconChannel ?? const AppIconChannel(),
        _alertChannel = alertChannel ?? const AgentAlertChannel(),
        mediaCache = mediaCache ?? MediaE2eeCache(),
        _ownsMediaCache = mediaCache == null,
        _mediaChunkFetcher = mediaChunkFetcher,
        _ptyAnswerDispatcher = ptyAnswerDispatcher,
        _secureStore = secureStore ?? const SecureStoreChannel(),
        _biometricLock = biometricLock ?? const BiometricLockChannel(),
        _showOnboardingIfFresh = showOnboardingIfFresh,
        _showOnboarding = showOnboardingIfFresh,
        demoMode = showOnboardingIfFresh ? false : initialDemoMode {
    _sseClient = EncryptedSseClient(
      onEvent: _handleSseEvent,
      onResync: _handleSseResync,
      onRevoked: _handleSseRevoked,
      initialBackoff: sseInitialBackoff,
    );
  }

  final HerdrTransport _liveTransport, _demoTransport;
  final AppIconChannel _appIconChannel;
  final AgentAlertChannel _alertChannel;
  final MediaE2eeCache mediaCache;
  final bool _ownsMediaCache;
  final MediaChunkFetcher? _mediaChunkFetcher;
  final PtyAnswerDispatcher? _ptyAnswerDispatcher;
  final SecureStoreChannel _secureStore;
  final BiometricLockChannel _biometricLock;
  bool biometricLockEnabled = false;
  bool biometricUnlocked = true;
  bool biometricAuthenticating = false;
  String biometricError = '';
  bool get isBiometricLocked => biometricLockEnabled && !biometricUnlocked;

  Future<BiometricAvailability> checkBiometricAvailability() => _biometricLock.isAvailable();

  void lockForBiometricPrivacy() {
    if (!biometricLockEnabled || biometricAuthenticating) return;
    if (!biometricUnlocked) return;
    biometricUnlocked = false;
    biometricError = '';
    channels.bump(channels.chrome);
    _emit();
  }

  Future<bool> unlockWithBiometrics({String? reason}) async {
    if (!biometricLockEnabled) {
      biometricUnlocked = true;
      biometricError = '';
      return true;
    }
    if (biometricAuthenticating) return false;
    biometricAuthenticating = true;
    biometricError = '';
    channels.bump(channels.chrome);
    _emit();
    try {
      final res = await _biometricLock.authenticate(
        reason: reason ?? '대화 내용과 세션 정보를 보려면 생체 인증이 필요합니다.',
      );
      if (res.ok) {
        biometricUnlocked = true;
        biometricError = '';
        return true;
      }
      biometricError = res.error.isNotEmpty ? res.error : '생체 인증에 실패했습니다. 다시 시도해 주세요.';
      return false;
    } finally {
      biometricAuthenticating = false;
      channels.bump(channels.chrome);
      _emit();
    }
  }

  Future<bool> setBiometricLockEnabled(bool enabled) async {
    if (biometricLockEnabled == enabled) return true;
    if (biometricAuthenticating) return false;
    biometricAuthenticating = true;
    biometricError = '';
    channels.bump(channels.chrome);
    _emit();
    try {
      if (enabled) {
        final avail = await _biometricLock.isAvailable();
        if (!avail.available) {
          biometricError = '이 기기에 생체 인증 또는 화면 잠금이 설정되어 있지 않습니다.';
          return false;
        }
      }
      final res = await _biometricLock.authenticate(
        reason: enabled
            ? '생체 인식 보안 잠금을 활성화하려면 본인 인증이 필요합니다.'
            : '생체 인식 보안 잠금을 해제하려면 본인 인증이 필요합니다.',
      );
      if (!res.ok) {
        biometricError = res.error.isNotEmpty ? res.error : '생체 인증이 취소되었습니다.';
        return false;
      }
      biometricLockEnabled = enabled;
      biometricUnlocked = true;
      biometricError = '';
      unawaited(_biometricLock.setSecureScreen(enabled));
      await _save(saveTokens: false);
      return true;
    } finally {
      biometricAuthenticating = false;
      channels.bump(channels.chrome);
      _emit();
    }
  }
  late final MobileBrowserSessionState browserSession = MobileBrowserSessionState(this);
  String _geminiApiKey = '';
  bool get hasGeminiApiKey => _geminiApiKey.trim().isNotEmpty;
  String get geminiApiKey => _geminiApiKey;
  String get geminiApiKeyMasked {
    final clean = _geminiApiKey.trim();
    if (clean.isEmpty) return '';
    return clean.length >= 4 ? '••••${clean.substring(clean.length - 4)}' : '••••';
  }

  Future<bool> setGeminiApiKey(String raw) async {
    final clean = raw.trim().replaceAll(RegExp(r'^["\x27]+|["\x27]+$'), '').trim();
    if (clean.isEmpty) {
      await clearGeminiApiKey();
      return true;
    }
    final ok = await saveSecureGeminiApiKey(clean, store: _secureStore);
    _geminiApiKey = clean;
    channels.bump(channels.chrome);
    _emit();
    return ok;
  }

  Future<void> clearGeminiApiKey() async {
    await deleteSecureGeminiApiKey(store: _secureStore);
    _geminiApiKey = '';
    channels.bump(channels.chrome);
    _emit();
  }
  late final EncryptedSseClient _sseClient;
  final AgentAlertTracker _alertTracker = AgentAlertTracker();
  final GeminiUsageTracker geminiUsage = GeminiUsageTracker();
  final UiChannels channels = UiChannels();
  final bool _showOnboardingIfFresh;
  bool _showOnboarding = false;
  bool onboardingDone = false;
  bool get showOnboarding => _showOnboarding;
  bool demoMode, connecting = false, sending = false, verbose = true, doriReplyExternal = true, alertsEnabled = true;
  bool enterToSend = false, showComposerAuxBar = false, showVoiceCallOverlay = true, terminalFitWidth = false;
  bool syncHostTheme = false;
  HostThemeTokens? latestHostThemeTokens;
  int sseResyncCount = 0;
  bool sseRevoked = false;
  List<String> terminalAuxKeyIds = List<String>.from(kDefaultAuxKeyIds);
  double terminalFontSize = 12.0, chatTextScale = 1.0, terminalFitZoom = 1.0;
  AgentAlertEvent? latestAlert;
  bool gitAllBranches = true, gitShowRemotes = true, loadingCommit = false;
  int customDoriAvatarVersion = 0;
  Uint8List? localDemoCustomAvatarBytes;
  bool uploadingCustomAvatar = false;
  String? customAvatarMessage;
  int _lastAvatarMetaSyncMs = 0;
  int userAvatarVersion = 0;
  String userAvatarPreset = 'neutral';
  bool hasCustomUserAvatar = false;
  Uint8List? localDemoCustomUserAvatarBytes;
  bool uploadingUserAvatar = false;
  String? userAvatarMessage;
  int _lastUserAvatarMetaSyncMs = 0;
  String? connectionError, activeAddress, doriThreadKey, doriInlineReplyKey;
  int _consecutiveStateErrors = 0;

  bool get hasAuthError {
    final e = connectionError;
    if (e == null || e.isEmpty) return false;
    return e.contains('401') || e.contains('Unauthorized') || e.contains('403') || e.contains('user_not_allowed');
  }
  String mobileDeviceId = '', activeNavTab = 'chat', remoteControlNotice = '';
  void Function({required String tab, String? address, ChatViewMode? viewMode, required String notice})? onRemoteNavigate;
  final Set<String> _handledCmdIds = <String>{};
  String mainAgentIcon = kDefaultMainAgentIcon;
  AppIconSyncResult? lastAppIconSync;
  List<GatewayProfile> profiles = const [GatewayProfile(name: _kDefaultRelayName, baseUrl: kDefaultRelayUrl)];
  GatewayProfile activeProfile = const GatewayProfile(name: _kDefaultRelayName, baseUrl: kDefaultRelayUrl);
  ThemeMode themeMode = ThemeMode.system;
  String themePreset = kDefaultThemePreset;
  String appLocale = 'auto';
  InspectorTab inspectorTab = InspectorTab.overview;
  List<MachineInfo> machines = const [];
  List<TerminalSession> terminals = const [];
  List<String> syncSources = const [];
  DesktopSidebarState sidebarState = const DesktopSidebarState();
  List<RelayHostInfo> relayHosts = const [];
  String accountLogin = '';
  String latestApkVersion = '';
  bool apkAvailable = false;
  bool voiceLiveGeminiAvailable = false;
  bool voiceLiveHostStreamAvailable = false;
  bool voiceLiveHealthChecked = false;
  bool multiTenant = false, hostConnected = true;

  List<Map<String, dynamic>> fleetSessionHistory = const [];
  List<Map<String, dynamic>> fleetSessionMachines = const [];
  bool fleetSessionHistoryLoading = false;
  String fleetSessionHistoryError = '';
  String _fleetHistoryProvider = 'all';
  int _fleetHistoryFetchedAtMs = 0;
  int _fleetHistoryReqSeq = 0;

  final AppUpdaterBridge _appUpdater = AppUpdaterBridge();
  String latestApkSha256 = '';
  String iosTestflightUrl = '';
  String iosLatestVersion = '';
  bool updateDownloading = false;
  double updateProgress = 0.0;
  String updatePhase = '';
  String updateError = '';
  bool updateNeedsInstallPerm = false;
  bool updateBannerDismissed = false;
  int _lastAutoUpdateCheckMs = 0;

  bool get _isIosDevice {
    try { return Platform.isIOS; } catch (_) { return false; }
  }

  bool get _isAndroidDevice {
    try { return Platform.isAndroid; } catch (_) { return false; }
  }

  String get latestUpdateLabel {
    if (_isIosDevice && iosLatestVersion.isNotEmpty) return iosLatestVersion;
    return latestApkVersion.isNotEmpty ? latestApkVersion : '최신';
  }

  bool get hasAppUpdate {
    if (_isIosDevice) {
      if (iosTestflightUrl.isEmpty || iosLatestVersion.isEmpty) return false;
      final norm = iosLatestVersion.replaceAllMapped(RegExp(r'\s*\(Build\s+(\d+)\)', caseSensitive: false), (m) => '+${m.group(1)}');
      return isNewerAppVersion(norm);
    }
    if (!apkAvailable) return false;
    return isNewerAppVersion(latestApkVersion);
  }

  bool get showUpdateBanner => !demoMode && (updateDownloading || updateNeedsInstallPerm || (hasAppUpdate && !updateBannerDismissed));

  String get apkDownloadUrl {
    final v = latestApkVersion.trim();
    return v.isEmpty
        ? '${activeProfile.cleanBaseUrl}/download/gild-android.apk'
        : '${activeProfile.cleanBaseUrl}/download/gild-android.apk?v=${Uri.encodeQueryComponent(v)}';
  }

  void dismissUpdateBanner() {
    updateBannerDismissed = true;
    channels.bump(channels.chrome);
    _emit();
  }

  Future<void> startAppUpdate() async {
    if (_disposed || updateDownloading) return;
    updateError = '';
    if (_isIosDevice && iosTestflightUrl.isNotEmpty) {
      await GithubAuthClient(liveTransport).openExternalUrl(iosTestflightUrl);
      return;
    }
    if (!apkAvailable) {
      await checkAppUpdate();
      if (!apkAvailable) return;
    }
    if (!_isAndroidDevice) {
      await GithubAuthClient(liveTransport).openExternalUrl(apkDownloadUrl);
      return;
    }
    updateDownloading = true;
    updateProgress = 0.0;
    updatePhase = 'downloading';
    updateBannerDismissed = false;
    channels.bump(channels.chrome);
    _emit();
    _appUpdater.setProgressHandler((p) {
      if (_disposed) return;
      updateProgress = (p.percent / 100.0).clamp(0.0, 1.0);
      updatePhase = p.phase;
      channels.bump(channels.chrome);
      _emit();
    });
    final res = await _appUpdater.downloadAndInstall(
      url: apkDownloadUrl,
      expectedSha256: latestApkSha256,
    );
    _appUpdater.setProgressHandler(null);
    if (_disposed) return;
    updateDownloading = false;
    if (res.status == 'unsupported') {
      await GithubAuthClient(liveTransport).openExternalUrl(apkDownloadUrl);
    } else if (res.ok && res.status == 'needs_permission') {
      updateNeedsInstallPerm = true;
      updateError = '';
    } else if (res.ok) {
      updateNeedsInstallPerm = false;
      updateError = '';
    } else {
      updateError = res.error.isNotEmpty ? res.error : '업데이트 설치 실패';
    }
    channels.bump(channels.chrome);
    _emit();
  }

  Future<void> onAppResumedForUpdate() async {
    if (_disposed || demoMode) return;
    if (updateNeedsInstallPerm) {
      final res = await _appUpdater.installPendingUpdate();
      if (!_disposed && res.ok) {
        updateNeedsInstallPerm = false;
        channels.bump(channels.chrome);
        _emit();
      }
    }
    final now = DateTime.now().millisecondsSinceEpoch;
    if (now - _lastAutoUpdateCheckMs >= 10 * 60 * 1000) {
      _lastAutoUpdateCheckMs = now;
      await checkAppUpdate();
    }
  }

  Future<void> refreshHealth() async {
    if (_disposed || activeProfile.cleanBaseUrl.isEmpty) return;
    try {
      final h = await fetchHealthRpc(_transport, activeProfile);
      final avail = !demoMode && h['apkAvailable'] == true;
      final ver = demoMode ? '' : '${h['apkVersion'] ?? ''}'.trim();
      final sha = demoMode ? '' : '${h['apkSha256'] ?? ''}'.trim();
      final tfUrl = demoMode ? '' : '${h['iosTestflightUrl'] ?? ''}'.trim();
      final iosVer = demoMode ? '' : '${h['iosVersion'] ?? ''}'.trim();
      final vl = h['voiceLive'];
      final nextGemini = vl is Map && vl['geminiLive'] == true;
      final nextHostStream = vl is Map && vl['hostAgyStream'] == true;
      if (avail != apkAvailable ||
          ver != latestApkVersion ||
          sha != latestApkSha256 ||
          tfUrl != iosTestflightUrl ||
          iosVer != iosLatestVersion ||
          nextGemini != voiceLiveGeminiAvailable ||
          nextHostStream != voiceLiveHostStreamAvailable ||
          !voiceLiveHealthChecked) {
        if (ver != latestApkVersion) updateBannerDismissed = false;
        apkAvailable = avail;
        latestApkVersion = ver;
        latestApkSha256 = sha;
        iosTestflightUrl = tfUrl;
        iosLatestVersion = iosVer;
        voiceLiveGeminiAvailable = nextGemini;
        voiceLiveHostStreamAvailable = nextHostStream;
        voiceLiveHealthChecked = true;
        channels.bump(channels.chrome);
        _emit();
      }
    } catch (_) {}
  }

  Future<void> checkAppUpdate() => demoMode ? Future<void>.value() : refreshHealth();
  int _lastDesktopSyncAt = 0, _localPrefTouchAt = 0, _iconSyncSeq = 0;
  DoriInfo? doriInfo;
  ChatViewMode globalViewMode = ChatViewMode.chat;
  final Map<String, String> _drafts = {};
  final Map<String, QuotedReply> _quotes = {};
  final Map<String, List<ArtifactReviewComment>> _reviewComments = {};
  int _quoteFocusSeq = 0;
  int _composerFocusSeq = 0;
  final Map<String, List<_ScopedPendingTurn>> _pendingSent = {};
  final Map<String, _CachedFeedSnapshot> _feedCache = {};
  List<String> renderedSessionOrder = const [];
  bool scrollBottomInstant = false;

  void recordRenderedSessionOrder(List<String> addresses) {
    if (addresses.length == renderedSessionOrder.length) {
      var same = true;
      for (var i = 0; i < addresses.length; i++) {
        if (addresses[i] != renderedSessionOrder[i]) { same = false; break; }
      }
      if (same) return;
    }
    renderedSessionOrder = List<String>.unmodifiable(addresses);
  }
  List<ChatTurn> turns = const [];
  String? turnsAddress;
  bool chatLoading = false;
  bool chatRefreshing = false;
  bool _turnsUsingNative = false;
  String _turnsGatewayKey = '';
  String _turnsSessionGen = '';
  int _turnsFgPid = 0;
  String _turnsConvId = '';
  int totalChatTurns = 0;
  bool hasMoreOlderTurns = false;
  bool loadingOlderHistory = false;
  final Map<String, int> _chatTurnLimits = <String, int>{};
  final Map<String, int> _sessionGenerationEpochs = <String, int>{};
  List<DoriSlackThread> doriThreads = const [];
  DoriReplyPolicy doriReplyPolicy = DoriReplyPolicy.draftApprove;
  DoriInboxState doriInboxState = const DoriInboxState();
  String doriSourceFilter = 'direct', doriReplyMode = 'discuss', rawScreen = '', selectedArtifactTitle = '', selectedArtifactPath = '', selectedArtifactContent = '', selectedCommitSha = '';
  PendingPrompt? pendingPrompt;
  AnswerCardDisplayMode _answerCardMode = AnswerCardDisplayMode.expanded;
  bool _answerCardAutoCollapsed = false;
  String _answerCardModeSig = '';

  AnswerCardDisplayMode get answerCardDisplayMode {
    final p = pendingPrompt;
    if (p == null) {
      _answerCardMode = AnswerCardDisplayMode.expanded;
      _answerCardAutoCollapsed = false;
      _answerCardModeSig = '';
      return AnswerCardDisplayMode.expanded;
    }
    final sig = computePendingPromptLayoutSig(address: activeAddress, prompt: p);
    if (sig != _answerCardModeSig) {
      _answerCardModeSig = sig;
      _answerCardMode = AnswerCardDisplayMode.expanded;
      _answerCardAutoCollapsed = false;
    }
    return _answerCardMode;
  }

  bool get answerCardAutoCollapsed => _answerCardAutoCollapsed;

  bool get shouldHideComposerForAnswerCard =>
      pendingPrompt != null && answerCardDisplayMode != AnswerCardDisplayMode.composer;

  void collapseAnswerCard({bool auto = false}) {
    if (pendingPrompt == null) return;
    final cur = answerCardDisplayMode;
    if (cur == AnswerCardDisplayMode.peek && _answerCardAutoCollapsed == auto) return;
    _answerCardMode = AnswerCardDisplayMode.peek;
    _answerCardAutoCollapsed = auto;
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    _emit();
  }

  void expandAnswerCard() {
    if (pendingPrompt == null) return;
    final cur = answerCardDisplayMode;
    if (cur == AnswerCardDisplayMode.expanded && !_answerCardAutoCollapsed) return;
    _answerCardMode = AnswerCardDisplayMode.expanded;
    _answerCardAutoCollapsed = false;
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    _emit();
  }

  void switchAnswerCardToComposer() {
    if (pendingPrompt == null) return;
    final cur = answerCardDisplayMode;
    if (cur == AnswerCardDisplayMode.composer) {
      requestComposerFocus();
      return;
    }
    _answerCardMode = AnswerCardDisplayMode.composer;
    _answerCardAutoCollapsed = false;
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    requestComposerFocus();
    _emit();
  }

  void onChatFeedScrollContextChanged({required bool readingAboveBottom}) {
    if (pendingPrompt == null) return;
    final cur = answerCardDisplayMode;
    final next = resolveAnswerCardScrollTransition(
      currentMode: cur,
      autoCollapsed: _answerCardAutoCollapsed,
      readingAboveBottom: readingAboveBottom,
    );
    if (!next.changed) return;
    _answerCardMode = next.mode;
    _answerCardAutoCollapsed = next.autoCollapsed;
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    _emit();
  }
  NativeInspectorState? inspector;
  GitRepoState gitState = const GitRepoState();
  String selectedGitSubmodule = '';
  String rootGitRepoName = '';
  List<Map<String, dynamic>> rootGitSubmodules = const [];
  DagWorkspaceState dagState = const DagWorkspaceState();
  Map<String, dynamic>? selectedCommitDetail;
  List<Map<String, dynamic>> diffFiles = const [], configFields = const [], slashCommands = const [];
  String configPath = '';
  List<String> configExtraPaths = const [];
  Map<String, dynamic>? configOrchestrationGraph;
  List<String> workspaceFiles = const [];
  Timer? _pollTimer, _draftSaveTimer, _missingRecheckTimer, _presenceTimer, _presenceHeartbeat, _postSendTimer, _sseStateDebounceTimer;
  bool _disposed = false, _stateBusy = false, _chatBusy = false, _pollingEnabled = false, _appActive = true, _localPrefsLoaded = false, _hasSavedMainAgentIcon = false;
  int _stateBusySinceMs = 0, _chatBusySinceMs = 0;
  Future<void> _saveQueue = Future<void>.value();
  int _chatReqSeq = 0, _loadingOlderReqSeq = 0, _sideReqSeq = 0, _stateReqSeq = 0, _missedActivePolls = 0;
  DateTime _lastSelectedAt = DateTime.fromMillisecondsSinceEpoch(0);
  String _lastStateSig = '', _lastChatSig = '', _lastSideSig = '';

  void _emit() { if (!_disposed) notifyListeners(); }

  HerdrTransport get _transport => demoMode ? _demoTransport : _liveTransport;
  HerdrTransport get liveTransport => _liveTransport;
  EncryptedSseClient get sseClient => _sseClient;
  String? get activeE2eeSessionId =>
      _sseClient.activeSessionId ??
      (_liveTransport is HttpHerdrTransport
          ? _liveTransport.currentE2eeSession(activeProfile)?.sessionIdB64Url
          : null);
  bool get isE2eeMediaActive {
    if (demoMode) return false;
    if (_mediaChunkFetcher != null) return true;
    if (_liveTransport is HttpHerdrTransport) {
      return _liveTransport.isE2eeActive(activeProfile) ||
          _liveTransport.isE2eeRequired(activeProfile);
    }
    return false;
  }

  MediaChunkFetcher? get effectiveMediaFetcher {
    if (_mediaChunkFetcher != null) return _mediaChunkFetcher;
    if (_liveTransport is HttpHerdrTransport) {
      return _liveTransport.fetchEncryptedMedia;
    }
    return null;
  }

  String buildImageApiPath(String filePath, String? machine, {bool machinePinned = false}) {
    final effMachine = machinePinned
        ? ((machine != null && machine.trim().isNotEmpty) ? machine.trim() : null)
        : ((machine != null && machine.trim().isNotEmpty) ? machine.trim() : activeSession?.machine);
    final qp = Uri(queryParameters: {
      'path': filePath,
      if (effMachine != null && effMachine.isNotEmpty) 'machine': effMachine,
    }).query;
    return '/api/image?$qp';
  }

  String buildDoriAvatarApiPath(int version) => '/api/dori-avatar?v=$version';

  String buildUserAvatarApiPath(int version) => '/api/user-avatar?v=$version';

  String? get userAvatarNetworkUrl {
    if (demoMode || !hasCustomUserAvatar || userAvatarVersion <= 0) return null;
    final url = _transport.userAvatarUrl(activeProfile, userAvatarVersion);
    return url.isEmpty ? null : url;
  }

  String desktopGlassMode = isDesktopHost ? 'medium' : 'off';

  void setDesktopGlassMode(String mode) {
    final norm = glassPresetFor(mode).id;
    if (desktopGlassMode == norm) return;
    desktopGlassMode = norm;
    channels.bump(channels.theme);
    channels.bump(channels.chrome);
    _emit();
    unawaited(SharedPreferences.getInstance().then((sp) => sp.setString('herdr.glassMode', norm)).catchError((_) => false));
  }

  void cycleDesktopGlassMode() => setDesktopGlassMode(nextGlassModeId(desktopGlassMode));

  ThemeMode get effectiveThemeMode =>
      (syncHostTheme && latestHostThemeTokens != null)
          ? (latestHostThemeTokens!.isDark ? ThemeMode.dark : ThemeMode.light)
          : themeMode;

  ThemeData buildActiveTheme(Brightness brightness) => buildHerdrTheme(
        brightness,
        presetId: themePreset,
        hostTokens: latestHostThemeTokens,
        syncHostTheme: syncHostTheme,
        glassMode: isDesktopHost ? desktopGlassMode : 'off',
      );
  Future<String?> refreshMediaTicket() =>
      demoMode ? Future.value(null) : _transport.refreshMediaTicket(activeProfile);

  Future<String?> uploadMediaBase64(String address, String name, String dataBase64) async {
    if (demoMode || address.isEmpty || dataBase64.isEmpty) return null;
    final res = await _transport.postJson(activeProfile, '/api/upload', {
      'address': address,
      'name': name,
      'dataBase64': dataBase64,
    });
    final p = '${res['path'] ?? ''}'.trim();
    return p.isNotEmpty ? p : null;
  }

  List<TerminalSession> get rootSessions => terminals.where((t) => !t.isSubAgent && !t.isDoriInternal).toList();
  List<TerminalSession> get navigableRootAgents => [if (doriInfo != null) doriInfo!.toSession(), ...terminals.where((t) => t.isAgent && !t.isSubAgent && !t.isDoriInternal)];
  List<TerminalSession> get blockedAgents => terminals.where((t) => t.isAgent && !t.isDoriInternal && t.status == 'blocked').toList();
  TerminalSession? get activeSession => locateSessionByAddress(activeAddress, doriInfo, terminals);
  String get currentDraft => _drafts[activeAddress ?? ''] ?? '';
  QuotedReply? get currentQuote => _quotes[activeAddress ?? ''];
  String _reviewScopeKey(String? address) {
    final addr = (address ?? activeAddress ?? '').trim();
    if (addr.isEmpty) return '';
    final hostId = _liveTransport is HttpHerdrTransport ? (_liveTransport.currentHostId(activeProfile) ?? '') : '';
    return '${activeProfile.cleanBaseUrl}|${activeProfile.token}|$hostId|$demoMode|$addr';
  }

  List<ArtifactReviewComment> reviewCommentsFor(String? address) {
    final key = _reviewScopeKey(address);
    if (key.isEmpty) return const <ArtifactReviewComment>[];
    return List<ArtifactReviewComment>.unmodifiable(_reviewComments[key] ?? const <ArtifactReviewComment>[]);
  }
  List<ArtifactReviewComment> get currentReviewComments => reviewCommentsFor(activeAddress);

  void addReviewComment({
    required String artifactName,
    required String artifactPath,
    required String text,
    String section = '',
    String? address,
  }) {
    final key = _reviewScopeKey(address);
    final clean = text.trim();
    if (key.isEmpty || clean.isEmpty) return;
    final list = _reviewComments.putIfAbsent(key, () => <ArtifactReviewComment>[]);
    list.add(ArtifactReviewComment(
      id: 'mrc-${DateTime.now().microsecondsSinceEpoch}-${list.length}',
      artifactName: artifactName.trim().isNotEmpty ? artifactName.trim() : 'artifact',
      artifactPath: artifactPath.trim(),
      section: section.trim(),
      text: clean,
      createdAtMs: DateTime.now().millisecondsSinceEpoch,
    ));
    if (list.length > 20) list.removeRange(0, list.length - 20);
    channels.bump(channels.composer);
    channels.bump(channels.feed);
    _emit();
  }

  void removeReviewComment(String id, {String? address}) {
    final key = _reviewScopeKey(address);
    final list = _reviewComments[key];
    if (list == null) return;
    list.removeWhere((c) => c.id == id);
    if (list.isEmpty) _reviewComments.remove(key);
    channels.bump(channels.composer);
    channels.bump(channels.feed);
    _emit();
  }

  void removeReviewCommentsByIds(Iterable<String> ids, {String? scopeKey}) {
    final drop = ids.where((e) => e.isNotEmpty).toSet();
    final key = scopeKey ?? _reviewScopeKey(activeAddress);
    final list = _reviewComments[key];
    if (drop.isEmpty || list == null) return;
    list.removeWhere((c) => drop.contains(c.id));
    if (list.isEmpty) _reviewComments.remove(key);
    channels.bump(channels.composer);
    channels.bump(channels.feed);
    _emit();
  }

  void clearReviewComments({String? address}) {
    final key = _reviewScopeKey(address);
    if (_reviewComments.remove(key) != null) {
      channels.bump(channels.composer);
      channels.bump(channels.feed);
      _emit();
    }
  }
  int get quoteFocusSeq => _quoteFocusSeq;
  int get composerFocusSeq => _composerFocusSeq;

  void requestComposerFocus() {
    _composerFocusSeq += 1;
    channels.bump(channels.composer);
    _emit();
  }

  ChatViewMode get activeViewMode {
    final s = activeSession;
    if (s == null || s.isDori) return ChatViewMode.chat;
    if (!s.isAgent) return ChatViewMode.terminal;
    if (s.isSubAgent) return ChatViewMode.chat;
    return globalViewMode;
  }

  Future<void> _save({bool saveTokens = false, bool? explicitDemo}) {
    final doTokens = saveTokens && _localPrefsLoaded;
    final next = _saveQueue.then((_) => persistLocalState(
      profiles: profiles,
      activeProfile: activeProfile,
      demoMode: demoMode,
      themeMode: themeMode,
      themePreset: themePreset,
      verbose: verbose,
      mainAgentIcon: mainAgentIcon,
      drafts: _drafts,
      mobileDeviceId: mobileDeviceId,
      terminalFontSize: terminalFontSize,
      chatTextScale: chatTextScale,
      terminalFitWidth: terminalFitWidth,
      terminalFitZoom: terminalFitZoom,
      viewMode: globalViewMode == ChatViewMode.terminal ? 'terminal' : 'chat',
      alertsEnabled: alertsEnabled,
      localPrefTouchAt: _localPrefTouchAt,
      enterToSend: enterToSend,
      showComposerAuxBar: showComposerAuxBar,
      showVoiceCallOverlay: showVoiceCallOverlay,
      biometricLockEnabled: biometricLockEnabled,
      terminalAuxKeyIds: terminalAuxKeyIds,
      syncHostTheme: syncHostTheme,
      onboardingDone: onboardingDone,
      saveTokens: doTokens,
      explicitDemo: explicitDemo,
      appLocale: appLocale,
    ));
    _saveQueue = next.catchError((_) {});
    return next;
  }

  Future<void> flushDisplayPrefs() => _save(saveTokens: false);
  void setTerminalFontSize(double size, {bool persist = true}) { final next = size.clamp(8.0, 26.0); final changed = (next - terminalFontSize).abs() >= 0.05; if (changed) { terminalFontSize = next; channels.bump(channels.feed); channels.bump(channels.chrome); } if (persist) _save(saveTokens: false); }
  void setChatTextScale(double scale, {bool persist = true}) { final next = scale.clamp(0.8, 1.8); final changed = (next - chatTextScale).abs() >= 0.01; if (changed) { chatTextScale = next; channels.bump(channels.feed); channels.bump(channels.chrome); } if (persist) _save(saveTokens: false); }
  void setTerminalFitWidth(bool fit) { if (terminalFitWidth == fit) return; terminalFitWidth = fit; _save(saveTokens: false); channels.bump(channels.feed); channels.bump(channels.chrome); }
  void setTerminalFitZoom(double scale, {bool persist = true}) { final next = scale.clamp(1.0, 3.5); final changed = (next - terminalFitZoom).abs() >= 0.02; if (changed) { terminalFitZoom = next; channels.bump(channels.feed); } if (persist) _save(saveTokens: false); }
  void setEnterToSend(bool enabled) { if (enterToSend == enabled) return; enterToSend = enabled; _save(saveTokens: false); channels.bump(channels.composer); channels.bump(channels.chrome); _emit(); }
  void setShowComposerAuxBar(bool enabled) { if (showComposerAuxBar == enabled) return; showComposerAuxBar = enabled; _save(saveTokens: false); channels.bump(channels.composer); channels.bump(channels.chrome); _emit(); }
  void setShowVoiceCallOverlay(bool enabled) { if (showVoiceCallOverlay == enabled) return; showVoiceCallOverlay = enabled; _save(saveTokens: false); channels.bump(channels.composer); channels.bump(channels.chrome); _emit(); }
  void setTerminalAuxKeyIds(List<String> ids) { terminalAuxKeyIds = normalizeAuxKeyIds(ids); _save(saveTokens: false); channels.bump(channels.feed); channels.bump(channels.chrome); _emit(); }

  Future<SavedLocalState?> loadSavedPrefs() async {
    if (_localPrefsLoaded) return null;
    final savedKey = await loadSecureGeminiApiKey(store: _secureStore);
    unawaited(geminiUsage.load());
    if (savedKey.isNotEmpty) {
      _geminiApiKey = savedKey;
      channels.bump(channels.chrome);
    }
    try {
      final sp = await SharedPreferences.getInstance();
      final decoded = DoriInboxState.decodePrefs(sp.getString(kDoriInboxPolicyPrefsKey));
      doriReplyPolicy = decoded.policy;
      doriInboxState = decoded.state;
    } catch (_) {}
    final saved = await loadSavedLocalState(
      demoMode,
      store: _secureStore,
      defaultRelayUrl: kDefaultRelayUrl,
      defaultRelayName: _kDefaultRelayName,
    );
    if (saved != null) {
      _localPrefsLoaded = true;
      await _hydrateGonowAttributions();
      _hasSavedMainAgentIcon = saved.hasSavedMainAgentIcon;
      profiles = saved.profiles; activeProfile = saved.activeProfile; demoMode = saved.demoMode;
      onboardingDone = saved.onboardingDone || saved.activeProfile.token.isNotEmpty || saved.explicitDemo;
      if (_showOnboardingIfFresh && !onboardingDone) {
        _showOnboarding = true;
        demoMode = false;
      } else {
        _showOnboarding = false;
      }
      mobileDeviceId = saved.mobileDeviceId;
      themeMode = saved.themeMode; themePreset = saved.themePreset; appLocale = saved.appLocale; syncHostTheme = saved.syncHostTheme; verbose = saved.verbose; mainAgentIcon = saved.mainAgentIcon; terminalFontSize = saved.terminalFontSize; chatTextScale = saved.chatTextScale; terminalFitWidth = saved.terminalFitWidth; terminalFitZoom = saved.terminalFitZoom; globalViewMode = saved.viewMode == 'terminal' ? ChatViewMode.terminal : ChatViewMode.chat; alertsEnabled = saved.alertsEnabled; _localPrefTouchAt = saved.localPrefTouchAt; enterToSend = saved.enterToSend; showComposerAuxBar = saved.showComposerAuxBar; showVoiceCallOverlay = saved.showVoiceCallOverlay; biometricLockEnabled = saved.biometricLockEnabled; biometricUnlocked = !saved.biometricLockEnabled; unawaited(_biometricLock.setSecureScreen(saved.biometricLockEnabled)); terminalAuxKeyIds = List<String>.from(saved.terminalAuxKeyIds); _drafts..clear()..addAll(saved.drafts);
      channels.onTheme();
      channels.bumpAll();
      _emit();
    }
    if (mobileDeviceId.isEmpty) {
      final r = Random.secure();
      mobileDeviceId = 'mob_${List.generate(12, (_) => r.nextInt(16).toRadixString(16)).join()}';
    }
    return saved;
  }

  Future<void> init({bool enablePolling = true}) async {
    await loadSavedPrefs();
    if (!_hasSavedMainAgentIcon) unawaited(_appIconChannel.getCurrentIcon().then((nat) { if (nat != null && !_disposed && _iconSyncSeq == 0 && nat != mainAgentIcon) { mainAgentIcon = nat; channels.onMainAgentIcon(); _emit(); } }));
    if (_showOnboarding) {
      _pollingEnabled = enablePolling;
      return;
    }
    if (alertsEnabled && !demoMode) _alertChannel.requestPermission().ignore();
    if (!demoMode) unawaited(_transport.refreshMediaTicket(activeProfile));
    if (!demoMode) unawaited(checkAppUpdate());
    if (!demoMode) unawaited(refreshWorkspaceGuests());
    await refreshAll(); _pollingEnabled = enablePolling;
    if (enablePolling && _appActive) _startLoops();
    if (!demoMode) schedulePresenceReport();
  }

  Future<Map<String, dynamic>> testRelayHealth(String rawUrl) async {
    final clean = rawUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (clean.isEmpty) return {'ok': false, 'error': '서버 URL을 입력해 주세요.'};
    try {
      final res = await fetchHealthRpc(_liveTransport, GatewayProfile(name: 'HealthCheck', baseUrl: clean));
      return res;
    } catch (e) {
      return {'ok': false, 'error': '$e'};
    }
  }

  Future<void> completeOnboarding({required bool enterDemo}) async {
    onboardingDone = true;
    _showOnboarding = false;
    if (enterDemo) {
      await connectGateway(activeProfile, useDemo: true);
    } else {
      await _save(saveTokens: false);
      if (alertsEnabled && !demoMode) _alertChannel.requestPermission().ignore();
      if (!demoMode) unawaited(_transport.refreshMediaTicket(activeProfile));
      if (!demoMode) unawaited(checkAppUpdate());
    if (!demoMode) unawaited(refreshWorkspaceGuests());
      await refreshAll();
      if (_pollingEnabled && _appActive) _startLoops();
      if (!demoMode) schedulePresenceReport();
      channels.bumpAll();
      _emit();
    }
  }

  void _startLoops() {
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(milliseconds: 1500), (_) {
      // Skip 1.5s HTTP chat polling while viewing a live PTY terminal so terminal
      // rendering & keystrokes suffer zero background JSON/UI-thread jitter.
      if (!demoMode && activeViewMode == ChatViewMode.terminal) return;
      refreshActiveChat();
    });
    _presenceHeartbeat?.cancel();
    _presenceHeartbeat = Timer.periodic(const Duration(seconds: 12), (_) {
      if (!demoMode && _appActive) {
        unawaited(_transport.refreshMediaTicket(activeProfile));
        unawaited(reportDevicePresence());
        unawaited(refreshStateOnly());
      }
    });
    _restartSse();
  }
  void setAppActive(bool active) {
    if (_appActive == active || _disposed) return;
    _appActive = active;
    if (!active) {
      _pollTimer?.cancel(); _pollTimer = null;
      _presenceHeartbeat?.cancel(); _presenceHeartbeat = null;
      _sseStateDebounceTimer?.cancel(); _sseStateDebounceTimer = null;
      _sseClient.stop();
    } else if (_pollingEnabled) {
      if (activeAddress != null && activeAddress!.isNotEmpty) {
        chatRefreshing = true;
        channels.bump(channels.feed);
      }
      _startLoops();
      unawaited(refreshStateOnly());
      unawaited(refreshActiveChat(force: true));
      schedulePresenceReport();
    }
  }

  void _handleSseEvent(Map<String, dynamic> evt) {
    if (_disposed) return;
    final type = '${evt['type'] ?? ''}'.trim();
    if (type == 'theme.changed') {
      handleIncomingThemeChanged(evt);
    } else if (type == 'state' || type == 'sessions' || type == 'session' || type == 'machines') {
      _sseStateDebounceTimer?.cancel();
      _sseStateDebounceTimer = Timer(const Duration(milliseconds: 350), () {
        if (!_disposed && _appActive) unawaited(refreshStateOnly());
      });
    } else if (type == 'transcript' || type == 'chat' || type == 'feed') {
      final targetAddr = '${evt['address'] ?? ''}'.trim();
      if (targetAddr.isEmpty || targetAddr == activeAddress) {
        unawaited(refreshActiveChat(force: true));
      }
    } else if (type == 'device_control' && evt['command'] is Map) {
      unawaited(handleRemoteControlCommand(Map<String, dynamic>.from(evt['command'] as Map)));
    }
  }

  void _handleSseResync(Map<String, dynamic> payload) {
    if (_disposed) return;
    sseResyncCount += 1;
    unawaited(refreshAll());
  }

  void _handleSseRevoked(Object reason) {
    if (_disposed) return;
    sseRevoked = true;
    if (_liveTransport is HttpHerdrTransport) {
      _liveTransport.clearE2eeSession(activeProfile);
    }
    _clearGatewayChatState();
    connectionError = '403 Device revoked: $reason';
    channels.bumpAll();
    _emit();
  }

  void connectRealtimeSse({bool forceRestart = false}) {
    if (_disposed || demoMode || !_appActive) return;
    _sseClient.start(
      activeProfile,
      deviceId: mobileDeviceId,
      transport: _transport,
      forceRestart: forceRestart,
    );
  }

  void _restartSse({bool forceRestart = false}) {
    if (!demoMode && _appActive && _pollingEnabled) {
      connectRealtimeSse(forceRestart: forceRestart);
    } else {
      _sseClient.stop();
    }
  }

  ViewportSpec? viewportSpec;

  void updateViewportSpec(ViewportSpec spec) {
    final prev = viewportSpec;
    if (prev != null && prev.sameBucketAs(spec)) return;
    final tierChanged = prev == null || prev.tier != spec.tier;
    viewportSpec = spec;
    if (tierChanged) schedulePresenceReport();
  }

  void setActiveNavTab(String tab) {
    if (activeNavTab == tab) return;
    activeNavTab = tab;
    schedulePresenceReport();
  }

  void requestScrollToBottom({bool instant = false}) {
    scrollBottomInstant = instant;
    channels.bump(channels.scrollBottom);
  }

  void schedulePresenceReport() {
    if (_disposed || demoMode || !_pollingEnabled || mobileDeviceId.isEmpty) return;
    _presenceTimer?.cancel();
    _presenceTimer = Timer(const Duration(milliseconds: 250), () { if (!_disposed) unawaited(reportDevicePresence()); });
  }

  String _platformName() {
    try { return Platform.operatingSystem; } catch (_) { return 'mobile'; }
  }

  Future<void> reportDevicePresence() async {
    if (_disposed || demoMode || mobileDeviceId.isEmpty) return;
    try {
      final res = await _transport.postJson(activeProfile, '/api/device/presence', {
        'deviceId': mobileDeviceId,
        'deviceName': 'Gild ${_platformName()}',
        'platform': _platformName(),
        'activeTab': activeNavTab,
        'activeAddress': activeAddress ?? '',
        'activeTitle': activeSession?.effectiveName ?? '',
        'viewMode': activeViewMode == ChatViewMode.terminal ? 'terminal' : 'chat',
        if (viewportSpec != null) 'viewport': viewportSpec!.toJson(),
        'appVersion': kAppVersion,
      });
      final cmds = res['commands'];
      if (cmds is List) {
        for (final item in cmds) {
          if (item is Map) await handleRemoteControlCommand(Map<String, dynamic>.from(item));
        }
      }
    } catch (_) {}
  }

  Future<void> handleRemoteControlCommand(Map<String, dynamic> cmd) async {
    if (_disposed) return;
    final cmdId = '${cmd['cmdId'] ?? ''}'.trim();
    if (cmdId.isNotEmpty) {
      if (_handledCmdIds.contains(cmdId)) return;
      _handledCmdIds.add(cmdId);
      if (_handledCmdIds.length > 64) _handledCmdIds.remove(_handledCmdIds.first);
    }
    final action = '${cmd['action'] ?? 'focus_session'}'.trim();
    final addr = '${cmd['address'] ?? ''}'.trim();
    final tab = '${cmd['tab'] ?? ''}'.trim();
    final vmRaw = '${cmd['viewMode'] ?? ''}'.trim();
    final byAgent = '${cmd['byAgent'] ?? '에이전트'}'.trim();
    final reqMode = vmRaw == 'terminal' ? ChatViewMode.terminal : (vmRaw == 'chat' ? ChatViewMode.chat : null);
    var nextTab = activeNavTab;
    var ok = true;
    String? errMsg;
    try {
      if (action == 'focus_session' && addr.isNotEmpty) {
        if (locateSessionByAddress(addr, doriInfo, terminals) == null) await refreshStateOnly(forceSync: true);
        await selectSession(addr, forceMode: reqMode);
        nextTab = addr.startsWith('dori://') ? 'dori' : 'chat';
        activeNavTab = nextTab;
        final label = activeSession?.effectiveName ?? addr;
        remoteControlNotice = '$byAgent가 "$label" 세션으로 이동했습니다';
        onRemoteNavigate?.call(tab: nextTab, address: addr, viewMode: reqMode, notice: remoteControlNotice);
      } else if (action == 'switch_tab' && tab.isNotEmpty) {
        nextTab = tab;
        activeNavTab = tab;
        if (tab == 'dori' && doriInfo?.address != null) await selectSession(doriInfo!.address, forceMode: ChatViewMode.chat);
        remoteControlNotice = '$byAgent가 "$tab" 화면으로 전환했습니다';
        onRemoteNavigate?.call(tab: tab, address: activeAddress, viewMode: reqMode, notice: remoteControlNotice);
      } else if (action == 'set_view_mode' && reqMode != null) {
        setViewMode(reqMode);
        remoteControlNotice = '$byAgent가 ${reqMode == ChatViewMode.terminal ? '터미널' : '채팅'} 보기로 전환했습니다';
        onRemoteNavigate?.call(tab: activeNavTab, address: activeAddress, viewMode: reqMode, notice: remoteControlNotice);
      } else {
        ok = false;
        errMsg = 'unsupported command';
      }
      channels.bump(channels.chrome);
      _emit();
    } catch (e) {
      ok = false;
      errMsg = '$e';
    }
    if (!demoMode && cmdId.isNotEmpty) {
      unawaited(_transport.postJson(activeProfile, '/api/device/control/ack', {
        'deviceId': mobileDeviceId,
        'cmdId': cmdId,
        'ok': ok,
        'activeTab': activeNavTab,
        'activeAddress': activeAddress ?? '',
        'activeTitle': activeSession?.effectiveName ?? '',
        'viewMode': activeViewMode == ChatViewMode.terminal ? 'terminal' : 'chat',
        'error': ?errMsg,
      }).catchError((_) => <String, dynamic>{}));
    }
  }

  String get _activeGatewayKey {
    final hostId = _liveTransport is HttpHerdrTransport ? (_liveTransport.currentHostId(activeProfile) ?? '') : '';
    return '${activeProfile.cleanBaseUrl}|${activeProfile.token}|$hostId|$demoMode';
  }

  String _sessionScopeKey(String address, {String? gatewayKey}) =>
      '${gatewayKey ?? _activeGatewayKey}|$address';

  String _sessionGenerationFor(String address, {String? gatewayKey, TerminalSession? session}) {
    final scopeKey = _sessionScopeKey(address, gatewayKey: gatewayKey);
    final epoch = _sessionGenerationEpochs[scopeKey] ?? 0;
    final s = session ?? locateSessionByAddress(address, doriInfo, terminals);
    if (s == null) return 'ep:$epoch';
    return 'ep:$epoch|${s.machine ?? ''}|${s.provider}|${s.cwd}|${s.workspace}|${s.parent ?? ''}|${s.role}|${s.isSubAgent ? 1 : 0}|${s.isDori ? 1 : 0}|${s.fgPid}|${s.createdMs}|${s.resumeId}';
  }

  String _sessionGenerationForChat(String address, ChatFeedSnapshot snap, {String? gatewayKey}) {
    final scopeKey = _sessionScopeKey(address, gatewayKey: gatewayKey);
    final epoch = _sessionGenerationEpochs[scopeKey] ?? 0;
    final s = locateSessionByAddress(address, doriInfo, terminals);
    final hasSnapMeta = snap.terminalFgPid != null ||
        snap.terminalCreatedMs != null ||
        snap.terminalResumeId.isNotEmpty ||
        snap.terminalProvider.isNotEmpty ||
        snap.terminalCwd.isNotEmpty ||
        (snap.terminalMachine != null && snap.terminalMachine!.isNotEmpty);
    if (s == null && !hasSnapMeta) return 'ep:$epoch';
    final fgPid = snap.terminalFgPid ?? s?.fgPid ?? 0;
    final createdMs = snap.terminalCreatedMs ?? s?.createdMs ?? 0;
    final resumeId = snap.terminalResumeId.isNotEmpty ? snap.terminalResumeId : (s?.resumeId ?? '');
    final provider = snap.terminalProvider.isNotEmpty ? snap.terminalProvider : (s?.provider ?? '');
    final cwd = snap.terminalCwd.isNotEmpty ? snap.terminalCwd : (s?.cwd ?? '');
    final machine = (snap.terminalMachine != null && snap.terminalMachine!.isNotEmpty) ? snap.terminalMachine : s?.machine;
    return 'ep:$epoch|${machine ?? ''}|$provider|$cwd|${s?.workspace ?? ''}|${s?.parent ?? ''}|${s?.role ?? ''}|${(s?.isSubAgent ?? false) ? 1 : 0}|${(s?.isDori ?? false) ? 1 : 0}|$fgPid|$createdMs|$resumeId';
  }

  void _clearGatewayChatState() {
    _missingRecheckTimer?.cancel();
    _missingRecheckTimer = null;
    _postSendTimer?.cancel();
    _postSendTimer = null;
    _chatReqSeq += 1;
    _loadingOlderReqSeq = 0;
    _sideReqSeq += 1;
    _stateReqSeq += 1;
    _chatBusy = false;
    _stateBusy = false;
    _feedCache.clear();
    _chatTurnLimits.clear();
    _pendingSent.clear();
    _sessionGenerationEpochs.clear();
    activeAddress = null;
    turnsAddress = null;
    _turnsGatewayKey = '';
    _turnsSessionGen = '';
    _turnsFgPid = 0;
    _turnsConvId = '';
    _turnsUsingNative = false;
    chatLoading = false;
    chatRefreshing = false;
    turns = const [];
    rawScreen = '';
    pendingPrompt = null;
    inspector = null;
    totalChatTurns = 0;
    hasMoreOlderTurns = false;
    loadingOlderHistory = false;
    machines = const [];
    terminals = const [];
    doriInfo = null;
    doriThreads = const [];
    _lastChatSig = '';
    _lastStateSig = '';
    _lastSideSig = '';
  }

  Future<bool> connectGateway(GatewayProfile profile, {bool useDemo = false}) async {
    connecting = true; connectionError = null; _emit();
    try {
      if (!useDemo) { final authErr = await verifyGatewayAccess(_liveTransport, profile); if (authErr != null) { connectionError = authErr; return false; } }
      final wasOnboarding = _showOnboarding;
      demoMode = useDemo; activeProfile = profile; _localPrefsLoaded = true; sseRevoked = false;
      onboardingDone = true;
      if (useDemo || !wasOnboarding) _showOnboarding = false;
      hasCustomUserAvatar = false; userAvatarVersion = 0; _lastUserAvatarMetaSyncMs = 0;
      localDemoCustomUserAvatarBytes = null; userAvatarMessage = null;
      fleetSessionHistory = const []; fleetSessionMachines = const []; fleetSessionHistoryError = ''; _fleetHistoryFetchedAtMs = 0;
      _clearGatewayChatState();
      mediaCache.clear();
      _sseClient.stop(clearCursor: true);
      final idx = profiles.indexWhere((p) => p.cleanBaseUrl == profile.cleanBaseUrl);
      profiles = idx >= 0 ? ([...profiles]..[idx] = profile) : [profile, ...profiles];
      await _save(saveTokens: true, explicitDemo: useDemo); if (!useDemo) unawaited(_transport.refreshMediaTicket(profile)); _restartSse(forceRestart: true); await refreshAll();
      if (wasOnboarding && !useDemo && hostConnected && (machines.isNotEmpty || terminals.isNotEmpty)) {
        _showOnboarding = false;
      }
      schedulePresenceReport(); return true;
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
    sidebarState = syn.sidebarState; _save(saveTokens: false).ignore();
  }

  void _cacheCurrentFeed() {
    final prev = turnsAddress;
    if (prev == null || prev.isEmpty || turns.isEmpty) return;
    if (!_turnsUsingNative && turns.length == 1 && turns.first.role == 'output') return;
    final gwKey = _turnsGatewayKey.isNotEmpty ? _turnsGatewayKey : _activeGatewayKey;
    final cacheKey = _sessionScopeKey(prev, gatewayKey: gwKey);
    final sessionGen = _turnsSessionGen.isNotEmpty ? _turnsSessionGen : _sessionGenerationFor(prev, gatewayKey: gwKey);
    _feedCache[cacheKey] = _CachedFeedSnapshot(
      turns: turns,
      rawScreen: rawScreen,
      cachedAtMs: DateTime.now().millisecondsSinceEpoch,
      gatewayKey: gwKey,
      sessionGeneration: sessionGen,
      fgPid: _turnsFgPid,
      usingNative: _turnsUsingNative,
      convId: _turnsConvId,
      pendingPrompt: pendingPrompt,
      inspector: inspector,
      totalTurns: totalChatTurns,
      hasMoreOlder: hasMoreOlderTurns,
    );
    if (_feedCache.length > 24) _feedCache.remove(_feedCache.keys.first);
  }

  void _resetSessionFeed(String? addr, {bool preserveCache = true}) {
    if (preserveCache) _cacheCurrentFeed();
    _missingRecheckTimer?.cancel(); _missingRecheckTimer = null;
    _chatReqSeq += 1; _loadingOlderReqSeq = 0; _sideReqSeq += 1; _chatBusy = false;
    turnsAddress = addr;
    loadingOlderHistory = false;
    final gwKey = _activeGatewayKey;
    final expectedGen = (addr != null && addr.isNotEmpty) ? _sessionGenerationFor(addr, gatewayKey: gwKey) : '';
    final cached = (addr != null && addr.isNotEmpty) ? _feedCache[_sessionScopeKey(addr, gatewayKey: gwKey)] : null;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final cacheAgeMs = cached != null ? (nowMs - cached.cachedAtMs) : 999999999;
    final cacheUsable = cached != null &&
        cacheAgeMs <= 120000 &&
        cached.gatewayKey == gwKey &&
        cached.sessionGeneration == expectedGen;
    if (cacheUsable) {
      chatLoading = false;
      chatRefreshing = cacheAgeMs > 3500;
      _turnsGatewayKey = cached.gatewayKey;
      _turnsSessionGen = cached.sessionGeneration;
      _turnsFgPid = cached.fgPid;
      _turnsUsingNative = cached.usingNative;
      _turnsConvId = cached.convId;
      turns = cached.turns;
      rawScreen = cached.rawScreen;
      pendingPrompt = cached.pendingPrompt;
      inspector = cached.inspector;
      totalChatTurns = cached.totalTurns;
      hasMoreOlderTurns = cached.hasMoreOlder;
    } else {
      chatLoading = addr != null && addr.isNotEmpty;
      chatRefreshing = false;
      _turnsGatewayKey = gwKey;
      _turnsSessionGen = expectedGen;
      _turnsFgPid = 0;
      _turnsUsingNative = false;
      _turnsConvId = '';
      turns = const []; rawScreen = ''; pendingPrompt = null; inspector = null;
      totalChatTurns = 0; hasMoreOlderTurns = false;
    }
    selectedCommitSha = ''; selectedCommitDetail = null;
    selectedGitSubmodule = ''; rootGitRepoName = ''; rootGitSubmodules = const [];
    gitState = const GitRepoState(); dagState = const DagWorkspaceState();
    diffFiles = const []; configFields = const []; slashCommands = const []; workspaceFiles = const [];
    _lastChatSig = ''; _lastSideSig = ''; doriThreadKey = null; doriInlineReplyKey = null;
  }

  bool _applyLiveSessionMeta(String addr, {String nextTitle = '', String nextStatus = ''}) {
    if (nextTitle.isEmpty && nextStatus.isEmpty) return false;
    var updated = false;
    final nextTerms = <TerminalSession>[];
    for (final t in terminals) {
      if (t.address == addr) {
        final chTitle = nextTitle.isNotEmpty && !t.isCustomTitle && t.sessionTitle != nextTitle;
        final chStatus = nextStatus.isNotEmpty && t.status != nextStatus;
        if (chTitle || chStatus) {
          nextTerms.add(t.copyWith(
            sessionTitle: chTitle ? nextTitle : t.sessionTitle,
            status: chStatus ? nextStatus : t.status,
          ));
          updated = true;
          continue;
        }
      } else if (t.children.any((c) => c.address == addr)) {
        var childChanged = false;
        final kids = [
          for (final c in t.children)
            if (c.address == addr && ((nextTitle.isNotEmpty && !c.isCustomTitle && c.sessionTitle != nextTitle) || (nextStatus.isNotEmpty && c.status != nextStatus)))
              (() {
                childChanged = true;
                return c.copyWith(
                  sessionTitle: (nextTitle.isNotEmpty && !c.isCustomTitle) ? nextTitle : c.sessionTitle,
                  status: nextStatus.isNotEmpty ? nextStatus : c.status,
                );
              })()
            else
              c,
        ];
        if (childChanged) {
          nextTerms.add(t.copyWith(children: kids));
          updated = true;
          continue;
        }
      }
      nextTerms.add(t);
    }
    if (updated) terminals = nextTerms;
    return updated;
  }

  Future<void> refreshStateOnly({bool forceSync = false}) async {
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (_stateBusy && nowMs - _stateBusySinceMs > 18000) _stateBusy = false;
    if (_stateBusy || _disposed) return;
    _stateBusy = true;
    _stateBusySinceMs = nowMs;
    final reqSeq = ++_stateReqSeq;
    String? switchedTo;
    try {
      final snap = await fetchMeshStateSnapshot(_transport, activeProfile, forceSync: forceSync);
      if (_disposed || reqSeq != _stateReqSeq) return;
      final prevAddr = activeAddress;
      machines = snap.machines; terminals = snap.terminals; doriInfo = snap.doriInfo;
      _syncSessionRadarActivity(terminals);
      if (doriInfo != null) unawaited(refreshCustomDoriAvatarMeta());
      unawaited(refreshUserAvatarMeta(force: forceSync));
      accountLogin = snap.accountLogin; multiTenant = snap.multiTenant; hostConnected = snap.hostConnected; relayHosts = snap.hosts;
      final stillPresent = prevAddr != null && prevAddr.isNotEmpty && locateSessionByAddress(prevAddr, doriInfo, terminals) != null;
      var preservePrevCache = true;
      if (stillPresent) { _missedActivePolls = 0; _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; activeAddress = prevAddr; }
      else if (prevAddr != null && prevAddr.isNotEmpty && terminals.isNotEmpty) {
        _missedActivePolls += 1;
        if (_missedActivePolls < 2 || DateTime.now().difference(_lastSelectedAt).inSeconds < 5) {
          activeAddress = prevAddr;
          _missingRecheckTimer ??= Timer(const Duration(seconds: 5), () { _missingRecheckTimer = null; if (!_disposed) refreshStateOnly(); });
        } else {
          _missedActivePolls = 0; _missingRecheckTimer?.cancel(); _missingRecheckTimer = null;
          final goneKey = _sessionScopeKey(prevAddr);
          _feedCache.remove(goneKey);
          _chatTurnLimits.remove(goneKey);
          _pendingSent.remove(goneKey);
          _sessionGenerationEpochs[goneKey] = (_sessionGenerationEpochs[goneKey] ?? 0) + 1;
          preservePrevCache = false;
          activeAddress = snap.resolveActiveAddress(null, null);
        }
      } else { _missedActivePolls = 0; _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; activeAddress = snap.resolveActiveAddress(prevAddr, activeSession); }
      if (activeAddress != prevAddr) {
        switchedTo = activeAddress;
        _resetSessionFeed(activeAddress, preserveCache: preservePrevCache);
      } else if (activeAddress != null &&
          activeAddress!.isNotEmpty &&
          turnsAddress == activeAddress &&
          _turnsSessionGen.isNotEmpty &&
          _turnsSessionGen != _sessionGenerationFor(activeAddress!)) {
        final recycledKey = _sessionScopeKey(activeAddress!);
        _feedCache.remove(recycledKey);
        _chatTurnLimits.remove(recycledKey);
        _pendingSent.remove(recycledKey);
        switchedTo = activeAddress;
        _resetSessionFeed(activeAddress, preserveCache: false);
      }
      _applySyncedDesktop(snap.syncedSettings);
      if (alertsEnabled && !demoMode) {
        for (final ev in _alertTracker.inspect(terminals)) { _alertChannel.notify(ev).ignore(); }
      }
      _consecutiveStateErrors = 0;
      connectionError = null;
    } catch (err) {
      final msg = '$err';
      final isAuthErr = msg.contains('401') || msg.contains('Unauthorized') || msg.contains('403') || msg.contains('user_not_allowed');
      _consecutiveStateErrors += 1;
      if (isAuthErr || _consecutiveStateErrors >= 2 || machines.isEmpty) {
        connectionError = msg;
      } else {
        Timer(const Duration(seconds: 2), () { if (!_disposed) unawaited(refreshStateOnly()); });
      }
    } finally { if (reqSeq == _stateReqSeq) _stateBusy = false; }
    final sig = '${meshStateSignature(machines, terminals, doriInfo, activeAddress, connectionError)}|${syncSources.join(",")}|$_lastDesktopSyncAt';
    if (switchedTo != null) { _lastStateSig = sig; channels.bumpAll(); _emit(); }
    else if (sig != _lastStateSig) { _lastStateSig = sig; channels.onState(); _emit(); }
    if (switchedTo != null && switchedTo.isNotEmpty) { unawaited(refreshActiveChat(force: true)); unawaited(refreshSidePanels()); }
  }

  bool hasPendingReply(String? address) {
    if (address == null || address.isEmpty) return false;
    final gatewayKey = _activeGatewayKey;
    final scopeKey = _sessionScopeKey(address, gatewayKey: gatewayKey);
    final list = _pendingSent[scopeKey];
    if (list == null || list.isEmpty) return false;
    final sameScopeAsTurns = turnsAddress == address && _turnsGatewayKey == gatewayKey;
    final sessionGen = (sameScopeAsTurns && _turnsSessionGen.isNotEmpty)
        ? _turnsSessionGen
        : _sessionGenerationFor(address, gatewayKey: gatewayKey);
    final activeConvId = sameScopeAsTurns ? _turnsConvId.trim() : '';
    final now = DateTime.now().millisecondsSinceEpoch;
    return list.any((e) =>
        now - e.entry.atMs <= 30000 &&
        (e.sessionGen.isEmpty || sessionGen.isEmpty || e.sessionGen == sessionGen) &&
        (e.convId.isEmpty || activeConvId.isEmpty || e.convId == activeConvId));
  }

  Future<void> refreshActiveChat({bool force = false, int? reservedReqSeq}) async {
    final addr = activeAddress;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (_chatBusy && nowMs - _chatBusySinceMs > 18000) _chatBusy = false;
    if (addr == null || addr.isEmpty || _disposed || (!force && _chatBusy)) return;
    final gatewayKey = _activeGatewayKey;
    final scopeKey = _sessionScopeKey(addr, gatewayKey: gatewayKey);
    final reqSeq = reservedReqSeq ?? ++_chatReqSeq;
    _chatBusy = true;
    _chatBusySinceMs = nowMs;
    try {
      final requestedLimit = _chatTurnLimits[scopeKey];
      final snap = await fetchChatFeedSnapshot(
        _transport,
        activeProfile,
        address: addr,
        fallbackProvider: activeSession?.provider ?? 'generic',
        previousDoriThreads: doriThreads,
        force: force,
        maxTurns: requestedLimit,
      );
      if (_disposed || reqSeq != _chatReqSeq || activeAddress != addr || _activeGatewayKey != gatewayKey) return;
      final incomingConvId = snap.convId.trim();
      final sessionGen = _sessionGenerationForChat(addr, snap, gatewayKey: gatewayKey);
      final incomingFgPid = snap.terminalFgPid ?? locateSessionByAddress(addr, doriInfo, terminals)?.fgPid ?? 0;
      final fgPidDropped = turnsAddress == addr &&
          (_turnsGatewayKey.isEmpty || _turnsGatewayKey == gatewayKey) &&
          _turnsFgPid > 0 &&
          snap.terminalFgPid == 0;
      final isRawOutputFallback = !snap.usingNative &&
          ((snap.turns.length == 1 && snap.turns.first.role == 'output') ||
              (incomingConvId.isEmpty && _turnsConvId.isNotEmpty));
      final isTransientSameSessionRawFallback = isRawOutputFallback &&
          !fgPidDropped &&
          _turnsUsingNative &&
          turnsAddress == addr &&
          (_turnsGatewayKey.isEmpty || _turnsGatewayKey == gatewayKey) &&
          (_turnsSessionGen.isEmpty || sessionGen.isEmpty || _turnsSessionGen == sessionGen) &&
          (_turnsConvId.isEmpty || incomingConvId.isEmpty || _turnsConvId == incomingConvId) &&
          turns.isNotEmpty;
      final identitySwitched = fgPidDropped ||
          (_turnsGatewayKey.isNotEmpty && _turnsGatewayKey != gatewayKey) ||
          (_turnsSessionGen.isNotEmpty && sessionGen.isNotEmpty && _turnsSessionGen != sessionGen) ||
          (_turnsConvId.isNotEmpty && incomingConvId.isNotEmpty && _turnsConvId != incomingConvId) ||
          (_turnsConvId.isNotEmpty && incomingConvId.isEmpty && snap.turns.isNotEmpty && !isTransientSameSessionRawFallback) ||
          (_turnsConvId.isNotEmpty && !snap.usingNative && snap.turns.isNotEmpty && incomingConvId != _turnsConvId && !isTransientSameSessionRawFallback);
      if (identitySwitched) {
        _pendingSent.remove(scopeKey);
        _chatTurnLimits.remove(scopeKey);
        _feedCache.remove(scopeKey);
        if (turnsAddress == addr && _turnsGatewayKey == gatewayKey && _turnsSessionGen == sessionGen) {
          _sessionGenerationEpochs[scopeKey] = (_sessionGenerationEpochs[scopeKey] ?? 0) + 1;
        }
        totalChatTurns = 0;
        hasMoreOlderTurns = false;
        turns = const [];
        _turnsFgPid = 0;
        _lastChatSig = '';
      }
      final effectiveSessionGen = identitySwitched
          ? _sessionGenerationForChat(addr, snap, gatewayKey: gatewayKey)
          : sessionGen;
      if (isTransientSameSessionRawFallback && !identitySwitched) {
        final wasLoadingOrRefreshing = chatLoading || chatRefreshing;
        chatLoading = false;
        chatRefreshing = false;
        if (wasLoadingOrRefreshing) { channels.onChat(); _emit(); }
        return;
      }
      final pendingScoped = identitySwitched
          ? const <_ScopedPendingTurn>[]
          : (_pendingSent[scopeKey] ?? const <_ScopedPendingTurn>[]);
      final pendingTurnObjs = pendingScoped.map((e) => e.entry.turn).toList();
      final sameSessionScope = !identitySwitched &&
          turnsAddress == addr &&
          _turnsGatewayKey == gatewayKey &&
          _turnsSessionGen == effectiveSessionGen;
      final previousNative = sameSessionScope
          ? (pendingTurnObjs.isEmpty
              ? turns
              : turns.where((t) => !pendingTurnObjs.any((p) => identical(p, t))).toList())
          : const <ChatTurn>[];
      final prevWasRawFallback = !_turnsUsingNative &&
          previousNative.length == 1 &&
          previousNative.first.role == 'output';
      final sameSessionGeneration = sameSessionScope && !prevWasRawFallback;
      final monotonicTurns = identitySwitched
          ? snap.turns
          : mergeNativeTurnsMonotonic(
              previous: previousNative,
              incoming: snap.turns,
              sameConversation: sameSessionGeneration,
              prevConvId: _turnsConvId,
              nextConvId: incomingConvId,
              sameSessionGeneration: sameSessionGeneration,
            );
      final transientEmpty = sameSessionGeneration && !identitySwitched && snap.turns.isEmpty && previousNative.isNotEmpty;
      final nextConvId = (transientEmpty && incomingConvId.isEmpty) ? _turnsConvId : incomingConvId;
      final nextUsingNative = (transientEmpty && !snap.usingNative) ? _turnsUsingNative : snap.usingNative;
      final List<ChatTurn> mergedTurns;
      if (identitySwitched) {
        mergedTurns = monotonicTurns;
      } else {
        final bucket = _pendingSent[scopeKey];
        if (bucket == null || bucket.isEmpty) {
          mergedTurns = monotonicTurns;
        } else {
          final eligibleScoped = bucket
              .where((e) =>
                  (e.sessionGen.isEmpty || effectiveSessionGen.isEmpty || e.sessionGen == effectiveSessionGen) &&
                  (e.convId.isEmpty || e.convId == nextConvId))
              .toList();
          if (eligibleScoped.isEmpty) {
            bucket.clear();
            _pendingSent.remove(scopeKey);
            mergedTurns = monotonicTurns;
          } else {
            final entries = [for (final s in eligibleScoped) s.entry];
            mergedTurns = mergeOptimisticTurns(monotonicTurns, entries);
            final keptEntries = entries.toSet();
            bucket
              ..clear()
              ..addAll(eligibleScoped.where((s) => keptEntries.contains(s.entry)));
            if (bucket.isEmpty) _pendingSent.remove(scopeKey);
          }
        }
      }
      final isFullLoadRequest = !identitySwitched && requestedLimit != null && requestedLimit <= 0;
      final nextTotalTurns = transientEmpty
          ? max(totalChatTurns, monotonicTurns.length)
          : max(snap.totalTurns, monotonicTurns.length);
      final nextHasMoreOlder = transientEmpty
          ? hasMoreOlderTurns
          : (isFullLoadRequest && !snap.hasMoreOlder)
              ? false
              : (snap.hasMoreOlder || snap.totalTurns > monotonicTurns.length);
      final metaUpdated = _applyLiveSessionMeta(addr, nextTitle: snap.sessionTitle, nextStatus: snap.terminalStatus);
      final sig = '$scopeKey|$effectiveSessionGen|$nextConvId|${chatFeedSignature(
        turns: mergedTurns,
        rawScreen: snap.rawScreen,
        pendingPrompt: snap.pendingPrompt,
        doriThreads: snap.doriThreads,
        inspector: snap.inspector,
        totalTurns: nextTotalTurns,
        hasMoreOlder: nextHasMoreOlder,
        loadingOlderHistory: loadingOlderHistory,
      )}';
      final wasLoading = chatLoading;
      final wasRefreshing = chatRefreshing;
      chatLoading = false; chatRefreshing = false;
      turnsAddress = addr;
      _turnsGatewayKey = gatewayKey;
      _turnsSessionGen = effectiveSessionGen;
      _turnsFgPid = (transientEmpty && snap.terminalFgPid == null) ? _turnsFgPid : incomingFgPid;
      if (sig == _lastChatSig && !metaUpdated && !wasLoading && !wasRefreshing) return;
      final threadsChanged = snap.doriThreads.length != doriThreads.length;
      final promptPresenceChanged = (pendingPrompt != null) != (snap.pendingPrompt != null);
      _lastChatSig = sig;
      _turnsUsingNative = nextUsingNative;
      _turnsConvId = nextConvId;
      totalChatTurns = nextTotalTurns;
      hasMoreOlderTurns = nextHasMoreOlder;
      turns = mergedTurns; rawScreen = snap.rawScreen; pendingPrompt = snap.pendingPrompt; doriThreads = snap.doriThreads; inspector = snap.inspector;
      sessionLastActivityAt[addr] = DateTime.now();
      if (mergedTurns.isNotEmpty && !isRawOutputFallback) {
        _feedCache[scopeKey] = _CachedFeedSnapshot(
          turns: mergedTurns,
          rawScreen: snap.rawScreen,
          cachedAtMs: DateTime.now().millisecondsSinceEpoch,
          gatewayKey: gatewayKey,
          sessionGeneration: effectiveSessionGen,
          fgPid: _turnsFgPid,
          usingNative: nextUsingNative,
          convId: nextConvId,
          pendingPrompt: snap.pendingPrompt,
          inspector: snap.inspector,
          totalTurns: nextTotalTurns,
          hasMoreOlder: nextHasMoreOlder,
        );
        if (_feedCache.length > 24) _feedCache.remove(_feedCache.keys.first);
      }
      if (metaUpdated) channels.onState();
      channels.onChat(threadsChanged: threadsChanged || promptPresenceChanged);
      if (wasLoading && mergedTurns.isNotEmpty) requestScrollToBottom(instant: true);
      _emit();
    } catch (_) { if (!_disposed && reqSeq == _chatReqSeq && (chatLoading || chatRefreshing)) { chatLoading = false; chatRefreshing = false; channels.onChat(); _emit(); } }
    finally {
      if (reqSeq == _chatReqSeq) {
        _chatBusy = false;
        if (loadingOlderHistory && _loadingOlderReqSeq != 0 && reqSeq > _loadingOlderReqSeq) {
          loadingOlderHistory = false;
          _loadingOlderReqSeq = 0;
          if (!_disposed && activeAddress == addr && _activeGatewayKey == gatewayKey) {
            _lastChatSig = '';
            channels.onChat();
            _emit();
          }
        }
      }
    }
  }

  Future<void> loadOlderChatHistory({bool loadAll = false}) async {
    final addr = activeAddress;
    if (_disposed || addr == null || addr.isEmpty || addr.startsWith('dori://') || loadingOlderHistory) return;
    final gatewayKey = _activeGatewayKey;
    final scopeKey = _sessionScopeKey(addr, gatewayKey: gatewayKey);
    final reqSeq = ++_chatReqSeq;
    _loadingOlderReqSeq = reqSeq;
    loadingOlderHistory = true;
    _chatTurnLimits[scopeKey] = loadAll ? 0 : (turns.length + 50);
    channels.onChat();
    _emit();
    try {
      await refreshActiveChat(force: true, reservedReqSeq: reqSeq);
    } finally {
      if (!_disposed && reqSeq == _chatReqSeq) {
        loadingOlderHistory = false;
        _loadingOlderReqSeq = 0;
        if (activeAddress == addr && _activeGatewayKey == gatewayKey) {
          _lastChatSig = '';
          channels.onChat();
          _emit();
        }
      }
    }
  }

  Future<void> refreshSidePanels() async {
    final cur = activeSession; if (cur == null || cur.isDori || _disposed) return;
    final addr = cur.address;
    final subRepo = selectedGitSubmodule;
    final sideSeq = ++_sideReqSeq;
    try {
      final snap = await fetchSidePanelsSnapshot(_transport, activeProfile, addr, allBranches: gitAllBranches, showRemotes: gitShowRemotes, subRepo: subRepo);
      if (_disposed || sideSeq != _sideReqSeq || activeAddress != addr || selectedGitSubmodule != subRepo) return;
      final sig = '$addr|$subRepo|${sidePanelsSignature(gitState: snap.gitState, dagState: snap.dagState, diffFiles: snap.diffFiles, configFields: snap.configFields, slashCommands: snap.slashCommands, workspaceFiles: snap.workspaceFiles)}|${snap.configPath}|${snap.configOrchestrationGraph?.length ?? 0}';
      if (sig == _lastSideSig) return;
      final compChanged = snap.slashCommands.length != slashCommands.length || snap.workspaceFiles.length != workspaceFiles.length;
      _lastSideSig = sig; gitState = snap.gitState; dagState = dagState.chooseNewer(snap.dagState); diffFiles = snap.diffFiles; configFields = snap.configFields; configPath = snap.configPath; configExtraPaths = snap.configExtraPaths; configOrchestrationGraph = snap.configOrchestrationGraph; slashCommands = snap.slashCommands; workspaceFiles = snap.workspaceFiles;
      if (subRepo.isEmpty) {
        rootGitRepoName = snap.gitState.repoName;
        rootGitSubmodules = snap.gitState.submodules;
      }
      channels.onSide(composerChanged: compChanged); _emit();
    } catch (_) {}
  }

  Future<void> selectGitSubmodule(String relPath) async {
    final next = relPath.trim();
    if (selectedGitSubmodule == next) return;
    selectedGitSubmodule = next;
    selectedCommitSha = '';
    selectedCommitDetail = null;
    _lastSideSig = '';
    channels.bump(channels.inspector);
    _emit();
    await refreshSidePanels();
  }

  Future<void> setGitGraphFilter({bool? allBranches, bool? showRemotes}) async { if (allBranches != null) gitAllBranches = allBranches; if (showRemotes != null) gitShowRemotes = showRemotes; channels.bump(channels.inspector); await refreshSidePanels(); }
  Future<void> inspectGitCommit(String sha) async {
    if (sha.isEmpty || sha == '*' || selectedCommitSha == sha) { selectedCommitSha = ''; selectedCommitDetail = null; channels.bump(channels.inspector); return; }
    final addr = activeSession?.address; if (addr == null) return;
    selectedCommitSha = sha; loadingCommit = true; channels.bump(channels.inspector);
    try { final detail = await fetchGitCommitDetail(_transport, activeProfile, address: addr, sha: sha, subRepo: selectedGitSubmodule); if (!_disposed && activeAddress == addr && selectedCommitSha == sha) selectedCommitDetail = detail; }
    catch (err) { if (!_disposed && activeAddress == addr && selectedCommitSha == sha) selectedCommitDetail = {'hash': sha, 'error': '$err'}; }
    finally { loadingCommit = false; channels.bump(channels.inspector); }
  }
  Future<void> invalidateDagRun(String runKey, {String target = 'failed'}) async { final addr = activeSession?.address; if (addr == null || runKey.isEmpty) return; await dispatchDagInvalidate(_transport, activeProfile, address: addr, runKey: runKey, target: target); await refreshSidePanels(); }
  Future<void> selectSession(String address, {ChatViewMode? forceMode}) async {
    final changed = activeAddress != address;
    activeAddress = address; _lastSelectedAt = DateTime.now(); _missedActivePolls = 0;
    selectedCommitSha = ''; selectedCommitDetail = null;
    if (forceMode != null && !address.startsWith('dori://')) {
      globalViewMode = forceMode;
      _save(saveTokens: false).ignore();
    }
    if (changed || turnsAddress != address) { _resetSessionFeed(address); }
    else { _missingRecheckTimer?.cancel(); _missingRecheckTimer = null; }
    channels.bumpAll();
    requestScrollToBottom(instant: true);
    _emit();
    schedulePresenceReport();
    await Future.wait([refreshActiveChat(force: true), refreshSidePanels()]);
  }
  void setViewMode(ChatViewMode mode) {
    final s = activeSession;
    if (mode != ChatViewMode.terminal && s != null && !s.isDori && !s.isAgent) return;
    if (globalViewMode == mode) return;
    _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch;
    globalViewMode = mode;
    _save(saveTokens: false).ignore();
    channels.onViewMode();
    schedulePresenceReport();
    if (!demoMode && _pollingEnabled && mode == ChatViewMode.chat) {
      unawaited(refreshActiveChat(force: true));
    }
  }
  void setInspectorTab(InspectorTab tab) { if (inspectorTab != tab) { inspectorTab = tab; channels.bump(channels.inspector); } }
  Future<void> stepRootAgent(int delta) async { final list = navigableRootAgents; if (list.isEmpty) return; final curIdx = list.indexWhere((t) => t.address == activeAddress); await selectSession(list[curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length].address); }
  void updateDraft(String text) {
    if (activeAddress == null) return;
    _drafts[activeAddress!] = text;
    _draftSaveTimer?.cancel();
    _draftSaveTimer = null;
    if (text.isEmpty) {
      if (!_disposed) _save(saveTokens: false).ignore();
    } else {
      _draftSaveTimer = Timer(const Duration(milliseconds: 400), () {
        if (!_disposed) _save(saveTokens: false);
      });
    }
    channels.bump(channels.composer);
  }
  void quoteIntoComposer(String snippet) => updateDraft(currentDraft.trim().isEmpty ? '$snippet ' : '${currentDraft.trim()}\n$snippet ');

  void setQuoteReply({required String sender, required String text, String role = '', String? address}) {
    final addr = (address != null && address.isNotEmpty) ? address : activeAddress;
    if (addr == null || addr.isEmpty) return;
    final q = QuotedReply.fromTurn(sender: sender, role: role, text: text, address: addr);
    if (q == null) return;
    _quotes[addr] = q;
    _quoteFocusSeq += 1;
    channels.bump(channels.composer);
    requestScrollToBottom();
    _emit();
  }

  void clearQuoteReply([String? address]) {
    final addr = (address != null && address.isNotEmpty) ? address : activeAddress;
    if (addr == null || addr.isEmpty) return;
    if (_quotes.remove(addr) != null) {
      channels.bump(channels.composer);
      _emit();
    }
  }

  final Map<String, List<GonowAttributionRecord>> _attributionsByAddr = <String, List<GonowAttributionRecord>>{};

  List<TerminalSession> get doriHcSessions => terminals.where((t) => t.isDoriInternal).toList();

  Future<void> refreshCustomDoriAvatarMeta({bool force = false}) async {
    if (demoMode || activeProfile.cleanBaseUrl.isEmpty || doriInfo == null) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (!force && now - _lastAvatarMetaSyncMs < 20000) return;
    _lastAvatarMetaSyncMs = now;
    try {
      final res = await _transport.getJson(activeProfile, '/api/dori-avatar/meta');
      final nextVer = res['hasCustom'] == true ? asIntVal(res['version']) : 0;
      if (nextVer != customDoriAvatarVersion) {
        customDoriAvatarVersion = nextVer;
        channels.bump(channels.chrome);
        channels.bump(channels.feed);
        _emit();
      }
    } catch (_) {}
  }

  Future<bool> pickAndUploadCustomDoriAvatar() async {
    if (uploadingCustomAvatar) return false;
    final picked = await _appIconChannel.pickAvatarImage();
    if (picked == null) return false;
    return uploadCustomDoriAvatarBytes(picked.bytes, mime: picked.mime);
  }

  Future<bool> uploadCustomDoriAvatarBytes(Uint8List bytes, {String mime = 'image/png'}) async {
    if (bytes.length < 12 || bytes.length > 2 * 1024 * 1024) {
      customAvatarMessage = '2MB 이하의 PNG/JPG/WEBP 이미지만 업로드할 수 있습니다.';
      channels.bump(channels.chrome);
      _emit();
      return false;
    }
    uploadingCustomAvatar = true;
    customAvatarMessage = null;
    channels.bump(channels.chrome);
    _emit();
    try {
      if (demoMode) {
        localDemoCustomAvatarBytes = bytes;
        customDoriAvatarVersion = DateTime.now().millisecondsSinceEpoch;
        customAvatarMessage = '커스텀 아바타가 적용되었습니다. (데모 모드)';
        channels.bump(channels.feed);
        return true;
      }
      final res = await _transport.postJson(activeProfile, '/api/dori-avatar', {
        'base64': base64Encode(bytes),
        'mime': mime,
      });
      if (res['ok'] == true) {
        customDoriAvatarVersion = asIntVal(res['version'], DateTime.now().millisecondsSinceEpoch);
        customAvatarMessage = '모든 머신과 모바일에 커스텀 아바타가 동기화되었습니다.';
        channels.bump(channels.feed);
        return true;
      }
      customAvatarMessage = '${res['error'] ?? '아바타 업로드에 실패했습니다.'}';
      return false;
    } catch (_) {
      customAvatarMessage = '아바타 업로드 중 연결 오류가 발생했습니다.';
      return false;
    } finally {
      uploadingCustomAvatar = false;
      channels.bump(channels.chrome);
      _emit();
    }
  }

  Future<bool> resetCustomDoriAvatar() async {
    if (uploadingCustomAvatar) return false;
    uploadingCustomAvatar = true;
    channels.bump(channels.chrome);
    _emit();
    try {
      if (!demoMode) {
        await _transport.postJson(activeProfile, '/api/dori-avatar', {'action': 'reset'});
      }
      localDemoCustomAvatarBytes = null;
      customDoriAvatarVersion = 0;
      customAvatarMessage = '공식 Gild 기본 아이콘으로 복원되었습니다.';
      channels.bump(channels.feed);
      return true;
    } catch (_) {
      customAvatarMessage = '기본 아이콘 복원 중 오류가 발생했습니다.';
      return false;
    } finally {
      uploadingCustomAvatar = false;
      channels.bump(channels.chrome);
      _emit();
    }
  }

  Future<void> refreshUserAvatarMeta({bool force = false}) async {
    if (demoMode || activeProfile.cleanBaseUrl.isEmpty) return;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (!force && now - _lastUserAvatarMetaSyncMs < 20000) return;
    _lastUserAvatarMetaSyncMs = now;
    try {
      final res = await _transport.fetchUserAvatarMeta(activeProfile);
      final nextCustom = res['hasCustom'] == true;
      final nextVer = nextCustom ? asIntVal(res['version']) : 0;
      if (nextCustom != hasCustomUserAvatar || nextVer != userAvatarVersion) {
        hasCustomUserAvatar = nextCustom;
        userAvatarVersion = nextVer;
        channels.bump(channels.chrome);
        channels.bump(channels.feed);
        _emit();
      }
    } catch (_) {}
  }

  Future<bool> pickAndUploadCustomUserAvatar() async {
    if (uploadingUserAvatar) return false;
    final picked = await _appIconChannel.pickAvatarImage();
    if (picked == null) return false;
    return uploadCustomUserAvatar(picked.bytes, mimeType: picked.mime);
  }

  Future<bool> uploadCustomUserAvatar(List<int> bytes, {String? mimeType}) async {
    if (bytes.length < 12 || bytes.length > 2 * 1024 * 1024) {
      userAvatarMessage = '2MB 이하의 PNG/JPG/WEBP 이미지만 업로드할 수 있습니다.';
      channels.bump(channels.chrome);
      _emit();
      return false;
    }
    uploadingUserAvatar = true;
    userAvatarMessage = null;
    channels.bump(channels.chrome);
    _emit();
    try {
      if (demoMode) {
        localDemoCustomUserAvatarBytes = Uint8List.fromList(bytes);
        hasCustomUserAvatar = true;
        userAvatarVersion = DateTime.now().millisecondsSinceEpoch;
        userAvatarMessage = '프로필 사진이 적용되었습니다. (데모 모드)';
        channels.bump(channels.feed);
        return true;
      }
      final res = await _transport.uploadCustomUserAvatar(activeProfile, bytes, mimeType: mimeType);
      if (res['ok'] == true) {
        hasCustomUserAvatar = true;
        userAvatarVersion = asIntVal(res['version'], DateTime.now().millisecondsSinceEpoch);
        userAvatarMessage = '프로필 사진이 저장되어 모든 기기에 동기화됩니다.';
        channels.bump(channels.feed);
        return true;
      }
      userAvatarMessage = '${res['error'] ?? '프로필 사진 업로드에 실패했습니다.'}';
      return false;
    } catch (_) {
      userAvatarMessage = '프로필 사진 업로드 중 연결 오류가 발생했습니다.';
      return false;
    } finally {
      uploadingUserAvatar = false;
      channels.bump(channels.chrome);
      _emit();
    }
  }

  Future<bool> resetCustomUserAvatar() async {
    if (uploadingUserAvatar) return false;
    uploadingUserAvatar = true;
    userAvatarMessage = null;
    channels.bump(channels.chrome);
    _emit();
    try {
      if (!demoMode) {
        await _transport.deleteCustomUserAvatar(activeProfile);
      }
      localDemoCustomUserAvatarBytes = null;
      hasCustomUserAvatar = false;
      userAvatarVersion = 0;
      userAvatarPreset = 'neutral';
      userAvatarMessage = '기본 프로필 사진으로 초기화되었습니다.';
      channels.bump(channels.feed);
      if (!demoMode) {
        _transport.postJson(activeProfile, '/api/prefs', {'userAvatarPreset': 'neutral'}).ignore();
      }
      return true;
    } catch (_) {
      userAvatarMessage = '기본 프로필 초기화 중 오류가 발생했습니다.';
      return false;
    } finally {
      uploadingUserAvatar = false;
      channels.bump(channels.chrome);
      _emit();
    }
  }

  Future<void> setUserAvatarPreset(String presetId) async {
    final norm = presetId.trim().toLowerCase();
    const valid = {'neutral', 'haeun', 'juno', 'mina', 'leo', 'sora', 'taemin', 'yuna', 'sion'};
    final target = valid.contains(norm) ? norm : 'neutral';
    final clearingCustom = hasCustomUserAvatar;
    userAvatarPreset = target;
    hasCustomUserAvatar = false;
    userAvatarVersion = 0;
    localDemoCustomUserAvatarBytes = null;
    userAvatarMessage = target == 'neutral' ? '기본(젠더 뉴트럴) 프로필이 적용되었습니다.' : '선택한 프로필이 적용되었습니다.';
    channels.bump(channels.chrome);
    channels.bump(channels.feed);
    _emit();
    if (!demoMode) {
      if (clearingCustom) _transport.deleteCustomUserAvatar(activeProfile).ignore();
      _transport.postJson(activeProfile, '/api/prefs', {'userAvatarPreset': target}).ignore();
    }
  }

  Future<void> _hydrateGonowAttributions() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final decoded = decodeAttributionMap(prefs.getString(kGonowAttrPrefsKey));
      if (decoded.isEmpty) return;
      decoded.forEach((addr, list) {
        final merged = reconcileMobileAttributions(
          sessionAddress: addr,
          existing: _attributionsByAddr[addr] ?? const [],
          incomingRaw: [for (final r in list) r.toJson()],
        );
        if (merged.isNotEmpty) _attributionsByAddr[addr] = merged;
      });
    } catch (_) {}
  }

  Future<void> _persistGonowAttributions() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(kGonowAttrPrefsKey, encodeAttributionMap(_attributionsByAddr));
    } catch (_) {}
  }

  List<ChatTurn> summonedTurnsFor(String? address) {
    if (address == null || address.isEmpty) return const [];
    final recs = _attributionsByAddr[address];
    if (recs == null || recs.isEmpty) return const [];
    return List.unmodifiable([for (final r in recs) r.toChatTurn()]);
  }

  void ingestGonowAttributionEvents(String sessionAddr, List<Map<String, dynamic>> rawEvents) {
    if (sessionAddr.isEmpty || rawEvents.isEmpty) return;
    final next = reconcileMobileAttributions(
      sessionAddress: sessionAddr,
      existing: _attributionsByAddr[sessionAddr] ?? const [],
      incomingRaw: rawEvents,
    );
    if (next.isEmpty) return;
    _attributionsByAddr[sessionAddr] = next;
    _persistGonowAttributions().ignore();
    channels.onChat();
    _emit();
  }

  final Map<String, List<WorkspaceGuest>> _guestsByAddr = {};
  final Map<String, String> _activeGuestSpeakerByAddr = {};

  List<WorkspaceGuest> guestsFor(String? address) {
    final addr = address?.trim() ?? '';
    if (addr.isEmpty) return const [];
    return List.unmodifiable(_guestsByAddr[addr] ?? const []);
  }

  String activeGuestSpeakerFor(String? address) {
    final addr = address?.trim() ?? '';
    if (addr.isEmpty) return '';
    return _activeGuestSpeakerByAddr[addr] ?? '';
  }

  WorkspaceGuest? activeGuestTargetFor(String? address) {
    final id = activeGuestSpeakerFor(address);
    if (id.isEmpty || id == '__all__') return null;
    return guestsFor(address).where((g) => g.id == id).firstOrNull;
  }

  void setActiveGuestSpeaker(String address, String guestId) {
    if (address.isEmpty) return;
    if (guestId.isEmpty) {
      _activeGuestSpeakerByAddr.remove(address);
    } else {
      _activeGuestSpeakerByAddr[address] = guestId;
    }
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    _emit();
  }

  Future<void> refreshWorkspaceGuests() async {
    if (demoMode) return;
    try {
      final res = await _transport.getJson(activeProfile, '/api/workspace/guests');
      final raw = res['guestsBySession'];
      if (raw is Map) {
        _guestsByAddr.clear();
        for (final entry in raw.entries) {
          final k = '${entry.key}'.trim();
          final list = asListVal(entry.value).map(WorkspaceGuest.fromJson).where((g) => g.id.isNotEmpty).toList();
          if (k.isNotEmpty && list.isNotEmpty) _guestsByAddr[k] = list;
        }
        channels.bump(channels.feed);
        channels.bump(channels.composer);
      }
    } catch (_) {}
  }

  Future<void> inviteWorkspaceGuest(String sessionAddr, WorkspaceGuest guest, {bool selectAsSpeaker = false}) async {
    if (sessionAddr.isEmpty || guest.id.isEmpty || guest.id == sessionAddr) return;
    final list = List<WorkspaceGuest>.from(_guestsByAddr[sessionAddr] ?? const []);
    final idx = list.indexWhere((g) => g.id == guest.id);
    final enriched = guest.copyWith(lastSeenTurnCount: idx >= 0 ? list[idx].lastSeenTurnCount : turns.length);
    if (idx >= 0) {
      list[idx] = enriched;
    } else {
      list.add(enriched);
    }
    _guestsByAddr[sessionAddr] = list.take(6).toList();
    if (selectAsSpeaker) _activeGuestSpeakerByAddr[sessionAddr] = guest.id;
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    _emit();
    if (!demoMode) {
      _transport.postJson(activeProfile, '/api/workspace/guests', {
        'action': 'invite',
        'sessionAddress': sessionAddr,
        'guest': enriched.toJson(),
      }).ignore();
    }
  }

  Future<void> kickWorkspaceGuest(String sessionAddr, String guestId) async {
    if (sessionAddr.isEmpty || guestId.isEmpty) return;
    final list = List<WorkspaceGuest>.from(_guestsByAddr[sessionAddr] ?? const [])..removeWhere((g) => g.id == guestId);
    if (list.isEmpty) {
      _guestsByAddr.remove(sessionAddr);
      _activeGuestSpeakerByAddr.remove(sessionAddr);
    } else {
      _guestsByAddr[sessionAddr] = list;
      if (_activeGuestSpeakerByAddr[sessionAddr] == guestId) _activeGuestSpeakerByAddr.remove(sessionAddr);
    }
    channels.bump(channels.feed);
    channels.bump(channels.composer);
    _emit();
    if (!demoMode) {
      _transport.postJson(activeProfile, '/api/workspace/guests', {
        'action': 'kick',
        'sessionAddress': sessionAddr,
        'guestId': guestId,
      }).ignore();
    }
  }

  Future<void> toggleWorkspaceGuestAutoAssist(String sessionAddr, String guestId) async {
    final list = List<WorkspaceGuest>.from(_guestsByAddr[sessionAddr] ?? const []);
    final idx = list.indexWhere((g) => g.id == guestId);
    if (idx < 0) return;
    final nextVal = !list[idx].autoAssist;
    list[idx] = list[idx].copyWith(autoAssist: nextVal);
    _guestsByAddr[sessionAddr] = list;
    channels.bump(channels.feed);
    _emit();
    if (!demoMode) {
      _transport.postJson(activeProfile, '/api/workspace/guests', {
        'action': 'toggle-auto',
        'sessionAddress': sessionAddr,
        'guestId': guestId,
        'autoAssist': nextVal,
      }).ignore();
    }
  }

  Future<bool> dispatchPromptToWorkspaceGuest(String sessionAddr, WorkspaceGuest guest, String prompt) async {
    final clean = prompt.trim();
    if (sessionAddr.isEmpty || clean.isEmpty) return false;
    final guests = guestsFor(sessionAddr);
    final isFirst = guest.lastSeenTurnCount == 0;
    final delta = buildMobileGuestDeltaContext(
      guest: guest,
      turns: turns,
      summonTurns: summonedTurnsFor(sessionAddr),
      guests: guests,
      hostLabel: activeSession?.effectiveName ?? '메인',
      isFirstCall: isFirst,
    );
    final list = List<WorkspaceGuest>.from(_guestsByAddr[sessionAddr] ?? const []);
    final idx = list.indexWhere((g) => g.id == guest.id);
    if (idx >= 0) list[idx] = list[idx].copyWith(lastSeenTurnCount: delta.nextSeenTurnCount);
    _guestsByAddr[sessionAddr] = list;
    if (guest.isDori) {
      return summonDoriInSession(sessionAddr, clean, handle: guest.handle.isNotEmpty ? guest.handle : 'dori', contextOverride: delta.contextSummary);
    }
    return summonAgentInSession(
      sessionAddr,
      CrossAgentSummonMatch(
        sigil: '@',
        rawTag: guest.handle,
        prompt: clean,
        targetAddress: guest.id,
        targetWorkspace: guest.workspace,
        targetLabel: guest.label,
        targetMachine: guest.machine,
      ),
      contextOverride: delta.contextSummary,
    );
  }

  /// Summons another live coding agent (across workspaces or machines) via `#target`
  /// or `@target`, dispatches the request through `/api/agent/summon`, and polls
  /// `/api/agent/summon/poll` until the target replies inline in the active chat.
  Future<bool> summonAgentInSession(String sessionAddr, CrossAgentSummonMatch match, {String? contextOverride}) async {
    final cleanPrompt = match.prompt.trim();
    if (sessionAddr.isEmpty || cleanPrompt.isEmpty || sending) return false;
    final sess = activeSession;
    final invId = 'xs_${DateTime.now().millisecondsSinceEpoch}_${Random().nextInt(99999)}';
    final nowIso = DateTime.now().toIso8601String();
    final prev = _attributionsByAddr[sessionAddr] ?? const <GonowAttributionRecord>[];
    final callRec = GonowAttributionRecord(
      id: '$invId:user-call',
      invocationId: invId,
      sessionAddress: sessionAddr,
      kind: 'user-call',
      senderId: 'owner',
      recipientId: match.targetAddress,
      senderLabel: 'You',
      recipientLabel: match.targetLabel,
      replyToId: invId,
      promptPreview: cleanPrompt,
      text: '${match.sigil}${match.rawTag} $cleanPrompt',
      at: nowIso,
      seq: prev.length + 1,
    );
    _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
      sessionAddress: sessionAddr,
      existing: prev,
      incomingRaw: [callRec.toJson()],
    );
    _persistGonowAttributions().ignore();
    sending = true;
    channels.onChat();
    channels.bump(channels.composer);
    _emit();

    final recentContext = turns.reversed.take(4).toList().reversed
        .map((t) => '${t.role == 'user' ? 'User' : 'Agent'}: ${t.text.trim().replaceAll('\n', ' ')}')
        .where((s) => s.length > 8)
        .map((s) => s.length > 160 ? '${s.substring(0, 160)}…' : s)
        .join(' | ');

    if (demoMode) {
      final repRec = GonowAttributionRecord(
        id: '$invId:gonow-reply:${match.targetAddress}',
        invocationId: invId,
        sessionAddress: sessionAddr,
        kind: 'gonow-reply',
        senderId: match.targetAddress,
        recipientId: 'owner',
        senderLabel: match.targetLabel,
        recipientLabel: 'You',
        replyToId: invId,
        promptPreview: cleanPrompt,
        text: '${match.targetLabel} 응답(데모): "$cleanPrompt" 확인했습니다.',
        at: DateTime.now().toIso8601String(),
        seq: prev.length + 2,
      );
      _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
        sessionAddress: sessionAddr,
        existing: _attributionsByAddr[sessionAddr] ?? const [],
        incomingRaw: [repRec.toJson()],
      );
      await _persistGonowAttributions();
      sending = false;
      channels.onChat();
      channels.bump(channels.composer);
      _emit();
      return true;
    }

    try {
      final res = await _transport.postJson(activeProfile, '/api/agent/summon', {
        'invocationId': invId,
        'fromAddress': sessionAddr,
        'fromWorkspace': sess?.workspace ?? '',
        if (_turnsConvId.isNotEmpty) 'fromConvId': _turnsConvId,
        'targetAddress': match.targetAddress,
        'targetWorkspace': match.targetWorkspace,
        'prompt': cleanPrompt,
        'contextSummary': (contextOverride != null && contextOverride.trim().isNotEmpty) ? contextOverride.trim() : recentContext,
      });
      final targetAddr = '${res['targetAddress'] ?? match.targetAddress}'.trim();
      final targetLabel = '${res['targetLabel'] ?? match.targetLabel}'.trim();
      final baseCount = res['baselineTurnCount'] is num ? (res['baselineTurnCount'] as num).toInt() : 0;
      final baseText = '${res['baselineLastText'] ?? ''}'.trim();
      final refId = '${res['refId'] ?? ''}'.trim();
      final fromConvId = '${res['fromConvId'] ?? _turnsConvId}'.trim();
      final pendingRec = GonowAttributionRecord(
        id: '$invId:gonow-reply:pending',
        invocationId: invId,
        sessionAddress: sessionAddr,
        kind: 'gonow-reply',
        senderId: targetAddr,
        recipientId: 'owner',
        senderLabel: targetLabel,
        recipientLabel: 'You',
        replyToId: invId,
        promptPreview: cleanPrompt,
        text: '$targetLabel에 요청을 전달했습니다. 응답을 기다리는 중…',
        at: DateTime.now().toIso8601String(),
        seq: prev.length + 2,
        provisional: true,
      );
      _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
        sessionAddress: sessionAddr,
        existing: _attributionsByAddr[sessionAddr] ?? const [],
        incomingRaw: [pendingRec.toJson()],
      );
      await _persistGonowAttributions();
      sending = false;
      channels.onChat();
      channels.bump(channels.composer);
      _emit();
      _pollCrossAgentReply(
        sessionAddr: sessionAddr,
        invId: invId,
        targetAddr: targetAddr,
        targetLabel: targetLabel,
        cleanPrompt: cleanPrompt,
        baseCount: baseCount,
        baseText: baseText,
        refId: refId,
        fromConvId: fromConvId,
        seq: prev.length + 2,
      ).ignore();
      return true;
    } catch (e) {
      final errRec = GonowAttributionRecord(
        id: '$invId:gonow-reply:err',
        invocationId: invId,
        sessionAddress: sessionAddr,
        kind: 'gonow-reply',
        senderId: match.targetAddress,
        recipientId: 'owner',
        senderLabel: match.targetLabel,
        recipientLabel: 'You',
        replyToId: invId,
        promptPreview: cleanPrompt,
        text: '호출 전달 실패: $e',
        at: DateTime.now().toIso8601String(),
        seq: prev.length + 2,
      );
      _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
        sessionAddress: sessionAddr,
        existing: _attributionsByAddr[sessionAddr] ?? const [],
        incomingRaw: [errRec.toJson()],
      );
      await _persistGonowAttributions();
      sending = false;
      channels.onChat();
      channels.bump(channels.composer);
      _emit();
      return false;
    }
  }

  Future<void> _pollCrossAgentReply({
    required String sessionAddr,
    required String invId,
    required String targetAddr,
    required String targetLabel,
    required String cleanPrompt,
    required int baseCount,
    required String baseText,
    String refId = '',
    String fromConvId = '',
    required int seq,
  }) async {
    String lastCand = '';
    int stable = 0;
    for (var tick = 0; tick < 40; tick++) {
      await Future<void>.delayed(const Duration(milliseconds: 2500));
      if (_disposed) return;
      try {
        final qs = Uri(queryParameters: {
          'address': targetAddr,
          'baselineTurnCount': '$baseCount',
          if (baseText.isNotEmpty) 'baselineLastText': baseText,
          if (refId.isNotEmpty) 'refId': refId,
          if (fromConvId.isNotEmpty) 'fromConvId': fromConvId,
        }).query;
        final res = await _transport.getJson(activeProfile, '/api/agent/summon/poll?$qs');
        final reply = sanitizePublicAttributionText('${res['reply'] ?? ''}');
        final ready = res['ready'] == true;
        if (reply.isNotEmpty) {
          if (reply == lastCand) {
            stable += 1;
          } else {
            lastCand = reply;
            stable = 0;
          }
          if (ready || stable >= 2) {
            final finalRec = GonowAttributionRecord(
              id: '$invId:gonow-reply:$targetAddr',
              invocationId: invId,
              sessionAddress: sessionAddr,
              kind: 'gonow-reply',
              senderId: targetAddr,
              recipientId: 'owner',
              senderLabel: targetLabel,
              recipientLabel: 'You',
              replyToId: invId,
              promptPreview: cleanPrompt,
              text: reply,
              at: DateTime.now().toIso8601String(),
              seq: seq,
              provisional: false,
            );
            _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
              sessionAddress: sessionAddr,
              existing: _attributionsByAddr[sessionAddr] ?? const [],
              incomingRaw: [finalRec.toJson()],
            );
            await _persistGonowAttributions();
            channels.onChat();
            _emit();
            return;
          }
        }
      } catch (_) {}
    }
  }

  /// Summons Direct Bot inline into ANY active coding agent session with ID-based
  /// attribution (persisted across refresh/reconnect) so direct replies and agent
  /// handoffs stay distinct from normal user/agent turns.
  Future<bool> summonDoriInSession(String sessionAddr, String prompt, {String handle = 'dori', String? contextOverride}) async {
    final cleanPrompt = prompt.trim();
    if (sessionAddr.isEmpty || cleanPrompt.isEmpty || sending) return false;
    final sess = activeSession;
    final doriName = (doriInfo?.label.trim().isNotEmpty == true) ? doriInfo!.label.trim() : handle;
    final doriId = (doriInfo?.address.trim().isNotEmpty == true) ? doriInfo!.address.trim() : 'dori://local';
    final invId = 'mob_${DateTime.now().millisecondsSinceEpoch}_${Random().nextInt(99999)}';
    final nowIso = DateTime.now().toIso8601String();
    final prev = _attributionsByAddr[sessionAddr] ?? const <GonowAttributionRecord>[];
    final callRec = GonowAttributionRecord(
      id: '$invId:user-call',
      invocationId: invId,
      sessionAddress: sessionAddr,
      kind: 'user-call',
      senderId: 'owner',
      recipientId: doriId,
      senderLabel: 'You',
      recipientLabel: doriName,
      replyToId: invId,
      promptPreview: cleanPrompt,
      text: '@$handle $cleanPrompt',
      at: nowIso,
      seq: prev.length + 1,
    );
    _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
      sessionAddress: sessionAddr,
      existing: prev,
      incomingRaw: [callRec.toJson()],
    );
    _persistGonowAttributions().ignore();
    sending = true;
    channels.onChat();
    channels.bump(channels.composer);
    _emit();

    final recentContext = turns.reversed.take(4).toList().reversed
        .map((t) => '${t.role == 'user' ? 'User' : 'Agent'}: ${t.text.trim().replaceAll('\n', ' ')}')
        .where((s) => s.length > 8)
        .map((s) => s.length > 160 ? '${s.substring(0, 160)}…' : s)
        .join(' | ');

    if (demoMode) {
      final repRec = GonowAttributionRecord(
        id: '$invId:gonow-reply:$doriId',
        invocationId: invId,
        sessionAddress: sessionAddr,
        kind: 'gonow-reply',
        senderId: doriId,
        recipientId: 'owner',
        senderLabel: doriName,
        recipientLabel: 'You',
        replyToId: invId,
        promptPreview: cleanPrompt,
        text: '`${sess?.workspace.isNotEmpty == true ? sess!.workspace : sessionAddr}` 맥락 확인했습니다: "$cleanPrompt"',
        at: DateTime.now().toIso8601String(),
        seq: prev.length + 2,
      );
      _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
        sessionAddress: sessionAddr,
        existing: _attributionsByAddr[sessionAddr] ?? const [],
        incomingRaw: [repRec.toJson()],
      );
      await _persistGonowAttributions();
      sending = false;
      channels.onChat();
      channels.bump(channels.composer);
      _emit();
      return true;
    }

    try {
      final res = await _transport.postJson(activeProfile, '/api/dori/summon', {
        'invocationId': invId,
        'sessionAddress': sessionAddr,
        'workspace': sess?.workspace ?? '',
        'sessionTitle': sess?.effectiveTitle ?? '',
        'machine': sess?.machine ?? '',
        'prompt': cleanPrompt,
        'contextSummary': (contextOverride != null && contextOverride.trim().isNotEmpty) ? contextOverride.trim() : recentContext,
      });
      final replyText = sanitizePublicAttributionText('${res['reply'] ?? ''}');
      final hasReply = replyText.isNotEmpty;
      final noticeText = hasReply
          ? replyText
          : '$doriName에게 현재 세션(${sess?.workspace.isNotEmpty == true ? sess!.workspace : sessionAddr}) 맥락과 함께 호출을 전달했습니다. 답변이 도착하면 이 대화에 표시됩니다.';
      final repRec = GonowAttributionRecord(
        id: hasReply ? '$invId:gonow-reply:$doriId' : '$invId:gonow-reply:pending',
        invocationId: invId,
        sessionAddress: sessionAddr,
        kind: 'gonow-reply',
        senderId: doriId,
        recipientId: 'owner',
        senderLabel: doriName,
        recipientLabel: 'You',
        replyToId: invId,
        promptPreview: cleanPrompt,
        text: noticeText,
        at: DateTime.now().toIso8601String(),
        seq: prev.length + 2,
        provisional: !hasReply,
      );
      _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
        sessionAddress: sessionAddr,
        existing: _attributionsByAddr[sessionAddr] ?? const [],
        incomingRaw: [repRec.toJson()],
      );
      await _persistGonowAttributions();
      return true;
    } catch (_) {
      final doriAddr = doriInfo?.address;
      if (doriAddr != null && doriAddr.isNotEmpty) {
        final ctxTag = '[세션 합류 · ${sess?.workspace.isNotEmpty == true ? sess!.workspace : sessionAddr}]';
        final bridged = recentContext.isNotEmpty ? '$ctxTag\n맥락: $recentContext\n요청: $cleanPrompt' : '$ctxTag $cleanPrompt';
        await dispatchChatMessage(_transport, activeProfile, address: doriAddr, text: bridged, threadTarget: null, replyExternal: false).catchError((_) {});
        final repRec = GonowAttributionRecord(
          id: '$invId:gonow-reply:pending',
          invocationId: invId,
          sessionAddress: sessionAddr,
          kind: 'gonow-reply',
          senderId: doriId,
          recipientId: 'owner',
          senderLabel: doriName,
          recipientLabel: 'You',
          replyToId: invId,
          promptPreview: cleanPrompt,
          text: '$doriName에게 현재 세션 맥락과 함께 호출을 전달했습니다. (다이렉트 채널 연동)',
          at: DateTime.now().toIso8601String(),
          seq: prev.length + 2,
          provisional: true,
        );
        _attributionsByAddr[sessionAddr] = reconcileMobileAttributions(
          sessionAddress: sessionAddr,
          existing: _attributionsByAddr[sessionAddr] ?? const [],
          incomingRaw: [repRec.toJson()],
        );
        await _persistGonowAttributions();
        return true;
      }
      return false;
    } finally {
      sending = false;
      channels.onChat();
      channels.bump(channels.composer);
      _emit();
    }
  }

  /// Delegates a Direct Bot task to the active coding session as a typed
  /// `gonow-to-agent` attribution event instead of faking a plain owner message.
  Future<bool> forwardToActiveSession(String insight, {String invocationId = '', String promptPreview = ''}) async {
    final addr = activeAddress;
    final clean = sanitizePublicAttributionText(insight);
    if (addr == null || addr.isEmpty || addr.startsWith('dori://') || clean.isEmpty) return false;
    final sess = activeSession;
    final doriName = (doriInfo?.label.trim().isNotEmpty == true) ? doriInfo!.label.trim() : 'Direct Bot';
    final doriId = (doriInfo?.address.trim().isNotEmpty == true) ? doriInfo!.address.trim() : 'dori://local';
    final agentLabel = (sess?.workspace.trim().isNotEmpty == true) ? sess!.workspace.trim() : (sess?.effectiveName ?? '담당 에이전트');
    final inv = invocationId.isNotEmpty
        ? invocationId
        : ((_attributionsByAddr[addr]?.isNotEmpty == true) ? _attributionsByAddr[addr]!.last.invocationId : '');
    if (inv.isNotEmpty) {
      final delRec = GonowAttributionRecord(
        id: '$inv:gonow-to-agent:${DateTime.now().millisecondsSinceEpoch}',
        invocationId: inv,
        sessionAddress: addr,
        kind: 'gonow-to-agent',
        senderId: doriId,
        recipientId: addr,
        senderLabel: doriName,
        recipientLabel: agentLabel,
        replyToId: inv,
        promptPreview: promptPreview,
        text: clean,
        at: DateTime.now().toIso8601String(),
        seq: (_attributionsByAddr[addr]?.length ?? 0) + 1,
      );
      _attributionsByAddr[addr] = reconcileMobileAttributions(
        sessionAddress: addr,
        existing: _attributionsByAddr[addr] ?? const [],
        incomingRaw: [delRec.toJson()],
      );
      await _persistGonowAttributions();
      channels.onChat();
      _emit();
    }
    if (demoMode) return true;
    return dispatchChatMessage(_transport, activeProfile, address: addr, text: '[$doriName → 작업 요청]\n$clean', threadTarget: null, replyExternal: false).then((_) => true).catchError((_) => false);
  }

  Future<bool> sendMessage([String? explicitText, String? expectedAddress]) async {
    final addr = activeAddress, rawText = (explicitText ?? currentDraft).trim();
    if (addr == null || rawText.isEmpty || sending) return false;
    if (expectedAddress != null && expectedAddress.isNotEmpty && expectedAddress != addr) return false;
    final activeQuote = rawText.startsWith('/') ? null : _quotes.remove(addr);
    final reviewScope = _reviewScopeKey(addr);
    final queuedComments = (!addr.startsWith('dori://') && !rawText.startsWith('/'))
        ? (_reviewComments.remove(reviewScope) ?? const <ArtifactReviewComment>[])
        : const <ArtifactReviewComment>[];
    final quotedText = activeQuote != null ? activeQuote.formatOutbound(rawText) : rawText;
    final text = queuedComments.isEmpty
        ? quotedText
        : '[Artifact Review Comments (${queuedComments.length})]\n${[
            for (var i = 0; i < queuedComments.length; i++)
              '${i + 1}. [${queuedComments[i].artifactName}${queuedComments[i].section.isNotEmpty ? ' · "${queuedComments[i].section}"' : ''}] ${queuedComments[i].text}',
          ].join('\n')}\n\n$quotedText';
    final th = addr.startsWith('dori://') ? activeDoriReplyThread : null;
    if (addr.startsWith('dori://') && th != null && doriReplyPolicy == DoriReplyPolicy.readOnly && (doriReplyExternal || doriReplyMode == 'external')) {
      return false;
    }
    final gatewayKey = _activeGatewayKey;
    final scopeKey = _sessionScopeKey(addr, gatewayKey: gatewayKey);
    final sameScopeAsTurns = turnsAddress == addr && (_turnsGatewayKey.isEmpty || _turnsGatewayKey == gatewayKey);
    final currentSessionGen = (sameScopeAsTurns && _turnsSessionGen.isNotEmpty)
        ? _turnsSessionGen
        : _sessionGenerationFor(addr, gatewayKey: gatewayKey);
    final currentConvId = sameScopeAsTurns ? _turnsConvId.trim() : '';
    final entry = _ScopedPendingTurn(
      entry: OptimisticTurnEntry(
        turn: ChatTurn(role: 'user', text: text, at: DateTime.now().toIso8601String(), threadKey: th?.key ?? ''),
        atMs: DateTime.now().millisecondsSinceEpoch,
      ),
      sessionGen: currentSessionGen,
      convId: currentConvId,
    );
    final bucket = _pendingSent.putIfAbsent(scopeKey, () => <_ScopedPendingTurn>[])..add(entry);
    if (bucket.length > 10) bucket.removeRange(0, bucket.length - 10);
    if (turnsAddress == null || turnsAddress == addr) {
      turnsAddress = addr;
      if (_turnsGatewayKey.isEmpty) _turnsGatewayKey = gatewayKey;
      if (_turnsSessionGen.isEmpty) _turnsSessionGen = currentSessionGen;
      turns = [...turns, entry.entry.turn];
    }
    _lastChatSig = ''; sending = true;
    if (explicitText == null) { _drafts.remove(addr); _save(saveTokens: false).ignore(); }
    channels.onChat(); channels.bump(channels.composer); _emit();
    try {
      await dispatchChatMessage(_transport, activeProfile, address: addr, text: text, threadTarget: th, replyExternal: doriReplyExternal, replyMode: doriReplyMode);
      if (activeAddress == addr && _activeGatewayKey == gatewayKey) {
        await refreshActiveChat(force: true);
        if (_pollingEnabled && !demoMode) {
          _postSendTimer?.cancel();
          _postSendTimer = Timer(const Duration(milliseconds: 900), () {
            if (!_disposed && activeAddress == addr && _activeGatewayKey == gatewayKey) unawaited(refreshActiveChat(force: true));
          });
        }
      }
      return true;
    } catch (_) {
      if (activeQuote != null) _quotes[addr] = activeQuote;
      if (queuedComments.isNotEmpty) _reviewComments[reviewScope] = [...queuedComments, ...(_reviewComments[reviewScope] ?? const <ArtifactReviewComment>[])];
      bucket.remove(entry);
      if (turnsAddress == addr) turns = turns.where((t) => !identical(t, entry.entry.turn)).toList();
      _lastChatSig = ''; channels.onChat(); channels.bump(channels.composer); _emit(); rethrow;
    } finally { sending = false; channels.bump(channels.composer); channels.bump(channels.feed); }
  }

  bool _sameProfileContext(GatewayProfile profile, String? startHostId, String? expectedAddr) {
    if (_disposed) return false;
    if (activeProfile.cleanBaseUrl != profile.cleanBaseUrl ||
        activeProfile.token != profile.token ||
        activeProfile.name != profile.name) {
      return false;
    }
    if (_liveTransport is HttpHerdrTransport && (_liveTransport.currentHostId(activeProfile) ?? '') != (startHostId ?? '')) {
      return false;
    }
    if (expectedAddr != null && activeAddress != expectedAddr) return false;
    return true;
  }

  Future<void> _sendViaInteractivePty(
    String address,
    List<Map<String, dynamic>> steps, {
    int initialCursor = 0,
    GatewayProfile? profile,
  }) {
    final targetProfile = profile ?? activeProfile;
    if (_ptyAnswerDispatcher != null) {
      return _ptyAnswerDispatcher(address, steps, initialCursor: initialCursor);
    }
    final http = _liveTransport is HttpHerdrTransport ? _liveTransport : null;
    return dispatchAnswerViaPty(
      profile: targetProfile,
      address: address,
      steps: steps,
      initialCursor: initialCursor,
      httpTransport: http,
    );
  }

  Future<void> sendKeys(List<String> keys) async {
    final addr = activeAddress;
    if (addr == null || addr.startsWith('dori://') || keys.isEmpty) return;
    await sendKeysTo(addr, keys);
    await refreshActiveChat();
  }

  Future<bool> sendKeysTo(String address, List<String> keys, {GatewayProfile? profile, String? expectedAddr}) async {
    if (address.isEmpty || address.startsWith('dori://') || keys.isEmpty) return false;
    final targetProfile = profile ?? activeProfile;
    final startHostId = _liveTransport is HttpHerdrTransport ? _liveTransport.currentHostId(targetProfile) : '';
    final guardAddr = expectedAddr ?? (activeAddress == address ? address : null);
    try {
      await dispatchTerminalKeys(_transport, targetProfile, address, keys);
      return true;
    } catch (err) {
      if (!demoMode && isPersonOnlyError(err)) {
        if (!_sameProfileContext(targetProfile, startHostId, guardAddr)) return false;
        await _sendViaInteractivePty(
          address,
          [
            {'type': 'keys', 'keys': keys, 'retarget': false},
          ],
          profile: targetProfile,
        );
        return true;
      }
      rethrow;
    }
  }

  Future<void> sendCommandTo(String address, String text) async { final t = text.trim(); if (address.isEmpty || address.startsWith('dori://') || t.isEmpty) return; await _transport.postJson(activeProfile, '/api/chat/send', {'address': address, 'text': t}); }

  Future<bool> submitAnswerSteps(List<Map<String, dynamic>> steps) async {
    final addr = activeAddress;
    if (addr == null || addr.isEmpty || addr.startsWith('dori://') || steps.isEmpty) return false;
    final profile = activeProfile;
    final startPrompt = pendingPrompt;
    final startHostId = _liveTransport is HttpHerdrTransport ? _liveTransport.currentHostId(profile) : '';
    bool stillSameContext() => _sameProfileContext(profile, startHostId, addr);
    bool dispatched = false;
    if (!demoMode) {
      try {
        final res = await _transport.postJson(profile, '/api/chat/answer', {'address': addr, 'steps': steps});
        dispatched = res['ok'] != false;
        if (!dispatched && res['personOnly'] == true) {
          if (!stillSameContext()) return false;
          final cur = res['cursorIndex'] is num ? (res['cursorIndex'] as num).toInt() : 0;
          final stepIdx = res['stepIndex'] is num ? (res['stepIndex'] as num).toInt().clamp(0, steps.length - 1) : 0;
          await _sendViaInteractivePty(addr, steps.sublist(stepIdx), initialCursor: cur, profile: profile);
          dispatched = true;
        }
      } catch (err) {
        final parsed = parseAnswerErrorPayload(err);
        if (parsed.personOnly) {
          if (!stillSameContext()) return false;
          final stepIdx = parsed.stepIndex.clamp(0, steps.length - 1);
          await _sendViaInteractivePty(addr, steps.sublist(stepIdx), initialCursor: parsed.cursorIndex, profile: profile);
          dispatched = true;
        } else if (parsed.statusCode == 404 || parsed.statusCode == 405) {
          dispatched = false;
        } else {
          rethrow;
        }
      }
    }
    if (!dispatched) {
      for (var i = 0; i < steps.length; i++) {
        if (!stillSameContext()) return false;
        final st = steps[i];
        final type = '${st['type'] ?? 'keys'}';
        if (type == 'write-in') {
          final nav = ((st['navKeys'] as List?) ?? const []).map((e) => '$e').toList();
          final txt = '${st['text'] ?? ''}'.trim();
          if (nav.isNotEmpty) {
            if (!(await sendKeysTo(addr, nav, profile: profile, expectedAddr: addr))) return false;
            await Future<void>.delayed(const Duration(milliseconds: 220));
          }
          if (txt.isNotEmpty) {
            if (!stillSameContext()) return false;
            await _transport.postJson(profile, '/api/send', {'address': addr, 'text': txt, 'force': true});
          }
        } else if (type == 'text') {
          final txt = '${st['text'] ?? ''}'.trim();
          if (txt.isNotEmpty) {
            await _transport.postJson(profile, '/api/send', {'address': addr, 'text': txt, 'force': true});
          }
        } else {
          final keys = ((st['keys'] as List?) ?? const []).map((e) => '$e').toList();
          if (keys.isNotEmpty) {
            if (!(await sendKeysTo(addr, keys, profile: profile, expectedAddr: addr))) return false;
          }
        }
        if (i + 1 < steps.length) {
          await Future<void>.delayed(const Duration(milliseconds: 200));
        }
      }
      dispatched = true;
    }
    if (dispatched && !_disposed) {
      if (stillSameContext() && identical(pendingPrompt, startPrompt)) {
        pendingPrompt = null;
        channels.onChat(threadsChanged: true);
        _emit();
      }
      if (!demoMode && stillSameContext()) {
        _postSendTimer?.cancel();
        _postSendTimer = Timer(const Duration(milliseconds: 320), () {
          if (stillSameContext()) {
            unawaited(refreshActiveChat(force: true));
            _postSendTimer = Timer(const Duration(milliseconds: 950), () {
              if (stillSameContext()) unawaited(refreshActiveChat(force: true));
            });
          }
        });
      }
    }
    return dispatched;
  }
  Future<void> updateConfigField(String key, dynamic value) async { if (activeAddress == null) return; await dispatchConfigField(_transport, activeProfile, activeAddress!, key, value); await refreshActiveChat(); await refreshSidePanels(); }

  Future<String> readArtifactPreview(String path, {String? machine, bool machinePinned = false}) => fetchArtifactContent(
        _transport,
        activeProfile,
        path: path,
        machine: machinePinned
            ? ((machine != null && machine.trim().isNotEmpty) ? machine.trim() : null)
            : (machine ?? activeSession?.machine),
      );
  Future<Map<String, dynamic>> fetchMachinesStatus({bool force = false}) => _transport.getJson(activeProfile, force ? '/api/machines/status?force=1' : '/api/machines/status');

  final Map<String, DateTime> sessionLastActivityAt = {};
  final Map<String, String> _sessionRadarSig = {};

  void _syncSessionRadarActivity(List<TerminalSession> list, {DateTime? now}) {
    final refNow = now ?? DateTime.now();
    final activeAddrs = <String>{};
    void visit(TerminalSession s) {
      final addr = s.address.trim();
      if (addr.isNotEmpty) {
        activeAddrs.add(addr);
        final sig = '${s.status ?? ''}|${s.effectiveTitle}|${s.name}';
        if (_sessionRadarSig[addr] != sig || !sessionLastActivityAt.containsKey(addr)) {
          _sessionRadarSig[addr] = sig;
          sessionLastActivityAt[addr] = refNow;
        }
      }
      for (final c in s.children) {
        visit(c);
      }
    }
    for (final t in list) {
      visit(t);
    }
    _sessionRadarSig.removeWhere((k, _) => !activeAddrs.contains(k));
    sessionLastActivityAt.removeWhere((k, _) => !activeAddrs.contains(k));
  }

  Future<Map<String, dynamic>> fetchAgentRadar({int quietMin = 5}) async {
    if (demoMode) return {'ok': true, 'quietThresholdMin': quietMin, 'items': const []};
    return _transport.getJson(activeProfile, '/api/sessions/radar?quietMin=$quietMin');
  }

  Future<Map<String, dynamic>> handoffSession({
    required TerminalSession from,
    required String targetProvider,
    String? targetMachine,
    String note = '',
  }) async {
    if (demoMode) {
      return {
        'ok': true,
        'fromAddress': from.address,
        'toAddress': from.address,
        'targetProvider': targetProvider,
        'targetMachine': targetMachine ?? from.machine ?? 'local',
        'promptSent': true,
      };
    }
    final res = await _transport.postJson(activeProfile, '/api/sessions/handoff', {
      'fromAddress': from.address,
      'targetProvider': targetProvider,
      if (targetMachine != null && targetMachine.trim().isNotEmpty) 'targetMachine': targetMachine.trim(),
      if (note.trim().isNotEmpty) 'note': note.trim(),
    });
    final toAddr = '${res['toAddress'] ?? ''}'.trim();
    final promptSent = res['promptSent'] == true;
    final promptErr = '${res['promptError'] ?? ''}'.trim();
    if (res['ok'] == true && toAddr.isNotEmpty) {
      sessionLastActivityAt[toAddr] = DateTime.now();
      await refreshStateOnly();
      await selectSession(toAddr);
      onRemoteNavigate?.call(
        tab: 'chat',
        address: toAddr,
        viewMode: ChatViewMode.chat,
        notice: promptSent
            ? '${from.effectiveName} 세션을 $targetProvider(으)로 핸드오프했습니다.'
            : '${from.effectiveName} 새 세션($toAddr)을 열었지만 프롬프트 전달에 실패했습니다${promptErr.isNotEmpty ? ': $promptErr' : ''}',
      );
    }
    return res;
  }

  Future<Map<String, dynamic>> fetchFactoryAudit({String? cwd, String? address}) async {
    if (demoMode) {
      return {
        'ok': true,
        'schemaVersion': 1,
        'repoName': 'demo-workspace',
        'summary': {'pass': 7, 'warn': 1, 'missing': 0, 'ask': 1, 'problem': 0, 'total': 9},
        'rows': const [
          {'id': 'upkeep', 'station': 'find', 'title': 'Scheduled upkeep', 'status': 'ask', 'evidence': {'file': '', 'reason': 'Confirm recurring schedule'}},
          {'id': 'tools', 'station': 'find', 'title': 'Connected tools (no inline keys)', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'Tools documented, no inline secrets'}},
          {'id': 'principles', 'station': 'build', 'title': 'Product/Design/Security principles', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'Guardrails defined'}},
          {'id': 'instructions', 'station': 'build', 'title': 'Shared agent instructions', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'Shared instructions present'}},
          {'id': 'safety', 'station': 'build', 'title': 'Risky-action safety guardrails', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'Safety rules present'}},
          {'id': 'fresh-copy', 'station': 'build', 'title': 'Git + lockfile + verify/CI', 'status': 'pass', 'evidence': {'file': 'scripts/verify-local.sh', 'reason': 'Git + verification script present'}},
          {'id': 'self-check', 'station': 'check', 'title': 'Automated tests & self-check', 'status': 'pass', 'evidence': {'file': 'test/', 'reason': 'Automated tests present'}},
          {'id': 'second-review', 'station': 'check', 'title': 'Independent second review', 'status': 'warn', 'evidence': {'file': 'AGENTS.md', 'reason': 'Add explicit second-reviewer gate'}},
          {'id': 'merge', 'station': 'ship', 'title': 'Merge & release decision rules', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'Merge policy documented'}},
        ],
        'factory': {'present': false, 'roles': const [], 'workflows': const []},
        'deliveryPace': {'available': true, 'days': const [1, 0, 2, 1, 0, 3, 2, 1, 2, 0, 1, 3, 2, 4], 'thisWeek': {'shipped': 13, 'repairs': 3}, 'lastWeek': {'shipped': 9, 'repairs': 2}},
      };
    }
    final active = activeSession;
    final targetCwd = (cwd ?? active?.cwd ?? '').trim();
    final targetAddr = (address ?? active?.address ?? '').trim();
    final remoteMachine = (active?.machine ?? '').trim().isNotEmpty
        ? active!.machine!.trim()
        : (!targetAddr.contains('://') && targetAddr.contains('/') ? targetAddr.split('/').first.trim() : '');
    final params = <String>[];
    if (targetCwd.isNotEmpty) params.add('path=${Uri.encodeQueryComponent(targetCwd)}');
    if (targetAddr.isNotEmpty) params.add('address=${Uri.encodeQueryComponent(targetAddr)}');
    final endpoint = params.isEmpty ? '/api/factory/audit' : '/api/factory/audit?${params.join('&')}';
    try {
      return await _transport.getJson(activeProfile, endpoint);
    } catch (err) {
      final msg = '$err';
      final isRemotePathErr = remoteMachine.isNotEmpty &&
          (msg.contains('400') || msg.contains('directory not found') || msg.contains('outside allowed root'));
      if (isRemotePathErr) {
        final cleanPath = targetCwd.replaceAll(RegExp(r'[\\/]+$'), '');
        final repoName = cleanPath.isEmpty ? '' : cleanPath.split(RegExp(r'[\\/]')).where((s) => s.isNotEmpty).lastOrNull ?? '';
        return {
          'ok': true,
          'schemaVersion': 1,
          'remoteUnavailable': true,
          'machine': remoteMachine,
          'repoName': repoName,
          'summary': const {'pass': 0, 'warn': 0, 'missing': 0, 'ask': 0, 'problem': 0, 'total': 9},
          'rows': const [],
          'factory': const {'present': false, 'roles': [], 'workflows': []},
        };
      }
      if (msg.contains('404') || msg.contains('Not found')) {
        return {
          'ok': false,
          'error': '연결된 호스트가 Repo Health API를 아직 지원하지 않습니다. 릴레이/호스트를 업데이트해 주세요.',
        };
      }
      if (msg.contains('directory not found')) {
        return {
          'ok': false,
          'error': '현재 세션의 작업 경로를 릴레이 호스트에서 찾을 수 없습니다.',
        };
      }
      if (msg.contains('path outside allowed root')) {
        return {
          'ok': false,
          'error': '현재 세션 경로는 허용된 워크스페이스 범위 밖입니다.',
        };
      }
      rethrow;
    }
  }

  Future<Map<String, dynamic>> fetchHarnessesStatus({bool refresh = false}) async {
    if (demoMode) {
      return {
        'ok': true,
        'schemaVersion': 1,
        'checkedAt': DateTime.now().millisecondsSinceEpoch ~/ 1000,
        'machines': [
          {
            'machine': 'local',
            'os': 'unix',
            'state': 'connected',
            'harnesses': {
              'agy': {'installed': true, 'version': '1.x', 'latest': null, 'updateAvailable': false, 'authReady': true, 'authMethod': 'oauth', 'disabled': false, 'usable': true, 'reason': 'ready', 'loginCommand': ['agy', 'login']},
              'codex': {'installed': true, 'version': '0.180.0', 'latest': '0.180.0', 'updateAvailable': false, 'authReady': true, 'authMethod': 'oauth', 'disabled': false, 'usable': true, 'reason': 'ready', 'loginCommand': ['codex', 'login']},
              'claude': {'installed': false, 'version': null, 'latest': null, 'updateAvailable': false, 'authReady': false, 'authMethod': 'none', 'disabled': true, 'usable': false, 'reason': 'disabled in agy-omo.jsonc', 'loginCommand': ['claude', 'login']},
              'omo': {'installed': true, 'version': '5.1.206', 'latest': '5.1.207', 'updateAvailable': true, 'authReady': true, 'authMethod': 'oauth', 'disabled': false, 'usable': true, 'reason': 'ready (optional)', 'loginCommand': ['omo', 'login']},
              'grok': {'installed': true, 'version': '1.0.70', 'latest': '1.0.122', 'updateAvailable': true, 'authReady': false, 'authMethod': 'none', 'disabled': false, 'usable': false, 'reason': 'auth marker missing', 'loginCommand': ['grok', 'login'], 'remoteLoginCommand': ['grok', 'login', '--device-auth']},
            },
          },
        ],
      };
    }
    return _transport.getJson(activeProfile, refresh ? '/api/harnesses/status?refresh=1' : '/api/harnesses/status');
  }

  Future<Map<String, dynamic>> launchHarnessLogin({
    required String machine,
    required String tool,
    List<String>? command,
  }) async {
    if (demoMode) {
      return {'ok': true, 'machine': machine, 'tool': tool, 'address': activeAddress ?? 't1', 'command': command ?? [tool, 'login']};
    }
    final res = await _transport.postJson(activeProfile, '/api/harnesses/login', {
      'machine': machine,
      'tool': tool,
      if (command != null && command.isNotEmpty) 'command': command,
    });
    final addr = '${res['address'] ?? ''}'.trim();
    if (res['ok'] == true && addr.isNotEmpty) {
      await refreshStateOnly();
      await selectSession(addr);
      setViewMode(ChatViewMode.terminal);
      onRemoteNavigate?.call(
        tab: 'chat',
        address: addr,
        viewMode: ChatViewMode.terminal,
        notice: '$machine · $tool 로그인 터미널을 열었습니다. 인증을 완료한 뒤 상태를 새로고침하세요.',
      );
    }
    return res;
  }

  Future<Map<String, dynamic>> runHarnessAction({
    required String machine,
    required String tool,
    required String action,
  }) async {
    if (demoMode) return {'ok': true, 'machine': machine, 'tool': tool, 'action': action};
    return _transport.postJson(activeProfile, '/api/harnesses/action', {
      'machine': machine,
      'tool': tool,
      'action': action,
    });
  }
  Future<Map<String, dynamic>> fetchRemoteViewInfo({String? machine, bool force = false}) {
    final qp = Uri(queryParameters: {
      if (machine != null && machine.trim().isNotEmpty) 'machine': machine.trim(),
      if (force) 'force': '1',
    }).query;
    return _transport.getJson(activeProfile, qp.isEmpty ? '/api/remote-view/info' : '/api/remote-view/info?$qp');
  }

  Future<Map<String, dynamic>> fetchRemoteViewFrame({
    String? machine,
    String displayId = '',
    int maxWidth = 1080,
    int quality = 68,
    String sinceHash = '',
  }) {
    final qp = Uri(queryParameters: {
      if (machine != null && machine.trim().isNotEmpty) 'machine': machine.trim(),
      if (displayId.trim().isNotEmpty) 'displayId': displayId.trim(),
      'maxWidth': '$maxWidth',
      'quality': '$quality',
      if (sinceHash.trim().isNotEmpty) 'sinceHash': sinceHash.trim(),
    }).query;
    return _transport.getJson(activeProfile, '/api/remote-view/frame?$qp');
  }

  Future<Map<String, dynamic>> sendRemoteViewInput(Map<String, dynamic> payload) =>
      _transport.postJson(activeProfile, '/api/remote-view/input', payload);
  Future<Map<String, dynamic>> setupRemoteView(Map<String, dynamic> payload) =>
      _transport.postJson(activeProfile, '/api/remote-view/setup', payload);
  Future<Map<String, dynamic>> fetchBrowserState(String scope) =>
      _transport.getJson(activeProfile, '/api/browser/state?scope=${Uri.encodeQueryComponent(scope)}');
  Future<Map<String, dynamic>> fetchBrowserBookmarks() =>
      _transport.getJson(activeProfile, '/api/browser/bookmarks');
  Future<Map<String, dynamic>> sendBrowserAction(Map<String, dynamic> payload) =>
      _transport.postJson(activeProfile, '/api/browser/action', payload);
  Future<void> setSessionTitle(String address, String title) async { if (address.isEmpty || address.startsWith('dori://')) return; await _transport.postJson(activeProfile, '/api/session/title', {'address': address, 'title': title.trim()}); await refreshStateOnly(forceSync: true); }

  Future<void> _syncSidebar(DesktopSidebarState next, Map<String, dynamic> body) async {
    sidebarState = next; channels.onState(); _emit();
    if (demoMode) return;
    final synced = await dispatchSidebarArchive(_transport, activeProfile, body).catchError((_) => null);
    if (synced != null && !_disposed) { sidebarState = synced; channels.onState(); _emit(); }
  }
  Future<void> setSidebarViewMode(String mode) => _syncSidebar(DesktopSidebarState(viewMode: mode == 'machines' ? 'machines' : 'projects', archived: sidebarState.archived), {'action': 'setViewMode', 'viewMode': mode == 'machines' ? 'machines' : 'projects'});
  Future<bool> togglePinSession(TerminalSession s, {bool? pinned}) async {
    if (s.isDori || s.address.isEmpty) return false;
    final wantPinned = pinned ?? !s.isPinned;
    terminals = [
      for (final t in terminals)
        if (t.address == s.address)
          t.copyWith(isPinned: wantPinned)
        else if (t.children.any((c) => c.address == s.address))
          t.copyWith(children: [for (final c in t.children) c.address == s.address ? c.copyWith(isPinned: wantPinned) : c])
        else
          t,
    ];
    renderedSessionOrder = const [];
    channels.onState();
    _emit();
    if (demoMode) return true;
    try {
      await _transport.postJson(activeProfile, '/api/session/pin', {
        'address': s.address,
        'pinned': wantPinned,
        'label': s.workspace.isNotEmpty ? s.workspace : s.effectiveName,
        'machine': s.machine,
        'workspace': s.workspace,
      });
      unawaited(refreshStateOnly(forceSync: true));
      return true;
    } catch (_) {
      unawaited(refreshStateOnly(forceSync: true));
      return false;
    }
  }
  Future<void> toggleArchiveSession(TerminalSession s) => _syncSidebar(applyLocalToggleArchive(sidebarState, s), {'action': 'toggle', 'entry': SidebarArchiveEntry(key: archiveKeyForSession(s), kind: 'item', id: s.address, label: s.workspace.isNotEmpty ? s.workspace : s.effectiveName, folder: s.cwd).toJson()});
  Future<void> toggleArchiveFleetSession(Map<String, dynamic> it) {
    final key = archiveKeyForFleetSession(it);
    if (key.isEmpty) return Future<void>.value();
    final id = '${it['id'] ?? ''}'.trim();
    final rawTitle = '${it['title'] ?? ''}'.trim();
    final space = '${it['spaceName'] ?? ''}'.trim();
    final label = rawTitle.isNotEmpty ? rawTitle : (space.isNotEmpty ? space : id);
    final cwd = '${it['cwd'] ?? ''}'.trim();
    final entry = SidebarArchiveEntry(
      key: key,
      kind: 'item',
      id: id,
      label: label,
      folder: cwd,
      archivedAt: DateTime.now().millisecondsSinceEpoch,
    );
    final exists = sidebarState.archivedKeys.contains(key);
    final next = DesktopSidebarState(
      viewMode: sidebarState.viewMode,
      archived: exists
          ? sidebarState.archived.where((e) => e.key != key).toList()
          : [...sidebarState.archived, entry],
    );
    return _syncSidebar(next, {'action': 'toggle', 'entry': entry.toJson()});
  }
  Future<void> archiveFleetSessionsBatch(List<Map<String, dynamic>> items) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final entries = <SidebarArchiveEntry>[];
    final seen = Set<String>.from(sidebarState.archivedKeys);
    for (final it in items) {
      final key = archiveKeyForFleetSession(it);
      if (key.isEmpty || !seen.add(key)) continue;
      final id = '${it['id'] ?? ''}'.trim();
      final rawTitle = '${it['title'] ?? ''}'.trim();
      final space = '${it['spaceName'] ?? ''}'.trim();
      entries.add(SidebarArchiveEntry(
        key: key,
        kind: 'item',
        id: id,
        label: rawTitle.isNotEmpty ? rawTitle : (space.isNotEmpty ? space : id),
        folder: '${it['cwd'] ?? ''}'.trim(),
        archivedAt: now,
      ));
    }
    if (entries.isEmpty) return Future<void>.value();
    final next = DesktopSidebarState(
      viewMode: sidebarState.viewMode,
      archived: [...sidebarState.archived, ...entries],
    );
    return _syncSidebar(next, {
      'action': 'archiveBatch',
      'entries': [for (final e in entries) e.toJson()],
    });
  }
  Future<void> unarchiveSidebarKeysBatch(List<String> keys) {
    final drop = keys.map((k) => k.trim()).where((k) => k.isNotEmpty).toSet();
    if (drop.isEmpty) return Future<void>.value();
    final next = DesktopSidebarState(
      viewMode: sidebarState.viewMode,
      archived: sidebarState.archived.where((e) => !drop.contains(e.key)).toList(),
    );
    return _syncSidebar(next, {'action': 'unarchiveBatch', 'keys': drop.toList()});
  }
  Future<void> unarchiveSidebarKey(String key) => _syncSidebar(DesktopSidebarState(viewMode: sidebarState.viewMode, archived: sidebarState.archived.where((e) => e.key != key).toList()), {'action': 'unarchive', 'key': key});
  Future<void> archiveCompletedSessions(List<TerminalSession> list) => _syncSidebar(applyLocalArchiveCompleted(sidebarState, list), {'action': 'archiveCompleted', 'entries': [for (final s in list.where((x) => x.status == 'idle' || x.status == 'done' || x.status == null)) {'key': archiveKeyForSession(s), 'kind': 'item', 'id': s.address, 'label': s.workspace.isNotEmpty ? s.workspace : s.effectiveName, 'folder': s.cwd, 'status': 'done'}]});
  Future<bool> submitArtifactReview({
    required String action,
    required String artifactName,
    required String artifactPath,
    String comment = '',
    List<ArtifactReviewComment>? comments,
    List<Map<String, dynamic>> decisions = const [],
    bool approveAll = false,
  }) async {
    final addr = activeAddress;
    if (addr == null || addr.startsWith('dori://')) return false;
    final startProfile = activeProfile;
    final startProfileKey = '${startProfile.cleanBaseUrl}|${startProfile.token}';
    String hostIdNow() => _liveTransport is HttpHerdrTransport ? (_liveTransport.currentHostId(activeProfile) ?? '') : '';
    final startHostId = hostIdNow();
    final startMachine = activeSession?.machine ?? '';
    final startDemo = demoMode;
    final startScopeKey = _reviewScopeKey(addr);
    final queued = comments ?? reviewCommentsFor(addr);
    final submittedIds = [for (final c in queued) c.id];
    final res = await dispatchArtifactReview(
      _transport,
      startProfile,
      address: addr,
      action: action,
      artifactName: artifactName,
      artifactPath: artifactPath,
      comment: comment,
      comments: [for (final c in queued) c.toJson()],
      decisions: decisions,
      approveAll: approveAll,
    );
    final ok = res['ok'] == true;
    if (ok && submittedIds.isNotEmpty) removeReviewCommentsByIds(submittedIds, scopeKey: startScopeKey);
    if (activeAddress == addr &&
        '${activeProfile.cleanBaseUrl}|${activeProfile.token}' == startProfileKey &&
        hostIdNow() == startHostId &&
        (activeSession?.machine ?? '') == startMachine &&
        demoMode == startDemo) {
      await refreshActiveChat(force: true);
    }
    return ok;
  }
  Future<bool> closeSession(String address, {String mode = 'tab'}) async {
    if (address.isEmpty || address.startsWith('dori://')) return false;
    final startGatewayKey = _activeGatewayKey;
    final res = demoMode ? {'ok': true, 'via': 'demo'} : await dispatchSessionClose(_transport, activeProfile, address: address, mode: mode).catchError((_) => {'ok': false});
    if (res['ok'] != true) return false;
    final scopeKey = _sessionScopeKey(address, gatewayKey: startGatewayKey);
    _chatTurnLimits.remove(scopeKey);
    _feedCache.remove(scopeKey);
    _pendingSent.remove(scopeKey);
    _sessionGenerationEpochs[scopeKey] = (_sessionGenerationEpochs[scopeKey] ?? 0) + 1;
    terminals = terminals.where((t) => t.address != address).map((t) => t.children.any((c) => c.address == address) ? TerminalSession(address: t.address, machine: t.machine, name: t.name, workspace: t.workspace, tabLabel: t.tabLabel, displayName: t.displayName, role: t.role, sessionTitle: t.sessionTitle, isCustomTitle: t.isCustomTitle, title: t.title, cwd: t.cwd, provider: t.provider, status: t.status, parent: t.parent, isAgent: t.isAgent, isSubAgent: t.isSubAgent, isDori: t.isDori, isDoriInternal: t.isDoriInternal, isPinned: t.isPinned, children: t.children.where((c) => c.address != address).toList()) : t).toList();
    final closedActive = activeAddress == address;
    if (closedActive) {
      final next = navigableRootAgents.firstOrNull;
      activeAddress = next?.address;
      _resetSessionFeed(activeAddress, preserveCache: false);
    } else if (turnsAddress == address) {
      turnsAddress = null;
      turns = const [];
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

  Map<String, dynamic> _normalizeFleetHistoryItem(
    Map<String, dynamic> raw, {
    String? fallbackMachine,
    String? fallbackMachineName,
    bool? fallbackIsLocal,
  }) {
    final m = Map<String, dynamic>.from(raw);
    final rawMach = m['machine'] ?? fallbackMachine;
    final machStr = rawMach == null ? '' : '$rawMach'.trim();
    final normMachine = (machStr.isEmpty || machStr == '__local__') ? null : machStr;
    final isLocal = m['isLocal'] is bool ? m['isLocal'] as bool : (fallbackIsLocal ?? normMachine == null);
    final localLabel = machines.where((x) => x.name == null).firstOrNull?.label ?? 'local';
    final machName = '${m['machineName'] ?? ''}'.trim().isNotEmpty
        ? '${m['machineName']}'.trim()
        : (fallbackMachineName?.trim().isNotEmpty == true
            ? fallbackMachineName!.trim()
            : (normMachine ?? localLabel));
    final prov = '${m['provider'] ?? 'agy'}'.trim().toLowerCase();
    final cwd = '${m['cwd'] ?? ''}'.trim();
    final normCwd = cwd.replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '');
    final segs = normCwd.split('/').where((s) => s.isNotEmpty).toList();
    var liveAddr = '${m['liveAddress'] ?? ''}'.trim();
    var liveStatus = '${m['liveStatus'] ?? ''}'.trim();
    TerminalSession? liveMatch;
    if (liveAddr.isNotEmpty) {
      liveMatch = locateSessionByAddress(liveAddr, doriInfo, terminals);
      if (liveMatch != null && liveStatus.isEmpty) liveStatus = liveMatch.status ?? '';
    } else if (normCwd.isNotEmpty) {
      final lowCwd = normCwd.toLowerCase();
      for (final t in terminals) {
        if (t.isDori || t.isDoriInternal || t.isSubAgent) continue;
        if ((t.machine ?? '') != (normMachine ?? '')) continue;
        final tCwd = t.cwd.trim().replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '').toLowerCase();
        if (tCwd.isNotEmpty && tCwd == lowCwd && t.provider.toLowerCase() == prov) {
          liveMatch = t;
          liveAddr = t.address;
          liveStatus = t.status ?? '';
          break;
        }
      }
    }
    final spaceName = '${m['spaceName'] ?? ''}'.trim().isNotEmpty
        ? '${m['spaceName']}'.trim()
        : (liveMatch?.workspace.trim().isNotEmpty == true
            ? liveMatch!.workspace.trim()
            : (segs.isNotEmpty ? segs.last : ''));
    m['machine'] = normMachine;
    m['machineName'] = machName;
    m['isLocal'] = isLocal;
    m['provider'] = prov;
    m['spaceName'] = spaceName;
    m['liveAddress'] = liveAddr;
    m['liveStatus'] = liveStatus;
    return m;
  }

  Future<void> loadAllMachineSessionHistory({String provider = 'all', bool force = false}) async {
    if (_disposed) return;
    final prov = provider.trim().isEmpty ? 'all' : provider.trim().toLowerCase();
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (!force &&
        !fleetSessionHistoryLoading &&
        _fleetHistoryProvider == prov &&
        fleetSessionHistory.isNotEmpty &&
        nowMs - _fleetHistoryFetchedAtMs < 25000) {
      return;
    }
    final reqSeq = ++_fleetHistoryReqSeq;
    _fleetHistoryProvider = prov;
    fleetSessionHistoryLoading = true;
    fleetSessionHistoryError = '';
    channels.bump(channels.chrome);
    _emit();
    try {
      final snap = await fetchAllMachineSessionHistoryRpc(_transport, activeProfile, provider: prov);
      if (_disposed || reqSeq != _fleetHistoryReqSeq) return;
      List<Map<String, dynamic>> rawItems = snap.items;
      List<Map<String, dynamic>> rawMachines = snap.machines;
      if (!snap.supportedAll && machines.isNotEmpty) {
        final targets = machines.where((m) => m.status != 'offline').toList();
        final effectiveTargets = targets.isNotEmpty ? targets : machines;
        final perMachine = await Future.wait(effectiveTargets.map((m) async {
          try {
            final list = await fetchSessionHistoryRpc(_transport, activeProfile, machine: m.name, provider: prov);
            return [
              for (final it in list)
                _normalizeFleetHistoryItem(
                  it,
                  fallbackMachine: m.name,
                  fallbackMachineName: m.name ?? m.hostName ?? m.label,
                  fallbackIsLocal: m.name == null,
                ),
            ];
          } catch (_) {
            return <Map<String, dynamic>>[];
          }
        }));
        if (_disposed || reqSeq != _fleetHistoryReqSeq) return;
        rawItems = [for (final batch in perMachine) ...batch];
        rawMachines = [
          for (final m in effectiveTargets)
            {'name': m.name ?? m.hostName ?? m.label, 'key': m.name, 'isLocal': m.name == null},
        ];
      } else {
        rawItems = [for (final it in rawItems) _normalizeFleetHistoryItem(it)];
      }
      rawItems.sort((a, b) => asIntVal(b['time']).compareTo(asIntVal(a['time'])));
      fleetSessionHistory = rawItems;
      fleetSessionMachines = rawMachines;
      _fleetHistoryFetchedAtMs = DateTime.now().millisecondsSinceEpoch;
      fleetSessionHistoryError = '';
    } catch (err) {
      if (!_disposed && reqSeq == _fleetHistoryReqSeq) {
        fleetSessionHistoryError = '$err';
      }
    } finally {
      if (!_disposed && reqSeq == _fleetHistoryReqSeq) {
        fleetSessionHistoryLoading = false;
        channels.bump(channels.chrome);
        channels.onState();
        _emit();
      }
    }
  }

  Future<bool> attachOrResumeFleetSession(Map<String, dynamic> item) async {
    final liveAddr = '${item['liveAddress'] ?? ''}'.trim();
    if (liveAddr.isNotEmpty && locateSessionByAddress(liveAddr, doriInfo, terminals) != null) {
      await selectSession(liveAddr);
      return true;
    }
    final prov = '${item['provider'] ?? 'agy'}'.trim().toLowerCase();
    final id = '${item['id'] ?? ''}'.trim();
    if (id.isEmpty) return false;
    final rawMach = item['machine'];
    final machStr = rawMach == null ? '' : '$rawMach'.trim();
    final machine = (machStr.isEmpty || machStr == '__local__') ? null : machStr;
    final cwd = '${item['cwd'] ?? ''}'.trim();
    final sessionFile = '${item['sessionFile'] ?? ''}'.trim();
    final res = await resumeSession(provider: prov, id: id, machine: machine, cwd: cwd, sessionFile: sessionFile);
    if (res['ok'] == true) {
      _fleetHistoryFetchedAtMs = 0;
      return true;
    }
    return false;
  }

  Future<Map<String, dynamic>> resumeSession({required String provider, required String id, String? machine, String cwd = '', String sessionFile = ''}) async {
    final res = await dispatchResumeSession(_transport, activeProfile, provider: provider, id: id, machine: machine, cwd: cwd, sessionFile: sessionFile);
    final addr = '${res['address'] ?? ''}'.trim();
    if (res['ok'] == true) {
      await refreshAll();
      if (addr.isNotEmpty) await selectSession(addr);
    }
    return res;
  }
  void setAppLocale(String code) {
    final next = normalizeAppLocale(code);
    if (appLocale == next) return;
    appLocale = next;
    _save(saveTokens: false);
    channels.onTheme();
    _emit();
  }

  String tr(String key, {Map<String, Object?>? vars}) =>
      GildI18n.t(key, localePref: appLocale, vars: vars);

  void setThemeMode(ThemeMode mode) {
    _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch;
    themeMode = mode;
    if (mode == ThemeMode.system) {
      themePreset = kDefaultThemePreset;
    } else {
      final cur = findThemePreset(themePreset);
      if (cur != null && ((mode == ThemeMode.dark && cur.brightness != Brightness.dark) || (mode == ThemeMode.light && cur.brightness != Brightness.light))) {
        themePreset = kDefaultThemePreset;
      }
    }
    _save(saveTokens: false);
    channels.onTheme();
    _emit();
  }

  void setThemePreset(String presetId) {
    _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch;
    final norm = normalizeThemePresetId(presetId);
    themePreset = norm;
    final found = findThemePreset(norm);
    if (found != null) {
      themeMode = found.brightness == Brightness.dark ? ThemeMode.dark : ThemeMode.light;
    }
    _save(saveTokens: false);
    channels.onTheme();
    _emit();
  }

  /// Toggles opt-in desktop host theme synchronization (default OFF).
  ///
  /// When turned ON, immediately applies the latest cached `theme.changed` tokens
  /// if available; when OFF, reverts to the device's own `themeMode` + `themePreset`.
  void setSyncHostTheme(bool enabled) {
    if (syncHostTheme == enabled) return;
    _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch;
    syncHostTheme = enabled;
    _save(saveTokens: false);
    channels.onTheme();
    _emit();
  }

  /// Handles an incoming `theme.changed` SSE payload conforming to `theme-tokens-v1.schema.json`.
  ///
  /// Always stores the latest valid tokens in memory so toggling [syncHostTheme] ON applies
  /// immediately, while NEVER overriding the active UI theme while [syncHostTheme] is OFF.
  bool handleIncomingThemeChanged(Map<String, dynamic> event) {
    final parsed = HostThemeTokens.tryParse(event);
    if (parsed == null) return false;
    final prev = latestHostThemeTokens;
    if (prev != null &&
        prev.hostCoreId.isNotEmpty &&
        prev.hostCoreId == parsed.hostCoreId &&
        parsed.generation < prev.generation) {
      return false;
    }
    latestHostThemeTokens = parsed.normalizedForWcagAa();
    if (!syncHostTheme) {
      return false;
    }
    channels.onTheme();
    _emit();
    return true;
  }
  void toggleVerbose() { _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch; verbose = !verbose; _save(saveTokens: false); _transport.postJson(activeProfile, '/api/prefs', {'verbose': verbose}).ignore(); channels.onViewMode(); }
  void dismissAlert() { if (latestAlert != null) { latestAlert = null; channels.bump(channels.chrome); } }
  Future<void> toggleAlerts() async { alertsEnabled = !alertsEnabled; _save(saveTokens: false); if (alertsEnabled) await _alertChannel.requestPermission(); channels.bump(channels.chrome); _emit(); }
  Future<AppIconSyncResult> setMainAgentIcon(String presetId) async {
    _localPrefTouchAt = DateTime.now().millisecondsSinceEpoch; final seq = ++_iconSyncSeq, target = normalizeMainAgentIconId(presetId);
    _hasSavedMainAgentIcon = true;
    final hadCustomAvatar = customDoriAvatarVersion > 0 || localDemoCustomAvatarBytes != null;
    if (hadCustomAvatar) {
      localDemoCustomAvatarBytes = null;
      customDoriAvatarVersion = 0;
      customAvatarMessage = null;
      if (!demoMode) {
        _transport.postJson(activeProfile, '/api/dori-avatar', {'action': 'reset'}).ignore();
      }
    }
    mainAgentIcon = target; channels.onMainAgentIcon(); _emit(); await _save(saveTokens: false); _transport.postJson(activeProfile, '/api/prefs', {'mainAgentIcon': target}).ignore();
    final res = await _appIconChannel.applyPreset(target);
    if (!_disposed && seq == _iconSyncSeq) { lastAppIconSync = res; channels.onMainAgentIcon(); _emit(); }
    return res;
  }

  DoriSlackThread? get activeDoriReplyThread {
    final key = doriThreadKey ?? doriInlineReplyKey;
    if (key == null || key.isEmpty) return null;
    final found = doriThreads.where((t) => t.key == key).firstOrNull;
    if (found != null) return found;
    final parts = key.split('|');
    if (parts.length < 2) return null;
    return DoriSlackThread(
      key: key,
      source: parts[0],
      channel: parts[1],
      channelName: parts[1],
      thread: parts.length >= 3 && parts[2] != 'root' ? parts[2] : '',
      topic: parts[1],
    );
  }

  void setDoriInlineReply(String? threadKey, {String? replyMode}) {
    doriInlineReplyKey = threadKey;
    if (replyMode == 'discuss' || replyMode == 'external' || replyMode == 'fork') {
      final effective = (replyMode == 'external' && doriReplyPolicy == DoriReplyPolicy.readOnly) ? 'discuss' : replyMode!;
      doriReplyMode = effective;
      doriReplyExternal = effective == 'external';
    }
    channels.onDoriThread();
    channels.bump(channels.composer);
  }

  void setDoriThreadIsolation(String? threadKey, {bool? replyExternal, String? replyMode}) {
    doriThreadKey = threadKey;
    doriInlineReplyKey = null;
    doriSourceFilter = threadKey == null ? 'direct' : 'thread';
    if (replyMode == 'discuss' || replyMode == 'external' || replyMode == 'fork') {
      final effective = (replyMode == 'external' && doriReplyPolicy == DoriReplyPolicy.readOnly) ? 'discuss' : replyMode!;
      doriReplyMode = effective;
      doriReplyExternal = effective == 'external';
    } else if (replyExternal != null) {
      final allowExt = replyExternal && doriReplyPolicy != DoriReplyPolicy.readOnly;
      doriReplyExternal = allowExt;
      doriReplyMode = allowExt ? 'external' : 'discuss';
    }
    channels.onDoriThread();
    channels.bump(channels.composer);
  }

  Future<void> _persistDoriInboxPolicy() async {
    try {
      final sp = await SharedPreferences.getInstance();
      await sp.setString(kDoriInboxPolicyPrefsKey, DoriInboxState.encodePrefs(doriReplyPolicy, doriInboxState));
    } catch (_) {}
  }

  Future<void> setDoriReplyPolicy(DoriReplyPolicy next) async {
    if (doriReplyPolicy == next) return;
    doriReplyPolicy = next;
    if (next == DoriReplyPolicy.readOnly && (doriReplyExternal || doriReplyMode == 'external')) {
      doriReplyExternal = false;
      doriReplyMode = 'discuss';
    }
    channels.onDoriThread();
    channels.bump(channels.composer);
    channels.bump(channels.chrome);
    _emit();
    await _persistDoriInboxPolicy();
  }

  Future<void> markDoriThreadDone(DoriSlackThread th) async {
    doriInboxState = doriInboxState.markDone(th);
    channels.onDoriThread();
    _emit();
    await _persistDoriInboxPolicy();
  }

  Future<void> reopenDoriThread(String key) async {
    doriInboxState = doriInboxState.reopen(key);
    channels.onDoriThread();
    _emit();
    await _persistDoriInboxPolicy();
  }

  Future<void> clearDoneDoriThreads(Iterable<DoriSlackThread> doneList) async {
    doriInboxState = doriInboxState.clearDone(doneList);
    channels.onDoriThread();
    _emit();
    await _persistDoriInboxPolicy();
  }

  Future<bool> sendOneClickDoriDraft(DoriSlackThread th, String draft) async {
    if (doriReplyPolicy == DoriReplyPolicy.readOnly) return false;
    final clean = draft.trim();
    if (clean.isEmpty) return false;
    final doriAddr = (doriInfo?.address.trim().isNotEmpty == true) ? doriInfo!.address.trim() : 'dori://local';
    try {
      await dispatchChatMessage(
        _transport,
        activeProfile,
        address: doriAddr,
        text: clean,
        threadTarget: th,
        replyExternal: true,
        replyMode: 'external',
      );
      await markDoriThreadDone(th);
      if (activeAddress == doriAddr) {
        unawaited(refreshActiveChat(force: true));
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  void editDoriDraftInComposer(DoriSlackThread th, String draft) {
    if (doriReplyPolicy == DoriReplyPolicy.readOnly) return;
    final doriAddr = (doriInfo?.address.trim().isNotEmpty == true) ? doriInfo!.address.trim() : 'dori://local';
    if (activeAddress != doriAddr) {
      unawaited(selectSession(doriAddr));
    }
    setDoriThreadIsolation(th.key, replyMode: 'external');
    updateDraft(draft);
    requestComposerFocus();
  }

  @override
  void dispose() {
    _disposed = true;
    _pollTimer?.cancel();
    _draftSaveTimer?.cancel();
    _missingRecheckTimer?.cancel();
    _presenceTimer?.cancel();
    _presenceHeartbeat?.cancel();
    _postSendTimer?.cancel();
    _sseStateDebounceTimer?.cancel();
    _sseClient.dispose();
    if (_ownsMediaCache) mediaCache.zeroizeAndClear();
    _liveTransport.close();
    browserSession.dispose();
    geminiUsage.dispose();
    channels.dispose();
    super.dispose();
  }
}
