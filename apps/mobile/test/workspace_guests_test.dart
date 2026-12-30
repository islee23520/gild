import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_banners.dart';
import 'package:herdr_chat_mobile/src/widgets/guest_speaker_bar.dart';
import 'package:herdr_chat_mobile/src/workspace_guests.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('buildMobileGuestDeltaContext tracks watermark delta turns and parses /invite and /kick', () {
    final turns = const [
      ChatTurn(role: 'user', text: 't1'),
      ChatTurn(role: 'agent', text: 't2'),
      ChatTurn(role: 'user', text: 't3'),
      ChatTurn(role: 'agent', text: 't4'),
      ChatTurn(role: 'user', text: 't5'),
    ];
    final guest = const WorkspaceGuest(
      id: 'dori://host-a',
      kind: 'dori',
      label: 'Direct Bot',
      handle: 'DirectBot',
      lastSeenTurnCount: 3,
    );
    final first = buildMobileGuestDeltaContext(
      guest: guest,
      turns: turns,
      summonTurns: const [],
      guests: [guest],
      hostLabel: 'AGY',
      isFirstCall: true,
    );
    expect(first.contextSummary, contains('[방 합류'));
    expect(first.nextSeenTurnCount, 5);

    final follow = buildMobileGuestDeltaContext(
      guest: guest,
      turns: turns,
      summonTurns: const [],
      guests: [guest],
      hostLabel: 'AGY',
      isFirstCall: false,
    );
    expect(follow.contextSummary, contains('직전 이후 새 대화'));
    expect(follow.contextSummary, isNot(contains('t1')));
    expect(follow.contextSummary, contains('t4'));
    expect(follow.contextSummary, contains('t5'));

    final cands = [GuestInviteCandidate(guest: guest, status: 'idle', joined: false)];
    expect(parseMobileGuestSlashCommand('/invite 도리', cands, const [])?.match?.id, 'dori://host-a');
    expect(parseMobileGuestSlashCommand('/kick DirectBot', cands, [guest])?.match?.id, 'dori://host-a');

    final merged = mergeTurnsChronologically(
      const [
        ChatTurn(role: 'user', text: 'host-1', at: '2026-12-30T10:00:00Z'),
        ChatTurn(role: 'agent', text: 'host-2', at: '2026-12-30T10:05:00Z'),
      ],
      const [
        ChatTurn(role: 'agent', text: 'guest-mid', at: '2026-12-30T10:02:00Z', source: 'dori-summon'),
      ],
    );
    expect(merged.map((t) => t.text).toList(), ['host-1', 'guest-mid', 'host-2']);
  });

  testWidgets('WorkspaceGuestBar invites, selects speaker, toggles auto-assist, shows banner, and kicks cleanly', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    final sess = c.terminals.firstWhere((t) => !t.isDori);
    c.activeAddress = sess.address;
    final guest = const WorkspaceGuest(
      id: 'dori://local',
      kind: 'dori',
      label: 'Direct Bot',
      handle: 'DirectBot',
      role: '총괄 · 외부 연동',
    );
    await c.inviteWorkspaceGuest(sess.address, guest, selectAsSpeaker: true);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ListenableBuilder(
          listenable: c.channels.feed,
          builder: (ctx, _) => Column(
            children: [
              WorkspaceGuestBar(controller: c),
              ComposerRoutingBanner(controller: c, session: c.activeSession, lockedThread: null),
            ],
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('workspace-guest-bar')), findsOneWidget);
    expect(find.byKey(const Key('guest-bar-chip-0')), findsOneWidget);
    expect(find.byKey(const Key('composer-guest-banner')), findsOneWidget);

    await tester.tap(find.byKey(const Key('guest-bar-auto-0')));
    await tester.pumpAndSettle();
    expect(c.guestsFor(sess.address).first.autoAssist, isTrue);

    await tester.tap(find.byKey(const Key('guest-bar-kick-0')));
    await tester.pumpAndSettle();
    expect(c.guestsFor(sess.address), isEmpty);
    expect(find.byKey(const Key('workspace-guest-bar')), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
