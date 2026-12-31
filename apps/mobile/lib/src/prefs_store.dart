import 'dart:convert';
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'i18n.dart';
import 'input_keys.dart';
import 'main_agent_icon.dart';
import 'models.dart';
import 'secure_store.dart';
import 'theme_presets.dart';

const _kSecureTokensKey = 'herdr.profile_tokens.v1';
const kSecureGeminiApiKey = 'gild.gemini.api_key';

Future<String> loadSecureGeminiApiKey({
  SecureStoreChannel store = const SecureStoreChannel(),
}) async {
  final raw = await store.read(kSecureGeminiApiKey);
  return (raw ?? '').trim();
}

Future<bool> saveSecureGeminiApiKey(
  String apiKey, {
  SecureStoreChannel store = const SecureStoreChannel(),
}) async {
  final clean = apiKey.trim();
  if (clean.isEmpty) return deleteSecureGeminiApiKey(store: store);
  return store.write(kSecureGeminiApiKey, clean);
}

Future<bool> deleteSecureGeminiApiKey({
  SecureStoreChannel store = const SecureStoreChannel(),
}) async {
  return store.delete(kSecureGeminiApiKey);
}

class SavedLocalState {
  const SavedLocalState({
    required this.profiles,
    required this.activeProfile,
    required this.demoMode,
    required this.themeMode,
    this.themePreset = kDefaultThemePreset,
    required this.verbose,
    required this.mainAgentIcon,
    required this.hasSavedMainAgentIcon,
    required this.drafts,
    this.mobileDeviceId = '',
    this.terminalFontSize = 12.0,
    this.chatTextScale = 1.0,
    this.terminalFitWidth = false,
    this.terminalFitZoom = 1.0,
    this.viewMode = 'chat',
    this.alertsEnabled = true,
    this.localPrefTouchAt = 0,
    this.enterToSend = false,
    this.showComposerAuxBar = false,
    this.showVoiceCallOverlay = true,
    this.biometricLockEnabled = false,
    this.terminalAuxKeyIds = kDefaultAuxKeyIds,
    this.syncHostTheme = false,
    this.onboardingDone = false,
    this.explicitDemo = false,
    this.appLocale = 'auto',
  });

  final List<GatewayProfile> profiles;
  final GatewayProfile activeProfile;
  final bool demoMode;
  final ThemeMode themeMode;
  final String themePreset;
  final bool verbose;
  final String mainAgentIcon;
  final bool hasSavedMainAgentIcon;
  final Map<String, String> drafts;
  final String mobileDeviceId;
  final double terminalFontSize;
  final double chatTextScale;
  final bool terminalFitWidth;
  final double terminalFitZoom;
  final String viewMode;
  final bool alertsEnabled;
  final int localPrefTouchAt;
  final bool enterToSend;
  final bool showComposerAuxBar;
  final bool showVoiceCallOverlay;
  final bool biometricLockEnabled;
  final List<String> terminalAuxKeyIds;
  final bool syncHostTheme;
  final bool onboardingDone;
  final bool explicitDemo;
  final String appLocale;
}

String _generateDeviceId() {
  final r = Random.secure();
  final hex = List.generate(12, (_) => r.nextInt(16).toRadixString(16)).join();
  return 'mob_$hex';
}

Future<Map<String, String>> _readSecureTokens(SecureStoreChannel store) async {
  final raw = await store.read(_kSecureTokensKey);
  if (raw == null || raw.isEmpty) return const {};
  try {
    final decoded = jsonDecode(raw);
    if (decoded is Map) return decoded.map((k, v) => MapEntry('$k', '$v'));
  } catch (_) {}
  return const {};
}

