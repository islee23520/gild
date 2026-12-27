import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/e2ee_v2.dart';
import 'package:herdr_chat_mobile/src/media_e2ee_cache.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/secure_store.dart';
import 'package:herdr_chat_mobile/src/sse_client.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:herdr_chat_mobile/src/widgets/turn_attachments.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _RealHttpOverrides extends HttpOverrides {}

// Minimal valid 1x1 transparent PNG (67 bytes).
final Uint8List _kTinyPng = Uint8List.fromList(const <int>[
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG sig
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, // IHDR
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
  0x89,
  0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, // IDAT
  0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05,
  0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, // IEND
  0xAE, 0x42, 0x60, 0x82,
]);

int _crc32(List<int> data) {
  var crc = 0xFFFFFFFF;
  for (final b in data) {
    crc ^= b & 0xFF;
    for (var i = 0; i < 8; i++) {
      if ((crc & 1) != 0) {
        crc = (crc >>> 1) ^ 0xEDB88320;
      } else {
        crc = crc >>> 1;
      }
    }
  }
  return crc ^ 0xFFFFFFFF;
}

/// Builds a valid decodable PNG larger than 64 KiB by inserting an ancillary `tEXt` chunk
/// right before `IEND` so `sealMediaChunks` splits it across 2+ encrypted chunks.
Uint8List _buildMultiChunkValidPng({int paddingBytes = 70000, String tag = 'img'}) {
  final iendOffset = _kTinyPng.length - 12;
  final prefix = _kTinyPng.sublist(0, iendOffset);
  final iend = _kTinyPng.sublist(iendOffset);

  final payload = Uint8List(paddingBytes);
  final keyBytes = utf8.encode('Comment\x00$tag:');
  payload.setRange(0, keyBytes.length, keyBytes);
  for (var i = keyBytes.length; i < payload.length; i++) {
    payload[i] = 0x41 + (i % 26);
  }
  final typeBytes = utf8.encode('tEXt');
  final crcInput = BytesBuilder(copy: false)
    ..add(typeBytes)
    ..add(payload);
  final crc = _crc32(crcInput.toBytes());

  final lenBuf = ByteData(4)..setUint32(0, payload.length, Endian.big);
  final crcBuf = ByteData(4)..setUint32(0, crc, Endian.big);

  final out = BytesBuilder(copy: false)
    ..add(prefix)
    ..add(lenBuf.buffer.asUint8List())
    ..add(typeBytes)
    ..add(payload)
    ..add(crcBuf.buffer.asUint8List())
    ..add(iend);
  return out.toBytes();
}

Map<String, dynamic> _sampleThemeChangedEvent({
  int generation = 2,
  String name = 'Nord Sync',
  String mode = 'light',
  String bg = '#F4F6FA',
  String chrome = '#E8EDF5',
  String raised = '#FFFFFF',
  String fg = '#111827',
  String accent = '#1D4ED8',
  String accentFg = '#FFFFFF',
  String hostCoreId = 'core_host_01',
}) {
  return <String, dynamic>{
    'type': 'theme.changed',
    'id': '$hostCoreId:$generation',
    'ts': 1766600000000 + generation,
    'hostCoreId': hostCoreId,
    'tokens': <String, dynamic>{
      'schemaVersion': 1,
      'name': name,
      'generation': generation,
      'mode': mode,
      'bg': bg,
      'chrome': chrome,
      'raised': raised,
      'fg': fg,
      'muted': '#475569',
      'dim': '#64748B',
      'border': '#CBD5E1',
      'accent': accent,
      'accentFg': accentFg,
      'secondary': '#6D28D9',
      'secondaryFg': '#FFFFFF',
      'error': '#B91C1C',
      'errorFg': '#FFFFFF',
      'green': '#15803D',
      'yellow': '#A16207',
      'ansi': List<String>.filled(16, '#111827'),
      'fontBaseSize': 12,
      'radius': 4,
      'source': 'omarchy',
    },
  };
}

Future<({E2eeSessionCipher client, E2eeSessionCipher host})> _createPairedCiphers({
  String hostCoreId = '0123456789abcdef0123456789abcdef',
  String deviceId = 'dev_unit_test',
}) async {
  final hostId = await E2eeIdentityKeypair.generate();
  final clientId = await E2eeIdentityKeypair.generate();
  final hostEph = await E2eeIdentityKeypair.generate();
  final clientEph = await E2eeIdentityKeypair.generate();
  final clientNonce = generateRandomBytes(kE2eeClientNonceBytes);
  final hostNonce = generateRandomBytes(kE2eeHostNonceBytes);
  final params = E2eeHandshakeParams(
    hostCoreId: hostCoreId,
    deviceId: deviceId,
    hostIdPub: hostId.publicBytes,
    clientIdPub: clientId.publicBytes,
    hostEphPub: hostEph.publicBytes,
    clientEphPub: clientEph.publicBytes,
    clientNonce: clientNonce,
    hostNonce: hostNonce,
  );
  final clientKeys = await deriveSessionKeysClient(
    clientIdentity: clientId,
    clientEphemeral: clientEph,
    params: params,
  );
  final hostKeys = await deriveSessionKeysHost(
    hostIdentity: hostId,
    hostEphemeral: hostEph,
    params: params,
  );
  hostId.dispose();
  clientId.dispose();
  hostEph.dispose();
  clientEph.dispose();
  return (
    client: E2eeSessionCipher(hostCoreId: hostCoreId, deviceId: deviceId, keys: clientKeys),
    host: E2eeSessionCipher(hostCoreId: hostCoreId, deviceId: deviceId, keys: hostKeys),
  );
}

