import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _FakeChatTransport extends DemoHerdrTransport {
  Map<String, dynamic>? nextChatPayload;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery.startsWith('/api/chat') && nextChatPayload != null) {
      return nextChatPayload!;
    }
    return super.getJson(profile, pathWithQuery);
  }
}

void main() {
  setUp(() {
    TestWidgetsFlutterBinding.ensureInitialized();
    SharedPreferences.setMockInitialValues({});
  });
  testWidgets('ChatFeedView anchors newest message at bottom on frame 1 without flashing old messages', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    c.turns = [
      for (var i = 0; i < 30; i++)
        ChatTurn(
          role: i.isEven ? 'user' : 'agent',
          text: 'Turn #$i — detailed response body line 1\nline 2\nline 3',
        ),
    ];
    c.turnsAddress = c.activeAddress;
    c.channels.bump(c.channels.feed);

    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ChatFeedView(controller: c))));
    await tester.pump();

    // Newest turn (#29) is visible immediately on first paint, oldest (#0) is scrolled off above
    expect(find.textContaining('Turn #29'), findsOneWidget);
    expect(find.textContaining('Turn #0 —'), findsNothing);
    expect(find.text('최신'), findsNothing);

    await tester.pumpWidget(const SizedBox.shrink());
    c.dispose();
  });

  test('Transient raw output fallback never overwrites real native turns in controller', () async {
    final fake = _FakeChatTransport();
    final c = HerdrAppController(liveTransport: fake, demoTransport: fake, initialDemoMode: true);
    await c.init(enablePolling: false);
    final addr = c.activeAddress!;

    // 1. Load real native OmO turns
    fake.nextChatPayload = {
      'usingNative': true,
      'terminal': {'address': addr, 'provider': 'omo', 'status': 'working'},
      'native': {'provider': 'omo', 'convId': 'omo-123', 'model': 'gpt-6.3-astra', 'turns': []},
      'turns': [
        {'role': 'user', 'text': '오모 작업 이어서 해줘', 'at': '2026-12-27T07:00:00Z', 'work': []},
        {'role': 'agent', 'text': '최신 오모 응답 본문입니다.', 'at': '2026-12-27T07:01:00Z', 'work': []},
      ],
      'rawScreen': 'raw tui',
    };
    await c.refreshActiveChat(force: true);
    expect(c.turns.length, 2);
    expect(c.turns.last.text, '최신 오모 응답 본문입니다.');

    // 2. Simulate a transient gateway fallback returning a single raw 'output' blob
    fake.nextChatPayload = {
      'usingNative': false,
      'terminal': {'address': addr, 'provider': 'omo', 'status': 'working'},
      'native': null,
      'turns': [
        {'role': 'output', 'text': 'garbled raw tui screen', 'at': '', 'work': []},
      ],
      'rawScreen': 'garbled raw tui screen',
    };
    await c.refreshActiveChat(force: true);

    // Must preserve real native turns instead of flashing raw fallback!
    expect(c.turns.length, 2);
    expect(c.turns.last.text, '최신 오모 응답 본문입니다.');
    expect(c.chatRefreshing, isFalse);

    c.dispose();
  });

  testWidgets('MobileTodoStrip renders active Todo count and expands checklist on tap', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    c.inspector = const NativeInspectorState(
      provider: 'omo',
      model: 'gpt-6.3-astra',
      todoDone: 1,
      todoTotal: 2,
      activeTodoPreview: '실기기 QA 검증',
      todos: [
        {'title': '프로브 수정', 'status': 'done'},
        {'title': '실기기 QA 검증', 'status': 'in_progress'},
      ],
    );
    c.channels.bump(c.channels.feed);

    await tester.pumpWidget(MaterialApp(home: Scaffold(body: ChatFeedView(controller: c))));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-todo-strip')), findsOneWidget);
    expect(find.text('Todo 1/2'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('mobile-todo-strip')), matching: find.text('실기기 QA 검증')), findsOneWidget);

    await tester.tap(find.byKey(const Key('mobile-todo-strip-toggle')));
    await tester.pumpAndSettle();
    expect(find.text('프로브 수정'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    c.dispose();
  });
}
