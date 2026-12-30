import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/e2ee_v2.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/pty_socket.dart';
import 'package:herdr_chat_mobile/src/secure_store.dart';

Map<String, dynamic> _loadVectors() {
  for (final p in ['../../core/spec/e2ee-v2-vectors.json', 'core/spec/e2ee-v2-vectors.json']) {
    final f = File(p);
    if (f.existsSync()) {
      return jsonDecode(f.readAsStringSync()) as Map<String, dynamic>;
    }
  }
  throw StateError('Unable to locate core/spec/e2ee-v2-vectors.json');
}

Future<E2eeHandshakeParams> _vectorParams(Map<String, dynamic> hs) async {
  return E2eeHandshakeParams(
    hostCoreId: hs['hostCoreId'] as String,
    deviceId: hs['deviceId'] as String,
    hostIdPub: b64UrlDecodeNoPad((hs['hostIdentity'] as Map)['pubB64Url'] as String),
    clientIdPub: b64UrlDecodeNoPad((hs['clientIdentity'] as Map)['pubB64Url'] as String),
    hostEphPub: b64UrlDecodeNoPad((hs['hostEphemeral'] as Map)['pubB64Url'] as String),
    clientEphPub: b64UrlDecodeNoPad((hs['clientEphemeral'] as Map)['pubB64Url'] as String),
    clientNonce: b64UrlDecodeNoPad(hs['clientNonceB64Url'] as String),
    hostNonce: b64UrlDecodeNoPad(hs['hostNonceB64Url'] as String),
  );
}

class _RealHttpOverrides extends HttpOverrides {}

class _ThrowingSecureStore extends SecureStoreChannel {
  const _ThrowingSecureStore(this.error) : super(null, true);

  final Object error;

  @override
  Future<String?> read(String key) async => throw error;
}

class _MockV2RelayHost {
  _MockV2RelayHost({
    required this.hostId,
    required this.hostCoreId,
    required this.hostIdentity,
    required this.hostSafetyCode,
  });

  final String hostId;
  final String hostCoreId;
  final E2eeIdentityKeypair hostIdentity;
  final String hostSafetyCode;
  final Map<String, E2eeSessionCipher> sessions = {};
  final SeenSessionIdStore seenSessions = SeenSessionIdStore();
  final List<int> seenC2hSeqs = [];
  String? overrideListedPub;
  bool servePlaintextRpc = false;
  bool servePlaintextSse = false;
  bool serveRevokedOnRpc = false;
  bool serveUpgradeOnRpc = false;
  bool serveE2eeRequiredOnRpc = false;
  bool sendPlaintextPtyAfterConnect = false;
  bool sendPlaintextBinaryPtyAfterConnect = false;
  bool sendUpgradeErrorOnPty = false;
  bool rejectPtyWith403 = false;
  bool hitAuthTicket = false;
  bool hitPlaintextState = false;
  int rpcCallCount = 0;

  Future<E2eeSessionCipher> handleHello(Map<String, dynamic> hello) async {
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
    hostEph.dispose();
    final sid = keys.sessionIdB64Url;
    seenSessions.claim(sid);
    final cipher = E2eeSessionCipher(hostCoreId: hostCoreId, deviceId: deviceId, keys: keys);
    sessions[sid] = cipher;
    return cipher;
  }

  Map<String, dynamic> buildAck(E2eeSessionCipher cipher, String hostEphPub, List<int> hostNonce) {
    return <String, dynamic>{
      'type': 'e2ee_hello_ack',
      'v': kGildE2eeV2Suite,
      'hostCoreId': hostCoreId,
      'deviceId': cipher.deviceId,
      'hostIdPub': hostIdentity.publicB64Url,
      'hostEphPub': hostEphPub,
      'hostNonce': b64UrlEncodeNoPad(hostNonce),
      'sessionId': cipher.sessionIdB64Url,
      'confirmHost': b64UrlEncodeNoPad(cipher.keys.confirmHost),
    };
  }
}