class _LiveTestRelay {
  _LiveTestRelay({
    required this.server,
    required this.profile,
    required this.hostCoreId,
    required this.hostIdentity,
  });

  final HttpServer server;
  final GatewayProfile profile;
  final String hostCoreId;
  final E2eeIdentityKeypair hostIdentity;
  final Map<String, E2eeSessionCipher> sessions = {};
  final List<String> receivedLastEventIds = [];
  final List<String> requestedPaths = [];
  final Map<String, Uint8List> mediaFiles = {};
  final List<HttpResponse> openSseResponses = [];
  int handshakeCount = 0;
  int sseConnectionCount = 0;
  int stateFetchCount = 0;
  int chatFetchCount = 0;
  String latestChatMessage = 'Initial turn';
  bool closeFirstSseAfterEvent = false;
  bool sendResyncOnSecondSse = false;
  bool sendRevokedOnSse = false;
  bool keepSseOpen = false;
  bool hitPlaintextImage = false;
  bool hitAuthTicket = false;

  Future<void> pushEncryptedSse(Map<String, dynamic> payload, {required String id}) async {
    if (sessions.isEmpty) return;
    final cipher = sessions.values.first;
    final env = await cipher.sealEnvelope(
      dir: E2eeDirection.h2c,
      kind: E2eeFrameKind.sseEvent,
      streamId: 'sse_live',
      plaintext: utf8.encode(jsonEncode(payload)),
    );
    for (final res in List<HttpResponse>.from(openSseResponses)) {
      res.write('id: $id\n');
      res.write('data: ${jsonEncode(env.toJson())}\n\n');
      await res.flush();
    }
  }

  Future<void> closeAll() async {
    for (final res in List<HttpResponse>.from(openSseResponses)) {
      unawaited(res.close().catchError((_) {}));
    }
    openSseResponses.clear();
    await server.close(force: true);
    for (final s in sessions.values) {
      s.dispose();
    }
    hostIdentity.dispose();
  }
}

