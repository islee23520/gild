import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'input_keys.dart';
import 'main_agent_icon.dart';
import 'models.dart';

class SavedLocalState {
  const SavedLocalState({
    required this.profiles,
    required this.activeProfile,
    required this.demoMode,
    required this.themeMode,
    required this.verbose,
    required this.mainAgentIcon,
    required this.hasSavedMainAgentIcon,
    required this.drafts,
    this.terminalFontSize = 12.0,
    this.chatTextScale = 1.0,
    this.localPrefTouchAt = 0,
    this.enterToSend = false,
    this.showComposerAuxBar = false,
    this.terminalAuxKeyIds = kDefaultAuxKeyIds,
  });

  final List<GatewayProfile> profiles;
  final GatewayProfile activeProfile;
  final bool demoMode;
  final ThemeMode themeMode;
  final bool verbose;
  final String mainAgentIcon;
  final bool hasSavedMainAgentIcon;
  final Map<String, String> drafts;
  final double terminalFontSize;
  final double chatTextScale;
  final int localPrefTouchAt;
  final bool enterToSend;
  final bool showComposerAuxBar;
  final List<String> terminalAuxKeyIds;
}

Future<SavedLocalState?> loadSavedLocalState(bool defaultDemoMode) async {
  try {
    final sp = await SharedPreferences.getInstance();
    var profiles = const [GatewayProfile(name: 'Local / Tailscale Gateway', baseUrl: 'http://127.0.0.1:4178')];
    final rawProfiles = sp.getString('herdr.profiles');
    if (rawProfiles != null && rawProfiles.isNotEmpty) {
      final parsed = (jsonDecode(rawProfiles) as List).map((e) => GatewayProfile.fromJson(Map<String, dynamic>.from(e as Map))).toList();
      if (parsed.isNotEmpty) profiles = parsed;
    }
    final idx = sp.getInt('herdr.activeProfileIdx') ?? 0;
    final active = (idx >= 0 && idx < profiles.length) ? profiles[idx] : profiles.first;
    final demo = sp.containsKey('herdr.demoMode') ? (sp.getBool('herdr.demoMode') ?? defaultDemoMode) : defaultDemoMode;
    final tm = sp.getString('herdr.theme') ?? 'system';
    final theme = tm == 'dark' ? ThemeMode.dark : (tm == 'light' ? ThemeMode.light : ThemeMode.system);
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
    final localPrefTouchAt = sp.getInt('herdr.localPrefTouchAt') ?? 0;
    final enterToSend = sp.getBool('herdr.enterToSend') ?? false;
    final showComposerAuxBar = sp.getBool('herdr.showComposerAuxBar') ?? false;
    final rawAux = sp.getStringList('herdr.terminalAuxKeyIds');
    final terminalAuxKeyIds = normalizeAuxKeyIds(rawAux);
    return SavedLocalState(profiles: profiles, activeProfile: active, demoMode: demo, themeMode: theme, verbose: verbose, mainAgentIcon: mainAgentIcon, hasSavedMainAgentIcon: hasSavedMainAgentIcon, drafts: drafts, terminalFontSize: terminalFontSize, chatTextScale: chatTextScale, localPrefTouchAt: localPrefTouchAt, enterToSend: enterToSend, showComposerAuxBar: showComposerAuxBar, terminalAuxKeyIds: terminalAuxKeyIds);
  } catch (_) {
    return null;
  }
}

Future<void> persistLocalState({
  required List<GatewayProfile> profiles,
  required GatewayProfile activeProfile,
  required bool demoMode,
  required ThemeMode themeMode,
  required bool verbose,
  required String mainAgentIcon,
  required Map<String, String> drafts,
  double terminalFontSize = 12.0,
  double chatTextScale = 1.0,
  int localPrefTouchAt = 0,
  bool enterToSend = false,
  bool showComposerAuxBar = false,
  List<String> terminalAuxKeyIds = kDefaultAuxKeyIds,
}) async {
  try {
    final sp = await SharedPreferences.getInstance();
    await sp.setString('herdr.profiles', jsonEncode(profiles.map((p) => p.toJson()).toList()));
    final idx = profiles.indexWhere((p) => p.cleanBaseUrl == activeProfile.cleanBaseUrl && p.name == activeProfile.name);
    await sp.setInt('herdr.activeProfileIdx', idx >= 0 ? idx : 0);
    await sp.setBool('herdr.demoMode', demoMode);
    await sp.setString('herdr.theme', themeMode == ThemeMode.dark ? 'dark' : (themeMode == ThemeMode.light ? 'light' : 'system'));
    await sp.setBool('herdr.verbose', verbose);
    await sp.setString('herdr.mainAgentIcon', normalizeMainAgentIconId(mainAgentIcon));
    await sp.setString('herdr.drafts', jsonEncode(drafts));
    await sp.setDouble('herdr.terminalFontSize', terminalFontSize.clamp(8.0, 26.0));
    await sp.setDouble('herdr.chatTextScale', chatTextScale.clamp(0.8, 1.8));
    await sp.setBool('herdr.enterToSend', enterToSend);
    await sp.setBool('herdr.showComposerAuxBar', showComposerAuxBar);
    await sp.setStringList('herdr.terminalAuxKeyIds', normalizeAuxKeyIds(terminalAuxKeyIds));
    if (localPrefTouchAt > 0) await sp.setInt('herdr.localPrefTouchAt', localPrefTouchAt);
  } catch (_) {}
}
