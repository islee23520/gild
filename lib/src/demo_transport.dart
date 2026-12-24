import 'dart:async';
import 'api_client.dart';
import 'models.dart';

class DemoHerdrTransport implements HerdrTransport {
  final List<Map<String, dynamic>> _agentTurns = [
    {'role': 'user', 'text': '모바일 네이티브 앱에서 멀티머신 세션, 하단 스테이터스 바, Git 그래프를 보여줘', 'at': '16:00'},
    {
      'role': 'agent', 'model': 'Gemini Carbon (High)', 'at': '16:01', 'workSummary': '3 reads · 2 edits · 1 command',
      'work': [
        {'name': 'read_file', 'summary': 'layouts/chat.json', 'category': 'read'},
        {'name': 'edit_file', 'summary': 'lib/src/home_screen.dart', 'category': 'edit'},
        {'name': 'run_command', 'summary': 'flutter test', 'category': 'command'},
      ],
      'text': '### 준비 완료 (`v0.0.1`)\n\n상단 **게이트웨이 연결** 버튼을 눌러 Tailscale 또는 로컬 `herdr-chat-mobile` 게이트웨이(`4178`)에 연결하면 실시간 `herdr-core (hc)` 머신과 즉시 동기화됩니다.\n\n| 영역 | 상태 |\n| --- | --- |\n| 통합 하단 스테이터스 바 | Chat · Term 공통 하단 |\n| 우측 인스펙터 | 홈 · Git · Config · Diff · Slack |\n',
    },
  ];

  final List<Map<String, dynamic>> _doriTurns = [
    {'role': 'user', 'source': 'direct', 'sender': 'You', 'text': '오늘 배포 체크리스트 요약해줘', 'at': '2026-12-24T07:00:00Z'},
    {'role': 'agent', 'source': 'direct', 'sender': 'Direct Bot', 'text': 'v0.0.1 태그 및 모바일 게이트웨이 테스트가 모두 그린입니다.', 'at': '2026-12-24T07:00:10Z'},
    {
      'role': 'user', 'source': 'slack', 'channel': 'C001REL', 'channelName': '#release-ops', 'thread': '1735023600.100',
      'threadTime': '12/24 16:00', 'threadRootText': 'v0.0.1 모바일 릴리스 점검 스레드', 'sender': 'Alex',
      'threadKey': 'slack|C001REL|1735023600.100', 'external': true, 'at': '2026-12-24T07:01:00Z',
      'text': '@DirectBot Android APK와 iOS 빌드 상태 공유 부탁드립니다.',
    },
  ];