Future<_LiveTestRelay> _startLiveRelay({
  bool closeFirstSseAfterEvent = false,
  bool sendResyncOnSecondSse = false,
  bool sendRevokedOnSse = false,
  bool keepSseOpen = false,
}) async {
  final hostIdentity = await E2eeIdentityKeypair.generate();
  const hostCoreId = 'aabbccddeeff00112233445566778899';
  const hostId = 'host_live_01';
  final safetyCode = await hostIdentity.safetyCode();
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  final profile = GatewayProfile(
    name: 'LiveTestRelay',
    baseUrl: 'http://127.0.0.1:${server.port}',
    token: 'tok_live_e2ee',
  );
  final relay = _LiveTestRelay(
    server: server,
    profile: profile,
    hostCoreId: hostCoreId,
    hostIdentity: hostIdentity,
  )
    ..closeFirstSseAfterEvent = closeFirstSseAfterEvent
    ..sendResyncOnSecondSse = sendResyncOnSecondSse
    ..sendRevokedOnSse = sendRevokedOnSse
    ..keepSseOpen = keepSseOpen;

  unawaited(
    server.forEach((req) async {
      final path = req.uri.path;
      relay.requestedPaths.add(req.uri.toString());

      Future<void> writeJson(int status, Map<String, dynamic> body) async {
        req.response.statusCode = status;
        req.response.headers.contentType = ContentType.json;
        req.response.write(jsonEncode(body));
        await req.response.close();
      }

      if (path == '/api/health') {
        await writeJson(200, <String, dynamic>{
          'ok': true,
          'version': '0.2.35',
          'e2eeSupported': true,
          'e2eeVersion': kGonowE2eeV2Suite,
          'requireE2ee': true,
        });
        return;
      }
      if (path == '/api/auth/ticket') {
        relay.hitAuthTicket = true;
        await writeJson(403, <String, dynamic>{'ok': false, 'code': 'e2ee_required'});
        return;
      }
      if (path == '/api/image') {
        relay.hitPlaintextImage = true;
        await writeJson(403, <String, dynamic>{'ok': false, 'code': 'e2ee_required'});
        return;
      }
      if (path == '/api/hosts') {
        await writeJson(200, <String, dynamic>{
          'hosts': [
            <String, dynamic>{
              'hostId': hostId,
              'hostCoreId': hostCoreId,
              'hostLabel': 'Test Host',
              'platform': 'linux',
              'online': true,
              'e2eePubKey': hostIdentity.publicB64Url,
              'e2eeSafetyCode': safetyCode,
              'e2eeVersion': kGonowE2eeV2Suite,
              'transport': 'relay',
            },
          ],
        });
        return;
      }
      if (path == '/api/e2ee/handshake' && req.method == 'POST') {
        relay.handshakeCount += 1;
        final body = jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
        final hello = Map<String, dynamic>.from(body['message'] as Map);
        final hostEph = await E2eeIdentityKeypair.generate();
        final hostNonce = generateRandomBytes(kE2eeHostNonceBytes);
        final deviceId = hello['deviceId'] as String;
        final params = E2eeHandshakeParams(
          hostCoreId: hostCoreId,
          deviceId: deviceId,
          hostIdPub: hostIdentity.publicBytes,
          clientIdPub: b64UrlDecodeNoPad(hello['clientIdPub'] as String),
          hostEphPub: hostEph.publicBytes,
          clientEphPub: b64UrlDecodeNoPad(hello['clientEphPub'] as String),
          clientNonce: b64UrlDecodeNoPad(hello['clientNonce'] as String),
          hostNonce: hostNonce,
        );
        final keys = await deriveSessionKeysHost(
          hostIdentity: hostIdentity,
          hostEphemeral: hostEph,
          params: params,
        );
        final hostEphPub = hostEph.publicB64Url;
        hostEph.dispose();
        final cipher = E2eeSessionCipher(hostCoreId: hostCoreId, deviceId: deviceId, keys: keys);
        relay.sessions[cipher.sessionIdB64Url] = cipher;
        await writeJson(200, <String, dynamic>{
          'ok': true,
          'hostId': hostId,
          'hostCoreId': hostCoreId,
          'message': <String, dynamic>{
            'type': 'e2ee_hello_ack',
            'v': kGonowE2eeV2Suite,
            'hostCoreId': hostCoreId,
            'deviceId': deviceId,
            'hostIdPub': hostIdentity.publicB64Url,
            'hostEphPub': hostEphPub,
            'hostNonce': b64UrlEncodeNoPad(hostNonce),
            'sessionId': cipher.sessionIdB64Url,
            'confirmHost': b64UrlEncodeNoPad(cipher.keys.confirmHost),
          },
        });
        return;
      }
      if (path == '/api/e2ee/rpc' && req.method == 'POST') {
        final body = jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
        final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(body['e2ee'] as Map));
        final cipher = relay.sessions[env.sid]!;
        final pt = await cipher.openEnvelope(
          expectedDir: E2eeDirection.c2h,
          expectedKind: E2eeFrameKind.rpcReq,
          envelope: env,
        );
        final inner = jsonDecode(utf8.decode(pt)) as Map<String, dynamic>;
        final innerPath = '${inner['path'] ?? ''}';
        final parsedUri = Uri.parse('http://host.local$innerPath');

        if (parsedUri.path == '/api/image' || parsedUri.path == '/api/dori-avatar') {
          final key = parsedUri.path == '/api/dori-avatar'
              ? '/api/dori-avatar'
              : (parsedUri.queryParameters['path'] ?? '');
          final bytes = relay.mediaFiles[key];
          if (bytes == null) {
            final errRes = await cipher.sealEnvelope(
              dir: E2eeDirection.h2c,
              kind: E2eeFrameKind.rpcRes,
              streamId: env.streamId,
              plaintext: utf8.encode(jsonEncode(<String, dynamic>{
                'status': 404,
                'body': jsonEncode(<String, dynamic>{'ok': false, 'error': 'not found'}),
              })),
            );
            await writeJson(200, <String, dynamic>{'ok': true, 'e2ee': errRes.toJson()});
            return;
          }
          final chunkIdx = int.tryParse(parsedUri.queryParameters['chunk'] ?? '0') ?? 0;
          final totalChunks = (bytes.length + kE2eeMaxMediaChunkBytes - 1) ~/ kE2eeMaxMediaChunkBytes;
          final allEnvs = await cipher.sealMediaChunks(
            dir: E2eeDirection.h2c,
            streamId: 'media_$key',
            data: bytes,
          );
          // Serve only the requested chunk (matching gateway/tests/e2ee-v2-relay.test.mjs).
          final picked = allEnvs[chunkIdx.clamp(0, totalChunks - 1)];
          await writeJson(200, <String, dynamic>{
            'ok': true,
            'hostId': hostId,
            'hostCoreId': hostCoreId,
            'e2ee': picked.toJson(),
          });
          return;
        }

        Map<String, dynamic> payload;
        if (parsedUri.path == '/api/state') {
          relay.stateFetchCount += 1;
          payload = <String, dynamic>{
            'version': '0.2.6',
            'machines': [
              <String, dynamic>{'name': null, 'label': 'Local Host', 'status': 'ready'},
            ],
            'terminals': [
              <String, dynamic>{
                'address': 't1',
                'name': 'Antigravity',
                'workspace': 'workspace-a',
                'provider': 'agy',
                'status': 'working',
                'isAgent': true,
                'isSubAgent': false,
                'children': <dynamic>[],
              },
            ],
          };
        } else if (parsedUri.path == '/api/chat') {
          relay.chatFetchCount += 1;
          payload = <String, dynamic>{
            'terminal': <String, dynamic>{
              'address': 't1',
              'name': 'Antigravity',
              'provider': 'agy',
              'status': 'working',
              'isAgent': true,
            },
            'usingNative': true,
            'turns': [
              <String, dynamic>{'role': 'agent', 'text': relay.latestChatMessage, 'at': '12:00'},
            ],
          };
        } else {
          payload = <String, dynamic>{'ok': true};
        }

        final innerRes = jsonEncode(<String, dynamic>{
          'status': 200,
          'contentType': 'application/json; charset=utf-8',
          'body': jsonEncode(payload),
        });
        final resEnv = await cipher.sealEnvelope(
          dir: E2eeDirection.h2c,
          kind: E2eeFrameKind.rpcRes,
          streamId: env.streamId,
          plaintext: utf8.encode(innerRes),
        );
        await writeJson(200, <String, dynamic>{
          'ok': true,
          'hostId': hostId,
          'hostCoreId': hostCoreId,
          'e2ee': resEnv.toJson(),
        });
        return;
      }
      if (path == '/api/e2ee/events' && req.method == 'GET') {
        relay.sseConnectionCount += 1;
        final lastId = req.headers.value('last-event-id') ?? '';
        relay.receivedLastEventIds.add(lastId);
        req.response.statusCode = 200;
        req.response.headers.set('content-type', 'text/event-stream');
        req.response.headers.set('cache-control', 'no-cache');
        req.response.bufferOutput = false;

        if (relay.sendRevokedOnSse) {
          req.response.write('event: revoked\n');
          req.response.write('data: {"type":"revoked","code":"device_revoked"}\n\n');
          await req.response.flush();
          await req.response.close();
          return;
        }

        final cipher = relay.sessions.values.first;
        if (relay.sseConnectionCount == 1 && relay.closeFirstSseAfterEvent) {
          final evEnv = await cipher.sealEnvelope(
            dir: E2eeDirection.h2c,
            kind: E2eeFrameKind.sseEvent,
            streamId: 'sse',
            plaintext: utf8.encode(jsonEncode(<String, dynamic>{'type': 'transcript', 'address': 't1'})),
          );
          req.response.write('id: $hostCoreId:1\n');
          req.response.write('data: ${jsonEncode(evEnv.toJson())}\n\n');
          await req.response.flush();
          await req.response.close();
          return;
        }

        if (relay.sseConnectionCount >= 2 && relay.sendResyncOnSecondSse) {
          req.response.write('id: $hostCoreId:5\n');
          req.response.write('event: resync\n');
          req.response.write('data: {"type":"resync","reason":"buffer_overflow","latestSeq":5}\n\n');
          await req.response.flush();
          relay.openSseResponses.add(req.response);
          return;
        }

        if (relay.keepSseOpen) {
          req.response.write(': keepalive\n\n');
          await req.response.flush();
          relay.openSseResponses.add(req.response);
          return;
        }

        await req.response.close();
        return;
      }

      await writeJson(403, <String, dynamic>{'ok': false, 'code': 'e2ee_required'});
    }),
  );
  return relay;
}

