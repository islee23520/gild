import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/pty_answer_sender.dart';
import 'package:herdr_chat_mobile/src/widgets/answer_card.dart';

class _PersonOnlyTransport extends HerdrTransport {
  _PersonOnlyTransport({this.answerError, this.keysError});
  final Object? answerError;
  final Object? keysError;
  final List<String> postedPaths = <String>[];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async => {'ok': true};

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    postedPaths.add(path);
    if (path == '/api/chat/answer' && answerError != null) throw answerError!;
    if (path == '/api/keys' && keysError != null) throw keysError!;
    return {'ok': true};
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) => const Stream.empty();

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';
}

void main() {
  test('encodeLogicalKeyToPtySeq and retargetAnswerKeys encode keys and align cursor', () {
    expect(encodeLogicalKeyToPtySeq('down'), '\x1b[B');
    expect(encodeLogicalKeyToPtySeq('up'), '\x1b[A');
    expect(encodeLogicalKeyToPtySeq('enter'), '\r');
    expect(encodeLogicalKeyToPtySeq('space'), ' ');
    expect(encodeLogicalKeyToPtySeq('esc'), '\x1b');
    expect(encodeLogicalKeyToPtySeq('shift-tab'), '\x1b[Z');
    expect(encodeLogicalKeyToPtySeq('ctrl+c'), '\x03');
    expect(encodeLogicalKeyToPtySeq('y'), 'y');

    expect(retargetAnswerKeys(['down', 'enter'], 1), ['enter']);
    expect(retargetAnswerKeys(['enter'], 2), ['up', 'up', 'enter']);
    expect(retargetAnswerKeys(['down', 'down', 'enter'], 0), ['down', 'down', 'enter']);
  });

  test('parseAnswerErrorPayload and formatAnswerDispatchError never leak raw HttpException JSON', () {
    const raw =
        'HTTP 502: {"ok":false,"error":"herdr-core 보안 정책(person_only)","personOnly":true,"cursorIndex":2,"stepIndex":0}';
    final parsed = parseAnswerErrorPayload(const HttpException(raw));
    expect(parsed.statusCode, 502);
    expect(parsed.personOnly, isTrue);
    expect(parsed.cursorIndex, 2);
    expect(parsed.stepIndex, 0);

    final formatted = formatAnswerDispatchError(const HttpException(raw));
    expect(formatted, isNot(contains('HttpException')));
    expect(formatted, isNot(contains('HTTP 502')));
    expect(formatted, contains('Term'));

    final generic502 = formatAnswerDispatchError(const HttpException('HTTP 502: {"ok":false,"stdout":"","stderr":""}'));
    expect(generic502, isNot(contains('HttpException')));
    expect(generic502, isNot(contains('HTTP 502')));
  });

  test('submitAnswerSteps routes HTTP 502 person_only directly to interactive PTY without calling /api/keys', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final ptyCalls = <Map<String, dynamic>>[];
    final transport = _PersonOnlyTransport(
      answerError: const HttpException(
        'HTTP 502: {"ok":false,"error":"person_only","personOnly":true,"cursorIndex":1,"stepIndex":0}',
      ),
      keysError: const HttpException('HTTP 502: {"ok":false,"stderr":"person_only"}'),
    );
    final ctrl = HerdrAppController(
      liveTransport: transport,
      initialDemoMode: false,
      ptyAnswerDispatcher: (address, steps, {int initialCursor = 0}) async {
        ptyCalls.add({'address': address, 'steps': steps, 'initialCursor': initialCursor});
      },
    );
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);
    ctrl.demoMode = false;
    ctrl.activeAddress = 'windows/t2mw';

    final ok = await ctrl.submitAnswerSteps([
      {'type': 'keys', 'keys': ['down', 'enter']},
    ]);
    expect(ok, isTrue);
    expect(transport.postedPaths, ['/api/chat/answer']);
    expect(transport.postedPaths, isNot(contains('/api/keys')));
    expect(ptyCalls.length, 1);
    expect(ptyCalls.first['address'], 'windows/t2mw');
    expect(ptyCalls.first['initialCursor'], 1);
  });

  test('sendKeysTo routes person_only directly to interactive PTY', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final ptyCalls = <Map<String, dynamic>>[];
    final transport = _PersonOnlyTransport(
      keysError: const HttpException('HTTP 502: {"ok":false,"stderr":"{\\"error\\":{\\"kind\\":\\"person_only\\"}}"}'),
    );
    final ctrl = HerdrAppController(
      liveTransport: transport,
      initialDemoMode: false,
      ptyAnswerDispatcher: (address, steps, {int initialCursor = 0}) async {
        ptyCalls.add({'address': address, 'steps': steps});
      },
    );
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);
    ctrl.demoMode = false;
    ctrl.activeAddress = 'windows/t2mw';

    await ctrl.sendKeysTo('windows/t2mw', const ['esc']);
    expect(ptyCalls.length, 1);
    expect(ptyCalls.first['address'], 'windows/t2mw');
    expect((ptyCalls.first['steps'] as List).first['keys'], ['esc']);
  });

  testWidgets('NeedsAnswerCard shows clean Korean error and Term action instead of raw HttpException', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final transport = _PersonOnlyTransport(
      answerError: const HttpException('HTTP 502: {"ok":false,"error":"person_only","personOnly":true}'),
    );
    final ctrl = HerdrAppController(
      liveTransport: transport,
      initialDemoMode: false,
      ptyAnswerDispatcher: (_, _, {int initialCursor = 0}) async {
        throw const HttpException('HTTP 502: {"ok":false,"error":"person_only","personOnly":true}');
      },
    );
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);
    ctrl.demoMode = false;
    ctrl.activeAddress = 'windows/t2mw';
    ctrl.pendingPrompt = PendingPrompt.fromJson({
      'kind': 'choice',
      'title': '진행할까요?',
      'options': [
        {'index': 1, 'label': '승인', 'recommended': true, 'keys': ['1', 'enter']},
        {'index': 2, 'label': '보류', 'recommended': false, 'keys': ['2', 'enter']},
      ],
    });

    await tester.pumpWidget(MaterialApp(home: Scaffold(body: NeedsAnswerCard(controller: ctrl))));
    await tester.tap(find.byKey(const Key('answer-option-1')));
    await tester.pumpAndSettle();

    expect(find.textContaining('HttpException'), findsNothing);
    expect(find.textContaining('HTTP 502'), findsNothing);
    expect(find.text('터미널 보기'), findsOneWidget);
  });
}
