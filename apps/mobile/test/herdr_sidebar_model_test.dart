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
}
