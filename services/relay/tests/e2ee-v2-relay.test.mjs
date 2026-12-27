import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildV2Aad,
  buildV2Nonce,
  computeSafetyCode,
  createReplayWindow,
  createSessionIdStore,
  decodeV2BinaryFrame,
  decryptV2Envelope,
  deriveV2Keys,
  E2EE_V2_VERSION,
  encodeV2BinaryFrame,
  encryptEnvelope,
  encryptV2Envelope,
  generateE2eeKeyPair,
  verifyV2Confirm,
} from '../server/e2ee.mjs';
import { createGithubAuth } from '../server/github-auth.mjs';
import { startServer } from '../server/index.mjs';
import { createRelayHub } from '../server/relay-hub.mjs';
import { createSaasGuard } from '../server/saas-guard.mjs';
import { createSaasStore, isSqliteAvailable } from '../server/saas-store.mjs';
import { createWsFrameParser, encodeWsFrame } from '../server/ws-codec.mjs';

const VECTORS_CANDIDATES = [
  process.env.GONOW_E2EE_VECTORS_PATH,
  path.resolve(import.meta.dirname, '../../../core/spec/e2ee-v2-vectors.json'),
  path.resolve(import.meta.dirname, '../../core/spec/e2ee-v2-vectors.json'),
  path.resolve(import.meta.dirname, '../spec/e2ee-v2-vectors.json'),
].filter(Boolean);
const VECTORS_PATH = VECTORS_CANDIDATES.find((p) => existsSync(p)) || VECTORS_CANDIDATES[0];

const openWs = ({ port, pathWithQuery, headers = {} }) => new Promise((resolve, reject) => {
  const sock = net.connect(port, '127.0.0.1', () => {
    const hdrLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    sock.write(
      `GET ${pathWithQuery} HTTP/1.1\r\n` +
      `Host: 127.0.0.1:${port}\r\n` +
      `${hdrLines}` +
      `Upgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n` +
      `Sec-WebSocket-Version: 13\r\n\r\n`,
    );
  });
  let raw = Buffer.alloc(0);
  const frames = [];
  const waiters = [];
  const closeWaiters = [];
  let closed = false;
  let closeCode = null;
  let up = false;

  const flushFrame = (op, pl) => {
    if (op === 0x8) {
      closeCode = pl.length >= 2 ? pl.readUInt16BE(0) : 1005;
      return;
    }
    const item = { op, pl };
    if (waiters.length > 0) waiters.shift().resolve(item);
    else frames.push(item);
  };
  const parse = createWsFrameParser(flushFrame);
  const onData = (chunk) => {
    if (up) { parse(chunk); return; }
    raw = Buffer.concat([raw, chunk]);
    const idx = raw.indexOf('\r\n\r\n');
    if (idx < 0) return;
    const head = raw.subarray(0, idx).toString('utf8');
    const rest = raw.subarray(idx + 4);
    const statusMatch = head.match(/^HTTP\/1\.1 (\d{3})/);
    const status = statusMatch ? Number(statusMatch[1]) : 0;
    if (status !== 101) {
      sock.destroy();
      const body = rest.toString('utf8');
      resolve({ ok: false, status, head, body });
      return;
    }
    up = true;
    const ws = {
      ok: true,
      status: 101,
      sock,
      sendJson: (obj) => { if (!sock.destroyed) sock.write(encodeWsFrame(JSON.stringify(obj), 0x1, true)); },
      sendBinary: (buf) => { if (!sock.destroyed) sock.write(encodeWsFrame(buf, 0x2, true)); },
      nextFrame: (timeoutMs = 2000) => {
        if (frames.length > 0) return Promise.resolve(frames.shift());
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('ws frame timeout')), timeoutMs);
          timer.unref?.();
          waiters.push({
            resolve: (v) => { clearTimeout(timer); res(v); },
            reject: (e) => { clearTimeout(timer); rej(e); },
          });
        });
      },
      waitClose: (timeoutMs = 2000) => {
        if (closed) return Promise.resolve(closeCode);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('ws close timeout')), timeoutMs);
          timer.unref?.();
          closeWaiters.push(() => { clearTimeout(timer); res(closeCode); });
        });
      },
      close: () => { try { sock.write(encodeWsFrame(Buffer.alloc(0), 0x8, true)); sock.end(); } catch {} },
      isClosed: () => closed,
    };
    sock.on('close', () => {
      closed = true;
      while (waiters.length) waiters.shift().reject(new Error('ws closed'));
      while (closeWaiters.length) closeWaiters.shift()();
    });
    if (rest.length) parse(rest);
    resolve(ws);
  };
  sock.on('data', onData);
  sock.on('error', (err) => { if (!up) reject(err); });
});

const mkAuthMock = (loginRef) => async (url) => {
  const u = String(url);
  if (u.includes('/device/code')) return { ok: true, json: async () => ({ device_code: `dc_${loginRef.current}`, user_code: 'AAAA-BBBB', interval: 1, expires_in: 600 }) };
  if (u.includes('/access_token')) return { ok: true, json: async () => ({ access_token: `gho_${loginRef.current}` }) };
  if (u.includes('api.github.com/user')) return { ok: true, json: async () => ({ login: loginRef.current }) };
  throw new Error(`unexpected fetch: ${u}`);
};

const issueTok = async (baseUrl, loginRef, login, kind, deviceName) => {
  loginRef.current = login;
  const st = await (await fetch(`${baseUrl}/api/auth/github/start`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceName, kind }),
  })).json();
  const poll = await (await fetch(`${baseUrl}/api/auth/github/poll`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ flowId: st.flowId, verifier: st.verifier, deviceName }),
  })).json();
  assert.equal(poll.status, 'authorized');
  return poll;
};