Future<SavedLocalState?> loadSavedLocalState(
  bool defaultDemoMode, {
  SecureStoreChannel store = const SecureStoreChannel(),
  String defaultRelayUrl = 'http://127.0.0.1:4178',
  String defaultRelayName = 'Local / Tailscale Gateway',
}) async {
  try {
    final sp = await SharedPreferences.getInstance();
    var deviceId = sp.getString('herdr.mobileDeviceId') ?? '';
    if (deviceId.isEmpty) {
      deviceId = _generateDeviceId();
      await sp.setString('herdr.mobileDeviceId', deviceId);
    }
    var secureTokens = await _readSecureTokens(store);
    final cleanDefaultUrl = defaultRelayUrl.trim().replaceAll(RegExp(r'/+$'), '');
    var profiles = [GatewayProfile(name: defaultRelayName, baseUrl: cleanDefaultUrl.isNotEmpty ? cleanDefaultUrl : 'http://127.0.0.1:4178')];
    var migratedPlaintext = false;
    final rawProfiles = sp.getString('herdr.profiles');
    if (rawProfiles != null && rawProfiles.isNotEmpty) {
      try {
        final rawList = (jsonDecode(rawProfiles) as List).map((e) => GatewayProfile.fromJson(Map<String, dynamic>.from(e as Map))).toList();
        if (secureTokens.isEmpty && rawList.any((p) => p.token.isEmpty && !p.cleanBaseUrl.contains('127.0.0.1'))) {
          for (final delayMs in const [120, 250]) {
            await Future<void>.delayed(Duration(milliseconds: delayMs));
            secureTokens = await _readSecureTokens(store);
            if (secureTokens.isNotEmpty) break;
          }
        }
        final parsed = rawList.map((base) {
          final secTok = secureTokens[base.cleanBaseUrl] ?? '';
          if (base.token.isNotEmpty && secTok.isEmpty) migratedPlaintext = true;
          final effTok = secTok.isNotEmpty ? secTok : base.token;
          return GatewayProfile(name: base.name, baseUrl: base.baseUrl, token: effTok);
        }).toList();
        if (parsed.isNotEmpty) profiles = parsed;
      } catch (_) {}
    }
    // Always merge any tokens persisted in SecureStore even if herdr.profiles was stale or partial.
    if (secureTokens.isNotEmpty) {
      final merged = List<GatewayProfile>.from(profiles);
      for (final entry in secureTokens.entries) {
        final url = entry.key.trim().replaceAll(RegExp(r'/+$'), '');
        final tok = entry.value.trim();
        if (url.isEmpty || tok.isEmpty) continue;
        final existingIdx = merged.indexWhere((p) => p.cleanBaseUrl == url);
        if (existingIdx >= 0) {
          if (merged[existingIdx].token.isEmpty) {
            merged[existingIdx] = GatewayProfile(name: merged[existingIdx].name, baseUrl: merged[existingIdx].baseUrl, token: tok);
          }
        } else {
          merged.insert(0, GatewayProfile(name: defaultRelayName, baseUrl: url, token: tok));
        }
      }
      profiles = merged;
    }
    if (migratedPlaintext) {
      final map = <String, String>{for (final p in profiles) if (p.token.trim().isNotEmpty) p.cleanBaseUrl: p.token.trim()};
      final stored = await store.write(_kSecureTokensKey, jsonEncode(map));
      final verified = stored && (await _readSecureTokens(store)).isNotEmpty;
      if (verified) {
        await sp.setString('herdr.profiles', jsonEncode(profiles.map((p) => {'name': p.name, 'baseUrl': p.baseUrl, 'token': ''}).toList()));
      }
    }
    final savedActiveUrl = (sp.getString('herdr.activeBaseUrl') ?? '').trim().replaceAll(RegExp(r'/+$'), '');
    final urlMatchIdx = savedActiveUrl.isEmpty ? -1 : profiles.indexWhere((p) => p.cleanBaseUrl == savedActiveUrl);
    final idx = urlMatchIdx >= 0 ? urlMatchIdx : (sp.getInt('herdr.activeProfileIdx') ?? 0);
    var active = (idx >= 0 && idx < profiles.length) ? profiles[idx] : profiles.first;
    if (active.token.isEmpty && secureTokens.containsKey(active.cleanBaseUrl)) {
      active = GatewayProfile(name: active.name, baseUrl: active.baseUrl, token: secureTokens[active.cleanBaseUrl]!);
    }
    // Recover authenticated profile if active lost its token while another saved profile still holds one.
    if (active.token.isEmpty) {
      final preferredAuthed = profiles.where((p) => p.token.isNotEmpty && p.cleanBaseUrl == cleanDefaultUrl).firstOrNull ??
          profiles.where((p) => p.token.isNotEmpty && p.cleanBaseUrl.startsWith('https://')).firstOrNull ??
          profiles.where((p) => p.token.isNotEmpty).firstOrNull;
      if (preferredAuthed != null) {
        active = preferredAuthed;
      } else if (cleanDefaultUrl.startsWith('https://') &&
          (!active.cleanBaseUrl.startsWith('https://') ||
              active.name == defaultRelayName ||
              active.name == 'HTTPS Relay Hub')) {
        active = GatewayProfile(name: defaultRelayName, baseUrl: cleanDefaultUrl);
        profiles = [
          active,
          for (final p in profiles)
            if (p.cleanBaseUrl != active.cleanBaseUrl && p.name != 'HTTPS Relay Hub') p,
        ];
      }
    }
    final explicitDemo = sp.getBool('herdr.explicitDemo') ?? false;
    final demo = active.token.isNotEmpty
        ? explicitDemo
        : (sp.containsKey('herdr.demoMode') ? (sp.getBool('herdr.demoMode') ?? defaultDemoMode) : defaultDemoMode);
    final tm = sp.getString('herdr.theme') ?? 'system';
    final theme = tm == 'dark' ? ThemeMode.dark : (tm == 'light' ? ThemeMode.light : ThemeMode.system);
    final themePreset = normalizeThemePresetId(sp.getString('herdr.themePreset'));
    final verbose = sp.getBool('herdr.verbose') ?? true;
    final hasSavedMainAgentIcon = sp.containsKey('herdr.mainAgentIcon');
    final mainAgentIcon = normalizeMainAgentIconId(sp.getString('herdr.mainAgentIcon'));
    final drafts = <String, String>{};
    final rawDrafts = sp.getString('herdr.drafts');
    if (rawDrafts != null && rawDrafts.isNotEmpty) {
      try {
        final map = Map<String, dynamic>.from(jsonDecode(rawDrafts) as Map);
        drafts.addAll(map.map((k, v) => MapEntry(k, '$v')));
      } catch (_) {}
    }
    final terminalFontSize = (sp.getDouble('herdr.terminalFontSize') ?? 12.0).clamp(8.0, 26.0);
    final chatTextScale = (sp.getDouble('herdr.chatTextScale') ?? 1.0).clamp(0.8, 1.8);
    final terminalFitWidth = sp.getBool('herdr.terminalFitWidth') ?? false;
    final terminalFitZoom = (sp.getDouble('herdr.terminalFitZoom') ?? 1.0).clamp(1.0, 3.5);
    final rawViewMode = sp.getString('herdr.viewMode') ?? 'chat';
    final viewMode = rawViewMode == 'terminal' ? 'terminal' : 'chat';
    final alertsEnabled = sp.getBool('herdr.alertsEnabled') ?? true;
    final localPrefTouchAt = sp.getInt('herdr.localPrefTouchAt') ?? 0;
    final enterToSend = sp.getBool('herdr.enterToSend') ?? false;
    final showComposerAuxBar = sp.getBool('herdr.showComposerAuxBar') ?? false;
    final showVoiceCallOverlay = sp.getBool('herdr.showVoiceCallOverlay') ?? true;
    final biometricLockEnabled = sp.getBool('herdr.biometricLockEnabled') ?? false;
    final rawAux = sp.getStringList('herdr.terminalAuxKeyIds');
    final terminalAuxKeyIds = normalizeAuxKeyIds(rawAux);
    final syncHostTheme = sp.getBool('herdr.syncHostTheme') ?? false;
    final onboardingDone = sp.getBool('herdr.onboardingDone') ?? false;
    final appLocale = normalizeAppLocale(sp.getString('herdr.appLocale'));
    return SavedLocalState(profiles: profiles, activeProfile: active, demoMode: demo, themeMode: theme, themePreset: themePreset, verbose: verbose, mainAgentIcon: mainAgentIcon, hasSavedMainAgentIcon: hasSavedMainAgentIcon, drafts: drafts, mobileDeviceId: deviceId, terminalFontSize: terminalFontSize, chatTextScale: chatTextScale, terminalFitWidth: terminalFitWidth, terminalFitZoom: terminalFitZoom, viewMode: viewMode, alertsEnabled: alertsEnabled, localPrefTouchAt: localPrefTouchAt, enterToSend: enterToSend, showComposerAuxBar: showComposerAuxBar, showVoiceCallOverlay: showVoiceCallOverlay, biometricLockEnabled: biometricLockEnabled, terminalAuxKeyIds: terminalAuxKeyIds, syncHostTheme: syncHostTheme, onboardingDone: onboardingDone, explicitDemo: explicitDemo, appLocale: appLocale);
  } catch (_) {
    return null;
  }
}

