import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/composer_tokens.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/media_studio_viewer.dart';

void main() {
  test('matchComposerToken and spliceComposerToken support # HC session tagging', () {
    final hit = matchComposerToken('check #mac', '#');
    expect(hit, isNotNull);
    expect(hit!.query, 'mac');
    expect(hit.start, 6);
    expect(hit.end, 10);

    expect(matchComposerToken('foo#bar', '#'), isNull);
    final mid = matchComposerToken('ask #t5 for logs', '#', 7);
    expect(mid?.query, 't5');

    final spliced = spliceComposerToken('ask #t5 for logs', 'macbook/t150', '#', 7);
    expect(spliced.text, 'ask #macbook/t150 for logs');
  });

  test('media artifact detection and formatMobileStudioDraft format audio, video, and 3D bone reviews', () {
    expect(mediaArtifactKind({'path': '/tmp/bgm.mp3'}), 'audio');
    expect(mediaArtifactKind({'path': '/tmp/anim.mp4'}), 'video');
    expect(mediaArtifactKind({'path': '/tmp/hero.glb'}), 'model3d');
    expect(mediaArtifactKind({'path': '/tmp/rig.fbx'}), 'model3d');
    expect(mediaArtifactBadge('audio'), 'AUDIO');
    expect(mediaArtifactBadge('model3d'), '3D');

    final audio = formatMobileStudioDraft('', {
      'mode': 'audio',
      'source': '/tmp/bgm.mp3',
      'rangeStart': 4.5,
      'rangeEnd': 9.0,
      'actionTag': '페이드 인/아웃',
      'note': '인트로 페이드인',
    });
    expect(audio, contains('[Audio Edit Proposal] /tmp/bgm.mp3 [00:04.500 – 00:09.000] (4.50s)'));
    expect(audio, contains('Edit type: 페이드 인/아웃'));

    final rig = formatMobileStudioDraft('', {
      'mode': 'model3d',
      'source': '/tmp/hero.glb',
      'clip': 'Idle',
      'rangeStart': 0.1,
      'rangeEnd': 0.5,
      'bone': {'name': 'Spine2', 'path': 'Hips > Spine > Spine2', 'verts': 120},
      'surfaceMode': 'X-Ray (Rig)',
      'skeleton': true,
      'note': '허리 꼬임 보정',
    });
    expect(rig, contains('[3D Rig/Mesh Review] /tmp/hero.glb · Clip: Idle [00:00.100 – 00:00.500]'));
    expect(rig, contains('Bone: Hips > Spine > Spine2 [120 verts]'));
    expect(rig, contains('skeleton:on'));
  });

  testWidgets('MediaStudioViewer renders headless fallback safely in widget tests', (tester) async {
    final c = HerdrAppController.demo();
    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(HerdrThemePreset.obsidian),
        home: Scaffold(
          body: MediaStudioViewer(
            controller: c,
            path: '/tmp/bgm.mp3',
            title: 'bgm.mp3',
            mode: 'audio',
          ),
        ),
      ),
    );
    expect(find.byKey(const Key('media-studio-headless-fallback')), findsOneWidget);
    expect(find.text('오디오 파형 · 구간 편집 스튜디오'), findsOneWidget);
    c.dispose();
  });
}
