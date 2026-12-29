import 'dart:async';
import 'dart:convert';
import 'api_client.dart';
import 'main_agent_icon.dart';
import 'models.dart';

class DemoHerdrTransport implements HerdrTransport {
  final List<Map<String, dynamic>> _agentTurns = [
    {'role': 'user', 'text': '모바일 네이티브 앱에서 멀티머신 세션, 벡터 베지어 Git 그래프, 실시간 DAG 탭을 보여줘', 'at': '16:00'},
    {
      'role': 'agent', 'model': 'Gemini Carbon (High)', 'at': '16:01', 'workSummary': '3 reads · 2 edits · 1 command',
      'work': [
        {'name': 'read_file', 'summary': 'layouts/chat.json', 'category': 'read'},
        {'name': 'edit_file', 'summary': 'lib/src/home_screen.dart', 'category': 'edit'},
        {'name': 'run_command', 'summary': 'flutter test', 'category': 'command'},
      ],
      'text': '### 준비 완료 (`v0.0.2`)\n\n상단 **게이트웨이 연결** 버튼을 눌러 Tailscale 또는 로컬 `herdr-chat-mobile` 게이트웨이(`4178`)에 연결하면 실시간 `herdr-core (hc)` 머신과 즉시 동기화됩니다.\n\n| 영역 | 상태 |\n| --- | --- |\n| 통합 하단 스테이터스 바 | Chat · Term 공통 하단 (`dag 1`) |\n| 우측 인스펙터 | 홈 · DAG · Git 베지어 · Config · Diff |\n',
    },
  ];

  final List<Map<String, dynamic>> _doriTurns = [
    {'role': 'user', 'source': 'direct', 'sender': 'You', 'text': '오늘 배포 체크리스트 요약해줘', 'at': '2026-12-24T07:00:00Z'},
    {'role': 'agent', 'source': 'direct', 'sender': 'Direct Bot', 'text': 'v0.0.2 태그 및 모바일 게이트웨이 테스트가 모두 그린입니다.', 'at': '2026-12-24T07:00:10Z'},
    {
      'role': 'user', 'source': 'slack', 'channel': 'C001REL', 'channelName': '#release-ops', 'thread': '1735023600.100',
      'threadTime': '12/24 16:00', 'threadRootText': 'v0.0.2 모바일 릴리스 점검 스레드', 'sender': 'Alex',
      'threadKey': 'slack|C001REL|1735023600.100', 'external': true, 'at': '2026-12-24T07:01:00Z',
      'text': '@DirectBot Android APK와 iOS 빌드 상태 공유 부탁드립니다.',
    },
  ];