  String _selectedModel = 'Gemini Carbon (High)';

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final uri = Uri.parse('http://demo.local$pathWithQuery');
    switch (uri.path) {
      case '/api/health':
        return {'ok': true, 'version': '0.0.1', 'demo': true};
      case '/api/state':
        return {
          'version': '0.0.1',
          'machines': [
            {'name': null, 'label': 'This machine (demo)', 'status': 'ready'},
            {'name': 'workstation-a', 'label': 'workstation-a', 'status': 'ready'},
          ],
          'dori': {'detected': true, 'address': 'dori://local', 'label': 'Direct Bot'},
          'terminals': [
            {
              'address': 't1',
              'name': 'Antigravity',
              'workspace': 'herdr-chat-mobile',
              'cwd': '~/workspace/herdr-chat-mobile',
              'provider': 'agy',
              'status': 'working',
              'isAgent': true,
              'isSubAgent': false,
              'children': [
                {
                  'address': 't2',
                  'name': 'Codex Reviewer',
                  'workspace': 'herdr-chat-mobile',
                  'provider': 'codex',
                  'status': 'idle',
                  'parent': 't1',
                  'isAgent': true,
                  'isSubAgent': true,
                },
              ],
            },
            {
              'address': 'workstation-a/t5',
              'machine': 'workstation-a',
              'name': 'OmO Worker',
              'workspace': 'core-service',
              'cwd': '~/workspace/core-service',
              'provider': 'omo',
              'status': 'blocked',
              'isAgent': true,
              'isSubAgent': false,
              'children': [],
            },
            {
              'address': 't9',
              'name': 'bash',
              'workspace': 'ops-shell',
              'cwd': '~/workspace/ops-shell',
              'provider': 'generic',
              'status': 'idle',
              'isAgent': false,
              'isSubAgent': false,
              'children': [],
            },
          ],
          'prefs': {'theme': 'system', 'verbose': true},
        };
      case '/api/chat':
        final addr = uri.queryParameters['address'] ?? 't1';
        if (addr.startsWith('dori://')) {
          return {
            'terminal': {'address': addr, 'name': 'Direct Bot', 'isDori': true, 'isAgent': true, 'status': 'idle'},
            'turns': _doriTurns,
            'threads': [
              {
                'key': 'slack|C001REL|1735023600.100',
                'source': 'slack',
                'channel': 'C001REL',
                'channelName': '#release-ops',
                'thread': '1735023600.100',
                'threadTime': '12/24 16:00',
                'topic': 'v0.0.1 모바일 릴리스 점검 스레드',
                'rootAuthor': 'Alex',
                'participants': ['Alex', 'Direct Bot'],
                'externalCount': 1,
                'followupCount': 0,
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
                  'kind': 'questions',
                  'title': '배포 타겟 환경을 선택해 주세요',
                  'options': [
                    {'index': 1, 'label': '(Recommended) Tailscale 프라이빗 게이트웨이', 'recommended': true, 'keys': ['1', 'enter']},
                    {'index': 2, 'label': '로컬 LAN 직접 연결', 'recommended': false, 'keys': ['2', 'enter']},
                  ],
                }
              : null,
          'native': {
            'provider': 'agy',
            'model': _selectedModel,
            'cycleMode': 'accept-edits',
            'ctxPct': 34.2,
            'ulwArmed': true,
            'keywords': ['ULW'],
            'quotas': [
              {'label': 'G5h', 'pct': 86, 'reset': '41m'},
              {'label': 'G7d', 'pct': 74, 'reset': '4d12h'},
              {'label': 'codex 7d', 'pct': 81, 'reset': '3d20h'},
            ],
            'goal': {'id': 'G001', 'done': 3, 'total': 5},
            'mem': {'name': 'herdr-chat-mobile', 'age': '2m'},
            'activeTodoPreview': 'Verify Android APK & iOS native build',
            'todos': [
              {'title': '모바일 전용 hc 게이트웨이 구현', 'status': 'done'},
              {'title': 'Flutter 네이티브 iOS·Android UI 구현', 'status': 'in_progress'},
            ],
            'todoDone': 1,
            'todoTotal': 2,
            'hcLanes': [
              {'name': 'Codex Reviewer', 'address': 't2', 'model': 'gpt-6.2-sol', 'status': 'idle'},
            ],
            'artifacts': [
              {'name': 'CHANGELOG.md', 'path': '/demo/CHANGELOG.md', 'kind': 'markdown'},
            ],
          },
        };
      case '/api/git':
        return {
          'isRepo': true,
          'branch': 'main',
          'ahead': 0,
          'behind': 0,
          'commits': [
            {'hash': 'a2847d2', 'graph': '●', 'subject': 'release: v0.0.1 unified bottom statusline & mobile parity', 'author': 'dev', 'relTime': '2m ago', 'refs': 'HEAD -> main, tag: v0.0.1'},
            {'hash': '5b98709', 'graph': '│ ●', 'subject': 'feat(overview): right-sidebar home tab & Slack hub', 'author': 'dev', 'relTime': '25m ago', 'refs': ''},
          ],
          'worktrees': [
            {'path': '~/workspace/herdr-chat-mobile', 'branch': 'main', 'head': 'a2847d2'},
          ],
          'prs': [
            {'number': 12, 'title': 'feat(mobile): native Flutter iOS & Android app', 'state': 'OPEN', 'author': 'dev', 'headRefName': 'feat/mobile'},
          ],
          'issues': [
            {'number': 5, 'title': 'Support offline preview before pairing', 'state': 'OPEN', 'author': 'dev'},
          ],
        };
      case '/api/diff':
        return {
          'isRepo': true,
          'files': [
            {'path': 'lib/src/home_screen.dart', 'status': 'M', 'additions': 42, 'deletions': 4, 'patch': '@@ -1,4 +1,8 @@\n+import \'widgets/bottom_status_bar.dart\';\n // Unified bottom statusline'},
          ],
        };
      case '/api/files':
        return {'files': ['lib/main.dart', 'lib/src/home_screen.dart', 'gateway/server/index.mjs', 'pubspec.yaml']};
      case '/api/slash':
        return {
          'commands': [
            {'name': '/goal', 'description': 'Run durable goal loop'},
            {'name': '/plan', 'description': 'Create structured implementation plan'},
            {'name': '/swarm', 'description': 'Coordinate multi-agent swarm'},
            {'name': '/compact', 'description': 'Compact conversation context'},
          ],
        };
      case '/api/config':
        return {
          'provider': 'agy',
          'fields': [
            {'key': 'model', 'label': 'Model', 'value': _selectedModel, 'options': ['Gemini Carbon (High)', 'Gemini Neon (High)', 'Orchestrator (Carbon)']},
            {'key': 'agentMode', 'label': 'Agent Mode', 'value': 'accept-edits', 'options': ['accept-edits', 'plan', 'ask']},
          ],
        };
      case '/api/artifact':
        return {'ok': true, 'content': '# herdr-chat-mobile v0.0.1\n\n- Unified bottom statusline\n- Git graph & Slack hub\n'};
      default:
        return {'ok': true};
    }
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/send') {
      final addr = '${body['address'] ?? ''}';
      final txt = '${body['text'] ?? ''}';
      if (addr.startsWith('dori://')) {
        _doriTurns.add({'role': 'user', 'source': 'direct', 'sender': 'You', 'text': txt, 'at': DateTime.now().toIso8601String()});
      } else {
        _agentTurns.add({'role': 'user', 'text': txt, 'at': 'now'});
      }
    } else if (path == '/api/config' && body['key'] == 'model') {
      _selectedModel = '${body['value']}';
    }
    return {'ok': true};
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile) => const Stream.empty();

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';
}
