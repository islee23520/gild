import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/workspace_folder_memory.dart';

TerminalSession _sess(String addr, {String? machine, String workspace = '', String cwd = '', bool isDori = false}) =>
    TerminalSession(
      address: addr,
      machine: machine,
      name: addr,
      workspace: workspace,
      cwd: cwd,
      provider: 'agy',
      status: 'done',
      isAgent: true,
      isDori: isDori,
    );

void main() {
  test('resolveMobileWorkspaceFolder prefers non-home workspace cwd over home dir', () {
    final active = _sess('t1', workspace: 'demo-app', cwd: '/home/dev');
    final sibling = _sess('t2', workspace: 'demo-app', cwd: '/home/dev/workspace/demo-app');
    final resolved = resolveMobileWorkspaceFolder(
      activeSession: active,
      terminals: [active, sibling],
      machine: null,
    );
    expect(resolved, '/home/dev/workspace/demo-app');
  });

  test('saveWorkspaceFolder persists per-workspace and per-machine folders', () async {
    SharedPreferences.setMockInitialValues({});
    await saveWorkspaceFolder(machine: 'box-a', workspace: 'alpha', cwd: '/srv/work/alpha');
    final loaded = await loadSavedWorkspaceFolders();
    expect(
      resolveMobileWorkspaceFolder(terminals: const [], machine: 'box-a', workspace: 'alpha', saved: loaded),
      '/srv/work/alpha',
    );
    expect(
      resolveMobileWorkspaceFolder(terminals: const [], machine: 'box-a', saved: loaded),
      '/srv/work/alpha',
    );
    expect(
      resolveMobileWorkspaceFolder(terminals: const [], machine: 'box-b', saved: loaded),
      '',
    );
  });

  test('workspaceFolderOptionsForMachine deduplicates paths per machine', () {
    final t1 = _sess('t1', machine: 'box-a', workspace: 'proj', cwd: '/work/proj');
    final t2 = _sess('t2', machine: 'box-a', workspace: 'proj', cwd: '/work/proj/');
    final t3 = _sess('t3', machine: 'box-b', workspace: 'other', cwd: '/work/other');
    final opts = workspaceFolderOptionsForMachine(terminals: [t1, t2, t3], machine: 'box-a');
    expect(opts.length, 1);
    expect(opts.first.cwd, '/work/proj');
    expect(opts.first.label, 'proj');
  });
}
