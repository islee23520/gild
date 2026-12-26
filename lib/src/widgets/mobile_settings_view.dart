import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../input_keys.dart';
import '../theme.dart';
import 'connection_sheet.dart';
import 'dori_avatar_badge.dart';
import 'keybar_settings_sheet.dart';
import 'machines_status_page.dart';
import 'main_agent_icon_picker.dart';

/// Dedicated bottom-nav Settings view for app-wide theme, typography, connection,
/// notifications, and icon preferences (persisted immediately via SharedPreferences).
class MobileSettingsView extends StatelessWidget {
  const MobileSettingsView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = controller;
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
          '머신 · 메시 연결 상태 (Doriterm)',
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
                      Text('doriface-host uplink, 피어 상태, 트래픽 및 페어링 기기 보기', style: TextStyle(color: p.muted, fontSize: 11.5)),
                    ],
                  ),
                ),
                Icon(Icons.chevron_right_rounded, color: p.dim),
              ],
            ),
          ),
        ),
        section(
          '화면 테마 (기기별 독립 설정)',
          Row(
            children: [
              modeChip('system', '시스템', Icons.brightness_auto_rounded, ThemeMode.system),
              const SizedBox(width: 8),
              modeChip('dark', '다크', Icons.dark_mode_rounded, ThemeMode.dark),
              const SizedBox(width: 8),
              modeChip('light', '라이트', Icons.light_mode_rounded, ThemeMode.light),
            ],
          ),
        ),
        section(
          '입력 · 키 · 보조키 설정 (Ovis · Herdr)',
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
                  '프리셋: ${const {'agent': '오비스/허더 기본', 'dev': '코딩·기호 확장', 'compact': '미니멀', 'custom': '사용자 지정'}[detectAuxPresetId(c.terminalAuxKeyIds)]}',
                  style: TextStyle(color: p.muted, fontSize: 11.5),
                ),
                trailing: TextButton(onPressed: () => showKeybarSettingsSheet(context, c), child: const Text('편집')),
              ),
            ],
          ),
        ),
        section(
          '글자 크기 · 터미널 배율',
          Column(
            children: [
              Row(
                children: [
                  Expanded(child: Text('채팅 배율 (${(c.chatTextScale * 100).round()}%)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                  IconButton(onPressed: () => c.setChatTextScale(c.chatTextScale - 0.1), icon: Icon(Icons.remove_circle_outline_rounded, size: 20, color: p.muted)),
                  IconButton(onPressed: () => c.setChatTextScale(c.chatTextScale + 0.1), icon: Icon(Icons.add_circle_outline_rounded, size: 20, color: p.accent)),
                ],
              ),
              Divider(height: 12, color: p.border),
              Row(
                children: [
                  Expanded(child: Text('터미널 기본 글자 (${c.terminalFontSize.toStringAsFixed(1)} px)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                  IconButton(onPressed: () => c.setTerminalFontSize(c.terminalFontSize - 1.0), icon: Icon(Icons.remove_circle_outline_rounded, size: 20, color: p.muted)),
                  IconButton(onPressed: () => c.setTerminalFontSize(c.terminalFontSize + 1.0), icon: Icon(Icons.add_circle_outline_rounded, size: 20, color: p.accent)),
                ],
              ),
            ],
          ),
        ),
        section(
          '연결 · 계정 · 릴레이',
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
        ),
        section(
          'Direct Bot 아이콘 · 알림',
          Column(
            children: [
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: DoriAvatarBadge(controller: c, size: 34, showStatusDot: c.doriInfo != null),
                title: Text('메인 아이콘 스타일', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w600)),
                subtitle: Text('데스크탑 gonow 아바타 자동 동기화 · 보조 프리셋 변경', style: TextStyle(color: p.muted, fontSize: 11.5)),
                trailing: TextButton(onPressed: () => showMainAgentIconSheet(context, c), child: const Text('변경')),
              ),
              Divider(height: 12, color: p.border),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('에이전트 알림 (승인 대기 · 완료)', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                subtitle: Text('작업 완료 및 응답 필요 시 알림 표시', style: TextStyle(color: p.muted, fontSize: 11.5)),
                value: c.alertsEnabled,
                onChanged: (_) => c.toggleAlerts(),
              ),
            ],
          ),
        ),
        Center(
          child: Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('gonow v0.2.6', style: TextStyle(color: p.dim, fontSize: 11.5, fontWeight: FontWeight.w600)),
          ),
        ),
      ],
    );
  }
}
