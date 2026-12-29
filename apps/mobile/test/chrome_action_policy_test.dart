import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_nav_chrome.dart';
import 'package:herdr_chat_mobile/src/widgets/session_context_bars.dart';

void main() {
  testWidgets('TopChatTerminalToggle renders a single toggle button switching between chat and terminal', (tester) async {
    ChatViewMode current = ChatViewMode.chat;
    await tester.pumpWidget(StatefulBuilder(
      builder: (ctx, setState) => MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(
          body: TopChatTerminalToggle(
            mode: current,
            onChanged: (next) => setState(() => current = next),
          ),
        ),
      ),
    ));

    // In chat mode: only the single switch-to-terminal button is shown (never both)
    expect(find.byKey(const Key('topbar-chat-term-toggle')), findsOneWidget);
    expect(find.byKey(const Key('topbar-mode-term')), findsOneWidget);
    expect(find.byKey(const Key('topbar-mode-chat')), findsNothing);

    await tester.tap(find.byKey(const Key('topbar-mode-term')));
    await tester.pumpAndSettle();

    expect(current, ChatViewMode.terminal);
    // In terminal mode: only the single switch-to-chat button is shown
    expect(find.byKey(const Key('topbar-mode-chat')), findsOneWidget);
    expect(find.byKey(const Key('topbar-mode-term')), findsNothing);

    await tester.tap(find.byKey(const Key('topbar-mode-chat')));
    await tester.pumpAndSettle();
    expect(current, ChatViewMode.chat);
  });

  testWidgets('SessionFeedBar omits duplicate chat/terminal toggle and duplicate session-actions button', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final controller = HerdrAppController();
    controller.terminals = const [
      TerminalSession(
        address: 't1',
        name: 'agy',
        workspace: 'gild',
        provider: 'agy',
        status: 'working',
        isAgent: true,
      ),
    ];
    controller.activeAddress = 't1';

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: SessionFeedBar(controller: controller)),
    ));

    expect(find.byKey(const Key('session-feed-bar')), findsOneWidget);
    expect(find.byKey(const Key('chat-term-segmented-toggle')), findsNothing);
    expect(find.byKey(const Key('session-actions-more-btn')), findsNothing);
    expect(find.byKey(const Key('session-invite-guest-btn')), findsOneWidget);
  });
}
