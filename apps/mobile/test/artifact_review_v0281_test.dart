import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/answer_card.dart';

class _ArtifactReviewTransport extends HerdrTransport {
  final List<Map<String, dynamic>> posts = [];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery.startsWith('/api/chat')) {
      return {
        'turns': const [],
        'rawScreen': '> ',
        'pendingPrompt': null,
      };
    }
    return {'ok': true};
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    posts.add({'path': path, 'body': body});
    return {'ok': true, 'via': 'agy-tui'};
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) => const Stream.empty();

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';
}

void main() {
  test('PendingPrompt parses multi-artifact /artifact TUI metadata and review comment queue attaches on submit & send', () async {
    final p = PendingPrompt.fromJson({
      'kind': 'artifact-approval',
      'title': '아티팩트 2건 리뷰 대기: plan.md',
      'tuiMode': 'picker',
      'pendingCount': 2,
      'artifact': {'path': '/tmp/plan.md', 'name': 'plan.md'},
      'artifacts': [
        {'path': '/tmp/plan.md', 'name': 'plan.md', 'status': 'pending'},
        {'path': '/tmp/notes.md', 'name': 'notes.md', 'status': 'pending'},
      ],
    });
    expect(p.tuiMode, 'picker');
    expect(p.pendingCount, 2);
    expect(p.artifacts.length, 2);

    final transport = _ArtifactReviewTransport();
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    ctrl.activeAddress = 't1';
    ctrl.addReviewComment(artifactName: 'plan.md', artifactPath: '/tmp/plan.md', section: 'Step 2', text: 'Keep fallback path');
    expect(ctrl.currentReviewComments.length, 1);

    final ok = await ctrl.submitArtifactReview(action: 'approve-all', artifactName: 'plan.md', artifactPath: '/tmp/plan.md', approveAll: true);
    expect(ok, isTrue);
    expect(ctrl.currentReviewComments, isEmpty);
    final reviewPost = transport.posts.firstWhere((e) => e['path'] == '/api/artifact/review');
    final body = reviewPost['body'] as Map<String, dynamic>;
    expect(body['action'], 'approve-all');
    expect(body['approveAll'], isTrue);
    expect((body['comments'] as List).length, 1);

    // Queued comments are scoped by profile/connection identity and only submitted IDs are cleared
    final origProfile = ctrl.activeProfile;
    ctrl.addReviewComment(artifactName: 'notes.md', artifactPath: '/tmp/notes.md', text: 'Host A note');
    ctrl.activeProfile = const GatewayProfile(name: 'Other', baseUrl: 'https://other.example.com');
    expect(ctrl.currentReviewComments, isEmpty);
    ctrl.activeProfile = origProfile;
    expect(ctrl.currentReviewComments.length, 1);
    ctrl.demoMode = true;
    expect(ctrl.currentReviewComments, isEmpty);
    ctrl.demoMode = false;
    ctrl.clearReviewComments();

    // Queued comments also attach when sending a normal chat message
    ctrl.addReviewComment(artifactName: 'notes.md', artifactPath: '/tmp/notes.md', text: 'Fix heading');
    await ctrl.sendMessage('Please apply this');
    final sendPost = transport.posts.firstWhere((e) => e['path'] == '/api/send');
    expect((sendPost['body'] as Map)['text'].toString(), contains('[Artifact Review Comments (1)]'));
    expect((sendPost['body'] as Map)['text'].toString(), contains('Fix heading'));
    expect(ctrl.currentReviewComments, isEmpty);
    ctrl.dispose();
  });

  testWidgets('NeedsAnswerCard renders Antigravity-style artifact review card and submits via /api/artifact/review', (tester) async {
    final transport = _ArtifactReviewTransport();
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    ctrl.activeAddress = 't1';
    ctrl.pendingPrompt = PendingPrompt.fromJson({
      'kind': 'artifact-approval',
      'title': '아티팩트 2건 리뷰 대기: plan.md',
      'tuiMode': 'banner',
      'pendingCount': 2,
      'artifact': {'path': '/tmp/plan.md', 'name': 'plan.md'},
      'artifacts': [
        {'path': '/tmp/plan.md', 'name': 'plan.md', 'status': 'pending'},
        {'path': '/tmp/notes.md', 'name': 'notes.md', 'status': 'pending'},
      ],
    });
    ctrl.addReviewComment(artifactName: 'plan.md', artifactPath: '/tmp/plan.md', text: 'Add rollback step');

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: NeedsAnswerCard(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('answer-art-open')), findsOneWidget);
    expect(find.byKey(const Key('answer-art-approve')), findsOneWidget);
    expect(find.text('Proceed (+1 코멘트)'), findsOneWidget);
    expect(find.text('notes.md'), findsOneWidget);

    // Stage individual approve + reject before submitting once as a batch
    await tester.tap(find.text('승인').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('거절').last);
    await tester.pumpAndSettle();
    expect(find.text('리뷰 제출 (1 승인 · 1 거절)'), findsOneWidget);

    await tester.tap(find.byKey(const Key('answer-art-approve')));
    await tester.pumpAndSettle();

    final reviewPosts = transport.posts.where((e) => e['path'] == '/api/artifact/review').toList();
    expect(reviewPosts.length, 1);
    final body = reviewPosts.first['body'] as Map;
    expect(body['action'], 'batch');
    expect((body['decisions'] as List).length, 2);
    ctrl.dispose();
  });
}