SecureStoreChannel _memorySecureStore() {
  final backing = <String, String>{};
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(const MethodChannel('herdr.chat/secure_store'), (call) async {
    final args = (call.arguments as Map?) ?? const {};
    final key = '${args['key'] ?? ''}';
    if (call.method == 'read') return backing[key];
    if (call.method == 'write') {
      backing[key] = '${args['value'] ?? ''}';
      return true;
    }
    if (call.method == 'delete') {
      backing.remove(key);
      return true;
    }
    return null;
  });
  return const SecureStoreChannel();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  group('E2EE chunked Image.memory & bounded LRU cache', () {
    testWidgets(
      'multi-chunk PNG decrypts via openMediaChunk, renders Image.memory, hits LRU cache, and evicts oldest past cap',
      (tester) async {
        final pair = await _createPairedCiphers();
        addTearDown(() {
          pair.client.dispose();
          pair.host.dispose();
        });

        final pngBytes = _buildMultiChunkValidPng(paddingBytes: 70000, tag: 'multi');
        final chunks = await pair.host.sealMediaChunks(
          dir: E2eeDirection.h2c,
          streamId: 'img_multi_1',
          data: pngBytes,
        );
        expect(chunks.length, greaterThanOrEqualTo(2));
        expect(chunks.first.chunkIndex, 0);
        expect(chunks.first.isFinal, isFalse);
        expect(chunks.last.isFinal, isTrue);

        var fetchCount = 0;
        Future<E2eeMediaFetchResult> fetcher(GatewayProfile p, String path) async {
          fetchCount += 1;
          return E2eeMediaFetchResult(
            cipher: pair.client,
            chunks: chunks,
            expectedSha256Hex: await sha256Hex(pngBytes),
          );
        }

        final cache = MediaE2eeCache(maxEntries: 2, maxTotalBytes: 256 * 1024);
        const profile = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.test', token: 'tok');

        // 1st render: fetches 2+ chunks, decrypts in memory, displays Image.memory.
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: E2eeMemoryImage(
                cache: cache,
                profile: profile,
                pathWithQuery: '/api/image?path=/demo/shot.png',
                fetcher: fetcher,
                width: 120,
                height: 80,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(fetchCount, 1);
        expect(cache.entryCount, 1);
        expect(cache.totalBytes, pngBytes.length);
        final imgWidget = tester.widget<Image>(find.byType(Image));
        expect(imgWidget.image, isA<MemoryImage>());
        expect((imgWidget.image as MemoryImage).bytes, equals(pngBytes));
        expect(find.byKey(const Key('e2ee-image-error-placeholder')), findsNothing);
        expect(tester.takeException(), isNull);

        // 2nd read: hits LRU cache immediately without invoking fetcher again.
        final secondRead = await cache.loadMedia(
          profile: profile,
          pathWithQuery: '/api/image?path=/demo/shot.png',
          fetcher: fetcher,
        );
        expect(secondRead, equals(pngBytes));
        expect(fetchCount, 1);
        expect(cache.hitCount, greaterThanOrEqualTo(1));

        // Fill cache past maxEntries (2) -> oldest entry is evicted cleanly.
        final key1 = MediaE2eeCache.buildCacheKey(profile, '/api/image?path=/demo/shot.png');
        cache.put('key_b', Uint8List.fromList([1, 2, 3, 4]));
        cache.put('key_c', Uint8List.fromList([5, 6, 7, 8]));
        expect(cache.entryCount, 2);
        expect(cache.evictionCount, 1);
        expect(cache.containsKey(key1), isFalse);
        expect(cache.containsKey('key_b'), isTrue);
        expect(cache.containsKey('key_c'), isTrue);
      },
    );

    testWidgets(
      'corrupted chunk ciphertext or isFinal AAD mismatch renders safe error placeholder without crashing',
      (tester) async {
        final pair = await _createPairedCiphers();
        addTearDown(() {
          pair.client.dispose();
          pair.host.dispose();
        });

        final pngBytes = _buildMultiChunkValidPng(paddingBytes: 70000, tag: 'corrupt');
        final goodChunks = await pair.host.sealMediaChunks(
          dir: E2eeDirection.h2c,
          streamId: 'img_corrupt',
          data: pngBytes,
        );
        expect(goodChunks.length, 2);

        // Case A: Tampered ciphertext in chunk 1.
        final ctBytes = b64UrlDecodeNoPad(goodChunks[1].ct);
        ctBytes[0] ^= 0xFF;
        final tamperedCt = E2eeEnvelope(
          v: goodChunks[1].v,
          sid: goodChunks[1].sid,
          dir: goodChunks[1].dir,
          seq: goodChunks[1].seq,
          kind: goodChunks[1].kind,
          streamId: goodChunks[1].streamId,
          ct: b64UrlEncodeNoPad(ctBytes),
          tag: goodChunks[1].tag,
          chunkIndex: goodChunks[1].chunkIndex,
          totalChunks: goodChunks[1].totalChunks,
          isFinal: goodChunks[1].isFinal,
        );

        final cacheA = MediaE2eeCache();
        const profile = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.test', token: 'tok');

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: E2eeMemoryImage(
                cache: cacheA,
                profile: profile,
                pathWithQuery: '/api/image?path=/corrupt/ct.png',
                fetcher: (_, _) async => E2eeMediaFetchResult(
                  cipher: pair.client,
                  chunks: [goodChunks[0], tamperedCt],
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('e2ee-image-error-placeholder')), findsOneWidget);
        expect(find.byType(Image), findsNothing);
        expect(tester.takeException(), isNull);

        // Case B: isFinal flipped from false to true on chunk 0 (AAD mismatch).
        final pairB = await _createPairedCiphers();
        addTearDown(() {
          pairB.client.dispose();
          pairB.host.dispose();
        });
        final chunksB = await pairB.host.sealMediaChunks(
          dir: E2eeDirection.h2c,
          streamId: 'img_bad_final',
          data: pngBytes,
        );
        final flippedFinal = E2eeEnvelope(
          v: chunksB[0].v,
          sid: chunksB[0].sid,
          dir: chunksB[0].dir,
          seq: chunksB[0].seq,
          kind: chunksB[0].kind,
          streamId: chunksB[0].streamId,
          ct: chunksB[0].ct,
          tag: chunksB[0].tag,
          chunkIndex: chunksB[0].chunkIndex,
          totalChunks: chunksB[0].totalChunks,
          isFinal: true, // tampered!
        );

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: E2eeMemoryImage(
                cache: MediaE2eeCache(),
                profile: profile,
                pathWithQuery: '/api/image?path=/corrupt/final.png',
                fetcher: (_, _) async => E2eeMediaFetchResult(
                  cipher: pairB.client,
                  chunks: [flippedFinal, chunksB[1]],
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('e2ee-image-error-placeholder')), findsOneWidget);
        expect(find.byType(Image), findsNothing);
        expect(tester.takeException(), isNull);
      },
    );

    testWidgets(
      'TurnAttachmentsStrip routes images via E2eeMemoryImage with zero plaintext /api/image URLs when E2EE is active',
      (tester) async {
        final pair = await _createPairedCiphers();
        addTearDown(() {
          pair.client.dispose();
          pair.host.dispose();
        });
        final pngBytes = _buildMultiChunkValidPng(paddingBytes: 68000, tag: 'turn');
        final chunks = await pair.host.sealMediaChunks(
          dir: E2eeDirection.h2c,
          streamId: 'turn_img',
          data: pngBytes,
        );
        final controller = HerdrAppController(
          initialDemoMode: false,
          mediaChunkFetcher: (_, _) async => E2eeMediaFetchResult(
            cipher: pair.client,
            chunks: chunks,
          ),
        );
        addTearDown(controller.dispose);

        const turn = ChatTurn(
          role: 'agent',
          text: 'Screenshot attached',
          media: [
            <String, dynamic>{'path': '/work/shot.png', 'name': 'shot.png'},
          ],
        );

        await tester.pumpWidget(
          MaterialApp(
            theme: buildHerdrTheme(Brightness.dark),
            home: Scaffold(body: TurnAttachmentsStrip(controller: controller, turn: turn)),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('turn-e2ee-img-/work/shot.png')), findsOneWidget);
        final imgWidget = tester.widget<Image>(find.byType(Image));
        expect(imgWidget.image, isA<MemoryImage>());
        expect(tester.takeException(), isNull);
      },
    );

    test('HttpHerdrTransport.fetchEncryptedMedia fetches 2+ chunks over /api/e2ee/rpc with zero plaintext ticket URL', () async {
      await HttpOverrides.runZoned(() async {
        final store = _memorySecureStore();
        final relay = await _startLiveRelay();
        final pngBytes = _buildMultiChunkValidPng(paddingBytes: 70000, tag: 'rpc');
        relay.mediaFiles['/work/chart.png'] = pngBytes;

        final transport = HttpHerdrTransport(secureStore: store, requireE2ee: true);
        final cache = MediaE2eeCache(defaultFetcher: transport.fetchEncryptedMedia);
        try {
          await transport.getJson(relay.profile, '/api/health');
          final decoded = await cache.loadMedia(
            profile: relay.profile,
            pathWithQuery: '/api/image?path=%2Fwork%2Fchart.png',
          );
          expect(decoded, equals(pngBytes));
          expect(relay.hitPlaintextImage, isFalse);
          expect(relay.hitAuthTicket, isFalse);
          expect(transport.resolveImageUrl(relay.profile, '/work/chart.png', null), isEmpty);
        } finally {
          transport.close();
          await relay.closeAll();
        }
      }, createHttpClient: (ctx) => _RealHttpOverrides().createHttpClient(ctx));
    });
  });

  group('EncryptedSseClient & Last-Event-ID / resync / revoked', () {
    test('receives encrypted SSE event, sends Last-Event-ID on reconnect, and invokes onResync on buffer overflow', () async {
      await HttpOverrides.runZoned(() async {
        final store = _memorySecureStore();
        final relay = await _startLiveRelay(
          closeFirstSseAfterEvent: true,
          sendResyncOnSecondSse: true,
        );
        final transport = HttpHerdrTransport(secureStore: store, requireE2ee: true);
        final receivedEvents = <Map<String, dynamic>>[];
        final resyncCompleter = Completer<Map<String, dynamic>>();

        final sse = EncryptedSseClient(
          initialBackoff: const Duration(milliseconds: 50),
          maxBackoff: const Duration(milliseconds: 200),
          requireE2ee: true,
          onEvent: receivedEvents.add,
          onResync: (payload) {
            if (!resyncCompleter.isCompleted) resyncCompleter.complete(payload);
          },
        );
        try {
          await transport.getJson(relay.profile, '/api/health');
          await transport.ensureE2eeSession(relay.profile, deviceId: 'dev_sse_test');

          sse.start(relay.profile, deviceId: 'dev_sse_test', transport: transport);
          final resyncPayload = await resyncCompleter.future.timeout(const Duration(seconds: 5));

          expect(receivedEvents.length, 1);
          expect(receivedEvents.first['type'], 'transcript');
          expect(resyncPayload['type'], 'resync');
          expect(resyncPayload['reason'], 'buffer_overflow');
          expect(relay.sseConnectionCount, greaterThanOrEqualTo(2));
          expect(relay.receivedLastEventIds[0], isEmpty);
          expect(relay.receivedLastEventIds[1], '${relay.hostCoreId}:1');
          expect(sse.lastEventId, '${relay.hostCoreId}:5');
          expect(sse.resyncCount, 1);
        } finally {
          sse.dispose();
          transport.close();
          await relay.closeAll();
        }
      }, createHttpClient: (ctx) => _RealHttpOverrides().createHttpClient(ctx));
    });

    test('EncryptedSseClient handles event: revoked fail-closed without reconnecting', () async {
      await HttpOverrides.runZoned(() async {
        final store = _memorySecureStore();
        final relay = await _startLiveRelay(sendRevokedOnSse: true);
        final transport = HttpHerdrTransport(secureStore: store, requireE2ee: true);
        final revokedCompleter = Completer<Object>();
        final sse = EncryptedSseClient(
          initialBackoff: const Duration(milliseconds: 30),
          maxBackoff: const Duration(milliseconds: 100),
          requireE2ee: true,
          onEvent: (_) {},
          onRevoked: (reason) {
            if (!revokedCompleter.isCompleted) revokedCompleter.complete(reason);
          },
        );
        try {
          await transport.getJson(relay.profile, '/api/health');
          await transport.ensureE2eeSession(relay.profile, deviceId: 'dev_revoked_test');
          sse.start(relay.profile, deviceId: 'dev_revoked_test', transport: transport);
          final reason = await revokedCompleter.future.timeout(const Duration(seconds: 5));
          expect(reason, isA<E2eeV2Exception>());
          expect((reason as E2eeV2Exception).code, 'device_revoked');
          expect(sse.state, SseConnectionState.revoked);
          await Future<void>.delayed(const Duration(milliseconds: 120));
          expect(relay.sseConnectionCount, 1);
          expect(sse.reconnectCount, 0);
        } finally {
          sse.dispose();
          transport.close();
          await relay.closeAll();
        }
      }, createHttpClient: (ctx) => _RealHttpOverrides().createHttpClient(ctx));
    });
  });

  group('Opt-in syncHostTheme toggle (DEFAULT OFF) & WCAG AA 4.5:1 safeguard', () {
    testWidgets('defaults to OFF, ignores theme.changed while OFF, and applies immediately when toggled ON', (tester) async {
      final controller = HerdrAppController(initialDemoMode: true);
      addTearDown(controller.dispose);
      await controller.init(enablePolling: false);

      expect(controller.syncHostTheme, isFalse);

      await tester.pumpWidget(
        ValueListenableBuilder<int>(
          valueListenable: controller.channels.theme,
          builder: (_, _, _) => MaterialApp(
            themeMode: controller.effectiveThemeMode,
            theme: controller.buildActiveTheme(Brightness.light),
            darkTheme: controller.buildActiveTheme(Brightness.dark),
            home: Scaffold(
              body: ListenableBuilder(
                listenable: controller.channels.chrome,
                builder: (_, _) => MobileSettingsView(controller: controller),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Capture baseline theme while syncHostTheme is OFF.
      final beforeApp = tester.widget<MaterialApp>(find.byType(MaterialApp));
      expect(beforeApp.themeMode, ThemeMode.system);
      final beforeDarkBg = beforeApp.darkTheme!.scaffoldBackgroundColor;

      // Incoming theme.changed event while OFF must NOT override active ThemeData.
      final evt = _sampleThemeChangedEvent(
        generation: 3,
        name: 'Omarchy Paper',
        mode: 'light',
        bg: '#F4F6FA',
        accent: '#1D4ED8',
      );
      final appliedWhileOff = controller.handleIncomingThemeChanged(evt);
      await tester.pumpAndSettle();
      expect(appliedWhileOff, isFalse);
      expect(controller.latestHostThemeTokens, isNotNull);

      final stillOffApp = tester.widget<MaterialApp>(find.byType(MaterialApp));
      expect(stillOffApp.themeMode, ThemeMode.system);
      expect(stillOffApp.darkTheme!.scaffoldBackgroundColor, beforeDarkBg);

      // Toggle syncHostTheme ON via Settings switch.
      final switchFinder = find.byKey(const Key('settings-sync-host-theme'));
      expect(switchFinder, findsOneWidget);
      await tester.ensureVisible(switchFinder);
      await tester.tap(switchFinder);
      await tester.pumpAndSettle();

      expect(controller.syncHostTheme, isTrue);
      final afterOnApp = tester.widget<MaterialApp>(find.byType(MaterialApp));
      expect(afterOnApp.themeMode, ThemeMode.light);
      expect(afterOnApp.theme!.scaffoldBackgroundColor, const Color(0xFFF4F6FA));
      expect(afterOnApp.theme!.colorScheme.primary, const Color(0xFF1D4ED8));

      // Subsequent theme.changed while ON updates active ThemeData live.
      final evt2 = _sampleThemeChangedEvent(
        generation: 4,
        name: 'Omarchy Abyss',
        mode: 'dark',
        bg: '#0D1117',
        chrome: '#161B22',
        raised: '#21262D',
        fg: '#222222', // deliberately low contrast to test WCAG AA 4.5:1 safeguard!
        accent: '#2563EB',
        accentFg: '#1E3A8A', // deliberately low contrast against accent!
      );
      expect(controller.handleIncomingThemeChanged(evt2), isTrue);
      await tester.pumpAndSettle();

      final darkSyncedApp = tester.widget<MaterialApp>(find.byType(MaterialApp));
      expect(darkSyncedApp.themeMode, ThemeMode.dark);
      final syncedPalette = darkSyncedApp.darkTheme!.extension<HerdrPalette>()!;
      expect(syncedPalette.bg, const Color(0xFF0D1117));
      // WCAG AA >= 4.5:1 safeguard enforced on fg and onPrimary.
      expect(contrastRatio(syncedPalette.fg, syncedPalette.bg), greaterThanOrEqualTo(4.5));
      expect(
        contrastRatio(
          darkSyncedApp.darkTheme!.colorScheme.onPrimary,
          darkSyncedApp.darkTheme!.colorScheme.primary,
        ),
        greaterThanOrEqualTo(4.5),
      );

      // Persists across cold restart.
      final restarted = HerdrAppController(initialDemoMode: true);
      addTearDown(restarted.dispose);
      await restarted.loadSavedPrefs();
      expect(restarted.syncHostTheme, isTrue);
    });
  });

  group('Galaxy Z Flip 5 cover <-> inner continuity', () {
    testWidgets(
      'fold/unfold metric resizes keep active EncryptedSseClient and E2eeV2Session alive with same sessionId and 0 reconnect drops',
      (tester) async {
        final prevOverrides = HttpOverrides.current;
        HttpOverrides.global = _RealHttpOverrides();
        addTearDown(() => HttpOverrides.global = prevOverrides);

        final store = _memorySecureStore();
        final relay = (await tester.runAsync(() => _startLiveRelay(keepSseOpen: true)))!;
        final transport = HttpHerdrTransport(
          secureStore: store,
          requireE2ee: true,
          deviceId: 'dev_flip5_test',
        );
        final controller = HerdrAppController(
          liveTransport: transport,
          initialDemoMode: false,
          sseInitialBackoff: const Duration(milliseconds: 50),
        );

        try {
          // Hydrate prefs on the widget-test zone before real-socket runAsync I/O.
          await controller.loadSavedPrefs();
          controller.activeProfile = relay.profile;
          controller.demoMode = false;

          // Perform real E2EE handshake + initial state/chat load and open live encrypted SSE WITHOUT polling.
          await tester.runAsync(() async {
            await transport.getJson(relay.profile, '/api/health');
            await controller.refreshAll();
            controller.connectRealtimeSse();
            for (var i = 0; i < 60 && controller.sseClient.state != SseConnectionState.connected; i++) {
              await Future<void>.delayed(const Duration(milliseconds: 25));
            }
          });
          expect(controller.sseClient.state, SseConnectionState.connected);

          final initialSessionId = controller.activeE2eeSessionId;
          expect(initialSessionId, isNotNull);
          expect(initialSessionId, isNotEmpty);
          expect(relay.handshakeCount, 1);
          expect(relay.sseConnectionCount, 1);

          tester.view.devicePixelRatio = 1.0;
          addTearDown(tester.view.reset);

          // Start on Flip 5 cover screen (290x310).
          tester.view.physicalSize = const Size(290, 310);
          await tester.pumpWidget(HerdrChatMobileApp(controller: controller));
          await tester.pump(const Duration(milliseconds: 100));

          // Simulate Flip 5 unfold -> inner screen (390x844), plus transient inactive lifecycle handoff.
          tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
          tester.view.physicalSize = const Size(390, 844);
          tester.binding.handleMetricsChanged();
          await tester.pump(const Duration(milliseconds: 100));
          tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
          await tester.pump(const Duration(milliseconds: 100));

          // Simulate landscape (880x360) and fold back to cover (290x310).
          tester.view.physicalSize = const Size(880, 360);
          tester.binding.handleMetricsChanged();
          await tester.pump(const Duration(milliseconds: 100));
          tester.view.physicalSize = const Size(290, 310);
          tester.binding.handleMetricsChanged();
          await tester.pump(const Duration(milliseconds: 100));

          // Verify zero E2EE re-handshakes and zero SSE reconnect drops across all resizes.
          expect(controller.activeE2eeSessionId, equals(initialSessionId));
          expect(controller.sseClient.state, SseConnectionState.connected);
          expect(controller.sseClient.reconnectCount, 0);
          expect(controller.sseClient.connectAttempts, 1);
          expect(relay.handshakeCount, 1);
          expect(relay.sseConnectionCount, 1);
          expect(tester.takeException(), isNull);

          // Push an encrypted SSE transcript event across the surviving stream -> updates feed WITHOUT polling!
          final beforeChatFetches = relay.chatFetchCount;
          relay.latestChatMessage = 'Real-time encrypted SSE turn after Flip unfold';
          await tester.runAsync(() async {
            await relay.pushEncryptedSse(
              <String, dynamic>{'type': 'transcript', 'address': 't1'},
              id: '${relay.hostCoreId}:2',
            );
            for (var i = 0; i < 60 && relay.chatFetchCount == beforeChatFetches; i++) {
              await Future<void>.delayed(const Duration(milliseconds: 25));
            }
            await Future<void>.delayed(const Duration(milliseconds: 50));
          });
          await tester.pump(const Duration(milliseconds: 100));
          expect(relay.chatFetchCount, greaterThan(beforeChatFetches));
          expect(controller.turns.any((t) => t.text.contains('Real-time encrypted SSE turn')), isTrue);
        } finally {
          await tester.pumpWidget(const SizedBox.shrink());
          controller.dispose();
          await tester.runAsync(() => relay.closeAll());
        }
      },
    );
  });
}