Future<void> persistLocalState({
  required List<GatewayProfile> profiles,
  required GatewayProfile activeProfile,
  required bool demoMode,
  required ThemeMode themeMode,
  String themePreset = kDefaultThemePreset,
  required bool verbose,
  required String mainAgentIcon,
  required Map<String, String> drafts,
  String mobileDeviceId = '',
  double terminalFontSize = 12.0,
  double chatTextScale = 1.0,
  bool terminalFitWidth = false,
  double terminalFitZoom = 1.0,
  String viewMode = 'chat',
  bool alertsEnabled = true,
  int localPrefTouchAt = 0,
  bool enterToSend = false,
  bool showComposerAuxBar = false,
  bool showVoiceCallOverlay = true,
  bool biometricLockEnabled = false,
  List<String> terminalAuxKeyIds = kDefaultAuxKeyIds,
  bool syncHostTheme = false,
  bool? onboardingDone,
  bool saveTokens = true,
  bool? explicitDemo,
  String appLocale = 'auto',
  SecureStoreChannel store = const SecureStoreChannel(),
}) async {
  try {
    final sp = await SharedPreferences.getInstance();
    if (mobileDeviceId.isNotEmpty) await sp.setString('herdr.mobileDeviceId', mobileDeviceId);
    await sp.setString('herdr.theme', themeMode == ThemeMode.dark ? 'dark' : (themeMode == ThemeMode.light ? 'light' : 'system'));
    await sp.setString('herdr.themePreset', normalizeThemePresetId(themePreset));
    await sp.setBool('herdr.verbose', verbose);
    await sp.setString('herdr.mainAgentIcon', normalizeMainAgentIconId(mainAgentIcon));
    await sp.setString('herdr.drafts', jsonEncode(drafts));
    await sp.setDouble('herdr.terminalFontSize', terminalFontSize.clamp(8.0, 26.0));
    await sp.setDouble('herdr.chatTextScale', chatTextScale.clamp(0.8, 1.8));
    await sp.setBool('herdr.terminalFitWidth', terminalFitWidth);
    await sp.setDouble('herdr.terminalFitZoom', terminalFitZoom.clamp(1.0, 3.5));
    await sp.setString('herdr.viewMode', viewMode == 'terminal' ? 'terminal' : 'chat');
    await sp.setBool('herdr.alertsEnabled', alertsEnabled);
    await sp.setBool('herdr.enterToSend', enterToSend);
    await sp.setBool('herdr.showComposerAuxBar', showComposerAuxBar);
    await sp.setBool('herdr.showVoiceCallOverlay', showVoiceCallOverlay);
    await sp.setBool('herdr.biometricLockEnabled', biometricLockEnabled);
    await sp.setStringList('herdr.terminalAuxKeyIds', normalizeAuxKeyIds(terminalAuxKeyIds));
    await sp.setBool('herdr.syncHostTheme', syncHostTheme);
    await sp.setString('herdr.appLocale', normalizeAppLocale(appLocale));
    if (onboardingDone != null) await sp.setBool('herdr.onboardingDone', onboardingDone);
    if (localPrefTouchAt > 0) await sp.setInt('herdr.localPrefTouchAt', localPrefTouchAt);
    if (saveTokens) {
      final idx = profiles.indexWhere((p) => p.cleanBaseUrl == activeProfile.cleanBaseUrl && p.name == activeProfile.name);
      await sp.setInt('herdr.activeProfileIdx', idx >= 0 ? idx : 0);
      await sp.setString('herdr.activeBaseUrl', activeProfile.cleanBaseUrl);
      await sp.setBool('herdr.demoMode', demoMode);
      if (explicitDemo != null) await sp.setBool('herdr.explicitDemo', explicitDemo);
      try {
        final tokMap = <String, String>{for (final p in profiles) if (p.token.trim().isNotEmpty) p.cleanBaseUrl: p.token.trim()};
        final hasExistingProfiles = (sp.getString('herdr.profiles') ?? '').isNotEmpty;
        if (tokMap.isNotEmpty || !hasExistingProfiles) {
          final existingSecure = tokMap.isNotEmpty ? await _readSecureTokens(store) : const <String, String>{};
          final mergedSecure = <String, String>{...existingSecure, ...tokMap};
          var secured = mergedSecure.isEmpty;
          if (mergedSecure.isNotEmpty) {
            final wrote = await store.write(_kSecureTokensKey, jsonEncode(mergedSecure));
            final readBack = wrote ? await _readSecureTokens(store) : const <String, String>{};
            secured = wrote && tokMap.entries.every((e) => readBack[e.key] == e.value);
          }
          final serializedProfiles = profiles
              .map((p) => secured ? {'name': p.name, 'baseUrl': p.baseUrl, 'token': ''} : p.toJson())
              .toList();
          await sp.setString('herdr.profiles', jsonEncode(serializedProfiles));
        }
      } catch (_) {}
    }
  } catch (_) {}
}
