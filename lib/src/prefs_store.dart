import 'dart:convert';
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'input_keys.dart';
import 'main_agent_icon.dart';
import 'models.dart';
import 'secure_store.dart';
import 'theme_presets.dart';

const _kSecureTokensKey = 'herdr.profile_tokens.v1';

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
    this.terminalAuxKeyIds = kDefaultAuxKeyIds,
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
  final List<String> terminalAuxKeyIds;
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

Future<SavedLocalState?> loadSavedLocalState(bool defaultDemoMode, {SecureStoreChannel store = const SecureStoreChannel()}) async {
  try {
    final sp = await SharedPreferences.getInstance();
    var deviceId = sp.getString('herdr.mobileDeviceId') ?? '';
    if (deviceId.isEmpty) {
      deviceId = _generateDeviceId();
      await sp.setString('herdr.mobileDeviceId', deviceId);
    }
    var secureTokens = await _readSecureTokens(store);
    var profiles = const [GatewayProfile(name: 'Local / Tailscale Gateway', baseUrl: 'http://127.0.0.1:4178')];
    var migratedPlaintext = false;
    final rawProfiles = sp.getString('herdr.profiles');
    if (rawProfiles != null && rawProfiles.isNotEmpty) {
      final rawList = (jsonDecode(rawProfiles) as List).map((e) => GatewayProfile.fromJson(Map<String, dynamic>.from(e as Map))).toList();
      if (secureTokens.isEmpty && rawList.any((p) => p.token.isEmpty && !p.cleanBaseUrl.contains('127.0.0.1'))) {
        await Future<void>.delayed(const Duration(milliseconds: 150));
        secureTokens = await _readSecureTokens(store);
      }
      final parsed = rawList.map((base) {
        final secTok = secureTokens[base.cleanBaseUrl] ?? '';
        if (base.token.isNotEmpty && secTok.isEmpty) migratedPlaintext = true;
        final effTok = secTok.isNotEmpty ? secTok : base.token;
        return GatewayProfile(name: base.name, baseUrl: base.baseUrl, token: effTok);
      }).toList();
      if (parsed.isNotEmpty) profiles = parsed;
    } else if (secureTokens.isNotEmpty) {
      profiles = [
        for (final entry in secureTokens.entries)
          GatewayProfile(name: 'HTTPS Relay Hub', baseUrl: entry.key, token: entry.value),
      ];
    }
    if (migratedPlaintext) {
      final map = <String, String>{for (final p in profiles) if (p.token.trim().isNotEmpty) p.cleanBaseUrl: p.token.trim()};
      final stored = await store.write(_kSecureTokensKey, jsonEncode(map));
      if (stored) {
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
    final demo = sp.containsKey('herdr.demoMode') ? (sp.getBool('herdr.demoMode') ?? defaultDemoMode) : (active.token.isNotEmpty ? false : defaultDemoMode);
    final tm = sp.getString('herdr.theme') ?? 'system';
    final theme = tm == 'dark' ? ThemeMode.dark : (tm == 'light' ? ThemeMode.light : ThemeMode.system);
    final themePreset = normalizeThemePresetId(sp.getString('herdr.themePreset'));
    final verbose = sp.getBool('herdr.verbose') ?? true;
    final hasSavedMainAgentIcon = sp.containsKey('herdr.mainAgentIcon');
    final mainAgentIcon = normalizeMainAgentIconId(sp.getString('herdr.mainAgentIcon'));
    final drafts = <String, String>{};
    final rawDrafts = sp.getString('herdr.drafts');
    if (rawDrafts != null) {
      final map = Map<String, dynamic>.from(jsonDecode(rawDrafts) as Map);
      drafts.addAll(map.map((k, v) => MapEntry(k, '$v')));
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
    final rawAux = sp.getStringList('herdr.terminalAuxKeyIds');
    final terminalAuxKeyIds = normalizeAuxKeyIds(rawAux);
    return SavedLocalState(profiles: profiles, activeProfile: active, demoMode: demo, themeMode: theme, themePreset: themePreset, verbose: verbose, mainAgentIcon: mainAgentIcon, hasSavedMainAgentIcon: hasSavedMainAgentIcon, drafts: drafts, mobileDeviceId: deviceId, terminalFontSize: terminalFontSize, chatTextScale: chatTextScale, terminalFitWidth: terminalFitWidth, terminalFitZoom: terminalFitZoom, viewMode: viewMode, alertsEnabled: alertsEnabled, localPrefTouchAt: localPrefTouchAt, enterToSend: enterToSend, showComposerAuxBar: showComposerAuxBar, terminalAuxKeyIds: terminalAuxKeyIds);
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
  List<String> terminalAuxKeyIds = kDefaultAuxKeyIds,
  bool saveTokens = true,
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
    await sp.setStringList('herdr.terminalAuxKeyIds', normalizeAuxKeyIds(terminalAuxKeyIds));
    if (localPrefTouchAt > 0) await sp.setInt('herdr.localPrefTouchAt', localPrefTouchAt);
    if (saveTokens) {
      final idx = profiles.indexWhere((p) => p.cleanBaseUrl == activeProfile.cleanBaseUrl && p.name == activeProfile.name);
      await sp.setInt('herdr.activeProfileIdx', idx >= 0 ? idx : 0);
      await sp.setString('herdr.activeBaseUrl', activeProfile.cleanBaseUrl);
      await sp.setBool('herdr.demoMode', demoMode);
      try {
        final tokMap = <String, String>{for (final p in profiles) if (p.token.trim().isNotEmpty) p.cleanBaseUrl: p.token.trim()};
        final hasExistingProfiles = (sp.getString('herdr.profiles') ?? '').isNotEmpty;
        if (tokMap.isNotEmpty || !hasExistingProfiles) {
          final secured = tokMap.isEmpty ? true : await store.write(_kSecureTokensKey, jsonEncode(tokMap));
          final serializedProfiles = profiles
              .map((p) => secured ? {'name': p.name, 'baseUrl': p.baseUrl, 'token': ''} : p.toJson())
              .toList();
          await sp.setString('herdr.profiles', jsonEncode(serializedProfiles));
        }
      } catch (_) {}
    }
  } catch (_) {}
}