const mkMockV2Host = async ({ port, token, hostId, hostCoreId, hostLabel, pairingCode = '', identity = generateE2eeKeyPair() }) => {
  const ws = await openWs({
    port,
    pathWithQuery: `/api/host/ws?hostId=${encodeURIComponent(hostId)}&hostCoreId=${encodeURIComponent(hostCoreId)}&label=${encodeURIComponent(hostLabel)}&platform=linux`,
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(ws.ok, true, `host ws failed: ${ws.status} ${ws.body || ''}`);

  const sessions = new Map(); // sid -> { deviceId, c2hKey, h2cKey, recvWin, sendSeq }
  const seenSessions = createSessionIdStore(64);
  const eventsReceived = [];
  const sseOpens = [];
  const deviceRevocations = [];
  const ptyReceived = [];
  const activeSse = new Set();
  const mediaUploads = new Map();
  let mediaChunksToServe = null;
  let lastPtySid = '';

  ws.sendJson({
    type: 'hello',
    hostId,
    hostCoreId,
    hostLabel,
    platform: 'linux',
    hcVerified: true,
    hcVersion: 'hc 1.3.2',
    hostFingerprint: `fp_${hostCoreId}`,
    e2eePubKey: identity.pub,
    e2eeVersion: E2EE_V2_VERSION,
    pairingCode,
  });

  // Drain welcome messages and process incoming commands continuously.
  const ready = new Promise((resolve, reject) => {
    const loop = async () => {
      try {
        while (!ws.isClosed()) {
          const { op, pl } = await ws.nextFrame(15000);
          if (op === 0x9) { ws.sock.write(encodeWsFrame(pl, 0xa, true)); continue; }
          if (op !== 0x1) continue;
          const msg = JSON.parse(pl.toString('utf8'));
          eventsReceived.push(msg);
          if (msg.type === 'welcome' && msg.trusted) resolve();
          else if (msg.type === 'error') reject(new Error(`${msg.code}: ${msg.error}`));
          else if (msg.type === 'device_revoked') deviceRevocations.push(msg);
          else if (msg.type === 'sse_open') {
            sseOpens.push(msg);
            activeSse.add(msg.sid);
          } else if (msg.type === 'sse_close') {
            activeSse.delete(msg.sid);
          } else if (msg.type === 'e2ee_handshake') {
            const hello = msg.message;
            const hostEph = generateE2eeKeyPair();
            const hostNonce = crypto.randomBytes(16);
            const keys = deriveV2Keys({
              hostCoreId,
              deviceId: hello.deviceId,
              clientIdPub: hello.clientIdPub,
              hostIdPub: identity.pub,
              clientEphPub: hello.clientEphPub,
              hostEphPub: hostEph.pub,
              clientNonce: hello.clientNonce,
              hostNonce,
              role: 'host',
              myIdPriv: identity.priv,
              myEphPriv: hostEph.priv,
            });
            seenSessions.claim(keys.sessionId);
            sessions.set(keys.sessionId, {
              deviceId: hello.deviceId,
              c2hKey: keys.c2hKey,
              h2cKey: keys.h2cKey,
              recvWin: createReplayWindow(),
              sendSeq: 0,
            });
            ws.sendJson({
              type: 'e2ee_handshake_res',
              id: msg.id,
              status: 200,
              message: {
                type: 'e2ee_hello_ack',
                v: E2EE_V2_VERSION,
                hostCoreId,
                deviceId: hello.deviceId,
                hostIdPub: identity.pub,
                hostEphPub: hostEph.pub,
                hostNonce: hostNonce.toString('base64url'),
                sessionId: keys.sessionId,
                confirmHost: keys.confirmHost,
              },
            });
          } else if (msg.type === 'rpc_req' && msg.e2ee) {
            const sess = sessions.get(msg.e2ee.sid);
            if (!sess) {
              ws.sendJson({ type: 'rpc_res', id: msg.id, status: 403, code: 'unknown_session' });
              continue;
            }
            const ptBuf = decryptV2Envelope({
              key: sess.c2hKey,
              sessionId: msg.e2ee.sid,
              hostCoreId,
              deviceId: sess.deviceId,
              envelope: msg.e2ee,
              replayWindow: sess.recvWin,
              expectedDir: 'c2h',
              expectedKind: 'rpc_req',
            });
            const reqObj = JSON.parse(ptBuf.toString('utf8'));
            sess.sendSeq += 1;
            let resEnv;
            if (reqObj.path?.startsWith('/api/image') && mediaChunksToServe) {
              const idx = Number(new URL(`http://x${reqObj.path}`).searchParams.get('chunk') || 0);
              const { chunk, totalChunks, streamId } = mediaChunksToServe(idx);
              resEnv = encryptV2Envelope({
                key: sess.h2cKey,
                sessionId: msg.e2ee.sid,
                hostCoreId,
                deviceId: sess.deviceId,
                dir: 'h2c',
                seq: sess.sendSeq,
                kind: 'media_chunk',
                streamId,
                plaintext: chunk,
                chunkIndex: idx,
                totalChunks,
                isFinal: idx === totalChunks - 1,
              });
            } else {
              const responseBody = JSON.stringify({
                status: 200,
                contentType: 'application/json; charset=utf-8',
                body: JSON.stringify({ ok: true, echoed: reqObj.body, title: 'SECRET_TERMINAL_TITLE', path: '/secret/private/path' }),
              });
              resEnv = encryptV2Envelope({
                key: sess.h2cKey,
                sessionId: msg.e2ee.sid,
                hostCoreId,
                deviceId: sess.deviceId,
                dir: 'h2c',
                seq: sess.sendSeq,
                kind: 'rpc_res',
                streamId: msg.e2ee.streamId,
                plaintext: responseBody,
              });
            }
            ws.sendJson({ type: 'rpc_res', id: msg.id, status: 200, e2ee: resEnv });
          } else if (msg.type === 'e2ee_media' && msg.e2ee) {
            const sess = sessions.get(msg.e2ee.sid);
            if (!sess) {
              ws.sendJson({ type: 'rpc_res', id: msg.id, status: 403, ok: false, code: 'unknown_session' });
              continue;
            }
            if (msg.e2ee.kind !== 'media_chunk') {
              ws.sendJson({ type: 'rpc_res', id: msg.id, status: 403, ok: false, code: 'invalid_kind', error: 'media_chunk envelope required' });
              continue;
            }
            const chunkBuf = decryptV2Envelope({
              key: sess.c2hKey,
              sessionId: msg.e2ee.sid,
              hostCoreId,
              deviceId: sess.deviceId,
              envelope: msg.e2ee,
              replayWindow: sess.recvWin,
              expectedDir: 'c2h',
              expectedKind: 'media_chunk',
            });
            if (!msg.e2ee.isFinal) {
              mediaUploads.set(msg.e2ee.streamId, [...(mediaUploads.get(msg.e2ee.streamId) || []), chunkBuf]);
              ws.sendJson({ type: 'rpc_res', id: msg.id, status: 200, ok: true, complete: false });
            } else {
              const allChunks = [...(mediaUploads.get(msg.e2ee.streamId) || []), chunkBuf];
              mediaUploads.delete(msg.e2ee.streamId);
              const totalBytes = Buffer.concat(allChunks).length;
              sess.sendSeq += 1;
              const ackEnv = encryptV2Envelope({
                key: sess.h2cKey,
                sessionId: msg.e2ee.sid,
                hostCoreId,
                deviceId: sess.deviceId,
                dir: 'h2c',
                seq: sess.sendSeq,
                kind: 'rpc_res',
                streamId: msg.e2ee.streamId,
                plaintext: JSON.stringify({ ok: true, complete: true, bytes: totalBytes }),
              });
              ws.sendJson({ type: 'rpc_res', id: msg.id, status: 200, ok: true, complete: true, e2ee: ackEnv });
            }
          } else if (msg.type === 'pty_open') {
            lastPtySid = msg.sid;
            ptyReceived.push(msg);
          } else if (msg.type === 'pty_e2ee_frame') {
            lastPtySid = msg.sid;
            ptyReceived.push(msg);
            if (msg.e2ee) {
              const sess = sessions.get(msg.e2ee.sid);
              if (sess) {
                const pt = decryptV2Envelope({
                  key: sess.c2hKey, sessionId: msg.e2ee.sid, hostCoreId, deviceId: sess.deviceId,
                  envelope: msg.e2ee, replayWindow: sess.recvWin, expectedDir: 'c2h',
                });
                sess.sendSeq += 1;
                const replyEnv = encryptV2Envelope({
                  key: sess.h2cKey, sessionId: msg.e2ee.sid, hostCoreId, deviceId: sess.deviceId,
                  dir: 'h2c', seq: sess.sendSeq, kind: 'pty_data', streamId: msg.e2ee.streamId,
                  plaintext: `ECHO:${pt.toString('utf8')}:SECRET_PTY_OUTPUT`,
                });
                ws.sendJson({ type: 'pty_e2ee_frame', sid: msg.sid, e2ee: replyEnv });
              }
            } else if (msg.binB64) {
              const decoded = decodeV2BinaryFrame(Buffer.from(msg.binB64, 'base64'));
              const sess = sessions.get(decoded.sid);
              if (sess) {
                const pt = decryptV2Envelope({
                  key: sess.c2hKey, sessionId: decoded.sid, hostCoreId, deviceId: sess.deviceId,
                  envelope: decoded, replayWindow: sess.recvWin, expectedDir: 'c2h',
                });
                sess.sendSeq += 1;
                const outEnv = encryptV2Envelope({
                  key: sess.h2cKey, sessionId: decoded.sid, hostCoreId, deviceId: sess.deviceId,
                  dir: 'h2c', seq: sess.sendSeq, kind: 'pty_data', streamId: decoded.streamId,
                  plaintext: Buffer.concat([Buffer.from('BIN:'), pt]),
                });
                const bin = encodeV2BinaryFrame({
                  dir: 'h2c', kind: 'pty_data', seq: outEnv.seq, sessionId: outEnv.sid,
                  streamId: outEnv.streamId, ct: outEnv.ct, tag: outEnv.tag,
                });
                ws.sendJson({ type: 'pty_e2ee_frame', sid: msg.sid, binB64: bin.toString('base64') });
              }
            }
          } else if (msg.type === 'pty_input' || msg.type === 'pty_resize') {
            ptyReceived.push(msg);
          }
        }
      } catch (err) {
        if (!ws.isClosed()) reject(err);
      }
    };
    loop();
  });
  await ready;

  return {
    ws,
    identity,
    sessions,
    eventsReceived,
    sseOpens,
    deviceRevocations,
    ptyReceived,
    activeSse,
    setMediaChunks: (fn) => { mediaChunksToServe = fn; },
    pushSseEvent: (sid, sessionId, payloadObj, eventId) => {
      const sess = sessions.get(sessionId);
      sess.sendSeq += 1;
      const env = encryptV2Envelope({
        key: sess.h2cKey, sessionId, hostCoreId, deviceId: sess.deviceId,
        dir: 'h2c', seq: sess.sendSeq, kind: 'sse_event', streamId: 'sse',
        plaintext: JSON.stringify(payloadObj),
      });
      ws.sendJson({ type: 'sse_event', sid, id: eventId, e2ee: env });
    },
    pushSseResync: (sid, eventId, latestSeq) => {
      ws.sendJson({ type: 'sse_resync', sid, id: eventId, reason: 'buffer_overflow', latestSeq, ts: Date.now() });
    },
    pushPlaintextPtyData: (sid) => {
      ws.sendJson({ type: 'pty_data', sid: sid || lastPtySid, b64: Buffer.from('LEAK_PLAINTEXT_PTY').toString('base64') });
    },
    pushPtyExit: (sid, code = 0) => {
      ws.sendJson({ type: 'pty_exit', sid: sid || lastPtySid, code });
    },
    close: () => ws.close(),
  };
};

const sessionsGet = (host, sid) => host.sessions.get(sid);

test('e2ee-v2 matches core/spec/e2ee-v2-vectors.json byte-for-byte (positive + negative)', async () => {
  const vectors = JSON.parse(await fs.readFile(VECTORS_PATH, 'utf8'));
  const h = vectors.handshake;

  assert.equal(computeSafetyCode(h.hostIdentity.pubB64Url), h.hostIdentity.safetyCode);
  assert.equal(computeSafetyCode(h.clientIdentity.pubB64Url), h.clientIdentity.safetyCode);

  const clientDerived = deriveV2Keys({
    hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    clientIdPub: h.clientIdentity.pubB64Url, hostIdPub: h.hostIdentity.pubB64Url,
    clientEphPub: h.clientEphemeral.pubB64Url, hostEphPub: h.hostEphemeral.pubB64Url,
    clientNonce: h.clientNonceB64Url, hostNonce: h.hostNonceB64Url,
    role: 'client', myIdPriv: h.clientIdentity.privB64Url, myEphPriv: h.clientEphemeral.privB64Url,
  });
  const hostDerived = deriveV2Keys({
    hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    clientIdPub: h.clientIdentity.pubB64Url, hostIdPub: h.hostIdentity.pubB64Url,
    clientEphPub: h.clientEphemeral.pubB64Url, hostEphPub: h.hostEphemeral.pubB64Url,
    clientNonce: h.clientNonceB64Url, hostNonce: h.hostNonceB64Url,
    role: 'host', myIdPriv: h.hostIdentity.privB64Url, myEphPriv: h.hostEphemeral.privB64Url,
  });

  for (const d of [clientDerived, hostDerived]) {
    assert.equal(d.sessionId, h.sessionIdB64Url);
    assert.equal(d.salt.toString('hex'), h.saltHex);
    assert.equal(d.infoC2h.toString('hex'), h.infoC2hHex);
    assert.equal(d.infoH2c.toString('hex'), h.infoH2cHex);
    assert.equal(d.c2hKey.toString('hex'), h.c2hKeyHex);
    assert.equal(d.h2cKey.toString('hex'), h.h2cKeyHex);
    assert.equal(d.confirmHost, h.confirmHostB64Url);
    assert.equal(d.confirmClient, h.confirmClientB64Url);
  }
  assert.equal(verifyV2Confirm(clientDerived.confirmHost, h.confirmHostB64Url), true);
  assert.equal(verifyV2Confirm(clientDerived.confirmClient, h.confirmHostB64Url), false);

  // Positive: rpcRequest, rpcResponse, sseEvent, ptyFrame + compact binary frame
  for (const keyName of ['rpcRequest', 'rpcResponse', 'sseEvent', 'ptyFrame']) {
    const vec = vectors.positive[keyName];
    const dir = vec.envelope.dir;
    const key = dir === 'c2h' ? clientDerived.c2hKey : hostDerived.h2cKey;
    assert.equal(buildV2Nonce(dir, vec.envelope.seq).toString('hex'), vec.nonceHex);
    assert.equal(buildV2Aad({
      sessionId: vec.envelope.sid, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
      dir, seq: vec.envelope.seq, kind: vec.envelope.kind, streamId: vec.envelope.streamId,
    }).toString('hex'), vec.aadHex);
    const enc = encryptV2Envelope({
      key, sessionId: vec.envelope.sid, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
      dir, seq: vec.envelope.seq, kind: vec.envelope.kind, streamId: vec.envelope.streamId,
      plaintext: Buffer.from(vec.plaintextB64, 'base64'),
    });
    assert.deepEqual(enc, vec.envelope);
    const dec = decryptV2Envelope({
      key, sessionId: vec.envelope.sid, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
      envelope: vec.envelope,
    });
    assert.equal(dec.toString('base64'), vec.plaintextB64);
  }

  const ptyVec = vectors.positive.ptyFrame;
  const binEncoded = encodeV2BinaryFrame({
    dir: ptyVec.envelope.dir, kind: ptyVec.envelope.kind, seq: ptyVec.envelope.seq,
    sessionId: ptyVec.envelope.sid, streamId: ptyVec.envelope.streamId,
    ct: ptyVec.envelope.ct, tag: ptyVec.envelope.tag,
  });
  assert.equal(binEncoded.toString('base64'), ptyVec.compactBinaryFrameB64);
  const binDecoded = decodeV2BinaryFrame(binEncoded);
  assert.equal(binDecoded.sid, ptyVec.envelope.sid);
  assert.equal(binDecoded.seq, ptyVec.envelope.seq);
  assert.equal(binDecoded.kind, ptyVec.envelope.kind);
  assert.equal(binDecoded.streamId, ptyVec.envelope.streamId);
  assert.equal(binDecoded.ct, ptyVec.envelope.ct);
  assert.equal(binDecoded.tag, ptyVec.envelope.tag);

  // Positive: chunked media
  const mc = vectors.positive.mediaChunks;
  const reassembled = [];
  for (const ch of mc.chunks) {
    assert.equal(buildV2Nonce(ch.envelope.dir, ch.envelope.seq).toString('hex'), ch.nonceHex);
    assert.equal(buildV2Aad({
      sessionId: ch.envelope.sid, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
      dir: ch.envelope.dir, seq: ch.envelope.seq, kind: ch.envelope.kind, streamId: ch.envelope.streamId,
      chunkIndex: ch.envelope.chunkIndex, totalChunks: ch.envelope.totalChunks, isFinal: ch.envelope.isFinal,
    }).toString('hex'), ch.aadHex);
    const enc = encryptV2Envelope({
      key: hostDerived.h2cKey, sessionId: ch.envelope.sid, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
      dir: ch.envelope.dir, seq: ch.envelope.seq, kind: 'media_chunk', streamId: ch.envelope.streamId,
      plaintext: Buffer.from(ch.plaintextB64, 'base64'),
      chunkIndex: ch.envelope.chunkIndex, totalChunks: ch.envelope.totalChunks, isFinal: ch.envelope.isFinal,
    });
    assert.deepEqual(enc, ch.envelope);
    reassembled.push(decryptV2Envelope({
      key: hostDerived.h2cKey, sessionId: ch.envelope.sid, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
      envelope: ch.envelope,
    }));
  }
  const fullMedia = Buffer.concat(reassembled);
  assert.equal(fullMedia.length, mc.totalBytes);
  assert.equal(crypto.createHash('sha256').update(fullMedia).digest('hex'), mc.fullSha256Hex);

  // Negative vectors
  const byName = Object.fromEntries(vectors.negative.map((n) => [n.name, n]));

  // flipped_aad_bit (tamper streamId to match tamperedAadHex last byte)
  assert.throws(() => decryptV2Envelope({
    key: hostDerived.c2hKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: { ...byName.flipped_aad_bit.envelope, streamId: 'req_00' },
  }), (err) => err.code === byName.flipped_aad_bit.expectedError);

  // replayed_seq
  const replayWin1 = createReplayWindow();
  decryptV2Envelope({
    key: hostDerived.c2hKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: byName.replayed_seq.envelope, replayWindow: replayWin1,
  });
  assert.throws(() => decryptV2Envelope({
    key: hostDerived.c2hKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: byName.replayed_seq.envelope, replayWindow: replayWin1,
  }), (err) => err.code === byName.replayed_seq.expectedError);

  // out_of_window_seq
  const replayWin2 = createReplayWindow();
  decryptV2Envelope({
    key: hostDerived.c2hKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: byName.out_of_window_seq.primingEnvelope, replayWindow: replayWin2,
  });
  assert.throws(() => decryptV2Envelope({
    key: hostDerived.c2hKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: byName.out_of_window_seq.envelope, replayWindow: replayWin2,
  }), (err) => err.code === byName.out_of_window_seq.expectedError);

  // reused_session_id
  const sidStore = createSessionIdStore(16);
  sidStore.claim(byName.reused_session_id.seenSessionIds[0]);
  assert.throws(() => sidStore.claim(byName.reused_session_id.attemptedSessionId),
    (err) => err.code === byName.reused_session_id.expectedError);

  // wrong_direction_key
  assert.throws(() => decryptV2Envelope({
    key: hostDerived.h2cKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: byName.wrong_direction_key.envelope,
  }), (err) => err.code === byName.wrong_direction_key.expectedError);

  // tampered_media_chunk_is_final
  assert.throws(() => decryptV2Envelope({
    key: clientDerived.h2cKey, sessionId: h.sessionIdB64Url, hostCoreId: h.hostCoreId, deviceId: h.deviceId,
    envelope: byName.tampered_media_chunk_is_final.envelope,
  }), (err) => err.code === byName.tampered_media_chunk_is_final.expectedError);
});

test('gonow-relay HERDR_REQUIRE_E2EE=1 fail-closed allowlist, opaque RPC/SSE/PTY/media, revocation & DELETE /api/account', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gonow-v2-relay-'));
  const loginRef = { current: 'alice' };
  const saasStore = createSaasStore(dir);
  const saasGuard = createSaasGuard({ saasRelayOnly: true, requireE2ee: true, maxHostsPerUser: 4, maxPtysPerUser: 4 });
  const ghAuth = createGithubAuth({
    dataDir: dir, clientId: 'Iv23liTestRelayV2', allowedUsers: 'alice', adminLogins: 'alice',
    multiTenant: true, publicSignup: false, saasRelayOnly: true, saasStore, fetchFn: mkAuthMock(loginRef),
  });
  const capturedLogs = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  console.log = (...args) => capturedLogs.push(args.join(' '));
  console.warn = (...args) => capturedLogs.push(args.join(' '));
  console.error = (...args) => capturedLogs.push(args.join(' '));

  const server = await startServer({
    host: '127.0.0.1', port: 0, dataDir: dir, authToken: '', githubAuth: ghAuth, saasGuard, saasStore,
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let host1 = null;
  let host2 = null;

  const sentinels = [
    'SENTINEL_SECRET_PROMPT_XYZ987',
    '/secret/private/path',
    'SECRET_TERMINAL_TITLE',
    'SECRET_PTY_OUTPUT',
    'LEAK_PLAINTEXT_PTY',
  ];

  try {
    // Health exposes SSOT + E2EE v2 metadata
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.e2eeSupported, true);
    assert.equal(health.e2eeVersion, E2EE_V2_VERSION);
    assert.equal(health.requireE2ee, true);

    const devA = await issueTok(baseUrl, loginRef, 'alice', 'client', 'Device-A-SecretName');
    const devB = await issueTok(baseUrl, loginRef, 'alice', 'client', 'Device-B-SecretName');
    const hostTok1 = await issueTok(baseUrl, loginRef, 'alice', 'host', 'Host-1');
    const hostTok2 = await issueTok(baseUrl, loginRef, 'alice', 'host', 'Host-2');
    const hdrA = { Authorization: `Bearer ${devA.token}`, 'Content-Type': 'application/json' };
    const hdrB = { Authorization: `Bearer ${devB.token}`, 'Content-Type': 'application/json' };

    // Tickets disabled when HERDR_REQUIRE_E2EE=1
    const ticketRes = await fetch(`${baseUrl}/api/auth/ticket`, { method: 'POST', headers: hdrA });
    assert.equal(ticketRes.status, 403);
    assert.equal((await ticketRes.json()).code, 'e2ee_required');

    // Local unencrypted PTY upgrade rejected 403 even before any host connects
    const noHostPty = await openWs({
      port, pathWithQuery: '/api/pty/ws?address=t1', headers: { Authorization: `Bearer ${devA.token}` },
    });
    assert.equal(noHostPty.ok, false);
    assert.equal(noHostPty.status, 403);

    // Pair Host 1 with stable hc core.id
    const coreId1 = 'core_11112222333344445555666677778888';
    const coreId2 = 'core_9999aaaabbbbccccddddeeeeffff0000';
    if (isSqliteAvailable()) {
      // Seed a legacy login::hostId row to verify migration to login::core:<coreId>
      saasStore.upsertHost({
        login: 'alice', hostId: 'host-one', hostLabel: 'Legacy One', platform: 'linux',
        hcVerified: true, hcVersion: 'hc 1.0', hostFingerprint: `fp_${coreId1}`, approved: true,
      });
    }
    const pair1 = await (await fetch(`${baseUrl}/api/hosts/pairing-code`, { method: 'POST', headers: hdrA, body: '{}' })).json();
    const pair2 = await (await fetch(`${baseUrl}/api/hosts/pairing-code`, { method: 'POST', headers: hdrA, body: '{}' })).json();

    host1 = await mkMockV2Host({ port, token: hostTok1.token, hostId: 'host-one', hostCoreId: coreId1, hostLabel: 'Workstation', pairingCode: pair1.code });
    host2 = await mkMockV2Host({ port, token: hostTok2.token, hostId: 'host-two', hostCoreId: coreId2, hostLabel: 'Laptop', pairingCode: pair2.code });

    if (isSqliteAvailable()) {
      const rows = saasStore.listHosts('alice');
      assert.equal(rows.filter((r) => r.hostCoreId === coreId1).length, 1);
      assert.equal(rows.filter((r) => r.hostId === 'host-one').length, 1);
    }

    // Fail-closed allowlist: ALL plaintext tenant routes MUST return 403 (or 426 for v1)
    for (const [method, p] of [
      ['GET', '/api/state'],
      ['GET', '/api/events'],
      ['GET', '/api/chat?address=t1'],
      ['POST', '/api/send'],
      ['POST', '/api/keys'],
      ['POST', '/api/upload'],
      ['GET', '/api/artifact?path=/secret/private/path'],
      ['GET', '/api/image?path=/secret/private/path'],
      ['GET', '/api/dori-avatar'],
      ['GET', '/api/unlisted-tenant-route'],
    ]) {
      const r = await fetch(`${baseUrl}${p}`, {
        method, headers: hdrA, ...(method === 'POST' ? { body: JSON.stringify({ text: sentinels[0] }) } : {}),
      });
      assert.equal(r.status, 403, `${method} ${p} expected 403 got ${r.status}`);
      assert.equal((await r.json()).code, 'e2ee_required');
    }

    // Legacy v1 hint & envelope rejected 426 upgrade_required
    const v1State = await fetch(`${baseUrl}/api/state`, { headers: { ...hdrA, 'x-gonow-e2ee': 'v1' } });
    assert.equal(v1State.status, 426);
    const v1Env = encryptEnvelope({
      myPriv: generateE2eeKeyPair().priv, myPub: generateE2eeKeyPair().pub, peerPub: host1.identity.pub,
      hostId: 'host-one', plaintext: '{"method":"GET","path":"/api/state"}', aad: 'rpc_req',
    });
    const v1Rpc = await fetch(`${baseUrl}/api/e2ee/rpc`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: v1Env }),
    });
    assert.equal(v1Rpc.status, 426);
    assert.equal((await v1Rpc.json()).code, 'upgrade_required');

    // Plaintext & v1 /api/pty/ws upgrades rejected 403 / 426
    const ptPty = await openWs({ port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${coreId1}`, headers: { Authorization: `Bearer ${devA.token}` } });
    assert.equal(ptPty.ok, false);
    assert.equal(ptPty.status, 403);
    const v1Pty = await openWs({ port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${coreId1}&e2ee=v1`, headers: { Authorization: `Bearer ${devA.token}` } });
    assert.equal(v1Pty.ok, false);
    assert.equal(v1Pty.status, 426);

    // Helper: run e2ee-v2 handshake over /api/e2ee/handshake
    const doHandshake = async (hdr, deviceId) => {
      const cId = generateE2eeKeyPair();
      const cEph = generateE2eeKeyPair();
      const cNonce = crypto.randomBytes(16);
      const res = await fetch(`${baseUrl}/api/e2ee/handshake`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({
          hostId: coreId1,
          message: {
            type: 'e2ee_hello', v: E2EE_V2_VERSION, hostCoreId: coreId1, deviceId,
            clientIdPub: cId.pub, clientEphPub: cEph.pub, clientNonce: cNonce.toString('base64url'),
          },
        }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      const ack = body.message;
      const keys = deriveV2Keys({
        hostCoreId: coreId1, deviceId, clientIdPub: cId.pub, hostIdPub: ack.hostIdPub,
        clientEphPub: cEph.pub, hostEphPub: ack.hostEphPub, clientNonce: cNonce, hostNonce: ack.hostNonce,
        role: 'client', myIdPriv: cId.priv, myEphPriv: cEph.priv,
      });
      assert.equal(verifyV2Confirm(ack.confirmHost, keys.confirmHost), true);
      return { deviceId, ...keys, sendSeq: 0, recvWin: createReplayWindow() };
    };

    const sessA = await doHandshake(hdrA, devA.deviceId);
    const sessB = await doHandshake(hdrB, devB.deviceId);

    // Opaque encrypted RPC
    sessA.sendSeq += 1;
    const rpcReqEnv = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'rpc_req', streamId: 'req_1',
      plaintext: JSON.stringify({ method: 'POST', path: '/api/send', body: sentinels[0] }),
    });
    const rpcRes = await fetch(`${baseUrl}/api/e2ee/rpc`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: rpcReqEnv }),
    });
    const rpcRaw = await rpcRes.text();
    assert.equal(rpcRes.status, 200);
    for (const s of sentinels) assert.equal(rpcRaw.includes(s), false, `relay leaked sentinel ${s}`);
    const rpcJson = JSON.parse(rpcRaw);
    const rpcDec = JSON.parse(decryptV2Envelope({
      key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      envelope: rpcJson.e2ee, replayWindow: sessA.recvWin, expectedDir: 'h2c',
    }).toString('utf8'));
    assert.equal(JSON.parse(rpcDec.body).echoed, sentinels[0]);

    // Chunked media (65,664 bytes across 2 media_chunk envelopes)
    const mediaBuf = crypto.randomBytes(65664);
    const mediaParts = [mediaBuf.subarray(0, 65536), mediaBuf.subarray(65536)];
    host1.setMediaChunks((idx) => ({ chunk: mediaParts[idx], totalChunks: 2, streamId: 'media_test' }));
    const receivedMedia = [];
    for (let idx = 0; idx < 2; idx += 1) {
      sessA.sendSeq += 1;
      const mReq = encryptV2Envelope({
        key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
        dir: 'c2h', seq: sessA.sendSeq, kind: 'rpc_req', streamId: `m_${idx}`,
        plaintext: JSON.stringify({ method: 'GET', path: `/api/image?chunk=${idx}`, body: '' }),
      });
      const mRes = await (await fetch(`${baseUrl}/api/e2ee/rpc`, {
        method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: mReq }),
      })).json();
      assert.equal(mRes.e2ee.kind, 'media_chunk');
      assert.equal(mRes.e2ee.chunkIndex, idx);
      assert.equal(mRes.e2ee.totalChunks, 2);
      assert.equal(mRes.e2ee.isFinal, idx === 1);
      receivedMedia.push(decryptV2Envelope({
        key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
        envelope: mRes.e2ee, replayWindow: sessA.recvWin, expectedDir: 'h2c',
      }));
    }
    assert.equal(Buffer.concat(receivedMedia).equals(mediaBuf), true);

    // Chunked media upload via POST /api/e2ee/media (rejects plaintext/v1/invalid_kind; forwards media_chunk)
    const ptMedia = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, data: 'plaintext' }),
    });
    assert.equal(ptMedia.status, 403);
    assert.equal((await ptMedia.json()).code, 'e2ee_required');

    const v1Media = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: v1Env }),
    });
    assert.equal(v1Media.status, 426);
    assert.equal((await v1Media.json()).code, 'upgrade_required');

    sessA.sendSeq += 1;
    const wrongKindMedia = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'rpc_req', streamId: 'bad_media_kind',
      plaintext: JSON.stringify({ method: 'GET', path: '/api/health' }),
    });
    const badMediaKindRes = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: wrongKindMedia }),
    });
    assert.equal(badMediaKindRes.status, 403);
    assert.equal((await badMediaKindRes.json()).code, 'invalid_kind');

    const uploadMediaBuf = crypto.randomBytes(65664);
    const upPart0 = uploadMediaBuf.subarray(0, 65536);
    const upPart1 = uploadMediaBuf.subarray(65536);
    sessA.sendSeq += 1;
    const upChunk0 = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'media_chunk', streamId: 'up_stream_1',
      plaintext: upPart0, chunkIndex: 0, totalChunks: 2, isFinal: false,
    });
    const upHttp0 = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: upChunk0 }),
    });
    assert.equal(upHttp0.status, 200);
    const upJson0 = await upHttp0.json();
    assert.equal(upJson0.ok, true);
    assert.equal(upJson0.complete, false);

    sessA.sendSeq += 1;
    const upChunk1 = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'media_chunk', streamId: 'up_stream_1',
      plaintext: upPart1, chunkIndex: 1, totalChunks: 2, isFinal: true,
    });
    const upHttp1 = await fetch(`${baseUrl}/api/e2ee/media`, {
      method: 'POST', headers: hdrA, body: JSON.stringify({ hostId: coreId1, e2ee: upChunk1 }),
    });
    assert.equal(upHttp1.status, 200);
    const upJson1 = await upHttp1.json();
    assert.equal(upJson1.ok, true);
    assert.equal(upJson1.complete, true);
    const upAck = JSON.parse(decryptV2Envelope({
      key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      envelope: upJson1.e2ee, replayWindow: sessA.recvWin, expectedDir: 'h2c', expectedKind: 'rpc_res',
    }).toString('utf8'));
    assert.equal(upAck.ok, true);
    assert.equal(upAck.complete, true);
    assert.equal(upAck.bytes, uploadMediaBuf.length);

    // Opaque encrypted SSE (/api/e2ee/events) with Last-Event-ID, <200ms latency & resync
    const openSseClient = async (token, lastEventId) => {
      const ac = new AbortController();
      const res = await fetch(`${baseUrl}/api/e2ee/events?hostId=${coreId1}`, {
        headers: { Authorization: `Bearer ${token}`, 'Last-Event-ID': lastEventId },
        signal: ac.signal,
      });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const events = [];
      let closed = false;
      const done = (async () => {
        try {
          while (true) {
            const { value, done: eof } = await reader.read();
            if (eof) break;
            buf += decoder.decode(value, { stream: true });
            while (buf.includes('\n\n')) {
              const i = buf.indexOf('\n\n');
              events.push(buf.slice(0, i));
              buf = buf.slice(i + 2);
            }
          }
        } catch {} finally { closed = true; }
      })();
      const waitEvent = async (match, timeoutMs = 2000) => {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
          const idx = events.findIndex((e) => match(e));
          if (idx >= 0) return events.splice(idx, 1)[0];
          await new Promise((r) => setTimeout(r, 5));
        }
        throw new Error('SSE event timeout');
      };
      return { waitEvent, isClosed: () => closed, close: () => ac.abort(), done };
    };

    const sseA = await openSseClient(devA.token, `${coreId1}:10`);
    const sseB = await openSseClient(devB.token, `${coreId1}:10`);
    const waitOpens = async () => {
      for (let i = 0; i < 40 && host1.sseOpens.length < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
    };
    await waitOpens();
    assert.equal(host1.sseOpens.length, 2);
    assert.equal(host1.sseOpens[0].lastEventId, `${coreId1}:10`);
    const sseSidA = host1.sseOpens.find((s) => s.deviceId === devA.deviceId).sid;
    const sseSidB = host1.sseOpens.find((s) => s.deviceId === devB.deviceId).sid;

    const t0 = Date.now();
    host1.pushSseEvent(sseSidA, sessA.sessionId, { type: 'transcript', text: sentinels[0] }, `${coreId1}:11`);
    const rawSseA = await sseA.waitEvent((e) => e.includes('data: '));
    const sseLatency = Date.now() - t0;
    assert.ok(sseLatency < 200, `SSE latency too high: ${sseLatency}ms`);
    assert.equal(rawSseA.includes(sentinels[0]), false);
    const sseEnvA = JSON.parse(rawSseA.split('\n').find((l) => l.startsWith('data: ')).slice(6));
    const ssePlainA = JSON.parse(decryptV2Envelope({
      key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      envelope: sseEnvA, replayWindow: sessA.recvWin, expectedDir: 'h2c',
    }).toString('utf8'));
    assert.equal(ssePlainA.text, sentinels[0]);

    // Resync event passes cleanly + CRLF in SSE event header is sanitized
    host1.ws.sendJson({ type: 'sse_event', sid: sseSidB, id: `${coreId1}:69`, event: 'bad\r\ninjected: yes', e2ee: encryptV2Envelope({
      key: sessionsGet(host1, sessB.sessionId).h2cKey, sessionId: sessB.sessionId, hostCoreId: coreId1, deviceId: devB.deviceId,
      dir: 'h2c', seq: (sessionsGet(host1, sessB.sessionId).sendSeq += 1), kind: 'sse_event', streamId: 'sse',
      plaintext: JSON.stringify({ type: 'crlf_check' }),
    }) });
    const crlfRaw = await sseB.waitEvent((e) => e.includes(':69'));
    assert.equal(crlfRaw.includes('injected:'), false);
    assert.equal(crlfRaw.includes('\r'), false);
    host1.pushSseResync(sseSidB, `${coreId1}:70`, 70);
    const resyncRaw = await sseB.waitEvent((e) => e.includes('event: resync'));
    assert.ok(resyncRaw.includes('"type":"resync"') && resyncRaw.includes('"latestSeq":70'));

    // Encrypted PTY WS (both JSON e2ee_frame AND compact 0x02 binary frame)
    const ptyA = await openWs({
      port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${coreId1}&e2ee=${E2EE_V2_VERSION}`,
      headers: { Authorization: `Bearer ${devA.token}` },
    });
    const ptyB = await openWs({
      port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${coreId1}&e2ee=${E2EE_V2_VERSION}`,
      headers: { Authorization: `Bearer ${devB.token}` },
    });
    assert.equal(ptyA.ok, true);
    assert.equal(ptyB.ok, true);

    sessA.sendSeq += 1;
    const ptyEnvA = encryptV2Envelope({
      key: sessA.c2hKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      dir: 'c2h', seq: sessA.sendSeq, kind: 'pty_ctrl', streamId: 'pty_a',
      plaintext: JSON.stringify({ type: 'input', data: sentinels[0] }),
    });
    ptyA.sendJson({ type: 'e2ee_frame', e2ee: ptyEnvA });
    const ptyReplyA = await ptyA.nextFrame();
    assert.equal(ptyReplyA.op, 0x1);
    assert.equal(ptyReplyA.pl.toString('utf8').includes(sentinels[0]), false);
    assert.equal(ptyReplyA.pl.toString('utf8').includes(sentinels[3]), false);
    const ptyDecA = decryptV2Envelope({
      key: sessA.h2cKey, sessionId: sessA.sessionId, hostCoreId: coreId1, deviceId: devA.deviceId,
      envelope: JSON.parse(ptyReplyA.pl.toString('utf8')), replayWindow: sessA.recvWin, expectedDir: 'h2c',
    }).toString('utf8');
    assert.ok(ptyDecA.includes(sentinels[0]));

    // Compact 0x02 binary frame round-trip on Device B
    sessB.sendSeq += 1;
    const ptyEnvB = encryptV2Envelope({
      key: sessB.c2hKey, sessionId: sessB.sessionId, hostCoreId: coreId1, deviceId: devB.deviceId,
      dir: 'c2h', seq: sessB.sendSeq, kind: 'pty_data', streamId: 'pty_b', plaintext: Buffer.from('ls\r'),
    });
    ptyB.sendBinary(encodeV2BinaryFrame({
      dir: 'c2h', kind: 'pty_data', seq: ptyEnvB.seq, sessionId: ptyEnvB.sid,
      streamId: ptyEnvB.streamId, ct: ptyEnvB.ct, tag: ptyEnvB.tag,
    }));
    const ptyReplyB = await ptyB.nextFrame();
    assert.equal(ptyReplyB.op, 0x2);
    const decBinB = decodeV2BinaryFrame(ptyReplyB.pl);
    const ptBinB = decryptV2Envelope({
      key: sessB.h2cKey, sessionId: sessB.sessionId, hostCoreId: coreId1, deviceId: devB.deviceId,
      envelope: decBinB, replayWindow: sessB.recvWin, expectedDir: 'h2c',
    }).toString('utf8');
    assert.equal(ptBinB, 'BIN:ls\r');

    // Host attempting plaintext pty_data in E2EE mode is dropped
    host1.pushPlaintextPtyData();

    // Plaintext WS frame on a new E2EE PTY socket is rejected with 1008 + error
    const badPty = await openWs({
      port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${coreId1}&e2ee=${E2EE_V2_VERSION}`,
      headers: { Authorization: `Bearer ${devB.token}` },
    });
    assert.equal(badPty.ok, true);
    badPty.sendJson({ type: 'input', data: 'plaintext-attack' });
    const badErr = await badPty.nextFrame();
    assert.equal(JSON.parse(badErr.pl.toString('utf8')).code, 'e2ee_required');
    assert.equal(await badPty.waitClose(), 1008);
    assert.equal(host1.ptyReceived.some((m) => m.type === 'pty_input'), false);

    // Per-device revocation: revoke Device A ONLY -> Device A closes, Device B stays live!
    const revokeA = await (await fetch(`${baseUrl}/api/auth/devices/revoke`, {
      method: 'POST', headers: hdrB, body: JSON.stringify({ id: devA.deviceId }),
    })).json();
    assert.equal(revokeA.ok, true);
    assert.equal(revokeA.disconnectedClients, 2); // sseA + ptyA
    assert.equal(revokeA.notifiedHosts, 2); // host1 + host2 notified

    const revokedEvtA = await sseA.waitEvent((e) => e.includes('event: revoked'));
    assert.ok(revokedEvtA.includes('device_revoked'));
    assert.equal(await ptyA.waitClose(), 1008);
    for (let i = 0; i < 40 && host1.deviceRevocations.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(host1.deviceRevocations[0].deviceId, devA.deviceId);

    // Device B SSE & PTY MUST still be live
    assert.equal(sseB.isClosed(), false);
    assert.equal(ptyB.isClosed(), false);
    host1.pushSseEvent(sseSidB, sessB.sessionId, { type: 'state', alive: true }, `${coreId1}:71`);
    const liveB = await sseB.waitEvent((e) => e.includes('id: ') && e.includes(':71'));
    assert.ok(liveB.includes(':71'));

    // Per-host revocation: revoke Host 1 ONLY -> Host 2 stays online AND Host 1 cannot reconnect AND trusted list flips approved=false!
    const revH1 = await (await fetch(`${baseUrl}/api/hosts/revoke`, {
      method: 'POST', headers: hdrB, body: JSON.stringify({ hostCoreId: coreId1 }),
    })).json();
    assert.equal(revH1.ok, true);
    assert.equal(revH1.disconnectedHosts, 1);
    const trustedAfterRev = await (await fetch(`${baseUrl}/api/hosts/trusted`, { headers: hdrB })).json();
    const revTrustedRow = trustedAfterRev.hosts.find((h) => h.hostCoreId === coreId1);
    assert.ok(revTrustedRow);
    assert.equal(revTrustedRow.approved, false);

    // Host-initiated pty_exit on Host 2 closes client PTY WS cleanly (1000)
    const ptyExitSock = await openWs({
      port, pathWithQuery: `/api/pty/ws?address=t1&hostId=${coreId2}&e2ee=${E2EE_V2_VERSION}`,
      headers: { Authorization: `Bearer ${devB.token}` },
    });
    assert.equal(ptyExitSock.ok, true);
    for (let i = 0; i < 40 && !host2.ptyReceived.some((m) => m.type === 'pty_open'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const openMsg = host2.ptyReceived.find((m) => m.type === 'pty_open');
    assert.ok(openMsg?.sid);
    host2.pushPtyExit(openMsg.sid, 0);
    assert.equal(await ptyExitSock.waitClose(), 1000);
    const hostsAfter = await (await fetch(`${baseUrl}/api/hosts`, { headers: hdrB })).json();
    assert.equal(hostsAfter.hosts.length, 1);
    assert.equal(hostsAfter.hosts[0].hostCoreId, coreId2);
    const reconnectH1 = await openWs({
      port,
      pathWithQuery: `/api/host/ws?hostId=host-one&hostCoreId=${encodeURIComponent(coreId1)}&label=Workstation&platform=linux`,
      headers: { Authorization: `Bearer ${hostTok1.token}` },
    });
    assert.equal(reconnectH1.ok, false);
    assert.equal(reconnectH1.status, 403);
    assert.equal(JSON.parse(reconnectH1.body).code, 'host_revoked');

    // Zero-knowledge audit log scrub check
    if (isSqliteAvailable()) {
      const audits = saasStore.listAudit('', 50);
      const auditStr = JSON.stringify(audits);
      assert.equal(auditStr.includes('Device-A-SecretName'), false);
      assert.equal(auditStr.includes('Device-B-SecretName'), false);
      for (const s of sentinels) assert.equal(auditStr.includes(s), false);
    }

    // Check captured relay logs for zero sentinel strings
    const allLogs = capturedLogs.join('\n');
    for (const s of sentinels) assert.equal(allLogs.includes(s), false, `log leaked ${s}`);

    // DELETE /api/account: disconnect hosts, revoke tokens, purge rows, anonymize 30d audit
    if (isSqliteAvailable()) {
      // Insert a synthetic 45-day-old audit row for alice to verify 30-day purge
      saasStore.recordAudit('alice', 'legacy_old_evt', 'dev_old', { note: 'should-drop' });
      const oldTs = new Date(Date.now() - 45 * 86_400_000).toISOString();
      const { DatabaseSync } = await import('node:sqlite');
      const rawDb = new DatabaseSync(saasStore.dbPath);
      rawDb.prepare("UPDATE audit_events SET ts = ? WHERE event_type = 'legacy_old_evt'").run(oldTs);
      rawDb.close();
    }

    const delRes = await fetch(`${baseUrl}/api/account`, { method: 'DELETE', headers: hdrB });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.ok, true);
    assert.equal(delJson.disconnectedHosts, 1); // host2

    // Device B token is now invalid (401)
    const afterDel = await fetch(`${baseUrl}/api/hosts`, { headers: hdrB });
    assert.equal(afterDel.status, 401);

    if (isSqliteAvailable()) {
      assert.equal(saasStore.listDevices('alice').length, 0);
      assert.equal(saasStore.listHosts('alice').length, 0);
      assert.equal(saasStore.getAccessUser('alice'), null);
      assert.equal(saasStore.listAudit('alice', 50).length, 0);
      const allAudit = saasStore.listAudit('', 50);
      assert.equal(allAudit.some((e) => e.event_type === 'legacy_old_evt'), false);
      assert.equal(allAudit.some((e) => e.event_type === 'account_deleted' && e.login.startsWith('anon_')), true);
      assert.equal(JSON.stringify(allAudit).includes('alice'), false);
    }

    sseA.close();
    sseB.close();
    ptyB.close();
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origErr;
    host1?.close();
    host2?.close();
    await new Promise((r) => server.close(r));
    saasStore?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('index.mjs wires saasGuard.checkPtyQuota into attachPtyUpgrade', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gonow-pty-quota-'));
  const saasGuard = createSaasGuard({ maxPtysPerUser: 1, requireE2ee: false });
  const server = await startServer({
    host: '127.0.0.1', port: 0, dataDir: dir, authToken: 'static-q-tok', saasGuard,
  });
  const port = server.address().port;
  try {
    const ws1 = await openWs({
      port, pathWithQuery: '/api/pty/ws?address=t1', headers: { Authorization: 'Bearer static-q-tok' },
    });
    assert.equal(ws1.ok, true);
    const ws2 = await openWs({
      port, pathWithQuery: '/api/pty/ws?address=t2', headers: { Authorization: 'Bearer static-q-tok' },
    });
    assert.equal(ws2.ok, false);
    assert.equal(ws2.status, 429);
    assert.equal(JSON.parse(ws2.body).code, 'pty_quota_exceeded');
    ws1.close();
  } finally {
    await new Promise((r) => server.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('attachRevokedStore fails closed on corrupt revoked-hosts.json and ignores ENOENT', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gonow-revoked-corrupt-'));
  try {
    const missingPath = path.join(dir, 'does-not-exist.json');
    const cleanHub = createRelayHub();
    assert.doesNotThrow(() => cleanHub.attachRevokedStore(missingPath));
    assert.equal(cleanHub.isHostRevoked('alice', 'h1', 'c1'), false);

    const corruptPath = path.join(dir, 'revoked-hosts.json');
    await fs.writeFile(corruptPath, '{not-valid-json', 'utf8');
    const corruptHub = createRelayHub();
    assert.throws(() => corruptHub.attachRevokedStore(corruptPath));
    assert.equal(corruptHub.isHostRevoked('alice', 'any-host', 'any-core'), true);

    const badSchemaPath = path.join(dir, 'bad-schema.json');
    await fs.writeFile(badSchemaPath, JSON.stringify({ revoked: { alice: 'not-an-array' } }), 'utf8');
    const badSchemaHub = createRelayHub();
    assert.throws(() => badSchemaHub.attachRevokedStore(badSchemaPath));
    assert.equal(badSchemaHub.isHostRevoked('alice', 'any-host', 'any-core'), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
