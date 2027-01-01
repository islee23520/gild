import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/state_diff.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/factory_audit_card.dart';
import 'package:herdr_chat_mobile/src/widgets/git_diff_config_tabs.dart';

class _SubmoduleTestTransport extends DemoHerdrTransport {
  final List<String> gitQueries = <String>[];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery.startsWith('/api/git?')) {
      gitQueries.add(pathWithQuery);
      final uri = Uri.parse('http://local$pathWithQuery');
      final sub = uri.queryParameters['subRepo'] ?? '';
      if (sub == 'libs/core') {
        return {
          'isRepo': true,
          'root': '/work/super/libs/core',
          'repoName': 'core',
          'branch': 'main',
          'headHash': 'abcdef123456',
          'dirtyCount': 1,
          'commits': [
            {
              'graphOnly': false,
              'hash': 'abcdef1',
              'fullHash': 'abcdef123456',
              'parents': <String>[],
              'head': true,
              'refs': ['HEAD → main'],
              'refItems': [
                {'kind': 'branch', 'name': 'main', 'head': true},
              ],
              'author': 'Dev',
              'date': '2027-01-01',
              'subject': 'submodule core commit',
            },
          ],
          'worktrees': const [],
          'submodules': const [],
          'prs': const [],
          'issues': const [],
        };
      }
      return {
        'isRepo': true,
        'root': '/work/super',
        'repoName': 'super',
        'branch': 'main',
        'headHash': '111111122222',
        'dirtyCount': 0,
        'commits': [
          {
            'graphOnly': false,
            'hash': '1111111',
            'fullHash': '111111122222',
            'parents': <String>[],
            'head': true,
            'refs': ['HEAD → main'],
            'refItems': [
              {'kind': 'branch', 'name': 'main', 'head': true},
            ],
            'author': 'Dev',
            'date': '2027-01-01',
            'subject': 'root super commit',
          },
        ],
        'worktrees': const [],
        'submodules': [
          {
            'name': 'libs/core',
            'relPath': 'libs/core',
            'path': '/work/super/libs/core',
            'head': 'abcdef1',
            'status': 'modified',
            'branch': 'main',
            'dirty': 1,
            'isSubmodule': true,
          },
          {
            'name': 'vendor/uninit',
            'relPath': 'vendor/uninit',
            'path': '/work/super/vendor/uninit',
            'head': '0000000',
            'status': 'uninitialized',
            'branch': '',
            'dirty': 0,
            'isSubmodule': true,
          },
        ],
        'prs': const [],
        'issues': const [],
      };
    }
    return super.getJson(profile, pathWithQuery);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('GitInspectorTab renders VS Code style submodule switcher & cards and switches repos cleanly', (tester) async {
    final transport = _SubmoduleTestTransport();
    final ctrl = HerdrAppController(demoTransport: transport);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);
    await ctrl.refreshSidePanels();

    expect(ctrl.gitState.submodules.length, 2);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: AnimatedBuilder(
          animation: ctrl,
          builder: (_, _) => GitInspectorTab(controller: ctrl, onCloseDrawer: () {}),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('git-submodules-switcher')), findsOneWidget);
    expect(find.byKey(const Key('git-repo-root-chip')), findsOneWidget);
    expect(find.byKey(const ValueKey('git-sm-chip-libs/core')), findsOneWidget);
    expect(find.text('서브모듈 (2)'), findsOneWidget);
    expect(find.textContaining('root super commit'), findsOneWidget);

    // Tap Submodules tab to inspect VS Code-style submodule cards
    await tester.tap(find.text('서브모듈 (2)'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('git-sm-card-libs/core')), findsOneWidget);
    expect(find.byKey(const ValueKey('git-sm-card-vendor/uninit')), findsOneWidget);

    // Switch into libs/core submodule -> reloads Graph with subRepo=libs/core
    await tester.tap(find.text('보기'));
    await tester.pumpAndSettle();
    expect(ctrl.selectedGitSubmodule, 'libs/core');
    expect(transport.gitQueries.any((q) => q.contains('subRepo=libs%2Fcore')), isTrue);
    expect(find.textContaining('submodule core commit'), findsOneWidget);

    // Switch back to root repository
    await tester.tap(find.byKey(const Key('git-repo-root-chip')));
    await tester.pumpAndSettle();
    expect(ctrl.selectedGitSubmodule, '');
    expect(find.textContaining('root super commit'), findsOneWidget);
  });

  testWidgets('FactoryAuditCard renders remoteUnavailable cleanly without red error text', (tester) async {
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: FactoryAuditCard(
          loadAudit: () async => {
            'ok': true,
            'remoteUnavailable': true,
            'machine': 'windows',
            'repoName': 'remote-repo',
            'summary': const {'pass': 0, 'warn': 0, 'missing': 0, 'ask': 0, 'problem': 0, 'total': 9},
            'rows': const [],
            'factory': const {'present': false, 'roles': [], 'workflows': []},
          },
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.text('Gild Repo Health'), findsOneWidget);
    expect(find.textContaining('원격 머신(windows)'), findsOneWidget);
    expect(find.textContaining('HttpException'), findsNothing);
    expect(GitRepoState.fromJson(const {'isRepo': true, 'submodules': [{'relPath': 'a'}]}).submodules.length, 1);

    // R5-M03: sidePanelsSignature invalidates when submodule dirty/status/head changes even with same count
    final gClean = GitRepoState.fromJson(const {
      'isRepo': true,
      'root': '/work/super',
      'branch': 'main',
      'submodules': [{'relPath': 'libs/core', 'head': '1111111', 'branch': 'main', 'status': 'clean', 'dirty': 0}],
    });
    final gDirty = GitRepoState.fromJson(const {
      'isRepo': true,
      'root': '/work/super',
      'branch': 'main',
      'submodules': [{'relPath': 'libs/core', 'head': '1111111', 'branch': 'main', 'status': 'modified', 'dirty': 2}],
    });
    final sig1 = sidePanelsSignature(
      gitState: gClean,
      dagState: const DagWorkspaceState(),
      diffFiles: const [],
      configFields: const [],
      slashCommands: const [],
      workspaceFiles: const [],
    );
    final sig2 = sidePanelsSignature(
      gitState: gDirty,
      dagState: const DagWorkspaceState(),
      diffFiles: const [],
      configFields: const [],
      slashCommands: const [],
      workspaceFiles: const [],
    );
    expect(sig1, isNot(sig2));
  });
}
