import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../biometric_lock.dart';
import '../gemini_usage_tracker.dart';
import '../github_auth_client.dart';
import '../i18n.dart';
import '../input_keys.dart';
import '../keyboard_shortcuts.dart';
import '../theme.dart';
import 'connection_sheet.dart';
import 'dori_avatar_badge.dart';
import 'harness_accounts_card.dart';
import 'keybar_settings_sheet.dart';
import 'machine_metrics_card.dart';
import 'machines_status_page.dart';
import 'main_agent_icon_picker.dart';
import 'oss_licenses_sheet.dart';
import 'setup_onboarding_screen.dart';
import 'user_profile_avatar.dart';
import 'voice_api_key_sheet.dart';

/// Dedicated bottom-nav Settings view for app-wide theme, typography, connection,
/// notifications, and icon preferences (persisted immediately via SharedPreferences).
class MobileSettingsView extends StatefulWidget {
  const MobileSettingsView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<MobileSettingsView> createState() => _MobileSettingsViewState();
}

class _MobileSettingsViewState extends State<MobileSettingsView> {
  String _themeFilter = 'all';
  Map<String, dynamic>? _machinesStatus;
  bool _loadingMachines = false;
  final TextEditingController _geminiKeyCtrl = TextEditingController();
  bool _savingGeminiKey = false;
  String? _geminiKeyFeedback;
  BiometricAvailability? _biometricAvail;

  @override
  void initState() {
    super.initState();
    _loadMachineStatus(force: false);
    widget.controller.checkBiometricAvailability().then((avail) {
      if (mounted) setState(() => _biometricAvail = avail);
    });
  }

  @override
  void dispose() {
    _geminiKeyCtrl.dispose();
    super.dispose();
  }

  Future<void> _saveGeminiKey() async {
    final raw = _geminiKeyCtrl.text.trim();
    if (raw.isEmpty || _savingGeminiKey) return;
    setState(() {
      _savingGeminiKey = true;
      _geminiKeyFeedback = null;
    });
    final ok = await widget.controller.setGeminiApiKey(raw);
    _geminiKeyCtrl.clear();
    if (!mounted) return;
    setState(() {
      _savingGeminiKey = false;
      _geminiKeyFeedback = ok
          ? '이 기기의 보안 저장소에 안전하게 저장했습니다.'
          : '현재 세션에 적용되었으나 OS 보안 저장소 기록에 실패했습니다. 앱 재시작 시 다시 입력해 주세요.';
    });
  }

  Future<void> _deleteGeminiKey() async {
    if (_savingGeminiKey) return;
    setState(() {
      _savingGeminiKey = true;
      _geminiKeyFeedback = null;
    });
    await widget.controller.clearGeminiApiKey();
    _geminiKeyCtrl.clear();
    if (!mounted) return;
    setState(() {
      _savingGeminiKey = false;
      _geminiKeyFeedback = '기기에서 Gemini API 키를 삭제했습니다. 통화 모드가 비활성화됩니다.';
    });
  }

  Future<void> _loadMachineStatus({required bool force}) async {
    if (widget.controller.demoMode || _loadingMachines) return;
    setState(() => _loadingMachines = true);
    try {
      final res = await widget.controller.fetchMachinesStatus(force: force);
      if (mounted) setState(() { _machinesStatus = res; _loadingMachines = false; });
    } catch (_) {
      if (mounted) setState(() => _loadingMachines = false);
    }
  }

