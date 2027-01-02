import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/desktop_daemon.dart';
import 'package:herdr_chat_mobile/src/desktop_platform.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';
import 'package:herdr_chat_mobile/src/widgets/dag_pipeline_canvas.dart';
import 'package:herdr_chat_mobile/src/widgets/inline_github_card.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_nav_chrome.dart';
import 'package:herdr_chat_mobile/src/widgets/remote_view_stream_pane.dart';
import 'package:herdr_chat_mobile/src/widgets/right_inspector_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _FakeProcess implements Process {
  _FakeProcess(this.pid);

  @override
  final int pid;
  bool killed = false;
  ProcessSignal? lastSignal;
  final StreamController<List<int>> _out = StreamController<List<int>>.broadcast();
  final StreamController<List<int>> _err = StreamController<List<int>>.broadcast();

  @override
  Future<int> get exitCode => Future<int>.value(0);

  @override
  Stream<List<int>> get stdout => _out.stream;

  @override
  Stream<List<int>> get stderr => _err.stream;

  @override
  IOSink get stdin => throw UnimplementedError();

  @override
  bool kill([ProcessSignal signal = ProcessSignal.sigterm]) {
    killed = true;
    lastSignal = signal;
    return true;
  }
}

void main() {
  tearDown(() {
    debugOverrideDesktopHost = null;
    debugOverrideEmbeddedWebViewSupported = null;
  });

  test('desktop_platform validates safe http(s) URLs and rejects unsafe schemes', () async {
    expect(isSafeExternalHttpUrl('https://github.com/login/device'), isTrue);
    expect(isSafeExternalHttpUrl('http://127.0.0.1:4178/api/health'), isTrue);
    expect(isSafeExternalHttpUrl('javascript:alert(1)'), isFalse);
    expect(isSafeExternalHttpUrl('file:///etc/passwd'), isFalse);
    expect(isSafeExternalHttpUrl('https://example.com\nrm -rf /'), isFalse);
    expect(isSafeExternalHttpUrl(''), isFalse);

    var called = false;
    final rejected = await openExternalDesktopUrl(
      'file:///etc/passwd',
      runner: (_, _) async {
        called = true;
        return 0;
      },
    );
    expect(rejected, isFalse);
    expect(called, isFalse);

    String? invokedExe;
    List<String>? invokedArgs;
    final ok = await openExternalDesktopUrl(
      'https://example.com/docs',
      runner: (exe, args) async {
        invokedExe = exe;
        invokedArgs = args;
        return 0;
      },
    );
    expect(ok, isTrue);
    expect(invokedExe, isNotEmpty);
    expect(invokedArgs, contains('https://example.com/docs'));
  });

  test('formatDagNodeTitle strips redundant provider prefixes and hash noise', () {
    expect(formatDagNodeTitle('Antigravity CLI · Fix remote screen Korean-English toggle'), 'Fix remote screen Korean-English toggle');
    expect(formatDagNodeTitle('Codex - Review auth routes'), 'Review auth routes');
    expect(formatDagNodeTitle('codex-revie-f59a68'), 'codex-reviewer');
    expect(formatDagNodeTitle('agy'), 'agy');
  });

  test('DesktopDaemonManager reuses healthy existing daemon without spawning or killing it', () async {
    var spawnCount = 0;
    final mgr = DesktopDaemonManager(
      healthProbe: (url, _) async => url == 'http://127.0.0.1:4178',
      gatewayScriptResolver: () => null,
      binaryResolver: () => '/usr/local/bin/gildd',
      processStarter: (bin, args, {environment}) async {
        spawnCount++;
        return _FakeProcess(9999);
      },
    );

    final handle = await mgr.ensureLocalDaemon();
    expect(handle, isNotNull);
    expect(handle!.baseUrl, 'http://127.0.0.1:4178');
    expect(handle.managed, isFalse);
    expect(spawnCount, 0);

    await mgr.shutdown();
    expect(mgr.activeHandle?.baseUrl, 'http://127.0.0.1:4178');
  });

  test('DesktopDaemonManager prefers full local gateway script when available and cleans up on shutdown', () async {
    var probeCalls = 0;
    late _FakeProcess spawned;
    String? spawnedBin;
    List<String>? spawnedArgs;
    Map<String, String>? spawnedEnv;
    final mgr = DesktopDaemonManager(
      healthProbe: (url, _) async {
        probeCalls++;
        return url == 'http://127.0.0.1:14178' && probeCalls >= 2;
      },
      gatewayScriptResolver: () => '/opt/gild/services/relay/server/index.mjs',
      nodeResolver: () => '/opt/homebrew/bin/node',
      binaryResolver: () => '/opt/gild/gildd',
      portPicker: (_, _) async => 14178,
      processStarter: (bin, args, {environment}) async {
        spawnedBin = bin;
        spawnedArgs = args;
        spawnedEnv = environment;
        spawned = _FakeProcess(5151);
        return spawned;
      },
      pollInterval: const Duration(milliseconds: 10),
      startupTimeout: const Duration(seconds: 2),
    );

    final handle = await mgr.ensureLocalDaemon();
    expect(handle, isNotNull);
    expect(handle!.managed, isTrue);
    expect(handle.pid, 5151);
    expect(handle.baseUrl, 'http://127.0.0.1:14178');
    expect(spawnedBin, '/opt/homebrew/bin/node');
    expect(spawnedArgs, ['/opt/gild/services/relay/server/index.mjs']);
    expect(spawnedEnv?['HOST'], '127.0.0.1');
    expect(spawnedEnv?['PORT'], '14178');
    expect(spawnedEnv?['HERDR_MOBILE_TOKEN'], '');

    await mgr.shutdown();
    expect(spawned.killed, isTrue);
    expect(mgr.activeHandle, isNull);
  });

  test('DesktopDaemonManager returns null gracefully when gateway and gildd binary are absent', () async {
    final mgr = DesktopDaemonManager(
      healthProbe: (_, _) async => false,
      gatewayScriptResolver: () => null,
      binaryResolver: () => null,
    );
    final handle = await mgr.ensureLocalDaemon();
    expect(handle, isNull);
  });

  test('DesktopDaemonManager falls back to spawning local gildd when gateway script is absent', () async {
    var probeCalls = 0;
    late _FakeProcess spawned;
    List<String>? spawnedArgs;
    final mgr = DesktopDaemonManager(
      healthProbe: (url, _) async {
        probeCalls++;
        return url == 'http://127.0.0.1:14178' && probeCalls >= 2;
      },
      gatewayScriptResolver: () => null,
      binaryResolver: () => '/opt/gild/gildd',
      portPicker: (_, _) async => 14178,
      processStarter: (bin, args, {environment}) async {
        spawnedArgs = args;
        spawned = _FakeProcess(4242);
        return spawned;
      },
      pollInterval: const Duration(milliseconds: 10),
      startupTimeout: const Duration(seconds: 2),
    );

    final handle = await mgr.ensureLocalDaemon();
    expect(handle, isNotNull);
    expect(handle!.managed, isTrue);
    expect(handle.pid, 4242);
    expect(handle.baseUrl, 'http://127.0.0.1:14178');
    expect(spawnedArgs, ['start', '--bind', '127.0.0.1:14178']);
    expect(spawned.killed, isFalse);

    await mgr.shutdown();
    expect(spawned.killed, isTrue);
    expect(spawned.lastSignal, ProcessSignal.sigterm);
    expect(mgr.activeHandle, isNull);
  });

  testWidgets('Desktop host opens 3-pane cockpit at 1440x920 with zero overflow', (tester) async {
    SharedPreferences.setMockInitialValues({});
    debugOverrideDesktopHost = true;
    final controller = HerdrAppController(initialDemoMode: true);
    await controller.init();

    tester.view.physicalSize = const Size(1440, 920);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: HerdrHomeScreen(controller: controller),
      ),
    );
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.byType(SessionsDrawer), findsOneWidget);
    expect(find.byKey(const Key('drawer-desktop-search-toggle')), findsOneWidget);
    expect(find.byKey(const Key('drawer-desktop-resume-btn')), findsOneWidget);
    expect(find.byKey(const Key('pad-glass-mode-btn')), findsOneWidget);
    expect(find.byType(ChatFeedView), findsOneWidget);
    expect(find.byType(ComposerBar), findsOneWidget);
    expect(find.byKey(const Key('desktop-crafted-composer')), findsOneWidget);
    expect(find.byKey(const Key('composer-plus-btn')), findsOneWidget);
    expect(find.byKey(const Key('composer-desktop-slash-btn')), findsOneWidget);
    expect(find.byKey(const Key('composer-desktop-at-btn')), findsOneWidget);
    expect(find.byKey(const Key('composer-desktop-hash-btn')), findsOneWidget);
    expect(find.byType(RightInspectorDrawer), findsOneWidget);
    expect(tester.takeException(), isNull);
    controller.dispose();
  });

  test('HerdrPalette.applyGlass applies herdr-app medium translucency alphas', () {
    final glass = HerdrPalette.dark.applyGlass('medium');
    expect(glass.bg.a, closeTo(0.96, 0.01));
    expect(glass.chrome.a, closeTo(0.68, 0.01));
    expect(nextGlassModeId('medium'), 'deep');
    expect(nextGlassModeId('deep'), 'off');
  });

  testWidgets('RemoteViewStreamPane falls back to snapshot cleanly when WebView unsupported', (tester) async {
    SharedPreferences.setMockInitialValues({});
    debugOverrideEmbeddedWebViewSupported = false;
    final controller = HerdrAppController(initialDemoMode: true);
    await controller.init();
    var fellBack = false;

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(
          body: RemoteViewStreamPane(
            controller: controller,
            machine: 'local',
            label: 'Local',
            onFallbackSnapshot: () => fellBack = true,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(fellBack, isTrue);
    expect(tester.takeException(), isNull);
    controller.dispose();
  });

  test('GatewayProfile.isLoopback detects local loopback vs remote URLs', () {
    expect(const GatewayProfile(name: 'L1', baseUrl: 'http://127.0.0.1:8787').isLoopback, isTrue);
    expect(const GatewayProfile(name: 'L2', baseUrl: 'http://localhost:4178/').isLoopback, isTrue);
    expect(const GatewayProfile(name: 'L3', baseUrl: 'http://[::1]:8787').isLoopback, isTrue);
    expect(const GatewayProfile(name: 'R1', baseUrl: 'https://gild.example.com/gild-relay').isLoopback, isFalse);
    expect(const GatewayProfile(name: 'Empty', baseUrl: '').isLoopback, isFalse);
  });

  testWidgets('Local loopback gildd hides InlineGithubCard and shows Local pill without token', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = HerdrAppController(initialDemoMode: false);
    controller.activeProfile = const GatewayProfile(
      name: 'Local hc Mesh',
      baseUrl: 'http://127.0.0.1:8787',
      token: '',
    );
    controller.connectionError = null;

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(
          body: Column(
            children: [
              TopbarGithubPill(controller: controller),
              InlineGithubCard(controller: controller),
            ],
          ),
        ),
      ),
    );

    expect(find.byKey(const Key('inline-github-handoff-card')), findsNothing);
    expect(find.text('GitHub 메시 연결'), findsNothing);
    expect(find.text('Local'), findsOneWidget);
    expect(find.text('GitHub'), findsNothing);
    controller.dispose();
  });

  testWidgets('Remote unauthenticated profile still renders InlineGithubCard and GitHub pill', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = HerdrAppController(initialDemoMode: false);
    controller.activeProfile = const GatewayProfile(
      name: 'Remote Relay',
      baseUrl: 'https://relay.example.com/gild-relay',
      token: '',
    );
    controller.connectionError = null;

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(
          body: Column(
            children: [
              TopbarGithubPill(controller: controller),
              InlineGithubCard(controller: controller),
            ],
          ),
        ),
      ),
    );

    expect(find.byKey(const Key('inline-github-handoff-card')), findsOneWidget);
    expect(find.text('GitHub 메시 연결'), findsOneWidget);
    expect(find.text('GitHub'), findsOneWidget);
    controller.dispose();
  });
}
