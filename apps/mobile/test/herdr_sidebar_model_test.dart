import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/herdr_sidebar_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';

TerminalSession _mk(
  String addr, {
  String? machine,
  String workspace = '',
  String title = '',
  String status = 'idle',
  String cwd = '',
}) =>
    TerminalSession(
      address: addr,
      machine: machine,
      name: addr,
      workspace: workspace,
      sessionTitle: title,
      cwd: cwd,
      provider: 'agy',
      status: status,
      isAgent: true,
    );

void main() {
  test('buildMobileSpacesModel collapses multi-agent space into one Space row per machine', () {
    final sessions = [
      _mk('mac/t1', machine: 'mac', workspace: 'alpha-app', title: 'PR #2085', status: 'blocked', cwd: '/w/alpha'),
      _mk('mac/t2', machine: 'mac', workspace: 'alpha-app', title: 'Maintainer', status: 'done', cwd: '/w/alpha'),
      _mk('t5', machine: null, workspace: 'herdr-chat-layout', title: 'Sidebar', status: 'working', cwd: '/w/hcl'),
    ];
    final groups = buildMobileSpacesModel(
      machines: const [MachineInfo(name: null, label: 'local', status: 'ready'), MachineInfo(name: 'mac', label: 'mac', status: 'ready')],
      sessions: sessions,
      localLabel: 'local',
      activeAddress: 't5',
    );
    expect(groups.length, 2);
    expect(groups[0].label, 'local');
    expect(groups[0].spaces.length, 1);
    expect(groups[0].spaces.first.name, 'herdr-chat-layout');
    expect(groups[1].label, 'mac');
    expect(groups[1].spaces.length, 1);
    expect(groups[1].spaces.first.sessions.length, 2);
    expect(groups[1].spaces.first.hasBlocked, isTrue);
  });

  test('buildMobileAgentsModel separates Priority sections and Grouped-by-space mode', () {
    final sessions = [
      _mk('mac/t1', machine: 'mac', workspace: 'alpha', title: 'Approve PR', status: 'blocked'),
      _mk('t2', workspace: 'hcl', title: 'Sidebar', status: 'working'),
      _mk('t3', workspace: 'hcl', title: 'Done work', status: 'done'),
    ];
    final prio = buildMobileAgentsModel(sessions: sessions, groupedBySpace: false);
    expect(prio.map((g) => g.label).toList(), ['Needs you', 'Working', 'Done']);
    expect(prio.first.items.first.address, 'mac/t1');

    final grouped = buildMobileAgentsModel(sessions: sessions, groupedBySpace: true);
    expect(grouped.length, 2);
    expect(grouped.firstWhere((g) => g.label == 'hcl').items.length, 2);
  });

  test('buildMobileSpacesModel and buildMobileAgentsModel exclude subagents and internal bridge sessions', () {
    final sessions = [
      _mk('t1', workspace: 'gild', title: 'Main AGY', status: 'working'),
      const TerminalSession(
        address: 't1m3',
        name: 'codex-revie-eb26e3',
        workspace: 'gild',
        provider: 'codex',
        status: 'working',
        isAgent: true,
        isSubAgent: true,
      ),
      const TerminalSession(
        address: 'linuxbox/t9f',
        name: 'voice-bridge',
        workspace: 'voice-bridge',
        provider: 'agy',
        status: 'idle',
        isAgent: true,
        isDoriInternal: true,
      ),
    ];

    final spaces = buildMobileSpacesModel(machines: const [], sessions: sessions, localLabel: 'This Mac');
    final allSpaceAddrs = spaces.expand((m) => m.spaces).expand((sp) => sp.sessions).map((s) => s.address).toList();
    expect(allSpaceAddrs, ['t1']);

    final agents = buildMobileAgentsModel(sessions: sessions, groupedBySpace: false);
    final allAgentAddrs = agents.expand((g) => g.items).map((s) => s.address).toList();
    expect(allAgentAddrs, ['t1']);
  });

  test('Desktop-assigned tabLabel and displayName take priority over sessionTitle and never leak persona names', () {
    const tabNamed = TerminalSession(
      address: 'win/t2mw',
      name: 'agy',
      workspace: 'seoul-dengoku',
      tabLabel: '캐릭터 만들기',
      displayName: 'seoul-dengoku',
      sessionTitle: 'DirectBot 프로젝트 인계 작업 수행',
      provider: 'agy',
      isAgent: true,
    );
    expect(tabNamed.effectiveName, '캐릭터 만들기');
    expect(resolveMobileAgentDetail(tabNamed), '캐릭터 만들기');
    expect(formatMobileSessionHeadline(tabNamed), '캐릭터 만들기 · #seoul-dengoku');
    expect(formatMobileFocusLabel(tabNamed, prefixSpaceHash: true), '캐릭터 만들기');

    const overrideNamed = TerminalSession(
      address: 'mac/t1jz',
      name: 'agy',
      workspace: 'agy-omo-plugins',
      tabLabel: 'Antigravity',
      displayName: '플러그인 개선 작업',
      sessionTitle: 'Review migration strategy',
      provider: 'agy',
      isAgent: true,
    );
    expect(overrideNamed.effectiveName, '플러그인 개선 작업');
    expect(resolveMobileAgentDetail(overrideNamed), '플러그인 개선 작업');
    expect(formatMobileSessionHeadline(overrideNamed), '플러그인 개선 작업 · #agy-omo-plugins');
    expect(formatMobileFocusLabel(overrideNamed), '플러그인 개선 작업');

    const genericSession = TerminalSession(
      address: 'mac/t1m1',
      name: 'agy',
      workspace: 'gild',
      tabLabel: 'Antigravity',
      displayName: 'gild',
      sessionTitle: 'Fix terminal latency',
      provider: 'agy',
      isAgent: true,
    );
    expect(resolveMobileAgentDetail(genericSession), 'Fix terminal latency');
    expect(formatMobileSessionHeadline(genericSession), '#gild');
    expect(formatMobileFocusLabel(genericSession, prefixSpaceHash: true), '#gild');

    // Specific tabLabel beats stale displayName consistently across effectiveName, sidebar detail, headline, and focus strips;
    // leading '#' is normalized before workspace comparison, and generic labels are aligned with Relay/Desktop.
    const staleOverride = TerminalSession(
      address: 'mac/t17',
      name: 'agy',
      workspace: 'project',
      tabLabel: 'Build UI',
      displayName: 'Old',
      provider: 'agy',
      isAgent: true,
    );
    expect(staleOverride.effectiveName, 'Build UI');
    expect(resolveMobileAgentDetail(staleOverride), 'Build UI');
    expect(formatMobileSessionHeadline(staleOverride), 'Build UI · #project');
    expect(formatMobileFocusLabel(staleOverride), 'Build UI');

    const disambigTab = TerminalSession(
      address: 'mac/t18',
      name: 'codex',
      workspace: 'project',
      tabLabel: 'Build UI',
      displayName: 'Build UI · Codex',
      provider: 'codex',
      isAgent: true,
    );
    expect(disambigTab.effectiveName, 'Build UI · Codex');
    expect(resolveMobileAgentDetail(disambigTab), 'Build UI · Codex');

    // Long (>32-char) tabLabel preserves relay's suffix-capped disambiguation instead of collapsing collisions.
    const longTabDisambig = TerminalSession(
      address: 'mac/t20',
      name: 'codex',
      workspace: 'app',
      tabLabel: 'Refactor core infrastructure widgets',
      displayName: 'Refactor core infrastructure · Codex',
      provider: 'codex',
      isAgent: true,
    );
    expect(longTabDisambig.effectiveName, 'Refactor core infrastructure · Codex');
    expect(resolveMobileAgentDetail(longTabDisambig), 'Refactor core infrastructure · Codex');

    const longTabNum = TerminalSession(
      address: 'mac/t21',
      name: 'agy',
      workspace: 'app',
      tabLabel: 'Refactor core infrastructure widgets',
      displayName: 'Refactor core infrastructure wi #100',
      provider: 'agy',
      isAgent: true,
    );
    expect(longTabNum.effectiveName, 'Refactor core infrastructure wi #100');

    const hashFallbackName = TerminalSession(
      address: 'mac/t22',
      name: '#raw-fallback',
      workspace: '',
      provider: 'agy',
      isAgent: true,
    );
    expect(hashFallbackName.effectiveName, 'raw-fallback');

    // Embedded ' · ' in tabLabel preserves numeric disambiguation (#100), while rejecting arbitrary suffixes / #0 / #1 / >36 chars.
    const dotTabNum = TerminalSession(
      address: 'mac/t23',
      name: 'agy',
      workspace: 'app',
      tabLabel: 'Build UI · API',
      displayName: 'Build UI · API #100',
      provider: 'agy',
      isAgent: true,
    );
    expect(dotTabNum.effectiveName, 'Build UI · API #100');

    for (final badDisp in const ['Build UI · Legacy', 'Build UI #0', 'Build UI #1', 'Build UI #2 but way over thirty-six characters']) {
      final s = TerminalSession(
        address: 'mac/t24',
        name: 'codex',
        workspace: 'app',
        tabLabel: 'Build UI',
        displayName: badDisp,
        provider: 'codex',
        isAgent: true,
      );
      expect(s.effectiveName, 'Build UI', reason: 'expected stale/invalid displayName "$badDisp" to be rejected');
    }

    const hashWsTab = TerminalSession(
      address: 'mac/t19',
      name: 'agy',
      workspace: 'project',
      tabLabel: '#project',
      displayName: 'project',
      sessionTitle: 'Refactor auth',
      provider: 'agy',
      isAgent: true,
    );
    expect(resolveMobileAgentDetail(hashWsTab), 'Refactor auth');
    expect(formatMobileSessionHeadline(hashWsTab), '#project');

    for (final gen in const [
      'Tab 2',
      'Session 1',
      'Agent',
      'Sub-agent',
      'claude-code',
      'shell',
      't17',
      '~',
      '/',
      r'C:\Windows\System32\pwsh.exe',
      'Resume conversation 12345678-1234-1234-1234-1234567890ab',
    ]) {
      expect(isGenericSessionLabel(gen, address: 'mac/t17'), isTrue, reason: 'expected generic: $gen');
    }
  });
}