  Map<String, dynamic>? _pickActiveMachineRow(HerdrAppController c) {
    final rows = (_machinesStatus?['machines'] is List ? _machinesStatus!['machines'] as List : const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    if (rows.isEmpty) return null;
    final activeMach = (c.activeSession?.machine ?? '').trim();
    if (activeMach.isNotEmpty) {
      for (final r in rows) {
        if ('${r['name'] ?? ''}' == activeMach || '${r['key'] ?? ''}' == activeMach) return r;
      }
    }
    return rows.firstWhere((r) => r['isSelf'] == true, orElse: () => rows.first);
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final isLive = !c.demoMode && c.activeProfile.token.isNotEmpty && c.connectionError == null;

    Widget section(String title, Widget child) => Container(
          margin: const EdgeInsets.only(bottom: 12),
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(14), border: Border.all(color: p.border)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w700)),
              const SizedBox(height: 10),
              child,
            ],
          ),
        );

    Widget modeChip(String keyName, String label, IconData icon, ThemeMode mode) {
      final active = c.themeMode == mode;
      return Expanded(
        child: InkWell(
          key: Key('settings-theme-$keyName'),
          onTap: () => c.setThemeMode(mode),
          borderRadius: BorderRadius.circular(10),
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 10),
            decoration: BoxDecoration(
              color: active ? p.accent.withValues(alpha: 0.18) : p.bg,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: active ? p.accent : p.border),
            ),
            child: Column(
              children: [
                Icon(icon, size: 18, color: active ? p.accent : p.muted),
                const SizedBox(height: 4),
                Text(label, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 12, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
              ],
            ),
          ),
        ),
      );
    }

    return ListView(
      key: const Key('mobile-settings-view'),
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 24),
      children: [
        section(
          '머신 · 메시 연결 상태',
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              InkWell(
                key: const Key('settings-machines-status-btn'),
                onTap: () => openMachinesStatusPage(context, c),
                borderRadius: BorderRadius.circular(10),
                child: Row(
                  children: [
                    Icon(Icons.hub_outlined, size: 20, color: p.accent),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('연결된 머신 ${c.machines.length}대 · 릴레이/메시 점검', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
                          Text(
                            _pickActiveMachineRow(c) != null
                                ? '현재 머신: ${_pickActiveMachineRow(c)!['label'] ?? 'local'} · 탭하여 전체 머신 보기'
                                : '연결된 머신 상태 · mo 리소스 및 페어링 기기 확인',
                            style: TextStyle(color: p.muted, fontSize: 11.5),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      key: const Key('settings-machines-refresh-btn'),
                      visualDensity: VisualDensity.compact,
                      tooltip: 'mo 상태 새로고침',
                      onPressed: _loadingMachines ? null : () => _loadMachineStatus(force: true),
                      icon: _loadingMachines
                          ? SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: p.accent))
                          : Icon(Icons.refresh_rounded, size: 18, color: p.muted),
                    ),
                    Icon(Icons.chevron_right_rounded, color: p.dim),
                  ],
                ),
              ),
              if (_pickActiveMachineRow(c)?['metrics'] is Map) ...[
                const SizedBox(height: 10),
                MachineMetricsBlock(
                  metrics: Map<String, dynamic>.from(_pickActiveMachineRow(c)!['metrics'] as Map),
                  compact: true,
                ),
              ],
            ],
          ),
        ),
        section(
          c.tr('settings.language'),
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  for (var i = 0; i < kSupportedAppLocales.length; i++) ...[
                    if (i > 0) const SizedBox(width: 6),
                    Expanded(
                      child: InkWell(
                        key: Key('settings-locale-${kSupportedAppLocales[i]}'),
                        onTap: () => c.setAppLocale(kSupportedAppLocales[i]),
                        borderRadius: BorderRadius.circular(10),
                        child: Container(
                          padding: const EdgeInsets.symmetric(vertical: 9),
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            color: c.appLocale == kSupportedAppLocales[i] ? p.accent.withValues(alpha: 0.18) : p.bg,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: c.appLocale == kSupportedAppLocales[i] ? p.accent : p.border),
                          ),
                          child: Text(
                            kAppLocaleLabels[kSupportedAppLocales[i]] ?? kSupportedAppLocales[i],
                            style: TextStyle(
                              color: c.appLocale == kSupportedAppLocales[i] ? p.fg : p.muted,
                              fontSize: 12,
                              fontWeight: c.appLocale == kSupportedAppLocales[i] ? FontWeight.w700 : FontWeight.w500,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 6),
              Text(c.tr('settings.languageHint'), style: TextStyle(color: p.dim, fontSize: 11)),
            ],
          ),
        ),
        section(
          '화면 테마 · 데스크탑 프리셋 ${kDesktopThemePresets.length}종 (기기별 독립 저장)',
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  modeChip('system', '시스템', Icons.brightness_auto_rounded, ThemeMode.system),
                  const SizedBox(width: 8),
                  modeChip('dark', '다크', Icons.dark_mode_rounded, ThemeMode.dark),
                  const SizedBox(width: 8),
                  modeChip('light', '라이트', Icons.light_mode_rounded, ThemeMode.light),
                ],
              ),
              const SizedBox(height: 6),
              SwitchListTile(
                key: const Key('settings-sync-host-theme'),
                dense: true,
                visualDensity: const VisualDensity(vertical: -3),
                contentPadding: EdgeInsets.zero,
                title: Text('호스트 테마 자동 동기화', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600)),
                subtitle: Text(
                  c.syncHostTheme
                      ? (c.latestHostThemeTokens != null
                          ? '데스크탑 테마 적용 중 · ${c.latestHostThemeTokens!.name}'
                          : '데스크탑 테마 변경 자동 반영 (WCAG AA)')
                      : '기본 꺼짐 · 기기 OS 라이트/다크 유지',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 11),
                ),
                value: c.syncHostTheme,
                onChanged: c.setSyncHostTheme,
              ),
              const SizedBox(height: 4),
              Row(
                children: [
                  for (final entry in const [('all', '전체'), ('dark', '다크'), ('light', '라이트')]) ...[
                    ChoiceChip(
                      key: Key('settings-theme-filter-${entry.$1}'),
                      label: Text(entry.$2, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: _themeFilter == entry.$1 ? p.bg : p.muted)),
                      selected: _themeFilter == entry.$1,
                      selectedColor: p.fg,
                      backgroundColor: p.bg,
                      side: BorderSide(color: _themeFilter == entry.$1 ? p.fg : p.border),
                      visualDensity: VisualDensity.compact,
                      onSelected: (_) => setState(() => _themeFilter = entry.$1),
                    ),
                    const SizedBox(width: 6),
                  ],
                  const Spacer(),
                  Text(
                    findThemePreset(c.themePreset)?.label ?? (c.themeMode == ThemeMode.system ? '자동' : (c.themeMode == ThemeMode.dark ? 'Gild Obsidian' : 'Clean Light')),
                    style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              LayoutBuilder(
                builder: (context, constraints) {
                  final filtered = kDesktopThemePresets.where((t) {
                    if (_themeFilter == 'dark') return t.brightness == Brightness.dark;
                    if (_themeFilter == 'light') return t.brightness == Brightness.light;
                    return true;
                  }).toList();
                  final cols = constraints.maxWidth >= 540 ? 3 : 2;
                  const gap = 8.0;
                  final tileW = ((constraints.maxWidth - gap * (cols - 1)) / cols).clamp(110.0, 240.0);
                  return Wrap(
                    key: const Key('settings-theme-preset-grid'),
                    spacing: gap,
                    runSpacing: gap,
                    children: [
                      for (final preset in filtered)
                        InkWell(
                          key: Key('settings-theme-preset-${preset.id}'),
                          onTap: () => c.setThemePreset(preset.id),
                          borderRadius: BorderRadius.circular(11),
                          child: Container(
                            width: tileW,
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
                            decoration: BoxDecoration(
                              color: preset.palette.bg,
                              borderRadius: BorderRadius.circular(11),
                              border: Border.all(
                                color: c.themePreset == preset.id ? preset.palette.accent : preset.palette.border,
                                width: c.themePreset == preset.id ? 1.8 : 1.0,
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Row(
                                  children: [
                                    Container(width: 10, height: 10, decoration: BoxDecoration(color: preset.palette.accent, shape: BoxShape.circle)),
                                    const SizedBox(width: 4),
                                    Container(width: 10, height: 10, decoration: BoxDecoration(color: preset.palette.green, shape: BoxShape.circle)),
                                    const SizedBox(width: 4),
                                    Container(width: 10, height: 10, decoration: BoxDecoration(color: preset.palette.purple, shape: BoxShape.circle)),
                                    const Spacer(),
                                    if (c.themePreset == preset.id)
                                      Icon(Icons.check_circle_rounded, size: 14, color: preset.palette.accent),
                                  ],
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  preset.label,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(color: preset.palette.fg, fontSize: 12, fontWeight: FontWeight.w700),
                                ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  );
                },
              ),
            ],
          ),
        ),
        section(
          '입력 · 키 · 보조키 설정',
          Column(
            children: [
              SwitchListTile(
                key: const Key('settings-enter-to-send'),
                contentPadding: EdgeInsets.zero,
                title: Text('엔터(Enter) 키로 즉시 전송', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text(
                  c.enterToSend ? 'Enter 전송 · Shift+Enter 줄바꿈' : 'Enter는 줄바꿈 · 보내기(↑) 버튼 또는 Ctrl+Enter로 전송 (모바일 추천)',
                  style: TextStyle(color: p.muted, fontSize: 11.5),
                ),
                value: c.enterToSend,
                onChanged: c.setEnterToSend,
              ),
              Divider(height: 10, color: p.border),
              SwitchListTile(
                key: const Key('settings-composer-aux-bar'),
                contentPadding: EdgeInsets.zero,
                title: Text('채팅 입력창 빠른 보조키 표시', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text('Esc · ⇧Tab(모드 전환) · ↑↓ · ^C 빠른 전송 바', style: TextStyle(color: p.muted, fontSize: 11.5)),
                value: c.showComposerAuxBar,
                onChanged: c.setShowComposerAuxBar,
              ),
              Divider(height: 10, color: p.border),
              ListTile(
                key: const Key('settings-terminal-aux-btn'),
                contentPadding: EdgeInsets.zero,
                leading: Icon(Icons.keyboard_command_key_rounded, size: 20, color: p.accent),
                title: Text('터미널 보조키 구성 (${c.terminalAuxKeyIds.length}개)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text(
                  '프리셋: ${const {'agent': '에이전트 기본', 'dev': '코딩·기호 확장', 'compact': '미니멀', 'custom': '사용자 지정'}[detectAuxPresetId(c.terminalAuxKeyIds)]}',
                  style: TextStyle(color: p.muted, fontSize: 11.5),
                ),
                trailing: TextButton(onPressed: () => showKeybarSettingsSheet(context, c), child: const Text('편집')),
              ),
            ],
          ),
        ),
        section(
          '글자 크기 · 터미널 화면 설정',
          Column(
            children: [
              Row(
                children: [
                  Expanded(child: Text('채팅 배율 (${(c.chatTextScale * 100).round()}%)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                  IconButton(key: const Key('settings-chat-zoom-dec'), onPressed: () => c.setChatTextScale(c.chatTextScale - 0.1), icon: Icon(Icons.remove_circle_outline_rounded, size: 20, color: p.muted)),
                  IconButton(key: const Key('settings-chat-zoom-inc'), onPressed: () => c.setChatTextScale(c.chatTextScale + 0.1), icon: Icon(Icons.add_circle_outline_rounded, size: 20, color: p.accent)),
                ],
              ),
              Divider(height: 12, color: p.border),
              Row(
                children: [
                  Expanded(child: Text('터미널 기본 글자 (${c.terminalFontSize.toStringAsFixed(1)} px)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                  IconButton(key: const Key('settings-term-zoom-dec'), onPressed: () => c.setTerminalFontSize(c.terminalFontSize - 1.0), icon: Icon(Icons.remove_circle_outline_rounded, size: 20, color: p.muted)),
                  IconButton(key: const Key('settings-term-zoom-inc'), onPressed: () => c.setTerminalFontSize(c.terminalFontSize + 1.0), icon: Icon(Icons.add_circle_outline_rounded, size: 20, color: p.accent)),
                ],
              ),
              Divider(height: 12, color: p.border),
              SwitchListTile(
                key: const Key('settings-terminal-fit-width'),
                contentPadding: EdgeInsets.zero,
                title: Text('터미널 화면 자동 폭 맞춤', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text(
                  c.terminalFitWidth ? '데스크탑 폭 축소 보기 (핀치 줌 배율 저장)' : '모바일 화면 폭에 맞춰 자동 줄바꿈 (기본 추천)',
                  style: TextStyle(color: p.muted, fontSize: 11.5),
                ),
                value: !c.terminalFitWidth,
                onChanged: (autoReflow) => c.setTerminalFitWidth(!autoReflow),
              ),
            ],
          ),
        ),
        section(
          '연결 · 계정 · 릴레이',
          Column(
            children: [
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Container(
                  width: 36,
                  height: 36,
                  decoration: BoxDecoration(color: (isLive ? p.green : p.yellow).withValues(alpha: 0.16), borderRadius: BorderRadius.circular(10)),
                  child: Icon(isLive ? Icons.cloud_done_rounded : Icons.cloud_outlined, color: isLive ? p.green : p.yellow, size: 20),
                ),
                title: Text(isLive ? '릴레이 연결됨 (${c.activeProfile.name})' : (c.demoMode ? '데모 모드' : '연결 설정 필요'), style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700)),
                subtitle: Text(c.activeProfile.cleanBaseUrl.isNotEmpty ? c.activeProfile.cleanBaseUrl : 'GitHub 로그인으로 내 hc 네트워크 연결', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5)),
                trailing: FilledButton.tonal(onPressed: () => showConnectionSheet(context, c), child: const Text('관리', style: TextStyle(fontSize: 12))),
              ),
              Divider(height: 12, color: p.border),
              ListTile(
                key: const Key('settings-setup-guide-btn'),
                contentPadding: EdgeInsets.zero,
                leading: Icon(Icons.auto_stories_outlined, size: 20, color: p.accent),
                title: Text('서버 · 메시 설정 가이드', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text('직접 호스팅 · 내 머신 메시 구축용 에이전트 프롬프트 카드', style: TextStyle(color: p.muted, fontSize: 11.5)),
                trailing: Icon(Icons.chevron_right_rounded, color: p.dim),
                onTap: () => openSetupGuideScreen(context, c),
              ),
            ],
          ),
        ),
        section(
          'AI CLI 계정 · 로그인 · 업데이트 (agy-omo)',
          HarnessAccountsCard(controller: c),
        ),
        section(
          '내 프로필 · 메인 에이전트 아이콘 · 알림',
          Column(
            children: [
              ListenableBuilder(
                listenable: c.channels.chrome,
                builder: (context, _) => Column(
                  key: const Key('settings-user-profile-card'),
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        UserProfileAvatar(controller: c, size: 40),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('내 프로필 사진', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700)),
                              const SizedBox(height: 2),
                              Text(
                                c.hasCustomUserAvatar
                                    ? '직접 올린 사진 적용 중 · 모든 기기에 자동 동기화'
                                    : (c.userAvatarPreset != 'neutral'
                                        ? '선택한 프로필 적용 중 · 사진 업로드도 가능합니다'
                                        : '기본(젠더 뉴트럴) 프로필 사용 중 · 프리셋 선택 또는 업로드'),
                                style: TextStyle(color: p.muted, fontSize: 11.5),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Wrap(
                      key: const Key('settings-user-avatar-presets'),
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final preset in kUserAvatarPresets)
                          InkWell(
                            key: Key('settings-user-preset-${preset.id}'),
                            borderRadius: BorderRadius.circular(999),
                            onTap: c.uploadingUserAvatar ? null : () => c.setUserAvatarPreset(preset.id),
                            child: Container(
                              padding: const EdgeInsets.all(2),
                              decoration: BoxDecoration(
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: (!c.hasCustomUserAvatar && c.userAvatarPreset == preset.id)
                                      ? p.fg
                                      : p.border,
                                  width: (!c.hasCustomUserAvatar && c.userAvatarPreset == preset.id) ? 2.0 : 1.0,
                                ),
                              ),
                              child: ClipOval(
                                child: Image.asset(
                                  preset.asset,
                                  width: 30,
                                  height: 30,
                                  fit: BoxFit.cover,
                                  errorBuilder: (_, _, _) => Container(
                                    width: 30,
                                    height: 30,
                                    color: p.surface,
                                    alignment: Alignment.center,
                                    child: Icon(Icons.person_rounded, size: 16, color: p.muted),
                                  ),
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        FilledButton.tonalIcon(
                          key: const Key('settings-user-avatar-upload-btn'),
                          onPressed: c.uploadingUserAvatar ? null : () => c.pickAndUploadCustomUserAvatar(),
                          icon: const Icon(Icons.photo_library_outlined, size: 16),
                          label: Text(c.uploadingUserAvatar ? '업로드 중…' : '사진 업로드', style: const TextStyle(fontSize: 12)),
                        ),
                        OutlinedButton(
                          key: const Key('settings-user-avatar-reset-btn'),
                          onPressed: ((c.hasCustomUserAvatar || c.userAvatarPreset != 'neutral') && !c.uploadingUserAvatar)
                              ? () => c.resetCustomUserAvatar()
                              : null,
                          child: const Text('기본 프로필로 초기화', style: TextStyle(fontSize: 12)),
                        ),
                      ],
                    ),
                    if (c.userAvatarMessage != null) ...[
                      const SizedBox(height: 6),
                      Text(
                        c.userAvatarMessage!,
                        key: const Key('settings-user-avatar-message'),
                        style: TextStyle(color: p.accent, fontSize: 11),
                      ),
                    ],
                  ],
                ),
              ),
              Divider(height: 18, color: p.border),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: DoriAvatarBadge(controller: c, size: 34, showStatusDot: c.doriInfo != null),
                title: Text('메인 아이콘 스타일', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
                subtitle: Text('데스크탑 Gild 아바타 자동 동기화 · 보조 프리셋 변경', style: TextStyle(color: p.muted, fontSize: 11.5)),
                trailing: TextButton(onPressed: () => showMainAgentIconSheet(context, c), child: const Text('변경')),
              ),
              Divider(height: 12, color: p.border),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('에이전트 알림 (승인 대기 · 완료)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text('OS 시스템 푸시 알림만 표시 (앱 내부 배너 없음)', style: TextStyle(color: p.muted, fontSize: 11.5)),
                value: c.alertsEnabled,
                onChanged: (_) => c.toggleAlerts(),
              ),
              Divider(height: 12, color: p.border),
              SwitchListTile(
                key: const Key('settings-biometric-lock'),
                contentPadding: EdgeInsets.zero,
                secondary: Icon(
                  c.biometricLockEnabled ? Icons.verified_user_rounded : Icons.fingerprint_rounded,
                  color: c.biometricLockEnabled ? p.green : p.accent,
                  size: 22,
                ),
                title: Text('생체 인식 보안 잠금 (대화·세션 보호)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text(
                  c.biometricError.isNotEmpty
                      ? c.biometricError
                      : (c.biometricLockEnabled
                          ? '활성화됨 · 앱 실행 및 백그라운드 복귀 시 ${_biometricAvail?.displayLabel ?? '생체 인증'} 필수 (화면 미리보기 차단)'
                          : '켜면 생체 인증(${_biometricAvail?.displayLabel ?? 'Face ID / 지문'})을 완료해야 대화 내용과 세션 정보를 볼 수 있습니다'),
                  style: TextStyle(color: c.biometricError.isNotEmpty ? p.yellow : p.muted, fontSize: 11.5),
                ),
                value: c.biometricLockEnabled,
                onChanged: c.biometricAuthenticating ? null : (v) => c.setBiometricLockEnabled(v),
              ),
              Divider(height: 12, color: p.border),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  c.updateDownloading
                      ? Icons.downloading_rounded
                      : (c.hasAppUpdate ? Icons.system_update_rounded : Icons.verified_outlined),
                  color: c.hasAppUpdate || c.updateDownloading ? p.green : p.muted,
                  size: 22,
                ),
                title: Text(
                  c.updateDownloading
                      ? '새 버전 ${c.latestUpdateLabel} 다운로드 중 (${(c.updateProgress * 100).round()}%)'
                      : (c.hasAppUpdate ? '새 버전 ${c.latestUpdateLabel} 사용 가능' : '앱 버전 · 업데이트 확인'),
                  style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600),
                ),
                subtitle: Text(
                  c.updateError.isNotEmpty
                      ? c.updateError
                      : (c.updateNeedsInstallPerm
                          ? '설정에서 출처 허용 후 돌아오면 자동 설치됩니다'
                          : (c.hasAppUpdate
                              ? '탭하면 앱 안에서 최신 버전을 다운로드하고 바로 설치합니다'
                              : '현재 Gild v$kAppVersion ($kAppBuildNumber) · 자동 업데이트 확인 활성')),
                  style: TextStyle(color: c.updateError.isNotEmpty ? p.yellow : p.muted, fontSize: 11.5),
                ),
                trailing: c.updateDownloading
                    ? SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(
                          value: c.updateProgress > 0 ? c.updateProgress : null,
                          strokeWidth: 2.2,
                        ),
                      )
                    : (c.hasAppUpdate || c.updateNeedsInstallPerm
                        ? FilledButton.tonal(
                            onPressed: c.startAppUpdate,
                            child: Text(c.updateNeedsInstallPerm ? '설치 재개' : '지금 업데이트', style: const TextStyle(fontSize: 12)),
                          )
                        : TextButton(
                            onPressed: () async {
                              await c.checkAppUpdate();
                              if (!context.mounted) return;
                              ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                                content: Text(c.hasAppUpdate
                                    ? '새 버전 ${c.latestUpdateLabel}이 있습니다.'
                                    : '이미 최신 버전(v$kAppVersion+$kAppBuildNumber)입니다.'),
                              ));
                            },
                            child: const Text('확인', style: TextStyle(fontSize: 12)),
                          )),
              ),
              Divider(height: 12, color: p.border),
              ListTile(
                key: const Key('settings-keyboard-shortcuts-btn'),
                contentPadding: EdgeInsets.zero,
                leading: Icon(Icons.keyboard_rounded, color: p.accent, size: 20),
                title: Text('키보드 단축키 (데스크탑 동일)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text('iPad · 외장 키보드용 Ctrl/Cmd+Shift+\\, Ctrl/Alt+1~9, Ctrl+/', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5)),
                trailing: Icon(Icons.chevron_right_rounded, color: p.dim),
                onTap: () => showKeyboardShortcutsSheet(context),
              ),
              Divider(height: 12, color: p.border),
              ListTile(
                key: const Key('settings-oss-licenses-btn'),
                contentPadding: EdgeInsets.zero,
                leading: Icon(Icons.balance_rounded, color: p.accent, size: 20),
                title: Text('오픈소스 라이선스 · 사용 기술', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text('Herdr · Doriterm · Rust · Flutter · xterm · Three.js · Lucide', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5)),
                trailing: Icon(Icons.chevron_right_rounded, color: p.dim),
                onTap: () => openOssLicensesPage(context),
              ),
            ],
          ),
        ),
        section(
          '실시간 음성 통화 · Gemini API 키 (기기 전용)',
          ListenableBuilder(
            listenable: c.channels.chrome,
            builder: (context, _) {
              final hasKey = c.hasGeminiApiKey;
              return Column(
                key: const Key('settings-gemini-voice-section'),
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SwitchListTile(
                    key: const Key('settings-voice-call-overlay'),
                    contentPadding: EdgeInsets.zero,
                    title: Text('통화 오버레이 · 배너 표시', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                    subtitle: Text(
                      c.showVoiceCallOverlay
                          ? '통화 중 상단 배너와 전체 통화 오버레이를 표시합니다'
                          : '앱 내 통화 배너·오버레이를 숨깁니다 (입력창 통화 버튼 또는 OS 알림으로 종료)',
                      style: TextStyle(color: p.muted, fontSize: 11.5),
                    ),
                    value: c.showVoiceCallOverlay,
                    onChanged: c.setShowVoiceCallOverlay,
                  ),
                  Divider(height: 14, color: p.border),
                  Row(
                    children: [
                      Icon(
                        hasKey ? Icons.verified_user_rounded : Icons.mic_off_rounded,
                        size: 18,
                        color: hasKey ? p.green : p.yellow,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          hasKey
                              ? '설정됨 (${c.geminiApiKeyMasked}) · 실시간 음성 통화 활성'
                              : '미설정 · 통화 모드 비활성화됨',
                          key: const Key('settings-gemini-key-status'),
                          style: TextStyle(
                            color: hasKey ? p.green : p.yellow,
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    key: const Key('settings-gemini-key-input'),
                    controller: _geminiKeyCtrl,
                    obscureText: true,
                    autocorrect: false,
                    enableSuggestions: false,
                    style: TextStyle(color: p.fg, fontSize: 13),
                    decoration: InputDecoration(
                      isDense: true,
                      hintText: hasKey ? '새 Gemini API 키로 교체 입력 (AIza...)' : 'Gemini API 키 입력 (AIza...)',
                      hintStyle: TextStyle(color: p.dim, fontSize: 12),
                      filled: true,
                      fillColor: p.bg,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide(color: p.border),
                      ),
                    ),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      FilledButton.tonalIcon(
                        key: const Key('settings-gemini-key-save-btn'),
                        onPressed: _savingGeminiKey ? null : _saveGeminiKey,
                        icon: const Icon(Icons.lock_outline_rounded, size: 15),
                        label: Text(_savingGeminiKey ? '저장 중…' : '보안 저장', style: const TextStyle(fontSize: 12)),
                      ),
                      OutlinedButton.icon(
                        key: const Key('settings-gemini-key-delete-btn'),
                        onPressed: (hasKey && !_savingGeminiKey) ? _deleteGeminiKey : null,
                        icon: const Icon(Icons.delete_outline_rounded, size: 15),
                        label: const Text('키 삭제', style: TextStyle(fontSize: 12)),
                      ),
                      TextButton.icon(
                        key: const Key('settings-gemini-aistudio-btn'),
                        onPressed: () => GithubAuthClient(c.liveTransport).openExternalUrl(kGeminiApiKeyGuideUrl),
                        icon: const Icon(Icons.open_in_new_rounded, size: 14),
                        label: const Text('AI Studio 발급', style: TextStyle(fontSize: 11.5)),
                      ),
                    ],
                  ),
                  if (_geminiKeyFeedback != null) ...[
                    const SizedBox(height: 6),
                    Text(
                      _geminiKeyFeedback!,
                      key: const Key('settings-gemini-key-feedback'),
                      style: TextStyle(color: p.accent, fontSize: 11.5),
                    ),
                  ],
                  const SizedBox(height: 8),
                  ListenableBuilder(
                    listenable: c.geminiUsage,
                    builder: (context, _) {
                      final u = c.geminiUsage;
                      final cur = u.currentCall;
                      final tot = u.total;
                      return Container(
                        key: const Key('settings-gemini-cost-card'),
                        padding: const EdgeInsets.all(11),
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
                                Icon(Icons.payments_outlined, size: 16, color: p.accent),
                                const SizedBox(width: 6),
                                Expanded(
                                  child: Text(
                                    'Gemini API 예상 사용 비용',
                                    style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                                  ),
                                ),
                                TextButton(
                                  key: const Key('settings-gemini-cost-reset-btn'),
                                  style: TextButton.styleFrom(
                                    visualDensity: VisualDensity.compact,
                                    padding: const EdgeInsets.symmetric(horizontal: 8),
                                    minimumSize: Size.zero,
                                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                                  ),
                                  onPressed: u.totalTokens > 0 || u.currentCallTokens > 0 ? () => u.resetAll() : null,
                                  child: const Text('초기화', style: TextStyle(fontSize: 11)),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Row(
                              children: [
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text('현재 통화', style: TextStyle(color: p.dim, fontSize: 10.5)),
                                      Text(
                                        formatUsdCost(u.currentCallCostUsd),
                                        key: const Key('settings-gemini-cost-current'),
                                        style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
                                      ),
                                      Text('${formatCompactTokens(cur.totalTokens)} tok', style: TextStyle(color: p.muted, fontSize: 10)),
                                    ],
                                  ),
                                ),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text('오늘 누적', style: TextStyle(color: p.dim, fontSize: 10.5)),
                                      Text(
                                        formatUsdCost(u.todayCostUsd),
                                        key: const Key('settings-gemini-cost-today'),
                                        style: TextStyle(color: p.accent, fontSize: 13, fontWeight: FontWeight.w700),
                                      ),
                                      Text('${formatCompactTokens(u.todayTokens)} tok', style: TextStyle(color: p.muted, fontSize: 10)),
                                    ],
                                  ),
                                ),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text('기기 전체', style: TextStyle(color: p.dim, fontSize: 10.5)),
                                      Text(
                                        formatUsdCost(u.totalCostUsd),
                                        key: const Key('settings-gemini-cost-total'),
                                        style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
                                      ),
                                      Text('${formatCompactTokens(tot.totalTokens)} tok', style: TextStyle(color: p.muted, fontSize: 10)),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 6),
                            Text(
                              '누적 토큰: 입력 오디오 ${formatCompactTokens(tot.inputAudio)} · 입력 텍스트 ${formatCompactTokens(tot.inputText)} · 출력 오디오 ${formatCompactTokens(tot.outputAudio)} · 출력 텍스트 ${formatCompactTokens(tot.outputText)}',
                              style: TextStyle(color: p.muted, fontSize: 10.5, height: 1.35),
                            ),
                            const SizedBox(height: 4),
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    'Gemini 2.5 Flash Native Audio 유료 기준 (오디오 \$3/\$12 · 텍스트 \$0.50/\$2 per 1M tok)',
                                    style: TextStyle(color: p.dim, fontSize: 10),
                                  ),
                                ),
                                TextButton.icon(
                                  key: const Key('settings-gemini-usage-link-btn'),
                                  style: TextButton.styleFrom(
                                    visualDensity: VisualDensity.compact,
                                    padding: const EdgeInsets.symmetric(horizontal: 6),
                                    minimumSize: Size.zero,
                                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                                  ),
                                  onPressed: () => GithubAuthClient(c.liveTransport).openExternalUrl(GeminiUsageTracker.kAiStudioUsageUrl),
                                  icon: const Icon(Icons.open_in_new_rounded, size: 12),
                                  label: const Text('AI Studio 사용량', style: TextStyle(fontSize: 10.5)),
                                ),
                              ],
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '활성화 방법: Google AI Studio에서 본인 Gemini API 키를 발급받아 위 입력창에 저장하세요. 키는 이 기기의 OS 보안 저장소(Keychain/Keystore)에만 저장되며 로그·URL·릴레이 서버에 영구 저장되지 않습니다.',
                    key: const Key('settings-gemini-key-guide'),
                    style: TextStyle(color: p.dim, fontSize: 11, height: 1.4),
                  ),
                ],
              );
            },
          ),
        ),
        Center(
          child: Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('Gild v$kAppVersion', style: TextStyle(color: p.dim, fontSize: 11.5, fontWeight: FontWeight.w600)),
          ),
        ),
      ],
    );
  }
}