Future<({HttpServer server, GatewayProfile profile, _MockV2RelayHost host})> _startMockRelay({
  bool requireE2ee = true,
}) async {
  final hostIdentity = await E2eeIdentityKeypair.generate();
  final host = _MockV2RelayHost(
    hostId: 'host_mock_1',
    hostCoreId: '0123456789abcdef0123456789abcdef',
    hostIdentity: hostIdentity,
    hostSafetyCode: await hostIdentity.safetyCode(),
  );
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);

  unawaited(
    server.forEach((req) async {
      final path = req.uri.path;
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
          'e2eeVersion': kGildE2eeV2Suite,
          'requireE2ee': requireE2ee,
        });
        return;
      }
      if (path == '/api/auth/ticket') {
        host.hitAuthTicket = true;
        await writeJson(403, <String, dynamic>{
          'ok': false,
          'code': 'e2ee_required',
          'error': 'Tickets disabled under E2EE v2',
        });
        return;
      }
      if (path == '/api/hosts') {
        await writeJson(200, <String, dynamic>{
          'hosts': [
            <String, dynamic>{
              'hostId': host.hostId,
              'hostCoreId': host.hostCoreId,
              'hostLabel': 'Test Host',
              'platform': 'linux',
              'online': true,
              'e2eePubKey': host.overrideListedPub ?? host.hostIdentity.publicB64Url,
              'e2eeSafetyCode': host.hostSafetyCode,
              'e2eeVersion': kGildE2eeV2Suite,
              'transport': 'relay',
            },
          ],
        });
        return;
      }
      if (path == '/api/e2ee/handshake' && req.method == 'POST') {
        final body = jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
        final hello = Map<String, dynamic>.from(body['message'] as Map);
        final hostEph = await E2eeIdentityKeypair.generate();
        final hostNonce = generateRandomBytes(kE2eeHostNonceBytes);
        final deviceId = hello['deviceId'] as String;
        final params = E2eeHandshakeParams(
          hostCoreId: host.hostCoreId,
          deviceId: deviceId,
          hostIdPub: host.hostIdentity.publicBytes,
          clientIdPub: b64UrlDecodeNoPad(hello['clientIdPub'] as String),
          hostEphPub: hostEph.publicBytes,
          clientEphPub: b64UrlDecodeNoPad(hello['clientEphPub'] as String),
          clientNonce: b64UrlDecodeNoPad(hello['clientNonce'] as String),
          hostNonce: hostNonce,
        );
        final keys = await deriveSessionKeysHost(
          hostIdentity: host.hostIdentity,
          hostEphemeral: hostEph,
          params: params,
        );
        final hostEphPub = hostEph.publicB64Url;
        hostEph.dispose();
        final cipher = E2eeSessionCipher(hostCoreId: host.hostCoreId, deviceId: deviceId, keys: keys);
        host.seenSessions.claim(cipher.sessionIdB64Url);
        host.sessions[cipher.sessionIdB64Url] = cipher;
        await writeJson(200, <String, dynamic>{
          'ok': true,
          'hostId': host.hostId,
          'hostCoreId': host.hostCoreId,
          'message': host.buildAck(cipher, hostEphPub, hostNonce),
        });
        return;
      }
      if (path == '/api/e2ee/rpc' && req.method == 'POST') {
        host.rpcCallCount++;
        final body = jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
        if (host.serveRevokedOnRpc) {
          await writeJson(403, <String, dynamic>{'ok': false, 'code': 'device_revoked', 'error': 'Device revoked'});
          return;
        }
        if (host.serveUpgradeOnRpc) {
          await writeJson(426, <String, dynamic>{'ok': false, 'code': 'upgrade_required', 'error': 'gild-e2ee-v2 required'});
          return;
        }
        if (host.serveE2eeRequiredOnRpc) {
          await writeJson(403, <String, dynamic>{'ok': false, 'code': 'e2ee_required', 'error': 'E2EE v2 required'});
          return;
        }
        if (host.servePlaintextRpc) {
          await writeJson(200, <String, dynamic>{'ok': true, 'machines': <dynamic>[], 'terminals': <dynamic>[]});
          return;
        }
        final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(body['e2ee'] as Map));
        final cipher = host.sessions[env.sid]!;
        final pt = await cipher.openEnvelope(
          expectedDir: E2eeDirection.c2h,
          expectedKind: E2eeFrameKind.rpcReq,
          envelope: env,
        );
        host.seenC2hSeqs.add(env.seq);
        final inner = jsonDecode(utf8.decode(pt)) as Map<String, dynamic>;
        final innerRes = jsonEncode(<String, dynamic>{
          'status': 200,
          'contentType': 'application/json; charset=utf-8',
          'body': jsonEncode(<String, dynamic>{
            'ok': true,
            'echoMethod': inner['method'],
            'echoPath': inner['path'],
            'machines': <dynamic>[],
            'terminals': <dynamic>[],
          }),
        });
        final resEnv = await cipher.sealEnvelope(
          dir: E2eeDirection.h2c,
          kind: E2eeFrameKind.rpcRes,
          streamId: env.streamId,
          plaintext: utf8.encode(innerRes),
        );
        await writeJson(200, <String, dynamic>{
          'ok': true,
          'hostId': host.hostId,
          'hostCoreId': host.hostCoreId,
          'e2ee': resEnv.toJson(),
        });
        return;
      }
      if (path == '/api/e2ee/events' && req.method == 'GET') {
        req.response.statusCode = 200;
        req.response.headers.set('content-type', 'text/event-stream');
        req.response.headers.set('cache-control', 'no-cache');
        if (host.servePlaintextSse) {
          req.response.write('data: {"type":"state","plain":true}\n\n');
          await req.response.flush();
          await req.response.close();
          return;
        }
        final cipher = host.sessions.values.first;
        final evEnv = await cipher.sealEnvelope(
          dir: E2eeDirection.h2c,
          kind: E2eeFrameKind.sseEvent,
          streamId: 'sse',
          plaintext: utf8.encode(jsonEncode(<String, dynamic>{'type': 'theme.changed', 'gen': 7})),
        );
        req.response.write('id: ${host.hostCoreId}:1\n');
        req.response.write('data: ${jsonEncode(evEnv.toJson())}\n\n');
        req.response.write('id: ${host.hostCoreId}:2\n');
        req.response.write('event: resync\n');
        req.response.write('data: {"type":"resync","reason":"buffer_overflow","latestSeq":2}\n\n');
        await req.response.flush();
        await req.response.close();
        return;
      }
      if (path == '/api/pty/ws') {
        final e2eeParam = req.uri.queryParameters['e2ee'] ?? req.headers.value('x-gild-e2ee') ?? '';
        if (host.rejectPtyWith403 || (requireE2ee && e2eeParam != kGildE2eeV2Suite)) {
          await writeJson(403, <String, dynamic>{'ok': false, 'code': 'e2ee_required', 'error': 'E2EE v2 required'});
          return;
        }
        final ws = await WebSocketTransformer.upgrade(req);
        if (host.sendUpgradeErrorOnPty) {
          ws.add(jsonEncode(<String, dynamic>{
            'type': 'error',
            'code': 'upgrade_required',
            'error': 'gild-e2ee-v2 required',
          }));
          await ws.close(1008, 'upgrade_required');
          return;
        }
        if (host.sendPlaintextPtyAfterConnect) {
          ws.add(jsonEncode(<String, dynamic>{'type': 'meta', 'cols': 80, 'rows': 24}));
          return;
        }
        if (host.sendPlaintextBinaryPtyAfterConnect) {
          ws.add(utf8.encode('PLAINTEXT_LEAK'));
          return;
        }
        ws.listen((event) async {
          final E2eeEnvelope env;
          final bool replyBinary;
          if (event is List<int>) {
            env = decodeCompactPtyFrame(event);
            replyBinary = true;
          } else {
            final wrapped = jsonDecode(event as String) as Map<String, dynamic>;
            env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(wrapped['e2ee'] as Map));
            replyBinary = false;
          }
          final cipher = host.sessions[env.sid]!;
          final pt = await cipher.openEnvelope(
            expectedDir: E2eeDirection.c2h,
            expectedKind: E2eeFrameKind.ptyCtrl,
            envelope: env,
          );
          final ctrl = jsonDecode(utf8.decode(pt)) as Map<String, dynamic>;
          final metaEnv = await cipher.sealEnvelope(
            dir: E2eeDirection.h2c,
            kind: E2eeFrameKind.ptyCtrl,
            streamId: env.streamId,
            plaintext: utf8.encode(jsonEncode(<String, dynamic>{
              'type': 'meta',
              'cols': ctrl['cols'] ?? 96,
              'rows': ctrl['rows'] ?? 30,
              'desktopCols': 120,
              'desktopRows': 40,
            })),
          );
          final dataEnv = await cipher.sealEnvelope(
            dir: E2eeDirection.h2c,
            kind: E2eeFrameKind.ptyData,
            streamId: env.streamId,
            plaintext: utf8.encode('ECHO:${ctrl['type']}:${ctrl['data'] ?? ctrl['bytes'] ?? ''}'),
          );
          if (replyBinary) {
            ws.add(encodeCompactPtyFrame(metaEnv));
            ws.add(encodeCompactPtyFrame(dataEnv));
          } else {
            ws.add(jsonEncode(<String, dynamic>{'type': 'e2ee_frame', 'e2ee': metaEnv.toJson()}));
            ws.add(jsonEncode(<String, dynamic>{'type': 'e2ee_frame', 'e2ee': dataEnv.toJson()}));
          }
        });
        return;
      }
      if (path == '/api/state') {
        host.hitPlaintextState = true;
      }
      await writeJson(403, <String, dynamic>{'ok': false, 'code': 'e2ee_required', 'error': 'E2EE v2 envelope required'});
    }),
  );

  final profile = GatewayProfile(
    name: 'MockRelay',
    baseUrl: 'http://127.0.0.1:${server.port}',
    token: 'tok_test',
  );
  return (server: server, profile: profile, host: host);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final vectors = _loadVectors();
  final hs = vectors['handshake'] as Map<String, dynamic>;
  final positive = vectors['positive'] as Map<String, dynamic>;
  final negative = (vectors['negative'] as List).cast<Map<String, dynamic>>();

  group('gild-e2ee-v2 canonical vectors', () {
    test('identity keys, safety codes, 3-DH, HKDF-SHA256, and confirmation MACs match byte-for-byte', () async {
      final hostIdMap = hs['hostIdentity'] as Map<String, dynamic>;
      final clientIdMap = hs['clientIdentity'] as Map<String, dynamic>;
      final hostEphMap = hs['hostEphemeral'] as Map<String, dynamic>;
      final clientEphMap = hs['clientEphemeral'] as Map<String, dynamic>;

      final hostId = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes(hostIdMap['privHex'] as String));
      final clientId = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes(clientIdMap['privHex'] as String));
      final hostEph = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes(hostEphMap['privHex'] as String));
      final clientEph = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes(clientEphMap['privHex'] as String));

      expect(bytesToHex(hostId.publicBytes), hostIdMap['pubHex']);
      expect(hostId.publicB64Url, hostIdMap['pubB64Url']);
      expect(await hostId.safetyCode(), hostIdMap['safetyCode']);

      expect(bytesToHex(clientId.publicBytes), clientIdMap['pubHex']);
      expect(clientId.publicB64Url, clientIdMap['pubB64Url']);
      expect(await clientId.safetyCode(), clientIdMap['safetyCode']);

      expect(bytesToHex(hostEph.publicBytes), hostEphMap['pubHex']);
      expect(bytesToHex(clientEph.publicBytes), clientEphMap['pubHex']);

      final params = await _vectorParams(hs);
      final dh1 = await clientId.diffieHellman(params.hostEphPub);
      final dh2 = await clientEph.diffieHellman(params.hostIdPub);
      final dh3 = await clientEph.diffieHellman(params.hostEphPub);
      expect(bytesToHex(dh1), hs['dh1Hex']);
      expect(bytesToHex(dh2), hs['dh2Hex']);
      expect(bytesToHex(dh3), hs['dh3Hex']);

      final sid = b64UrlDecodeNoPad(hs['sessionIdB64Url'] as String);
      expect(bytesToHex(sid), hs['sessionIdHex']);

      final salt = await buildHkdfSalt(
        sessionId: sid,
        hostCoreId: params.hostCoreId,
        deviceId: params.deviceId,
        clientIdPub: params.clientIdPub,
        hostIdPub: params.hostIdPub,
        clientEphPub: params.clientEphPub,
        hostEphPub: params.hostEphPub,
      );
      expect(bytesToHex(salt), hs['saltHex']);
      expect(
        bytesToHex(buildHkdfInfo(dir: E2eeDirection.c2h, hostCoreId: params.hostCoreId, deviceId: params.deviceId, sessionId: sid)),
        hs['infoC2hHex'],
      );
      expect(
        bytesToHex(buildHkdfInfo(dir: E2eeDirection.h2c, hostCoreId: params.hostCoreId, deviceId: params.deviceId, sessionId: sid)),
        hs['infoH2cHex'],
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

      expect(clientKeys.sessionIdB64Url, hs['sessionIdB64Url']);
      expect(bytesToHex(clientKeys.c2hKey), hs['c2hKeyHex']);
      expect(bytesToHex(clientKeys.h2cKey), hs['h2cKeyHex']);
      expect(clientKeys.c2hKey, hostKeys.c2hKey);
      expect(clientKeys.h2cKey, hostKeys.h2cKey);
      expect(b64UrlEncodeNoPad(clientKeys.confirmHost), hs['confirmHostB64Url']);
      expect(b64UrlEncodeNoPad(clientKeys.confirmClient), hs['confirmClientB64Url']);
      verifyConfirmHost(clientKeys, hostKeys.confirmHost);
      verifyConfirmClient(hostKeys, clientKeys.confirmClient);

      await expectLater(
        () => clientId.diffieHellman(Uint8List(32)),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'low_order_point')),
      );

      clientId.dispose();
      hostId.dispose();
      clientEph.dispose();
      hostEph.dispose();
      clientKeys.dispose();
      hostKeys.dispose();
    });

    test('all 5 positive vectors match byte-for-byte including compact 0x02 binary and 2-chunk media SHA-256', () async {
      final clientId = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes((hs['clientIdentity'] as Map)['privHex'] as String));
      final clientEph = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes((hs['clientEphemeral'] as Map)['privHex'] as String));
      final params = await _vectorParams(hs);
      final senderKeys = await deriveSessionKeysClient(clientIdentity: clientId, clientEphemeral: clientEph, params: params);
      final recvKeys = await deriveSessionKeysClient(clientIdentity: clientId, clientEphemeral: clientEph, params: params);
      final sender = E2eeSessionCipher(hostCoreId: params.hostCoreId, deviceId: params.deviceId, keys: senderKeys);
      final receiver = E2eeSessionCipher(hostCoreId: params.hostCoreId, deviceId: params.deviceId, keys: recvKeys);

      for (final key in ['rpcRequest', 'rpcResponse', 'sseEvent', 'ptyFrame']) {
        final vec = positive[key] as Map<String, dynamic>;
        final expectedEnv = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
        final ptBytes = base64Decode(vec['plaintextB64'] as String);
        expect(ptBytes.length, vec['plaintextLen']);

        expect(bytesToHex(buildV2Nonce(expectedEnv.dir, expectedEnv.seq)), vec['nonceHex']);
        expect(
          bytesToHex(
            buildBaseAad(
              sessionId: senderKeys.sessionId,
              hostCoreId: params.hostCoreId,
              deviceId: params.deviceId,
              dir: expectedEnv.dir,
              seq: expectedEnv.seq,
              kind: expectedEnv.kind,
              streamId: expectedEnv.streamId,
            ),
          ),
          vec['aadHex'],
        );

        final sealed = await sender.sealEnvelope(
          dir: expectedEnv.dir,
          kind: expectedEnv.kind,
          streamId: expectedEnv.streamId,
          plaintext: ptBytes,
          seq: expectedEnv.seq,
        );
        expect(sealed.toJson(), expectedEnv.toJson(), reason: 'Seal mismatch on $key');

        final opened = await receiver.openEnvelope(
          expectedDir: expectedEnv.dir,
          expectedKind: expectedEnv.kind,
          envelope: expectedEnv,
        );
        expect(opened, ptBytes, reason: 'Open mismatch on $key');

        if (key == 'ptyFrame') {
          final compact = encodeCompactPtyFrame(sealed);
          final expectedCompact = base64Decode(vec['compactBinaryFrameB64'] as String);
          expect(compact, expectedCompact);
          final decoded = decodeCompactPtyFrame(compact);
          expect(decoded.toJson(), expectedEnv.toJson());
          expect(() => decodeCompactPtyFrame(compact.sublist(0, compact.length - 1)), throwsA(isA<E2eeV2Exception>()));
          expect(() => decodeCompactPtyFrame([...compact, 0x00]), throwsA(isA<E2eeV2Exception>()));
        }
      }

      // 2-chunk 64 KiB + 128 B mediaChunks vector.
      final mediaVec = positive['mediaChunks'] as Map<String, dynamic>;
      final chunks = (mediaVec['chunks'] as List).cast<Map<String, dynamic>>();
      final combined = BytesBuilder(copy: false);
      final expectedChunkBytes = <Uint8List>[];
      for (final ch in chunks) {
        final raw = base64Decode(ch['plaintextB64'] as String);
        expectedChunkBytes.add(raw);
        combined.add(raw);
      }
      final fullPlaintext = combined.toBytes();
      expect(fullPlaintext.length, mediaVec['totalBytes']);
      expect(await sha256Hex(fullPlaintext), mediaVec['fullSha256Hex']);

      final sealedChunks = await sender.sealMediaChunks(
        dir: E2eeDirection.h2c,
        streamId: mediaVec['streamId'] as String,
        data: fullPlaintext,
        startSeq: (chunks.first['envelope'] as Map)['seq'] as int,
      );
      expect(sealedChunks.length, mediaVec['totalChunks']);

      final reassembled = BytesBuilder(copy: false);
      for (var i = 0; i < chunks.length; i++) {
        final ch = chunks[i];
        final expectedEnv = E2eeEnvelope.fromJson(Map<String, dynamic>.from(ch['envelope'] as Map));
        expect(bytesToHex(buildV2Nonce(expectedEnv.dir, expectedEnv.seq)), ch['nonceHex']);
        expect(
          bytesToHex(
            buildMediaAad(
              sessionId: senderKeys.sessionId,
              hostCoreId: params.hostCoreId,
              deviceId: params.deviceId,
              dir: expectedEnv.dir,
              seq: expectedEnv.seq,
              streamId: expectedEnv.streamId,
              chunkIndex: expectedEnv.chunkIndex!,
              totalChunks: expectedEnv.totalChunks!,
              isFinal: expectedEnv.isFinal!,
            ),
          ),
          ch['aadHex'],
        );
        expect(sealedChunks[i].toJson(), expectedEnv.toJson(), reason: 'Media chunk $i seal mismatch');
        final openedChunk = await receiver.openMediaChunk(expectedDir: E2eeDirection.h2c, envelope: expectedEnv);
        expect(openedChunk, expectedChunkBytes[i]);
        reassembled.add(openedChunk);
      }
      expect(await sha256Hex(reassembled.toBytes()), mediaVec['fullSha256Hex']);

      sender.dispose();
      receiver.dispose();
      clientId.dispose();
      clientEph.dispose();
    });

    test('all 6 negative vectors fail with canonical codes and never poison replay window', () async {
      final clientId = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes((hs['clientIdentity'] as Map)['privHex'] as String));
      final clientEph = await E2eeIdentityKeypair.fromPrivateBytes(hexToBytes((hs['clientEphemeral'] as Map)['privHex'] as String));
      final params = await _vectorParams(hs);

      Future<E2eeSessionCipher> freshCipher() async {
        final keys = await deriveSessionKeysClient(clientIdentity: clientId, clientEphemeral: clientEph, params: params);
        return E2eeSessionCipher(hostCoreId: params.hostCoreId, deviceId: params.deviceId, keys: keys);
      }

      expect(negative.length, 6);
      for (final vec in negative) {
        final name = vec['name'] as String;
        final expectedErr = vec['expectedError'] as String;
        final cipher = await freshCipher();
        switch (name) {
          case 'flipped_aad_bit':
            final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
            final tamperedAad = hexToBytes(vec['tamperedAadHex'] as String);
            await expectLater(
              () => cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: env, aadOverride: tamperedAad),
              throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', expectedErr)),
              reason: name,
            );
            // Replay window MUST remain clean after AEAD failure so authentic seq=1 still opens.
            final validPt = await cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: env);
            expect(validPt.isNotEmpty, isTrue);
          case 'replayed_seq':
            final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
            await cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: env);
            await expectLater(
              () => cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: env),
              throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', expectedErr)),
              reason: name,
            );
          case 'out_of_window_seq':
            final priming = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['primingEnvelope'] as Map));
            final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
            await cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: priming);
            await expectLater(
              () => cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: env),
              throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', expectedErr)),
              reason: name,
            );
          case 'reused_session_id':
            final store = SeenSessionIdStore(initial: (vec['seenSessionIds'] as List).cast<String>());
            expect(
              () => store.claim(vec['attemptedSessionId'] as String),
              throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', expectedErr)),
              reason: name,
            );
          case 'wrong_direction_key':
            final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
            await expectLater(
              () => cipher.openEnvelope(expectedDir: E2eeDirection.h2c, envelope: env),
              throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', expectedErr)),
              reason: name,
            );
          case 'tampered_media_chunk_is_final':
            final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
            await expectLater(
              () => cipher.openMediaChunk(expectedDir: E2eeDirection.h2c, envelope: env),
              throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', expectedErr)),
              reason: name,
            );
          default:
            fail('Unexpected negative vector: $name');
        }

        // Also check revocation gate before decrypt on seq=1.
        if (name == 'replayed_seq') {
          final env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(vec['envelope'] as Map));
          await expectLater(
            () => cipher.openEnvelope(expectedDir: E2eeDirection.c2h, envelope: env, isRevoked: () => true),
            throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'device_revoked')),
          );
        }
        cipher.dispose();
      }
      clientId.dispose();
      clientEph.dispose();
    });

    test('identity keypair persists and reloads through SecureStoreChannel', () async {
      final backing = <String, String>{};
      const ch = MethodChannel('herdr_chat_mobile/secure_store_test');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ch, (call) async {
        final args = Map<String, dynamic>.from(call.arguments as Map);
        final key = args['key'] as String;
        switch (call.method) {
          case 'read':
            return backing[key];
          case 'write':
            backing[key] = args['value'] as String;
            return true;
          case 'delete':
            backing.remove(key);
            return true;
        }
        return null;
      });
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ch, null);
      });

      final store = SecureStoreChannel(ch, true);
      final kp1 = await E2eeIdentityKeypair.loadOrCreate(store);
      final kp2 = await E2eeIdentityKeypair.loadOrCreate(store);
      expect(kp2.publicB64Url, kp1.publicB64Url);
      expect(await kp2.safetyCode(), await kp1.safetyCode());
      kp1.dispose();
      kp2.dispose();
    });

    test('ensureNativeCryptographyInitialized safely falls back in headless tests and on plugin errors', () {
      resetNativeCryptographyForTest();
      expect(ensureNativeCryptographyInitialized(), isFalse);
      expect(isNativeCryptographyEnabled, isFalse);

      var skipped = true;
      expect(
        ensureNativeCryptographyInitialized(
          isSupportedPlatform: () => false,
          enableNative: () {
            skipped = false;
          },
        ),
        isFalse,
      );
      expect(skipped, isTrue);

      for (final err in <Object>[
        MissingPluginException('cryptography_flutter'),
        UnsupportedError('no native crypto'),
        PlatformException(code: 'unavailable'),
      ]) {
        expect(
          ensureNativeCryptographyInitialized(
            isSupportedPlatform: () => true,
            enableNative: () => throw err,
          ),
          isFalse,
        );
      }

      expect(
        ensureNativeCryptographyInitialized(isSupportedPlatform: () => true),
        isFalse,
      );

      var calls = 0;
      expect(
        ensureNativeCryptographyInitialized(
          isSupportedPlatform: () => true,
          enableNative: () {
            calls++;
          },
        ),
        isTrue,
      );
      expect(calls, 1);
    });

    test('SeenSessionIdStore and PinnedHostStore fail closed on corrupt JSON, invalid schema, and read errors', () async {
      final backing = <String, String>{};
      const ch = MethodChannel('herdr_chat_mobile/secure_store_e2ee_fail_closed_test');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ch, (call) async {
        final args = Map<String, dynamic>.from(call.arguments as Map);
        final key = args['key'] as String;
        switch (call.method) {
          case 'read':
            return backing[key];
          case 'write':
            backing[key] = args['value'] as String;
            return true;
          case 'delete':
            backing.remove(key);
            return true;
        }
        return null;
      });
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(ch, null);
      });

      final store = SecureStoreChannel(ch, true);
      final validHostKey = b64UrlEncodeNoPad(List<int>.filled(kE2eeKeyBytes, 0x11));
      final otherHostKey = b64UrlEncodeNoPad(List<int>.filled(kE2eeKeyBytes, 0x22));

      // Absent and blank storage values initialize cleanly.
      final emptySeen = SeenSessionIdStore();
      await emptySeen.ensureLoaded(store);
      expect(emptySeen.contains('sid_a'), isFalse);

      backing[kE2eeSeenSessionsStoreKey] = '   ';
      final blankSeen = SeenSessionIdStore();
      await blankSeen.ensureLoaded(store);
      expect(blankSeen.contains('sid_a'), isFalse);

      // Valid persisted replay history loads and blocks reuse.
      backing[kE2eeSeenSessionsStoreKey] = jsonEncode(['sid_existing']);
      final validSeen = SeenSessionIdStore();
      await validSeen.ensureLoaded(store);
      expect(validSeen.contains('sid_existing'), isTrue);
      expect(
        () => validSeen.claim('sid_existing'),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'session_id_reused')),
      );

      // Corrupt JSON / wrong schema / invalid entry throw storage_error without marking loaded.
      for (final bad in <String>['{not-json', '{"sid":true}', '["sid_ok", 123]', '[""]']) {
        backing[kE2eeSeenSessionsStoreKey] = bad;
        final s = SeenSessionIdStore();
        await expectLater(
          () => s.ensureLoaded(store),
          throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'storage_error')),
          reason: 'SeenSessionIdStore should reject $bad',
        );
        expect(s.contains('sid_ok'), isFalse, reason: 'Failed load must not mutate seen set for $bad');
        await expectLater(
          () => s.ensureLoaded(store),
          throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'storage_error')),
          reason: 'SeenSessionIdStore must remain unloaded after failure for $bad',
        );
      }

      // Read exception throws storage_error.
      final errSeen = SeenSessionIdStore();
      await expectLater(
        () => errSeen.ensureLoaded(_ThrowingSecureStore(StateError('keystore unavailable'))),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'storage_error')),
      );

      // PinnedHostStore: absent and blank values initialize cleanly.
      final emptyPins = PinnedHostStore();
      await emptyPins.ensureLoaded(store);
      expect(emptyPins.getPin('host_a'), isNull);

      backing[kE2eePinnedHostsStoreKey] = '';
      final blankPins = PinnedHostStore();
      await blankPins.ensureLoaded(store);
      expect(blankPins.getPin('host_a'), isNull);

      // Valid persisted host pin loads and blocks key substitution.
      backing[kE2eePinnedHostsStoreKey] = jsonEncode({'host_a': validHostKey});
      final validPins = PinnedHostStore();
      await validPins.ensureLoaded(store);
      expect(validPins.getPin('host_a'), validHostKey);
      expect(
        () => validPins.verifyOrPin('host_a', otherHostKey),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'host_key_mismatch')),
      );

      // Corrupt JSON / wrong schema / invalid entry / bad key length throw storage_error without marking loaded.
      for (final bad in <String>[
        '[broken-json',
        '["host_a"]',
        jsonEncode({'host_a': validHostKey, 'host_b': ''}),
        jsonEncode({'host_a': 42}),
        jsonEncode({'host_a': validHostKey, 'host_b': 'not-32-bytes'}),
      ]) {
        backing[kE2eePinnedHostsStoreKey] = bad;
        final p = PinnedHostStore();
        await expectLater(
          () => p.ensureLoaded(store),
          throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'storage_error')),
          reason: 'PinnedHostStore should reject $bad',
        );
        expect(p.getPin('host_a'), isNull, reason: 'Failed load must not partially apply pins for $bad');
        await expectLater(
          () => p.ensureLoaded(store),
          throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'storage_error')),
          reason: 'PinnedHostStore must remain unloaded after failure for $bad',
        );
      }

      // Read exception throws storage_error.
      final errPins = PinnedHostStore();
      await expectLater(
        () => errPins.ensureLoaded(_ThrowingSecureStore(StateError('keychain locked'))),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'storage_error')),
      );
    });
  });

  group('HttpHerdrTransport & PtySocketClient E2EE v2 integration', () {
    HttpOverrides? prevOverrides;
    setUp(() {
      prevOverrides = HttpOverrides.current;
      HttpOverrides.global = _RealHttpOverrides();
    });
    tearDown(() {
      HttpOverrides.global = prevOverrides;
    });

    test('HttpHerdrTransport negotiates handshake, encrypts concurrent RPC/SSE, and fails closed', () async {
      final relay = await _startMockRelay(requireE2ee: true);
      final transport = HttpHerdrTransport(requireE2ee: true, deviceId: 'dev_flutter_test');
      addTearDown(() async {
        transport.close();
        relay.host.hostIdentity.dispose();
        await relay.server.close(force: true);
      });

      final health = await transport.getJson(relay.profile, '/api/health');
      expect(health['e2eeVersion'], kGildE2eeV2Suite);
      expect(await transport.refreshMediaTicket(relay.profile), isNull);
      expect(relay.host.hitAuthTicket, isFalse);

      // Concurrent encrypted RPC calls must use strictly distinct monotonic seq values.
      final results = await Future.wait([
        transport.getJson(relay.profile, '/api/state'),
        transport.postJson(relay.profile, '/api/send', <String, dynamic>{'address': 't1', 'text': 'hi'}),
        transport.getJson(relay.profile, '/api/chat?address=t1'),
      ]);
      expect(results[0]['echoPath'], '/api/state');
      expect(results[1]['echoMethod'], 'POST');
      expect(results[2]['echoPath'], '/api/chat?address=t1');
      expect(relay.host.hitPlaintextState, isFalse);
      expect(relay.host.seenC2hSeqs.toSet().length, relay.host.seenC2hSeqs.length);

      // Encrypted SSE + resync event.
      final events = await transport.subscribeEvents(relay.profile, deviceId: 'dev_flutter_test').toList();
      expect(events.length, 2);
      expect(events[0]['type'], 'theme.changed');
      expect(events[1]['type'], 'resync');

      // Fail closed on unencrypted HTTP 200 RPC response.
      relay.host.servePlaintextRpc = true;
      await expectLater(
        () => transport.getJson(relay.profile, '/api/state'),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'e2ee_required')),
      );
      relay.host.servePlaintextRpc = false;

      // Fail closed on HTTP 403 e2ee_required, 426 upgrade_required, 403 device_revoked.
      relay.host.serveE2eeRequiredOnRpc = true;
      await expectLater(
        () => transport.getJson(relay.profile, '/api/state'),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'e2ee_required').having((e) => e.statusCode, 'statusCode', 403)),
      );
      relay.host.serveE2eeRequiredOnRpc = false;

      relay.host.serveUpgradeOnRpc = true;
      await expectLater(
        () => transport.getJson(relay.profile, '/api/state'),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'upgrade_required').having((e) => e.statusCode, 'statusCode', 426)),
      );
      relay.host.serveUpgradeOnRpc = false;

      relay.host.serveRevokedOnRpc = true;
      await expectLater(
        () => transport.getJson(relay.profile, '/api/state'),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'device_revoked').having((e) => e.statusCode, 'statusCode', 403)),
      );
      relay.host.serveRevokedOnRpc = false;

      // Fail closed on unencrypted SSE payload.
      relay.host.servePlaintextSse = true;
      await expectLater(
        () => transport.subscribeEvents(relay.profile, deviceId: 'dev_flutter_test').toList(),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'e2ee_required')),
      );
      relay.host.servePlaintextSse = false;

      // Reject mismatched host identity key during re-handshake.
      final bogusKey = await E2eeIdentityKeypair.generate();
      transport.clearE2eeSession(relay.profile);
      relay.host.overrideListedPub = bogusKey.publicB64Url;
      await expectLater(
        () => transport.getJson(relay.profile, '/api/state'),
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'host_key_mismatch')),
      );
      bogusKey.dispose();
    });

    test('PtySocketClient handles compact 0x02 binary & JSON e2ee_frame and fails closed on plaintext', () async {
      final relay = await _startMockRelay(requireE2ee: true);
      final transport = HttpHerdrTransport(requireE2ee: true, deviceId: 'dev_pty_test');
      addTearDown(() async {
        transport.close();
        relay.host.hostIdentity.dispose();
        await relay.server.close(force: true);
      });

      // Missing cipher with requireE2ee=true must refuse without opening plaintext WS.
      final missingErrors = <String>[];
      final missingPty = PtySocketClient(
        onData: (_) => fail('unexpected plaintext data'),
        onMeta: (_, _, _, _) => fail('unexpected plaintext meta'),
        onState: (st, err) {
          if (st == PtyLinkState.error && err != null) missingErrors.add(err);
        },
        requireE2ee: true,
      );
      await missingPty.connect(relay.profile, 't1');
      expect(missingErrors.any((e) => e.contains('e2ee_required')), isTrue);
      missingPty.dispose();

      // Establish real E2EE v2 session via handshake.
      final cipher = (await transport.ensureE2eeSession(relay.profile))!;

      // 1) Compact 0x02 binary PTY round-trip.
      final binData = Completer<String>();
      final binMeta = Completer<(int, int, int, int)>();
      final binLive = Completer<void>();
      final binPty = PtySocketClient(
        onData: (chunk) {
          if (!binData.isCompleted) binData.complete(chunk);
        },
        onMeta: (c, r, dc, dr) {
          if (!binMeta.isCompleted) binMeta.complete((c, r, dc, dr));
        },
        onState: (st, _) {
          if (st == PtyLinkState.live && !binLive.isCompleted) binLive.complete();
        },
        e2eeCipher: cipher,
        requireE2ee: true,
        useCompactBinary: true,
      );
      await binPty.connect(relay.profile, 't1');
      await binLive.future.timeout(const Duration(seconds: 5));
      binPty.sendInput('ls\n');
      expect(await binData.future.timeout(const Duration(seconds: 5)), 'ECHO:input:ls\n');
      expect(await binMeta.future.timeout(const Duration(seconds: 5)), (96, 30, 120, 40));
      binPty.dispose();

      // 2) JSON e2ee_frame PTY round-trip.
      final jsonData = Completer<String>();
      final jsonLive = Completer<void>();
      final jsonPty = PtySocketClient(
        onData: (chunk) {
          if (!jsonData.isCompleted) jsonData.complete(chunk);
        },
        onMeta: (_, _, _, _) {},
        onState: (st, _) {
          if (st == PtyLinkState.live && !jsonLive.isCompleted) jsonLive.complete();
        },
        e2eeCipher: cipher,
        requireE2ee: true,
        useCompactBinary: false,
      );
      await jsonPty.connect(relay.profile, 't1');
      await jsonLive.future.timeout(const Duration(seconds: 5));
      jsonPty.sendCredit(65536);
      expect(await jsonData.future.timeout(const Duration(seconds: 5)), 'ECHO:credit:65536');
      jsonPty.dispose();

      // 3) Reject unencrypted text frame from server.
      relay.host.sendPlaintextPtyAfterConnect = true;
      final plainTextErr = Completer<String>();
      final badTextPty = PtySocketClient(
        onData: (_) => fail('plaintext text PTY leaked'),
        onMeta: (_, _, _, _) => fail('plaintext meta PTY leaked'),
        onState: (st, err) {
          if (st == PtyLinkState.error && err != null && !plainTextErr.isCompleted) plainTextErr.complete(err);
        },
        e2eeCipher: cipher,
        requireE2ee: true,
      );
      await badTextPty.connect(relay.profile, 't1');
      expect(await plainTextErr.future.timeout(const Duration(seconds: 5)), contains('invalid_frame'));
      badTextPty.dispose();
      relay.host.sendPlaintextPtyAfterConnect = false;

      // 4) Reject unencrypted binary bytes from server.
      relay.host.sendPlaintextBinaryPtyAfterConnect = true;
      final plainBinErr = Completer<String>();
      final badBinPty = PtySocketClient(
        onData: (_) => fail('plaintext binary PTY leaked'),
        onMeta: (_, _, _, _) => fail('plaintext meta leaked'),
        onState: (st, err) {
          if (st == PtyLinkState.error && err != null && !plainBinErr.isCompleted) plainBinErr.complete(err);
        },
        e2eeCipher: cipher,
        requireE2ee: true,
      );
      await badBinPty.connect(relay.profile, 't1');
      expect(await plainBinErr.future.timeout(const Duration(seconds: 5)), contains('invalid_frame'));
      badBinPty.dispose();
      relay.host.sendPlaintextBinaryPtyAfterConnect = false;

      // 5) Surface upgrade_required error frame from relay.
      relay.host.sendUpgradeErrorOnPty = true;
      final upgErr = Completer<String>();
      final upgPty = PtySocketClient(
        onData: (_) {},
        onMeta: (_, _, _, _) {},
        onState: (st, err) {
          if (st == PtyLinkState.error && err != null && !upgErr.isCompleted) upgErr.complete(err);
        },
        e2eeCipher: cipher,
        requireE2ee: true,
      );
      await upgPty.connect(relay.profile, 't1');
      expect(await upgErr.future.timeout(const Duration(seconds: 5)), contains('upgrade_required'));
      upgPty.dispose();
      relay.host.sendUpgradeErrorOnPty = false;

      // 6) Surface HTTP 403 rejection cleanly on WS upgrade failure.
      relay.host.rejectPtyWith403 = true;
      final rejErr = Completer<String>();
      final rejPty = PtySocketClient(
        onData: (_) {},
        onMeta: (_, _, _, _) {},
        onState: (st, err) {
          if (st == PtyLinkState.error && err != null && !rejErr.isCompleted) rejErr.complete(err);
        },
        e2eeCipher: cipher,
        requireE2ee: true,
      );
      await rejPty.connect(relay.profile, 't1');
      expect(await rejErr.future.timeout(const Duration(seconds: 5)), isNotEmpty);
      rejPty.dispose();
    });

    test('E2eeSessionCipher concurrent dispose() rejects in-flight sealEnvelope and openEnvelope with rehandshake_required', () async {
      final keysA = E2eeSessionKeys(
        sessionId: Uint8List.fromList(List<int>.generate(kE2eeSessionIdBytes, (i) => i + 1)),
        c2hKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i * 7 + 3) & 0xff)),
        h2cKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i * 11 + 5) & 0xff)),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final cipherA = E2eeSessionCipher(hostCoreId: 'host-disp', deviceId: 'dev-disp', keys: keysA);
      final sealFuture = cipherA.sealEnvelope(
        dir: E2eeDirection.c2h,
        kind: E2eeFrameKind.ptyCtrl,
        streamId: 'pty_ch_1',
        plaintext: utf8.encode('hello'),
      );
      cipherA.dispose();
      await expectLater(
        sealFuture,
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'rehandshake_required')),
      );

      final keysB1 = E2eeSessionKeys(
        sessionId: Uint8List.fromList(List<int>.generate(kE2eeSessionIdBytes, (i) => i + 9)),
        c2hKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i * 5 + 1) & 0xff)),
        h2cKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i * 13 + 7) & 0xff)),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final keysB2 = E2eeSessionKeys(
        sessionId: Uint8List.fromList(keysB1.sessionId),
        c2hKey: Uint8List.fromList(keysB1.c2hKey),
        h2cKey: Uint8List.fromList(keysB1.h2cKey),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final sender = E2eeSessionCipher(hostCoreId: 'host-disp', deviceId: 'dev-disp', keys: keysB1);
      final receiver = E2eeSessionCipher(hostCoreId: 'host-disp', deviceId: 'dev-disp', keys: keysB2);
      final env = await sender.sealEnvelope(
        dir: E2eeDirection.h2c,
        kind: E2eeFrameKind.ptyData,
        streamId: 'pty_ch_1',
        plaintext: utf8.encode('payload'),
      );
      final openFuture = receiver.openEnvelope(expectedDir: E2eeDirection.h2c, envelope: env);
      receiver.dispose();
      await expectLater(
        openFuture,
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'rehandshake_required')),
      );
      sender.dispose();

      // Media chunk seal/open paths also reject with rehandshake_required on concurrent dispose.
      final keysM1 = E2eeSessionKeys(
        sessionId: Uint8List.fromList(List<int>.generate(kE2eeSessionIdBytes, (i) => i + 17)),
        c2hKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i * 3 + 11) & 0xff)),
        h2cKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i * 9 + 13) & 0xff)),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final keysM2 = E2eeSessionKeys(
        sessionId: Uint8List.fromList(keysM1.sessionId),
        c2hKey: Uint8List.fromList(keysM1.c2hKey),
        h2cKey: Uint8List.fromList(keysM1.h2cKey),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final mediaSender = E2eeSessionCipher(hostCoreId: 'host-disp', deviceId: 'dev-disp', keys: keysM1);
      final mediaChunks = await mediaSender.sealMediaChunks(
        dir: E2eeDirection.h2c,
        streamId: 'media_1',
        data: utf8.encode('media-bytes'),
      );
      final sealMediaFuture = mediaSender.sealMediaChunks(
        dir: E2eeDirection.c2h,
        streamId: 'media_2',
        data: utf8.encode('more-media'),
      );
      mediaSender.dispose();
      await expectLater(
        sealMediaFuture,
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'rehandshake_required')),
      );

      final mediaRecv = E2eeSessionCipher(hostCoreId: 'host-disp', deviceId: 'dev-disp', keys: keysM2);
      final openMediaFuture = mediaRecv.openMediaChunk(
        expectedDir: E2eeDirection.h2c,
        envelope: mediaChunks.first,
      );
      mediaRecv.dispose();
      await expectLater(
        openMediaFuture,
        throwsA(isA<E2eeV2Exception>().having((e) => e.code, 'code', 'rehandshake_required')),
      );
    });

    test('PtySocketClient discards queued encrypted frames after fatal policy error', () async {
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      addTearDown(() => server.close(force: true));
      final keys1 = E2eeSessionKeys(
        sessionId: Uint8List.fromList(List<int>.generate(kE2eeSessionIdBytes, (i) => i + 21)),
        c2hKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i + 1) & 0xff)),
        h2cKey: Uint8List.fromList(List<int>.generate(kE2eeKeyBytes, (i) => (i + 33) & 0xff)),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final keys2 = E2eeSessionKeys(
        sessionId: Uint8List.fromList(keys1.sessionId),
        c2hKey: Uint8List.fromList(keys1.c2hKey),
        h2cKey: Uint8List.fromList(keys1.h2cKey),
        confirmHost: Uint8List(kE2eeKeyBytes),
        confirmClient: Uint8List(kE2eeKeyBytes),
      );
      final hostCipher = E2eeSessionCipher(hostCoreId: 'h1', deviceId: 'd1', keys: keys1);
      final clientCipher = E2eeSessionCipher(hostCoreId: 'h1', deviceId: 'd1', keys: keys2);
      addTearDown(() {
        hostCipher.dispose();
        clientCipher.dispose();
      });

      final validEnv = await hostCipher.sealEnvelope(
        dir: E2eeDirection.h2c,
        kind: E2eeFrameKind.ptyData,
        streamId: 'pty_ch_1',
        plaintext: utf8.encode('must-not-emit'),
      );
      server.listen((req) async {
        final ws = await WebSocketTransformer.upgrade(req);
        // Send a fatal plaintext policy violation frame immediately followed by a valid encrypted frame.
        ws.add('not-valid-e2ee-json');
        ws.add(encodeCompactPtyFrame(validEnv));
      });

      final emitted = <String>[];
      final errSeen = Completer<String>();
      final pty = PtySocketClient(
        onData: emitted.add,
        onMeta: (_, _, _, _) {},
        onState: (st, err) {
          if (st == PtyLinkState.error && err != null && !errSeen.isCompleted) errSeen.complete(err);
        },
        e2eeCipher: clientCipher,
        requireE2ee: true,
      );
      addTearDown(pty.dispose);
      await pty.connect(GatewayProfile(name: 'T', baseUrl: 'http://127.0.0.1:${server.port}'), 't1');
      final errMsg = await errSeen.future.timeout(const Duration(seconds: 3));
      expect(errMsg, contains('e2ee_required'));
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(emitted, isEmpty);
    });
  });
}