  String _selectedModel = 'Gemini Carbon (High)';
  String _mainAgentIcon = kDefaultMainAgentIcon;
  bool _failedCleared = false;
  int _userAvatarVersion = 0;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final uri = Uri.parse('http://demo.local$pathWithQuery');
    switch (uri.path) {
      case '/api/health':
        return {
          'ok': true,
          'version': '0.0.2',
          'demo': true,
          'voiceLive': {'geminiLive': true, 'hostAgyStream': true, 'defaultMode': 'gemini'},
        };
      case '/api/user-avatar/meta':
        return {'ok': true, 'hasCustom': _userAvatarVersion > 0, 'version': _userAvatarVersion};
      case '/api/state':
        return {
          'version': '0.0.2',
          'machines': [
            {'name': null, 'label': 'This machine (demo)', 'status': 'ready'},
            {'name': 'workstation-a', 'label': 'workstation-a', 'status': 'ready'},
          ],
          'dori': {'detected': true, 'address': 'dori://local', 'label': 'Direct Bot'},
          'terminals': [
            {
              'address': 't1', 'name': 'Antigravity', 'workspace': 'herdr-chat-mobile', 'cwd': '~/workspace/herdr-chat-mobile',
              'provider': 'agy', 'status': 'working', 'isAgent': true, 'isSubAgent': false,
              'children': [
                {'address': 't2', 'name': 'Codex Reviewer', 'workspace': 'herdr-chat-mobile', 'provider': 'codex', 'status': 'idle', 'parent': 't1', 'isAgent': true, 'isSubAgent': true},
              ],
            },
            {'address': 'workstation-a/t5', 'machine': 'workstation-a', 'name': 'OmO Worker', 'workspace': 'core-service', 'cwd': '~/workspace/core-service', 'provider': 'omo', 'status': 'blocked', 'isAgent': true, 'isSubAgent': false, 'children': []},
            {'address': 't9', 'name': 'bash', 'workspace': 'ops-shell', 'cwd': '~/workspace/ops-shell', 'provider': 'generic', 'status': 'idle', 'isAgent': false, 'isSubAgent': false, 'children': []},
          ],
          'prefs': {'theme': 'system', 'verbose': true, 'mainAgentIcon': _mainAgentIcon},
        };
      case '/api/chat':
        final addr = uri.queryParameters['address'] ?? 't1';
        if (addr.startsWith('dori://')) {
          return {
            'terminal': {'address': addr, 'name': 'Direct Bot', 'isDori': true, 'isAgent': true, 'status': 'idle'},
            'turns': _doriTurns,
            'threads': [
              {
                'key': 'slack|C001REL|1735023600.100', 'source': 'slack', 'channel': 'C001REL', 'channelName': '#release-ops',
                'thread': '1735023600.100', 'threadTime': '12/24 16:00', 'topic': 'v0.0.2 모바일 릴리스 점검 스레드',
                'rootAuthor': 'Alex', 'participants': ['Alex', 'Direct Bot'], 'externalCount': 1, 'followupCount': 0,
                'lastPreview': 'Android APK와 iOS 빌드 상태 공유 부탁드립니다.',
              },
            ],
            'usingNative': true,
          };
        }
        return {
          'terminal': {'address': addr, 'name': 'Antigravity', 'workspace': 'herdr-chat-mobile', 'provider': 'agy', 'status': addr.contains('t5') ? 'blocked' : 'working', 'isAgent': addr != 't9'},
          'usingNative': addr != 't9',
          'turns': _agentTurns,
          'rawScreen': r'$ flutter test' '\n00:02 +8: All tests passed!\n> ',
          'pendingPrompt': addr.contains('t5')
              ? {
                  'kind': 'questions', 'title': '배포 타겟 환경을 선택해 주세요',
                  'options': [
                    {'index': 1, 'label': '(Recommended) Tailscale 프라이빗 게이트웨이', 'recommended': true, 'keys': ['1', 'enter']},
                    {'index': 2, 'label': '로컬 LAN 직접 연결', 'recommended': false, 'keys': ['2', 'enter']},
                  ],
                }
              : null,
          'native': {
            'provider': 'agy', 'model': _selectedModel, 'cycleMode': 'accept-edits', 'ctxPct': 34.2, 'ulwArmed': true, 'keywords': ['ULW'],
            'quotas': [{'label': 'G5h', 'pct': 86, 'reset': '41m'}, {'label': 'G7d', 'pct': 74, 'reset': '4d12h'}, {'label': 'codex 7d', 'pct': 81, 'reset': '3d20h'}],
            'goal': {'id': 'G001', 'done': 3, 'total': 5}, 'mem': {'name': 'herdr-chat-mobile', 'age': '2m'},
            'activeTodoPreview': 'Verify Android APK & iOS native build',
            'todos': [{'title': '모바일 전용 hc 게이트웨이 구현', 'status': 'done'}, {'title': '벡터 베지어 Git 그래프 & DAG 탭 연동', 'status': 'in_progress'}],
            'todoDone': 1, 'todoTotal': 2,
            'hcLanes': [{'name': 'Codex Reviewer', 'address': 't2', 'model': 'gpt-6.2-sol', 'status': 'idle'}],
            'artifacts': [{'name': 'CHANGELOG.md', 'path': '/demo/CHANGELOG.md', 'kind': 'markdown'}],
          },
        };
      case '/api/git':
        final curOnly = uri.queryParameters['scope'] == 'current';
        final showRem = uri.queryParameters['remotes'] != '0';
        List<Map<String, dynamic>> filterRem(List<Map<String, dynamic>> items) =>
            showRem ? items : items.where((r) => r['kind'] != 'remote').toList();
        return {
          'isRepo': true, 'branch': 'main', 'headHash': 'a2847d2f10900001', 'dirtyCount': 2, 'ahead': 1, 'behind': 0,
          'commits': [
            {
              'hash': 'a2847d2', 'fullHash': 'a2847d2f10900001', 'parents': ['5b98709e10900002', 'c41e90ab10900003'],
              'head': true, 'time': 1766559600, 'date': '2026-12-24', 'author': 'dev',
              'subject': 'release: v0.0.2 vector cubic-bezier Git graph & Swarm x DAG tab',
              'refItems': filterRem([
                {'kind': 'branch', 'name': 'main', 'head': true},
                {'kind': 'remote', 'name': 'origin/main', 'head': false},
                {'kind': 'tag', 'name': 'v0.0.2', 'head': false},
              ]),
            },
            if (!curOnly)
              {
                'hash': 'e9014bc', 'fullHash': 'e9014bcd10900005', 'parents': ['c41e90ab10900003'],
                'head': false, 'time': 1766558800, 'date': '2026-12-24', 'author': 'dev',
                'subject': 'wip(dag): wave connector bezier preview',
                'refItems': filterRem([{'kind': 'branch', 'name': 'feat/dag-preview', 'head': false}]),
              },
            {
              'hash': 'c41e90a', 'fullHash': 'c41e90ab10900003', 'parents': ['1f03b77d10900004'],
              'head': false, 'time': 1766557900, 'date': '2026-12-24', 'author': 'dev',
              'subject': 'feat(git): topological multi-lane layout & ref pills',
              'refItems': filterRem([
                {'kind': 'branch', 'name': 'feat/git-graph', 'head': false},
                {'kind': 'remote', 'name': 'origin/feat/git-graph', 'head': false},
              ]),
            },
            {
              'hash': '5b98709', 'fullHash': '5b98709e10900002', 'parents': ['1f03b77d10900004'],
              'head': false, 'time': 1766556400, 'date': '2026-12-24', 'author': 'dev',
              'subject': 'feat(overview): right-sidebar home tab & Slack hub', 'refItems': const <Map<String, dynamic>>[],
            },
            {
              'hash': '1f03b77', 'fullHash': '1f03b77d10900004', 'parents': const <String>[],
              'head': false, 'time': 1766552000, 'date': '2026-12-24', 'author': 'dev',
              'subject': 'release: v0.0.1 initial mobile client & gateway',
              'refItems': const [
                {'kind': 'tag', 'name': 'v0.0.1', 'head': false},
              ],
            },
          ],
          'worktrees': [{'path': '~/workspace/herdr-chat-mobile', 'branch': 'main', 'head': 'a2847d2'}],
          'prs': [{'number': 14, 'title': 'feat(mobile): vector Git graph & Swarm x DAG tab', 'state': 'OPEN', 'author': 'dev', 'headRefName': 'feat/git-graph'}],
          'issues': [{'number': 5, 'title': 'Support offline preview before pairing', 'state': 'OPEN', 'author': 'dev'}],
        };
      case '/api/git/commit':
        final sha = uri.queryParameters['sha'] ?? 'a2847d2';
        return {
          'hash': sha, 'author': 'dev', 'date': '2026-12-24',
          'message': 'release: v0.0.2 vector cubic-bezier Git graph & Swarm x DAG tab',
          'statLines': [' lib/src/git_lanes.dart | 136 ++++', ' lib/src/widgets/git_graph_painter.dart | 182 ++++', ' lib/src/widgets/dag_inspector_tab.dart | 178 ++++'],
        };
      case '/api/dags':
        final nodes = <Map<String, dynamic>>[
          {'id': 'gateway-probes', 'wave': 1, 'status': 'completed', 'route': 'deep-low', 'model': 'gpt-6.2-sol', 'mode': 'hc_lane', 'laneAddress': 't2', 'deps': const <String>[], 'elapsedSec': 18.4, 'preview': 'gateway 4/4 tests passed'},
          {'id': 'flutter-vector-ui', 'wave': 1, 'status': 'completed', 'route': 'visual-engineering', 'model': 'Gemini Carbon (High)', 'mode': 'agent', 'deps': const <String>[], 'cached': true, 'elapsedSec': 24.1, 'preview': 'CustomPainter cubic-bezier Git & DAG ready'},
          {'id': 'native-release-verify', 'wave': 2, 'status': 'running', 'route': 'omo-native-qa-executor', 'model': 'Gemini Neon (High)', 'mode': 'swarm', 'channel': 'release-qa', 'deps': const ['gateway-probes', 'flutter-vector-ui'], 'elapsedSec': 9.2, 'preview': 'Running flutter test & APK build'},
          if (!_failedCleared)
            {'id': 'optional-bench', 'wave': 2, 'status': 'failed', 'route': 'quick', 'model': 'Gemini Neon (Medium)', 'mode': 'agent', 'deps': const ['gateway-probes'], 'elapsedSec': 3.1, 'error': 'Cached benchmark timeout (retryable)'},
        ];
        return {
          'root': '~/workspace/herdr-chat-mobile', 'activeCount': 1,
          'runs': [
            {
              'key': 'herdr-wave2-parity', 'name': 'Swarm × DAG Wave 2 Parity', 'kind': 'dag', 'status': 'running',
              'updatedAt': '2026-12-24 16:45:00', 'total': nodes.length,
              'counts': {'running': 1, 'completed': 2, 'failed': _failedCleared ? 0 : 1, 'pending': 0, 'skipped': 0},
              'nodes': nodes,
            },
          ],
          'library': [
            {'name': 'mobile-release-verify', 'description': 'Gateway tests + Flutter analyze/test + APK/iOS build', 'nodeCount': 3, 'scriptPath': ''},
          ],
        };
      case '/api/diff':
        return {
          'isRepo': true,
          'files': [{'path': 'lib/src/home_screen.dart', 'status': 'M', 'additions': 42, 'deletions': 4, 'patch': '@@ -1,4 +1,8 @@\n+import \'widgets/bottom_status_bar.dart\';\n // Unified bottom statusline'}],
        };
      case '/api/files':
        return {'files': ['lib/main.dart', 'lib/src/git_lanes.dart', 'lib/src/widgets/dag_inspector_tab.dart', 'pubspec.yaml']};
      case '/api/slash':
        return {'commands': [{'name': '/goal', 'description': 'Run durable goal loop'}, {'name': '/plan', 'description': 'Create implementation plan'}, {'name': '/swarm', 'description': 'Coordinate multi-agent swarm'}, {'name': '/run-workflow', 'description': 'Execute dynamic DAG workflow'}]};
      case '/api/config':
        return {
          'provider': 'agy',
          'fields': [
            {'key': 'model', 'label': 'Model', 'value': _selectedModel, 'options': ['Gemini Carbon (High)', 'Gemini Neon (High)', 'Orchestrator (Carbon)']},
            {'key': 'agentMode', 'label': 'Agent Mode', 'value': 'accept-edits', 'options': ['accept-edits', 'plan', 'ask']},
          ],
        };
      case '/api/artifact':
        return {'ok': true, 'content': '# herdr-chat-mobile v0.0.2\n\n- Vector cubic-bezier Git graph\n- Live Swarm × DAG inspector tab\n'};
      case '/api/sessions/history':
        final prov = (uri.queryParameters['provider'] ?? 'all').toLowerCase();
        final reqMach = (uri.queryParameters['machine'] ?? '').trim();
        final now = DateTime.now();
        final all = <Map<String, dynamic>>[
          {
            'id': '11111111-2222-4333-8444-555555555555',
            'provider': 'agy',
            'title': 'AGY 모바일 터미널 개선',
            'cwd': '~/workspace/herdr-chat-mobile',
            'spaceName': 'herdr-chat-mobile',
            'machine': null,
            'machineName': 'This machine (demo)',
            'isLocal': true,
            'liveAddress': 't1',
            'liveStatus': 'working',
            'time': now.subtract(const Duration(minutes: 12)).millisecondsSinceEpoch,
          },
          {
            'id': '22222222-3333-4444-8555-666666666666',
            'provider': 'codex',
            'title': 'Codex 게이트웨이 리뷰',
            'cwd': '~/workspace/herdr-chat-mobile',
            'spaceName': 'herdr-chat-mobile',
            'machine': null,
            'machineName': 'This machine (demo)',
            'isLocal': true,
            'liveAddress': '',
            'liveStatus': '',
            'time': now.subtract(const Duration(hours: 2)).millisecondsSinceEpoch,
          },
          {
            'id': '55555555-6666-4777-8888-999999999999',
            'provider': 'omo',
            'title': 'OmO 자동화 파이프라인 점검',
            'cwd': '~/workspace/herdr-chat-mobile',
            'spaceName': 'herdr-chat-mobile',
            'machine': null,
            'machineName': 'This machine (demo)',
            'isLocal': true,
            'liveAddress': '',
            'liveStatus': '',
            'sessionFile': '/demo/.omo/sessions/55555555.jsonl',
            'time': now.subtract(const Duration(minutes: 25)).millisecondsSinceEpoch,
          },
          {
            'id': '44444444-5555-4666-8777-888888888888',
            'provider': 'agy',
            'title': 'Core Service 배포 점검',
            'cwd': '~/workspace/core-service',
            'spaceName': 'core-service',
            'machine': 'workstation-a',
            'machineName': 'workstation-a',
            'isLocal': false,
            'liveAddress': 'workstation-a/t5',
            'liveStatus': 'blocked',
            'time': now.subtract(const Duration(minutes: 38)).millisecondsSinceEpoch,
          },
          {
            'id': '33333333-4444-4555-8666-777777777777',
            'provider': 'claude',
            'title': 'Claude 문서 정리',
            'cwd': '~/workspace/herdr-chat-layout',
            'spaceName': 'herdr-chat-layout',
            'machine': 'workstation-a',
            'machineName': 'workstation-a',
            'isLocal': false,
            'liveAddress': '',
            'liveStatus': '',
            'time': now.subtract(const Duration(hours: 5)).millisecondsSinceEpoch,
          },
          {
            'id': '66666666-7777-4888-8999-aaaaaaaaaaaa',
            'provider': 'opencode',
            'title': 'OpenCode 리팩터링 세션',
            'cwd': '~/workspace/core-service',
            'spaceName': 'core-service',
            'machine': 'workstation-a',
            'machineName': 'workstation-a',
            'isLocal': false,
            'liveAddress': '',
            'liveStatus': '',
            'time': now.subtract(const Duration(hours: 3)).millisecondsSinceEpoch,
          },
        ];
        final isAll = reqMach.toLowerCase() == 'all';
        final byMachine = isAll
            ? all
            : (reqMach.isEmpty
                ? all.where((e) => e['machine'] == null).toList()
                : all.where((e) => e['machine'] == reqMach).toList());
        final items = prov == 'all' || prov.isEmpty
            ? byMachine
            : byMachine.where((e) => e['provider'] == prov).toList();
        return {
          'ok': true,
          if (isAll) 'machine': 'all',
          if (isAll)
            'machines': const [
              {'name': 'This machine (demo)', 'key': null, 'isLocal': true},
              {'name': 'workstation-a', 'key': 'workstation-a', 'isLocal': false},
            ],
          'items': items,
        };
      case '/api/machines/status':
        return {
          'ok': true, 'hcVersion': 'hc 0.1.23', 'hostVersion': 'doriface-host 0.1.109',
          'hostAvailable': true, 'meshAvailable': true, 'relayUrl': 'wss://relay.example.test',
          'uplink': {'state': 'up', 'since': DateTime.now().subtract(const Duration(hours: 4)).toIso8601String()},
          'todayTraffic': {'received': 125000000, 'sent': 24000000},
          'summary': {'total': 2, 'connected': 2, 'issues': 0, 'activeAgents': 2},
          'machines': [
            {'key': '__local__', 'label': 'local', 'isSelf': true, 'line': 'self', 'transport': 'Local', 'hcVersion': '0.1.23', 'spaces': ['herdr-chat-mobile'], 'agents': {'total': 1}},
            {'key': 'workstation-a', 'label': 'workstation-a', 'isSelf': false, 'line': 'connected', 'transport': 'Mesh E2EE', 'hcVersion': '0.1.23', 'received': 84000000, 'sent': 12000000, 'spaces': ['herdr-chat-layout'], 'agents': {'total': 1}},
          ],
          'devices': [{'id': 'DEV01', 'pairedAt': '2026-12-20T00:00:00Z', 'name': 'Mobile Browser'}],
          'revoked': const [],
        };
      case '/api/browser/state':
        return {
          'ok': true, 'available': true, 'scope': uri.queryParameters['scope'] ?? 'global',
          'sessionName': (uri.queryParameters['scope'] ?? 'global') == 'global' ? 'gild-global' : 'gild-ws-demo',
          'url': 'https://example.com/', 'title': 'Example Domain', 'readOnly': false,
          'cdpUrl': 'ws://127.0.0.1:9222/devtools/browser/demo',
          'snapshotExcerpt': '- link "Learn more" [ref=e1]',
        };
      case '/api/browser/bookmarks':
        return {
          'ok': true,
          'pinned': const [{'folder': 'Pinned', 'title': 'Gild Docs', 'url': 'https://gild.islee.dev'}],
        };
      case '/api/remote-view/info':
        return {
          'ok': true, 'state': 'ready', 'code': 'ready', 'platform': 'linux',
          'transport': 'e2ee-frame-v1', 'supportedTransports': const ['e2ee-frame-v1'], 'signalingReady': false,
          'captureBackend': 'demo', 'inputAvailable': true, 'inputBackend': 'demo',
          'consent': const {'screenShareEnabled': true, 'remoteControlEnabled': true, 'hostAppInstalled': true},
          'displays': const [{'id': '0', 'name': 'Display 1', 'x': 0, 'y': 0, 'width': 1280, 'height': 800, 'primary': true}],
        };
      case '/api/remote-view/frame':
        if ((uri.queryParameters['machine'] ?? '') == 'locked-host') {
          return {
            'ok': false, 'code': 'consent_required', 'state': 'consent_required',
            'platform': 'darwin', 'transport': 'e2ee-frame-v1', 'supportedTransports': const ['e2ee-frame-v1'],
            'error': '호스트 머신에서 화면 공유가 비활성화되어 있습니다.',
            'setupHint': "GildHost.app 메뉴바에서 '이 Mac 화면 공유 허용'을 켜세요.",
            'setupCmd': 'gildd remote-view enable',
            'consent': const {'screenShareEnabled': false, 'remoteControlEnabled': false, 'hostAppInstalled': false},
          };
        }
        const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        final since = uri.queryParameters['sinceHash'] ?? '';
        const h = 'demo_frame_v1';
        return {
          'ok': true, 'state': 'ready', 'code': 'ready', 'changed': since != h, 'hash': h, 'mime': 'image/png',
          'transport': 'e2ee-frame-v1', 'supportedTransports': const ['e2ee-frame-v1'],
          'consent': const {'screenShareEnabled': true, 'remoteControlEnabled': true, 'hostAppInstalled': true},
          'width': 1280, 'height': 800, 'bytes': 68, 'displayId': uri.queryParameters['displayId'] ?? '0',
          'displays': const [{'id': '0', 'name': 'Display 1', 'x': 0, 'y': 0, 'width': 1280, 'height': 800, 'primary': true}],
          'platform': 'linux', 'captureBackend': 'demo', 'inputAvailable': true, 'inputBackend': 'demo',
          'capturedAt': DateTime.now().millisecondsSinceEpoch, 'latencyMs': 12,
          if (since != h) 'dataBase64': tinyPng,
        };
      default:
        return {'ok': true};
    }
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/send') {
      final addr = '${body['address'] ?? ''}', txt = '${body['text'] ?? ''}';
      if (addr.startsWith('dori://')) {
        _doriTurns.add({'role': 'user', 'source': 'direct', 'sender': 'You', 'text': txt, 'at': DateTime.now().toIso8601String()});
      } else {
        _agentTurns.add({'role': 'user', 'text': txt, 'at': 'now'});
      }
    } else if (path == '/api/config' && body['key'] == 'model') {
      _selectedModel = '${body['value']}';
    } else if (path == '/api/prefs' && body['mainAgentIcon'] is String) {
      _mainAgentIcon = normalizeMainAgentIconId('${body['mainAgentIcon']}');
    } else if (path == '/api/sessions/resume') {
      final mach = '${body['machine'] ?? ''}'.trim();
      final addr = mach == 'workstation-a' ? 'workstation-a/t5' : 't1';
      return {'ok': true, 'address': addr, 'provider': body['provider'] ?? 'agy', 'id': body['id'] ?? ''};
    } else if (path == '/api/dags/invalidate') {
      _failedCleared = true;
      return {'ok': true, 'removed': const ['optional-bench']};
    } else if (path == '/api/browser/action') {
      const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      final act = '${body['action'] ?? 'status'}';
      final sc = '${body['scope'] ?? 'global'}';
      final sess = sc == 'global' ? 'gild-global' : 'gild-${sc.replaceAll(':', '-')}';
      if (act == 'set-readonly') {
        return {'ok': true, 'scope': sc, 'sessionName': sess, 'readOnly': body['readOnly'] == true};
      }
      if (act == 'snapshot') {
        return {'ok': true, 'scope': sc, 'sessionName': sess, 'url': '${body['url'] ?? 'https://example.com/'}', 'title': 'Example Domain', 'snapshot': '- link "Learn more" [ref=e1]', 'readOnly': false};
      }
      return {
        'ok': true, 'scope': sc, 'sessionName': sess, 'url': '${body['url'] ?? 'https://example.com/'}',
        'title': 'Example Domain', 'width': 1280, 'height': 800, 'readOnly': false, 'frameBase64': tinyPng,
      };
    } else if (path == '/api/remote-view/input') {
      return {'ok': true, 'backend': 'demo', 'kind': body['kind'] ?? ''};
    } else if (path == '/api/remote-view/setup') {
      final act = '${body['action'] ?? 'enable-share'}';
      final ctrl = act == 'enable-control' || body['enableControl'] == true;
      return {
        'ok': true,
        'action': act,
        'platform': 'darwin',
        'message': act == 'trigger-os-permissions' ? '대상 Mac에서 시스템 설정 권한 창을 열었습니다.' : '원격 화면 공유가 허용되었습니다.',
        'consent': {'screenShareEnabled': act != 'disable', 'remoteControlEnabled': ctrl, 'hostAppInstalled': true},
        'permissions': {'screenRecording': true, 'accessibility': true},
      };
    } else if (path == '/api/user-avatar') {
      if (body['action'] == 'reset') {
        _userAvatarVersion = 0;
        return {'ok': true, 'version': 0};
      }
      _userAvatarVersion = DateTime.now().millisecondsSinceEpoch;
      return {'ok': true, 'version': _userAvatarVersion, 'mime': body['mime'] ?? 'image/png'};
    }
    return {'ok': true};
  }

  @override
  Future<Map<String, dynamic>> deleteJson(GatewayProfile profile, String path) async {
    if (path == '/api/user-avatar') {
      _userAvatarVersion = 0;
      return {'ok': true, 'version': 0};
    }
    return {'ok': true};
  }

  @override
  Future<Map<String, dynamic>> fetchUserAvatarMeta(GatewayProfile profile) =>
      getJson(profile, '/api/user-avatar/meta');

  @override
  Future<Map<String, dynamic>> uploadCustomUserAvatar(
    GatewayProfile profile,
    List<int> bytes, {
    String? mimeType,
  }) =>
      postJson(profile, '/api/user-avatar', {
        'dataBase64': base64Encode(bytes),
        if (mimeType != null && mimeType.isNotEmpty) 'mime': mimeType,
      });

  @override
  Future<Map<String, dynamic>> deleteCustomUserAvatar(GatewayProfile profile) =>
      deleteJson(profile, '/api/user-avatar');

  @override
  String userAvatarUrl(GatewayProfile profile, int version) => '';

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) => const Stream.empty();

  @override
  Future<String?> refreshMediaTicket(GatewayProfile profile) async => null;

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';

  @override
  void close() {}
}
