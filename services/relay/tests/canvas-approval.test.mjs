import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildCanonicalPayload, canonicalizeJson, computeExpectedChallengeB64u, sha256Buf, sha256Hex,
} from '../server/canvas-approval-crypto.mjs';
import { createProductionHardwareAttestationVerifier } from '../server/canvas-approval-attest.mjs';
import { resolveRpContext } from '../server/canvas-approval.mjs';
import { createCanvasEventBus, createCanvasRouteHandler } from '../server/canvas-routes.mjs';
import { createRouter } from '../server/routes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT_SCRIPTS = path.resolve(HERE, '../../../agent/plugins/omo-native/scripts');
const makeBridge = () => ({ listMachines: async () => [], listTerminals: async () => [], getDori: async () => null });

const readBodyJson = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return resolve({});
    try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
  });
  req.on('error', reject);
});
const sendJson = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const genP256 = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { privateKey, publicKey, publicKeySpkiPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
};
const genEd25519 = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, publicKey, publicKeySpkiPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
};

const cborHead = (major, n) => {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
};
const cborInt = (n) => (n >= 0 ? cborHead(0, n) : cborHead(1, -1 - n));
const cborBytes = (b) => Buffer.concat([cborHead(2, b.length), b]);
const encodeCosePublicKey = (publicKey) => {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  if (publicKey.asymmetricKeyType === 'ec') {
    const raw = der.subarray(der.length - 65);
    assert.equal(raw[0], 0x04);
    return Buffer.concat([cborHead(5, 5), cborInt(1), cborInt(2), cborInt(3), cborInt(-7), cborInt(-1), cborInt(1), cborInt(-2), cborBytes(raw.subarray(1, 33)), cborInt(-3), cborBytes(raw.subarray(33, 65))]);
  }
  const raw = der.subarray(der.length - 32);
  return Buffer.concat([cborHead(5, 4), cborInt(1), cborInt(1), cborInt(3), cborInt(-8), cborInt(-1), cborInt(6), cborInt(-2), cborBytes(raw)]);
};

const makeWebAuthnRegistration = ({ publicKey, challenge, rpId = 'localhost', origin = 'http://localhost', flags = 0x45, type = 'webauthn.create', credId = Buffer.from('cred-1234') }) => {
  const clientDataRaw = Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }), 'utf8');
  const hdr = Buffer.alloc(55);
  sha256Buf(Buffer.from(rpId, 'utf8')).copy(hdr, 0);
  hdr[32] = flags;
  hdr.writeUInt32BE(0, 33);
  hdr.writeUInt16BE(credId.length, 53);
  const authData = Buffer.concat([hdr, credId, encodeCosePublicKey(publicKey)]);
  return { clientDataJSON: clientDataRaw.toString('base64'), authenticatorData: authData.toString('base64') };
};

const makeWebAuthnAssertion = ({ privateKey, payloadCanonical, rpId = 'localhost', origin = 'http://localhost', flags = 0x05, signCount = 1 }) => {
  const clientDataRaw = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: computeExpectedChallengeB64u(payloadCanonical), origin, crossOrigin: false }), 'utf8');
  const authData = Buffer.alloc(37);
  sha256Buf(Buffer.from(rpId, 'utf8')).copy(authData, 0);
  authData[32] = flags;
  authData.writeUInt32BE(signCount, 33);
  const alg = privateKey.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  const sig = crypto.sign(alg, Buffer.concat([authData, sha256Buf(clientDataRaw)]), privateKey);
  return { signature: sig.toString('base64'), authenticatorData: authData.toString('base64'), clientDataJSON: clientDataRaw.toString('base64') };
};

const signEnrollPop = ({ privateKey, challenge, credentialId, platform, principalId }) => {
  const msg = Buffer.from(canonicalizeJson({ challenge, credentialId, platform, principalId, schema: 'gild-enroll-v1' }), 'utf8');
  const alg = privateKey.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  return crypto.sign(alg, msg, privateKey).toString('base64');
};

const getEnrollChallenge = async (base, hdrs) => (await (await fetch(`${base}/api/canvas/approvers/enroll/options`, { method: 'POST', headers: hdrs, body: '{}' })).json());

const canonicalOf = (ch, decision = 'approve') => buildCanonicalPayload({
  challengeId: ch.challengeId, workflowKey: ch.workflowKey, nodeId: ch.nodeId, checkpointSeq: ch.checkpointSeq,
  decision, actionDigestSha256: ch.actionDigestSha256, previewSha256: ch.previewSha256,
  targetHost: ch.targetHost, nonce: ch.nonce, expiresAt: ch.expiresAt,
});

const seedRunJournal = (workDir, {
  workflowKey = 'deploy-flow', challengeId = 'ap-11112222', nodeId = 'gate_prod', checkpointSeq = 1,
  requireBiometricOnly = false, preventSelfReview = true, initiatorPrincipalId = 'other-initiator',
  expiresAt = new Date(Date.now() + 600_000).toISOString(), withContinuation = true, extraPending = null, extraNodes = null,
} = {}) => {
  const runsDir = path.join(workDir, '.omo', 'dags', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const actionDigestSha256 = sha256Hex(`action:${workflowKey}:${nodeId}:${checkpointSeq}`);
  const preview = `Approve production deploy for ${nodeId}`, nowIso = new Date().toISOString();
  const challenge = {
    challengeId, schema: 'gild-approval-v1', workflowKey, nodeId, nodeMode: 'approval_gate', checkpointSeq,
    actionDigestSha256, previewSha256: sha256Hex(preview), preview, targetHost: 'local', nonce: crypto.randomBytes(16).toString('hex'),
    nonceConsumed: false, initiatorPrincipalId, requireBiometricOnly, preventSelfReview, status: 'pending', createdAt: nowIso, expiresAt, resolvedAt: null, receiptId: null,
  };
  const doc = {
    key: workflowKey, name: workflowKey, schemaVersion: 2, kind: 'dag', status: 'paused',
    pauseReason: 'awaiting_approval', pendingApprovalId: challengeId, phase: 'Paused: awaiting_approval',
    created_at: nowIso, updated_at: nowIso,
    nodes: { [nodeId]: { status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: challengeId, checkpointSeq, actionDigestSha256, mode: 'approval_gate', deps: [] }, after_gate: { status: 'pending', mode: 'agent', deps: [nodeId] }, ...(extraNodes || {}) },
    pending_approvals: { [challengeId]: challenge, ...(extraPending || {}) },
    approvals: [],
  };
  fs.writeFileSync(path.join(runsDir, `${workflowKey}.json`), JSON.stringify(doc, null, 2));
  if (withContinuation) {
    fs.writeFileSync(path.join(runsDir, `${workflowKey}.continuation.json`), JSON.stringify({
      schemaVersion: 1, key: workflowKey, canvasId: workflowKey, canvasRev: 0, kind: 'dag',
      waves: [[{ id: nodeId, mode: 'approval_gate', approvalPolicy: { required: true, requireBiometricOnly, preventSelfReview } }], [{ id: 'after_gate', mode: 'agent', prompt: 'finish', dependsOn: [nodeId] }]],
      budgetBaseline: {}, pendingChallengeIds: Object.keys(doc.pending_approvals), createdAt: nowIso,
    }, null, 2));
  }
  return { challenge, doc, runsDir };
};

test('fail-closed open mode and non-owner rejection across all approval mutation endpoints', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ap-open-'));
  const dataDir = path.join(rootDir, 'data'), workDir = path.join(rootDir, 'ws');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(workDir, { recursive: true });
  seedRunJournal(workDir);

  const openRouter = createRouter({ bridge: makeBridge(), dataDir, authToken: '', canvasAllowedRoots: [rootDir] });
  const openSrv = http.createServer((req, res) => openRouter(req, res));
  await new Promise((r) => openSrv.listen(0, '127.0.0.1', r));
  const openBase = `http://127.0.0.1:${openSrv.address().port}`;

  const nonOwnerHandler = createCanvasRouteHandler({ allowedRoots: [rootDir], defaultCwd: workDir });
  const nonOwnerSrv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const authUser = { login: 'guest-user', id: 'dev-guest', kind: 'client', isLocalOwner: false };
    if (!await nonOwnerHandler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => nonOwnerSrv.listen(0, '127.0.0.1', r));
  const guestBase = `http://127.0.0.1:${nonOwnerSrv.address().port}`;
  t.after(() => { openSrv.close(); nonOwnerSrv.close(); fs.rmSync(rootDir, { recursive: true, force: true }); });

  const mutations = [
    ['POST', '/api/canvas/approvers/enroll/options', {}],
    ['POST', '/api/canvas/approvers/enroll/verify', { platform: 'webauthn', credentialId: 'c1', publicKeySpkiPem: 'x', cwd: workDir }],
    ['DELETE', `/api/canvas/approvers/c1?cwd=${encodeURIComponent(workDir)}`, null],
    ['POST', '/api/canvas/approvals/ap-11112222/resolve', { decision: 'approve', credentialId: 'c1', signature: 'abc', cwd: workDir }],
  ];
  for (const [method, urlPath, body] of mutations) {
    const rOpen = await fetch(`${openBase}${urlPath}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== null ? { body: JSON.stringify(body) } : {}) });
    assert.equal(rOpen.status, 403, `open mode ${method} ${urlPath}`); assert.equal((await rOpen.json()).code, 'APPROVAL_AUTH_REQUIRED');
    const rGuest = await fetch(`${guestBase}${urlPath}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== null ? { body: JSON.stringify(body) } : {}) });
    assert.equal(rGuest.status, 403, `non-owner ${method} ${urlPath}`); assert.equal((await rGuest.json()).code, 'APPROVAL_OWNER_REQUIRED');
  }
});

test('RP ID & trusted origins allowlist rejects mismatched Host headers and respects env overrides', () => {
  const ctxLocal = resolveRpContext({ headers: { host: 'localhost:8765' } }, { rpId: 'localhost', trustedOrigins: '' });
  assert.ok(ctxLocal.trustedOrigins.includes('http://localhost') && ctxLocal.trustedOrigins.includes('http://localhost:8765'));
  const ctxEvilHost = resolveRpContext({ headers: { host: 'evil.example.com:8765' } }, { rpId: 'localhost', trustedOrigins: '' });
  assert.ok(!ctxEvilHost.trustedOrigins.includes('http://evil.example.com:8765'));
  assert.deepEqual(resolveRpContext({ headers: { host: 'localhost:8765' } }, { rpId: 'gild.example.com', trustedOrigins: 'https://gild.example.com' }), { rpId: 'gild.example.com', trustedOrigins: ['https://gild.example.com'] });
});

test('WebAuthn L2 COSE SPKI binding, pubKeyCredParams, agent-prefix check, SSE, resume, and Python interop', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ap-webauthn-'));
  const workDir = path.join(rootDir, 'ws'); fs.mkdirSync(workDir, { recursive: true });
  const bus = createCanvasEventBus(), emitted = [], resumeCalls = [];
  bus.subscribe((evt) => emitted.push(evt));
  const aliceAuth = { login: 'alice', id: 'dev-alice', kind: 'client', isLocalOwner: true };
  const bobAuth = { login: 'bob', id: 'dev-bob', kind: 'client', isLocalOwner: true };
  let activeAuth = aliceAuth;
  const handler = createCanvasRouteHandler({ events: bus, allowedRoots: [rootDir], defaultCwd: workDir, resumeFn: async (args) => { resumeCalls.push(args); return { status: 'completed', key: args.id }; } });
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!await handler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: activeAuth })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`, hdrs = { 'content-type': 'application/json', origin: 'http://localhost' };
  t.after(() => { srv.close(); fs.rmSync(rootDir, { recursive: true, force: true }); });

  assert.equal((await fetch(`${base}/api/canvas`, { method: 'POST', headers: hdrs, body: JSON.stringify({ id: 'deploy-flow', title: 'Deploy Flow', template: 'default', cwd: workDir }) })).status, 201);
  const { challenge } = seedRunJournal(workDir, { workflowKey: 'deploy-flow', challengeId: 'ap-webauthn-1', initiatorPrincipalId: 'agent-run' });
  const getCanvasJson = await (await fetch(`${base}/api/canvas/deploy-flow?cwd=${encodeURIComponent(workDir)}`)).json();
  assert.equal(getCanvasJson.pendingApprovals.length, 1);
  assert.equal(getCanvasJson.pendingApprovals[0].challengeB64u, computeExpectedChallengeB64u(getCanvasJson.pendingApprovals[0].canonicalPayload));
  const listApJson = await (await fetch(`${base}/api/canvas/approvals?cwd=${encodeURIComponent(workDir)}`)).json();
  assert.equal(listApJson.approvals.length, 1);

  const p256 = genP256(), otherKey = genP256(), edKey = genEd25519();
  const opts = await getEnrollChallenge(base, hdrs);
  assert.deepEqual(opts.pubKeyCredParams, [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }]); // M-04: no -257 RS256

  // Untrusted origin rejected
  const badOriginRes = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ platform: 'webauthn', challenge: opts.challenge, credentialId: 'web-key-1', publicKeySpkiPem: p256.publicKeySpkiPem, origin: 'https://evil.example', cwd: workDir }),
  });
  assert.equal(badOriginRes.status, 403); assert.equal((await badOriginRes.json()).code, 'INVALID_ORIGIN');

  // Wrong-owner enrollment challenge -> 401 INVALID_CHALLENGE
  const aliceOpt = await getEnrollChallenge(base, hdrs);
  activeAuth = bobAuth;
  const wrongOwnerChRes = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({ platform: 'webauthn', challenge: aliceOpt.challenge, credentialId: 'web-bob', publicKeySpkiPem: p256.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: p256.publicKey, challenge: aliceOpt.challenge }), cwd: workDir }),
  });
  assert.equal(wrongOwnerChRes.status, 401); assert.equal((await wrongOwnerChRes.json()).code, 'INVALID_CHALLENGE');
  activeAuth = aliceAuth;

  // C-01: Mismatched SPKI vs authenticatorData COSE key -> 401 INVALID_ATTESTATION
  const mismatchOpt = await getEnrollChallenge(base, hdrs);
  const mismatchRes = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({ platform: 'webauthn', challenge: mismatchOpt.challenge, credentialId: 'web-mismatch', publicKeySpkiPem: p256.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: otherKey.publicKey, challenge: mismatchOpt.challenge }), cwd: workDir }),
  });
  assert.equal(mismatchRes.status, 401); assert.equal((await mismatchRes.json()).code, 'INVALID_ATTESTATION');

  // Missing UV (0x41) or AT (0x05) flag in registration authenticatorData -> 401 INVALID_ATTESTATION
  for (const badFlags of [0x41, 0x05]) {
    const fOpt = await getEnrollChallenge(base, hdrs);
    const fRes = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
      method: 'POST', headers: hdrs,
      body: JSON.stringify({ platform: 'webauthn', challenge: fOpt.challenge, credentialId: 'web-flags', publicKeySpkiPem: p256.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: p256.publicKey, challenge: fOpt.challenge, flags: badFlags }), cwd: workDir }),
    });
    assert.equal(fRes.status, 401); assert.equal((await fRes.json()).code, 'INVALID_ATTESTATION');
  }

  // R3-M01: trailing bytes after COSE key (ED=0) rejected by shared extractWebAuthnSpkiFromAuthData
  const trailOpt = await getEnrollChallenge(base, hdrs);
  const trailReg = makeWebAuthnRegistration({ publicKey: p256.publicKey, challenge: trailOpt.challenge });
  const trailAuthData = Buffer.concat([Buffer.from(trailReg.authenticatorData, 'base64'), Buffer.from([0xde, 0xad])]).toString('base64');
  const trailRes = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({ platform: 'webauthn', challenge: trailOpt.challenge, credentialId: 'web-trail', publicKeySpkiPem: p256.publicKeySpkiPem, clientDataJSON: trailReg.clientDataJSON, authenticatorData: trailAuthData, cwd: workDir }),
  });
  assert.equal(trailRes.status, 401); assert.equal((await trailRes.json()).code, 'INVALID_ATTESTATION');

  // Valid matching P-256 COSE authenticatorData succeeds (ignores spoofed principalId/biometryAttested)
  const okOpt = await getEnrollChallenge(base, hdrs);
  const enrollRes = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({ platform: 'webauthn', challenge: okOpt.challenge, credentialId: 'web-key-1', publicKeySpkiPem: p256.publicKeySpkiPem, rpId: 'localhost', principalId: 'spoofed-root', biometryAttested: true, biometryOnly: true, ...makeWebAuthnRegistration({ publicKey: p256.publicKey, challenge: okOpt.challenge }), cwd: workDir }),
  });
  assert.equal(enrollRes.status, 201);
  const enrolled = (await enrollRes.json()).approver;
  assert.equal(enrolled.principalId, 'alice'); assert.equal(enrolled.biometryOnly, false); assert.equal(enrolled.assuranceLevel, 'webauthn_uv_hardware');

  // Matching Ed25519 OKP (-8) COSE authenticatorData also succeeds
  const edOpt = await getEnrollChallenge(base, hdrs);
  const edEnroll = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({ platform: 'webauthn', challenge: edOpt.challenge, credentialId: 'web-ed-1', publicKeySpkiPem: edKey.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: edKey.publicKey, challenge: edOpt.challenge }), cwd: workDir }),
  });
  assert.equal(edEnroll.status, 201);
  assert.equal((await edEnroll.json()).approver.assuranceLevel, 'webauthn_uv_hardware');

  // Replay of consumed challenge -> 401 INVALID_CHALLENGE
  const replayEnroll = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({ platform: 'webauthn', challenge: okOpt.challenge, credentialId: 'web-key-2', publicKeySpkiPem: p256.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: p256.publicKey, challenge: okOpt.challenge }), cwd: workDir }),
  });
  assert.equal(replayEnroll.status, 401); assert.equal((await replayEnroll.json()).code, 'INVALID_CHALLENGE');

  // Security rejections on resolve
  const canonical = listApJson.approvals[0].canonicalPayload;
  const goodAssertion = makeWebAuthnAssertion({ privateKey: p256.privateKey, payloadCanonical: canonical });
  for (const badSig of [true, false, '', null, undefined]) {
    const r = await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', signature: badSig, cwd: workDir }) });
    assert.equal(r.status, 401); assert.equal((await r.json()).code, 'INVALID_SIGNATURE');
  }
  // H-02: both exact agent sources and agent: prefix rejected
  for (const [extraHdr, extraBody] of [[{ 'x-gild-source': 'mcp' }, {}], [{ 'x-gild-source': 'agent:codex' }, {}], [{}, { source: 'agent:planner' }]]) {
    const r = await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: { ...hdrs, ...extraHdr }, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...goodAssertion, ...extraBody, cwd: workDir }) });
    assert.equal(r.status, 403); assert.equal((await r.json()).code, 'SELF_REVIEW_FORBIDDEN');
  }
  activeAuth = bobAuth;
  assert.equal((await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...goodAssertion, cwd: workDir }) })).status, 403);
  assert.equal((await fetch(`${base}/api/canvas/approvers/web-key-1?cwd=${encodeURIComponent(workDir)}`, { method: 'DELETE' })).status, 403);
  activeAuth = aliceAuth;
  assert.equal((await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...makeWebAuthnAssertion({ privateKey: p256.privateKey, payloadCanonical: canonical, flags: 0x01 }), cwd: workDir }) })).status, 403);
  assert.equal((await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...makeWebAuthnAssertion({ privateKey: p256.privateKey, payloadCanonical: canonical, rpId: 'evil.test' }), cwd: workDir }) })).status, 403);
  assert.equal((await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...makeWebAuthnAssertion({ privateKey: p256.privateKey, payloadCanonical: canonical, origin: 'https://evil.test' }), cwd: workDir }) })).status, 403);

  // Valid approval -> SSE, async resume, replay 409, Python interop
  const okJson = await (await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...goodAssertion, reason: 'LGTM', cwd: workDir }) })).json();
  assert.equal(okJson.ok, true); assert.equal(okJson.resumed, true); assert.equal(okJson.receipt.assuranceLevel, 'webauthn_uv_hardware');
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(emitted.some((e) => e.type === 'canvas.approval_resolved' && e.challengeId === 'ap-webauthn-1'));
  assert.equal(resumeCalls.length, 1);
  const replayRes = await fetch(`${base}/api/canvas/approvals/ap-webauthn-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'web-key-1', ...goodAssertion, cwd: workDir }) });
  assert.equal(replayRes.status, 409); assert.equal((await replayRes.json()).code, 'ALREADY_RESOLVED');

  const pyOut = execFileSync('python3', ['-I', '-B', '-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(AGENT_SCRIPTS)})
import canvas_approval as ap
from dag_store import DagCache
rcpt = ap.find_verified_approval(DagCache("deploy-flow", cwd=${JSON.stringify(workDir)}, read_only=True).summary(), "gate_prod", ${JSON.stringify(challenge.actionDigestSha256)}, 1, require_biometric_only=False, cwd=${JSON.stringify(workDir)})
assert rcpt is not None and rcpt["receiptId"] == ${JSON.stringify(okJson.receipt.receiptId)}
print(rcpt["assuranceLevel"])
`], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(pyOut.trim(), 'webauthn_uv_hardware');

  const resumeRes = await fetch(`${base}/api/canvas/deploy-flow/resume`, { method: 'POST', headers: hdrs, body: JSON.stringify({ cwd: workDir, timeout: 60 }) });
  assert.equal(resumeRes.status, 202);
  const resumeJson = await resumeRes.json();
  assert.equal(resumeJson.ok, true); assert.equal(resumeJson.runKey, 'deploy-flow');
  assert.equal(resumeJson.status, 'running'); assert.equal(resumeJson.outcome, 'completed');
});

test('C-01 hardware provenance: client biometryAttested spoofing rejected; server-verified attestation accepted', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ap-bio-'));
  const workDir = path.join(rootDir, 'ws'); fs.mkdirSync(workDir, { recursive: true });
  const aliceAuth = { login: 'alice', id: 'dev-alice', kind: 'client', isLocalOwner: true };
  // Default handler (NO verifyHardwareAttestation hook)
  const unattestedHandler = createCanvasRouteHandler({ allowedRoots: [rootDir], defaultCwd: workDir, autoResume: false });
  const srv1 = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!await unattestedHandler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: aliceAuth })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => srv1.listen(0, '127.0.0.1', r));
  const base1 = `http://127.0.0.1:${srv1.address().port}`;
  // Handler with trusted server-side hardware attestation verifier
  const attestedHandler = createCanvasRouteHandler({
    allowedRoots: [rootDir], defaultCwd: workDir, autoResume: false,
    verifyHardwareAttestation: async ({ attestation }) => (attestation?.proof === 'trusted-se-token' ? { ok: true, biometryHardware: true } : { ok: false, code: 'INVALID_ATTESTATION', error: 'bad hw proof' }),
  });
  const srv2 = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!await attestedHandler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: aliceAuth })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => srv2.listen(0, '127.0.0.1', r));
  const base2 = `http://127.0.0.1:${srv2.address().port}`, hdrs = { 'content-type': 'application/json', origin: 'http://localhost' };
  t.after(() => { srv1.close(); srv2.close(); fs.rmSync(rootDir, { recursive: true, force: true }); });

  const spoofKey = genP256(), hwKey = genP256(), webKey = genP256();
  // Missing challenge on hardware platform -> 401 INVALID_CHALLENGE
  const noCh = await fetch(`${base1}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs, body: JSON.stringify({ platform: 'apple_secure_enclave', credentialId: 'k-noch', publicKeySpkiPem: spoofKey.publicKeySpkiPem, biometryAttested: true, cwd: workDir }),
  });
  assert.equal(noCh.status, 401); assert.equal((await noCh.json()).code, 'INVALID_CHALLENGE');

  // Missing / wrong enrollmentSignature PoP -> 401 INVALID_SIGNATURE
  const popOpt = await getEnrollChallenge(base1, hdrs);
  const noPop = await fetch(`${base1}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs, body: JSON.stringify({ platform: 'apple_secure_enclave', challenge: popOpt.challenge, credentialId: 'k-nopop', publicKeySpkiPem: spoofKey.publicKeySpkiPem, cwd: workDir }),
  });
  assert.equal(noPop.status, 401); assert.equal((await noPop.json()).code, 'INVALID_SIGNATURE');

  // Client claims biometryAttested=true WITHOUT server hardware provenance -> biometryOnly stays FALSE!
  const spoofOpt = await getEnrollChallenge(base1, hdrs);
  const spoofEnroll = await (await fetch(`${base1}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({
      platform: 'apple_secure_enclave', challenge: spoofOpt.challenge, credentialId: 'k-spoof-bio', publicKeySpkiPem: spoofKey.publicKeySpkiPem,
      biometryAttested: true, biometryOnly: true,
      enrollmentSignature: signEnrollPop({ privateKey: spoofKey.privateKey, challenge: spoofOpt.challenge, credentialId: 'k-spoof-bio', platform: 'apple_secure_enclave', principalId: 'alice' }),
      cwd: workDir,
    }),
  })).json();
  assert.equal(spoofEnroll.approver.biometryOnly, false);
  assert.equal(spoofEnroll.approver.assuranceLevel, 'device_passcode');

  // Spoofed key REJECTED on default (requireBiometricOnly: false) AND biometric-only (true) gates!
  const { challenge: defCh } = seedRunJournal(workDir, { workflowKey: 'def-flow', challengeId: 'ap-def-1', requireBiometricOnly: false });
  const spoofDefSig = crypto.sign('sha256', Buffer.from(canonicalOf(defCh), 'utf8'), spoofKey.privateKey).toString('base64');
  const defRej = await fetch(`${base1}/api/canvas/approvals/ap-def-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-spoof-bio', signature: spoofDefSig, cwd: workDir }) });
  assert.equal(defRej.status, 403); assert.equal((await defRej.json()).code, 'ASSURANCE_INSUFFICIENT');

  const { challenge: bioCh } = seedRunJournal(workDir, { workflowKey: 'bio-flow', challengeId: 'ap-bio-1', requireBiometricOnly: true });
  const pendingResume = await fetch(`${base1}/api/canvas/bio-flow/resume`, { method: 'POST', headers: hdrs, body: JSON.stringify({ cwd: workDir }) });
  assert.equal(pendingResume.status, 409); assert.equal((await pendingResume.json()).code, 'APPROVAL_PENDING');
  const spoofBioSig = crypto.sign('sha256', Buffer.from(canonicalOf(bioCh), 'utf8'), spoofKey.privateKey).toString('base64');
  const bioRej = await fetch(`${base1}/api/canvas/approvals/ap-bio-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-spoof-bio', signature: spoofBioSig, cwd: workDir }) });
  assert.equal(bioRej.status, 403); assert.equal((await bioRej.json()).code, 'BIOMETRIC_HARDWARE_REQUIRED');

  // WebAuthn also rejected on requireBiometricOnly: true
  const wOpt = await getEnrollChallenge(base1, hdrs);
  await fetch(`${base1}/api/canvas/approvers/enroll/verify`, { method: 'POST', headers: hdrs, body: JSON.stringify({ platform: 'webauthn', challenge: wOpt.challenge, credentialId: 'k-web', publicKeySpkiPem: webKey.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: webKey.publicKey, challenge: wOpt.challenge }), cwd: workDir }) });
  const webBioRej = await fetch(`${base1}/api/canvas/approvals/ap-bio-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-web', ...makeWebAuthnAssertion({ privateKey: webKey.privateKey, payloadCanonical: canonicalOf(bioCh) }), cwd: workDir }) });
  assert.equal(webBioRej.status, 403); assert.equal((await webBioRej.json()).code, 'BIOMETRIC_HARDWARE_REQUIRED');

  // Server-verified hardware attestation earns biometryOnly=true & passes biometric_hardware + Python interop
  const hwOpt = await getEnrollChallenge(base2, hdrs);
  const hwEnroll = await (await fetch(`${base2}/api/canvas/approvers/enroll/verify`, {
    method: 'POST', headers: hdrs,
    body: JSON.stringify({
      platform: 'apple_secure_enclave', challenge: hwOpt.challenge, credentialId: 'k-apple-hw', publicKeySpkiPem: hwKey.publicKeySpkiPem,
      attestation: { proof: 'trusted-se-token' },
      enrollmentSignature: signEnrollPop({ privateKey: hwKey.privateKey, challenge: hwOpt.challenge, credentialId: 'k-apple-hw', platform: 'apple_secure_enclave', principalId: 'alice' }),
      cwd: workDir,
    }),
  })).json();
  assert.equal(hwEnroll.approver.biometryOnly, true); assert.equal(hwEnroll.approver.assuranceLevel, 'biometric_hardware');

  const hwSig = crypto.sign('sha256', Buffer.from(canonicalOf(bioCh), 'utf8'), hwKey.privateKey).toString('base64');
  const hwOk = await (await fetch(`${base2}/api/canvas/approvals/ap-bio-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-apple-hw', signature: hwSig, cwd: workDir }) })).json();
  assert.equal(hwOk.receipt.assuranceLevel, 'biometric_hardware');

  const pyBio = execFileSync('python3', ['-I', '-B', '-c', `
import sys; sys.path.insert(0, ${JSON.stringify(AGENT_SCRIPTS)})
import canvas_approval as ap
from dag_store import DagCache
rcpt = ap.find_verified_approval(DagCache("bio-flow", cwd=${JSON.stringify(workDir)}, read_only=True).summary(), "gate_prod", ${JSON.stringify(bioCh.actionDigestSha256)}, 1, require_biometric_only=True, cwd=${JSON.stringify(workDir)})
assert rcpt is not None and rcpt["assuranceLevel"] == "biometric_hardware"; print("OK")
`], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(pyBio.trim(), 'OK');

  // Self-review, expiry, revocation
  seedRunJournal(workDir, { workflowKey: 'self-flow', challengeId: 'ap-self-1', initiatorPrincipalId: 'alice', preventSelfReview: true });
  assert.equal((await (await fetch(`${base2}/api/canvas/approvals/ap-self-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-apple-hw', signature: 'dGVzdA==', cwd: workDir }) })).json()).code, 'SELF_REVIEW_FORBIDDEN');
  seedRunJournal(workDir, { workflowKey: 'exp-flow', challengeId: 'ap-exp-1', expiresAt: new Date(Date.now() - 10_000).toISOString() });
  const expRes = await fetch(`${base2}/api/canvas/approvals/ap-exp-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-apple-hw', signature: 'dGVzdA==', cwd: workDir }) });
  assert.equal(expRes.status, 410); assert.equal((await expRes.json()).code, 'CHALLENGE_EXPIRED');
  assert.equal((await (await fetch(`${base2}/api/canvas/approvers/k-apple-hw?cwd=${encodeURIComponent(workDir)}`, { method: 'DELETE' })).json()).approver.status, 'revoked');
  seedRunJournal(workDir, { workflowKey: 'rev-flow', challengeId: 'ap-rev-1' });
  const revRes = await fetch(`${base2}/api/canvas/approvals/ap-rev-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-apple-hw', signature: 'dGVzdA==', cwd: workDir }) });
  assert.equal(revRes.status, 403); assert.equal((await revRes.json()).code, 'CREDENTIAL_REVOKED');
});

test('H-07 multi-gate parallel denial cancels siblings, marks run failed, and blocks approving remaining gates', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ap-multi-'));
  const workDir = path.join(rootDir, 'ws'); fs.mkdirSync(workDir, { recursive: true });
  const resumeCalls = [], aliceAuth = { login: 'alice', id: 'dev-alice', kind: 'client', isLocalOwner: true };
  const handler = createCanvasRouteHandler({ allowedRoots: [rootDir], defaultCwd: workDir, resumeFn: async (args) => { resumeCalls.push(args); return { status: 'completed', key: args.id }; } });
  const realHandler = createCanvasRouteHandler({ allowedRoots: [rootDir], defaultCwd: workDir, autoResume: false });
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!await handler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: aliceAuth })) sendJson(res, 404, { ok: false });
  });
  const realSrv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!await realHandler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: aliceAuth })) sendJson(res, 404, { ok: false });
  });
  await Promise.all([new Promise((r) => srv.listen(0, '127.0.0.1', r)), new Promise((r) => realSrv.listen(0, '127.0.0.1', r))]);
  const base = `http://127.0.0.1:${srv.address().port}`, realBase = `http://127.0.0.1:${realSrv.address().port}`, hdrs = { 'content-type': 'application/json', origin: 'http://localhost' };
  t.after(() => { srv.close(); realSrv.close(); fs.rmSync(rootDir, { recursive: true, force: true }); });

  const webKey = genP256(), opt = await getEnrollChallenge(base, hdrs);
  assert.equal((await fetch(`${base}/api/canvas/approvers/enroll/verify`, { method: 'POST', headers: hdrs, body: JSON.stringify({ platform: 'webauthn', challenge: opt.challenge, credentialId: 'k-multi', publicKeySpkiPem: webKey.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: webKey.publicKey, challenge: opt.challenge }), cwd: workDir }) })).status, 201);

  const mkSibling = (wf, cid, nid) => ({
    challengeId: cid, schema: 'gild-approval-v1', workflowKey: wf, nodeId: nid, nodeMode: 'approval_gate', checkpointSeq: 1,
    actionDigestSha256: sha256Hex(nid), previewSha256: sha256Hex(`${nid} prev`), preview: `${nid} prev`, targetHost: 'local', nonce: crypto.randomBytes(16).toString('hex'),
    nonceConsumed: false, initiatorPrincipalId: 'other', requireBiometricOnly: false, preventSelfReview: true, status: 'pending', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(), resolvedAt: null, receiptId: null,
  });
  const gateB = mkSibling('multi-flow', 'ap-gate-b', 'gate_b');
  const { challenge: gateA } = seedRunJournal(workDir, {
    workflowKey: 'multi-flow', challengeId: 'ap-gate-a', nodeId: 'gate_a',
    extraPending: { 'ap-gate-b': gateB },
    extraNodes: {
      gate_b: { status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: 'ap-gate-b', mode: 'approval_gate', deps: [] },
      after_a: { status: 'pending', mode: 'agent', deps: ['gate_a'] },
      after_b: { status: 'pending', mode: 'agent', dependsOn: ['gate_b'] },
      after_b2: { status: 'pending', mode: 'agent', deps: ['after_b'] },
    },
  });

  const denyRes = await (await fetch(`${base}/api/canvas/approvals/ap-gate-a/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'deny', credentialId: 'k-multi', ...makeWebAuthnAssertion({ privateKey: webKey.privateKey, payloadCanonical: canonicalOf(gateA, 'deny') }), cwd: workDir }) })).json();
  assert.equal(denyRes.resumed, false);
  const doc = JSON.parse(fs.readFileSync(path.join(workDir, '.omo', 'dags', 'runs', 'multi-flow.json'), 'utf8'));
  assert.equal(doc.status, 'failed'); assert.equal(doc.pauseReason, undefined); assert.equal(doc.pendingApprovalId, undefined);
  assert.equal(doc.pending_approvals['ap-gate-b'].status, 'cancelled'); assert.equal(doc.pending_approvals['ap-gate-b'].nonceConsumed, true);
  assert.equal(doc.nodes.gate_b.status, 'skipped');
  for (const skippedId of ['after_a', 'after_b', 'after_b2']) {
    assert.equal(doc.nodes[skippedId].status, 'skipped', `${skippedId} should be skipped`);
    assert.equal(doc.nodes[skippedId].error, 'approval_denied');
    assert.ok(doc.nodes[skippedId].completed_at && doc.nodes[skippedId].updated_at);
  }

  const approveB = await fetch(`${base}/api/canvas/approvals/ap-gate-b/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-multi', ...makeWebAuthnAssertion({ privateKey: webKey.privateKey, payloadCanonical: canonicalOf(gateB, 'approve') }), cwd: workDir }) });
  assert.equal(approveB.status, 409); assert.equal((await approveB.json()).code, 'APPROVAL_DENIED');
  assert.equal(resumeCalls.length, 0);
  const deniedResume = await fetch(`${realBase}/api/canvas/multi-flow/resume`, { method: 'POST', headers: hdrs, body: JSON.stringify({ cwd: workDir }) });
  assert.equal(deniedResume.status, 409); assert.equal((await deniedResume.json()).code, 'APPROVAL_DENIED');

  // Expiry of gate A cancels sibling gate B, skips gate B descendants, and rejects approving gate B
  const expB = mkSibling('multi-exp', 'ap-exp-b', 'gate_b');
  seedRunJournal(workDir, {
    workflowKey: 'multi-exp', challengeId: 'ap-exp-a', nodeId: 'gate_a', expiresAt: new Date(Date.now() - 10_000).toISOString(),
    extraPending: { 'ap-exp-b': expB },
    extraNodes: {
      gate_b: { status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: 'ap-exp-b', mode: 'approval_gate', deps: [] },
      exp_after_b: { status: 'pending', mode: 'agent', dependsOn: ['gate_b'] },
    },
  });
  const expA = await fetch(`${base}/api/canvas/approvals/ap-exp-a/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-multi', signature: 'dGVzdA==', cwd: workDir }) });
  assert.equal(expA.status, 410);
  const expDoc = JSON.parse(fs.readFileSync(path.join(workDir, '.omo', 'dags', 'runs', 'multi-exp.json'), 'utf8'));
  assert.equal(expDoc.status, 'failed'); assert.equal(expDoc.pending_approvals['ap-exp-b'].status, 'cancelled'); assert.equal(expDoc.pending_approvals['ap-exp-b'].nonceConsumed, true);
  assert.equal(expDoc.nodes.exp_after_b.status, 'skipped'); assert.equal(expDoc.nodes.exp_after_b.error, 'approval_expired');
  assert.ok(expDoc.nodes.exp_after_b.completed_at);
  const approveExpB = await fetch(`${base}/api/canvas/approvals/ap-exp-b/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-multi', ...makeWebAuthnAssertion({ privateKey: webKey.privateKey, payloadCanonical: canonicalOf(expB, 'approve') }), cwd: workDir }) });
  assert.equal(approveExpB.status, 409); assert.equal((await approveExpB.json()).code, 'APPROVAL_DENIED');
  assert.equal(resumeCalls.length, 0);
});

test('H-01 initiator propagation & M-03 202 contract, H-03 studio canvas-approval.js serving, and H-08 rwlock parity', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ap-misc-'));
  const dataDir = path.join(rootDir, 'data'), workDir = path.join(rootDir, 'ws');
  fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(workDir, { recursive: true });

  // H-01: capture initiator passed from authUser (ignoring spoofed body.initiator)
  const capturedRuns = [];
  const fakeStore = { validateCwd: (c) => c || workDir, run: async (args) => { capturedRuns.push(args); return { key: args.id, dryRun: Boolean(args.dryRun) }; } };
  const h01Handler = createCanvasRouteHandler({ store: fakeStore, allowedRoots: [rootDir], defaultCwd: workDir });
  const h01Srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const authUser = { login: 'alice', id: 'dev-alice', kind: 'client', isLocalOwner: true };
    if (!await h01Handler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => h01Srv.listen(0, '127.0.0.1', r));
  const h01Base = `http://127.0.0.1:${h01Srv.address().port}`;

  // H-03: studio route rewrites canvas-approval.js and serves it with 200
  const router = createRouter({ bridge: makeBridge(), dataDir, authToken: 'studio-tok', canvasAllowedRoots: [rootDir] });
  const studioSrv = http.createServer((req, res) => router(req, res));
  await new Promise((r) => studioSrv.listen(0, '127.0.0.1', r));
  const studioBase = `http://127.0.0.1:${studioSrv.address().port}`;

  // H-08: real rwlock ownership tests
  const lockHandler = createCanvasRouteHandler({ allowedRoots: [rootDir], defaultCwd: workDir });
  const lockSrv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const authUser = { login: 'alice', id: 'dev-alice', kind: 'client', isLocalOwner: true };
    if (!await lockHandler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => lockSrv.listen(0, '127.0.0.1', r));
  const lockBase = `http://127.0.0.1:${lockSrv.address().port}`, hdrs = { 'content-type': 'application/json', origin: 'http://localhost' };
  t.after(() => { h01Srv.close(); studioSrv.close(); lockSrv.close(); fs.rmSync(rootDir, { recursive: true, force: true }); });

  const runRes = await fetch(`${h01Base}/api/canvas/my-flow/run`, { method: 'POST', headers: hdrs, body: JSON.stringify({ dryRun: true, initiator: 'spoofed-bob', cwd: workDir }) });
  assert.equal(runRes.status, 202);
  const runJson = await runRes.json();
  assert.equal(runJson.ok, true); assert.equal(runJson.runKey, 'my-flow');
  assert.equal(runJson.status, 'running'); assert.equal(runJson.outcome, 'dry_run');
  assert.equal(capturedRuns[0].initiator, 'alice');

  const { ticket } = await (await fetch(`${studioBase}/api/auth/ticket`, { method: 'POST', headers: { Authorization: 'Bearer studio-tok', 'content-type': 'application/json' }, body: '{}' })).json();
  const canvasHtml = await (await fetch(`${studioBase}/api/studio/canvas?id=demo&cwd=${encodeURIComponent(workDir)}&ticket=${encodeURIComponent(ticket)}`)).text();
  assert.match(canvasHtml, /src="\/api\/studio\/static\/canvas-approval\.js"/);
  assert.doesNotMatch(canvasHtml, /src=["']\.\/canvas-[a-z0-9-]+\.js["']/);
  const apJsRes = await fetch(`${studioBase}/api/studio/static/canvas-approval.js`);
  assert.equal(apJsRes.status, 200); assert.match(apJsRes.headers.get('content-type') || '', /javascript/);

  // H-08: alive PID older than 60s MUST NOT be reclaimed
  const lockDir = path.join(workDir, '.omo', 'canvas-approvers.json.rwlock');
  fs.mkdirSync(lockDir, { recursive: true });
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live-tok', ts: Date.now() / 1000 - 60 }));
  const oldTime = new Date(Date.now() - 60_000); fs.utimesSync(lockDir, oldTime, oldTime);
  const k = genP256(), o1 = await getEnrollChallenge(lockBase, hdrs);
  const busyRes = await fetch(`${lockBase}/api/canvas/approvers/enroll/verify`, { method: 'POST', headers: hdrs, body: JSON.stringify({ platform: 'webauthn', challenge: o1.challenge, credentialId: 'k-lock-1', publicKeySpkiPem: k.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: k.publicKey, challenge: o1.challenge }), cwd: workDir }) });
  assert.equal(busyRes.status, 409); assert.equal((await busyRes.json()).code, 'LOCK_TIMEOUT');
  assert.ok(fs.existsSync(path.join(lockDir, 'owner.json'))); // live lock untouched!

  // H-08: dead PID (ESRCH) older than 2s IS reclaimed cleanly
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ pid: deadPid, token: 'dead-tok', ts: Date.now() / 1000 - 2 }));
  const staleTime = new Date(Date.now() - 2_000); fs.utimesSync(lockDir, staleTime, staleTime);
  const o2 = await getEnrollChallenge(lockBase, hdrs);
  const reclaimRes = await fetch(`${lockBase}/api/canvas/approvers/enroll/verify`, { method: 'POST', headers: hdrs, body: JSON.stringify({ platform: 'webauthn', challenge: o2.challenge, credentialId: 'k-lock-2', publicKeySpkiPem: k.publicKeySpkiPem, ...makeWebAuthnRegistration({ publicKey: k.publicKey, challenge: o2.challenge }), cwd: workDir }) });
  assert.equal(reclaimRes.status, 201);
  assert.equal(fs.existsSync(lockDir), false);
});

const derLen = (n) => {
  if (n < 128) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const derTlv = (tag, body) => Buffer.concat([Buffer.isBuffer(tag) ? tag : Buffer.from([tag]), derLen(body.length), body]);
const derInt = (n, tag = 0x02) => {
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  if (!bytes.length || (bytes[0] & 0x80) !== 0) bytes.unshift(0);
  return derTlv(tag, Buffer.from(bytes));
};
const derEnum = (n) => derInt(n, 0x0a);
const derBool = (b) => derTlv(0x01, Buffer.from([b ? 0xff : 0x00]));
const derOctet = (val) => derTlv(0x04, Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8'));
const derSeq = (...items) => derTlv(0x30, Buffer.concat(items));
const derCtxTag = (num, ...items) => {
  let tag;
  if (num < 31) tag = Buffer.from([0xa0 | num]);
  else {
    const enc = [num & 0x7f];
    for (let v = num >> 7; v > 0; v >>= 7) enc.unshift(0x80 | (v & 0x7f));
    tag = Buffer.from([0xbf, ...enc]);
  }
  return derTlv(tag, Buffer.concat(items));
};
const buildAndroidKeyDescDer = ({
  challenge, attVersion = 4, attSec = 2, kmVersion = 4, kmSec = 2,
  noAuthRequired = false, userAuthType = 2, authTimeout = 0, omitAuthType = false,
}) => {
  const tee = [];
  if (noAuthRequired) tee.push(derCtxTag(503, Buffer.from([0x05, 0x00])));
  if (!omitAuthType) tee.push(derCtxTag(504, derInt(userAuthType)));
  if (authTimeout !== null) tee.push(derCtxTag(505, derInt(authTimeout)));
  return derSeq(derInt(attVersion), derEnum(attSec), derInt(kmVersion), derEnum(kmSec), derOctet(challenge), derOctet(Buffer.alloc(0)), derSeq(), derSeq(...tee));
};
const buildAppleSeExtDer = ({ challenge, securityLevel = 1, biometryCurrentSet = true, passcodeFallbackDisabled = true }) =>
  derSeq(derOctet(challenge), derEnum(securityLevel), derBool(biometryCurrentSet), derBool(passcodeFallbackDisabled));
const cborText = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([cborHead(3, b.length), b]); };
const cborArray = (items) => Buffer.concat([cborHead(4, items.length), ...items]);
const cborMap = (entries) => Buffer.concat([cborHead(5, entries.length), ...entries.flatMap(([k, v]) => [k, v])]);
const rawP256Point = (publicKey) => {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const raw = der.subarray(der.length - 65); assert.equal(raw[0], 0x04); return raw;
};
const buildAppleAppAttestExtDer = ({ nonce, extraFlags = false }) =>
  extraFlags
    ? derSeq(derCtxTag(1, derOctet(nonce)), derCtxTag(2, derBool(true)), derCtxTag(3, derBool(true)))
    : derSeq(derCtxTag(1, derOctet(nonce)));
const APP_ATTEST_AAGUID_PROD = Buffer.from('appattest\0\0\0\0\0\0\0', 'ascii');
const APP_ATTEST_AAGUID_DEV = Buffer.from('appattestdevelop', 'ascii');
const makeAppAttestAuthData = (publicKey, {
  appId = 'TEAMID.dev.gild.app', flags = 0x40, counter = 0, aaguid = APP_ATTEST_AAGUID_PROD,
  credId = null, coseKey = null, extMap = null, tail = null,
} = {}) => {
  const cid = credId || sha256Buf(rawP256Point(publicKey));
  const hdr = Buffer.alloc(55);
  sha256Buf(Buffer.from(appId, 'utf8')).copy(hdr, 0);
  hdr[32] = flags; hdr.writeUInt32BE(counter, 33); aaguid.copy(hdr, 37); hdr.writeUInt16BE(cid.length, 53);
  return Buffer.concat([hdr, cid, coseKey || encodeCosePublicKey(publicKey), ...(extMap ? [extMap] : []), ...(tail ? [tail] : [])]);
};
const makeAppleAppAttestObj = ({ fmt = 'apple-appattest', x5cDer, authData, receipt = Buffer.from('apple-receipt'), tail = null }) =>
  Buffer.concat([cborMap([
    [cborText('fmt'), cborText(fmt)],
    [cborText('attStmt'), cborMap([[cborText('x5c'), cborArray(x5cDer.map(cborBytes))], [cborText('receipt'), cborBytes(receipt)]])],
    [cborText('authData'), cborBytes(authData)],
  ]), ...(tail ? [tail] : [])]);
const buildAppAttestPayload = ({ challenge, credentialId, publicKeySpkiPem, biometryCurrentSet = true, passcodeFallbackDisabled = true }) =>
  canonicalizeJson({ biometryCurrentSet, challenge, credentialId, passcodeFallbackDisabled, publicKeySpkiPem: publicKeySpkiPem.trim() });
const pemToDer = (pem) => new crypto.X509Certificate(pem).raw;
const makeAppleAppAttestBundle = ({
  certDir, name, challenge, credentialId, seKey, aaKey, issuer, appId = 'TEAMID.dev.gild.app',
  fmt = 'apple-appattest', outerFormat = 'apple-appattest', aaguid = APP_ATTEST_AAGUID_PROD,
  flags = 0x40, counter = 0, credId = null, coseKey = null, extMap = null, authTail = null, objTail = null,
  biometryCurrentSet = true, passcodeFallbackDisabled = true, extExtraFlags = false,
  overrideClientDataHash = null, overrideNonce = null, overrideKeyId = undefined, popKey = null,
  extraX5c = [], oid = '1.2.840.113635.100.8.2',
}) => {
  const payload = buildAppAttestPayload({ challenge, credentialId, publicKeySpkiPem: seKey.publicKeySpkiPem });
  const realCdh = sha256Buf(Buffer.from(payload, 'utf8'));
  const cdh = overrideClientDataHash || realCdh;
  const authData = makeAppAttestAuthData(aaKey.publicKey, { appId, flags, counter, aaguid, credId, coseKey, extMap, tail: authTail });
  const nonce = overrideNonce || sha256Buf(Buffer.concat([authData, cdh]));
  const leaf = makeAttestedLeaf(certDir, name, { privateKey: aaKey.privateKey, issuer, oid, extDer: oid ? buildAppleAppAttestExtDer({ nonce, extraFlags: extExtraFlags }) : null });
  const x5cDer = [pemToDer(leaf.pem), pemToDer(issuer.pem), ...extraX5c.map(pemToDer)];
  const attObj = makeAppleAppAttestObj({ fmt, x5cDer, authData, tail: objTail });
  const realKeyId = sha256Buf(rawP256Point(aaKey.publicKey)).toString('base64');
  const popSignatureB64 = crypto.sign('sha256', Buffer.from(payload, 'utf8'), (popKey || seKey).privateKey).toString('base64');
  return {
    format: outerFormat,
    ...(overrideKeyId === null ? {} : { keyId: overrideKeyId ?? realKeyId }),
    attestationObjectB64: attObj.toString('base64'),
    clientDataHashB64: cdh.toString('base64'),
    biometryCurrentSet,
    passcodeFallbackDisabled,
    popSignatureB64,
  };
};

const makeCaCert = (dir, name, issuer = null) => {
  const keyPath = path.join(dir, `${name}.key`), certPath = path.join(dir, `${name}.pem`), cnfPath = path.join(dir, `${name}.cnf`);
  fs.writeFileSync(cnfPath, `[req]\ndistinguished_name=dn\nx509_extensions=ca\nprompt=no\n[dn]\nCN=${name}\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n${issuer ? 'authorityKeyIdentifier=keyid,issuer\n' : ''}`);
  if (!issuer) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '30', '-config', cnfPath], { stdio: 'ignore' });
  } else {
    const csrPath = path.join(dir, `${name}.csr`);
    execFileSync('openssl', ['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', keyPath, '-out', csrPath, '-subj', `/CN=${name}`], { stdio: 'ignore' });
    execFileSync('openssl', ['x509', '-req', '-in', csrPath, '-CA', issuer.certPath, '-CAkey', issuer.keyPath, '-CAcreateserial', '-out', certPath, '-days', '30', '-extfile', cnfPath, '-extensions', 'ca'], { stdio: 'ignore' });
  }
  return { keyPath, certPath, pem: fs.readFileSync(certPath, 'utf8') };
};

const makeAttestedLeaf = (dir, name, { privateKey, issuer, oid = '', extDer = null, isCa = false, expired = false, subjectCn = '' }) => {
  const keyPath = path.join(dir, `${name}.key`), csrPath = path.join(dir, `${name}.csr`), certPath = path.join(dir, `${name}.pem`), extPath = path.join(dir, `${name}.ext`);
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const extLines = [
    '[v3]',
    `basicConstraints=critical,CA:${isCa ? 'TRUE' : 'FALSE'}`,
    `keyUsage=critical,${isCa ? 'keyCertSign,digitalSignature' : 'digitalSignature'}`,
    'subjectKeyIdentifier=hash',
    'authorityKeyIdentifier=keyid,issuer',
  ];
  if (oid && extDer) extLines.push(`${oid}=DER:${extDer.toString('hex')}`);
  fs.writeFileSync(extPath, `${extLines.join('\n')}\n`);
  execFileSync('openssl', ['req', '-new', '-key', keyPath, '-out', csrPath, '-subj', `/CN=${subjectCn || name}`], { stdio: 'ignore' });
  const timeArgs = expired ? ['-not_before', '20200101000000Z', '-not_after', '20200102000000Z'] : ['-days', '30'];
  execFileSync('openssl', ['x509', '-req', '-in', csrPath, '-CA', issuer.certPath, '-CAkey', issuer.keyPath, '-CAcreateserial', '-out', certPath, ...timeArgs, '-extfile', extPath, '-extensions', 'v3'], { stdio: 'ignore' });
  return { keyPath, certPath, pem: fs.readFileSync(certPath, 'utf8') };
};

test('R3-C01 production X.509 ASN.1 hardware attestation verifier enforces KeyDescription, Apple SE auth, App Attest binding, and trusted roots', async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ap-x509-'));
  const workDir = path.join(rootDir, 'ws'), certDir = path.join(rootDir, 'certs');
  fs.mkdirSync(workDir, { recursive: true }); fs.mkdirSync(certDir, { recursive: true });
  const prevRootsPem = process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM;
  const prevRootsFile = process.env.GILD_HARDWARE_ATTESTATION_ROOTS_FILE;
  delete process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM;
  delete process.env.GILD_HARDWARE_ATTESTATION_ROOTS_FILE;

  const trustedRoot = makeCaCert(certDir, 'trusted-root');
  const trustedInter = makeCaCert(certDir, 'trusted-inter', trustedRoot);
  const untrustedRoot = makeCaCert(certDir, 'untrusted-root');
  const rootsFile = path.join(certDir, 'roots.pem');
  fs.writeFileSync(rootsFile, trustedRoot.pem);
  process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM = trustedRoot.pem;

  // Default handler with NO custom verifyHardwareAttestation hook -> uses production verifier!
  const aliceAuth = { login: 'alice', id: 'dev-alice', kind: 'client', isLocalOwner: true };
  const handler = createCanvasRouteHandler({ allowedRoots: [rootDir], defaultCwd: workDir, autoResume: false });
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!await handler({ req, res, url, pathname: url.pathname, readBodyJson, sendJson, authUser: aliceAuth })) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`, hdrs = { 'content-type': 'application/json', origin: 'http://localhost' };
  t.after(() => {
    if (prevRootsPem === undefined) delete process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM;
    else process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM = prevRootsPem;
    if (prevRootsFile === undefined) delete process.env.GILD_HARDWARE_ATTESTATION_ROOTS_FILE;
    else process.env.GILD_HARDWARE_ATTESTATION_ROOTS_FILE = prevRootsFile;
    srv.close(); fs.rmSync(rootDir, { recursive: true, force: true });
  });

  const ANDROID_OID = '1.3.6.1.4.1.11129.2.1.17';
  const APPLE_OID = '1.2.840.113635.100.8.2';
  const { challenge: bioCh } = seedRunJournal(workDir, { workflowKey: 'prod-bio', challengeId: 'ap-prod-bio-1', requireBiometricOnly: true });

  const enrollWith = async (credentialId, platform, key, buildAttestation, extra = {}) => {
    const opt = await getEnrollChallenge(base, hdrs);
    const attestation = buildAttestation ? buildAttestation(opt.challenge, key) : undefined;
    const res = await fetch(`${base}/api/canvas/approvers/enroll/verify`, {
      method: 'POST', headers: hdrs,
      body: JSON.stringify({
        platform, challenge: opt.challenge, credentialId, publicKeySpkiPem: key.publicKeySpkiPem,
        enrollmentSignature: signEnrollPop({ privateKey: key.privateKey, challenge: opt.challenge, credentialId, platform, principalId: 'alice' }),
        ...(attestation ? { attestation } : {}),
        ...extra, cwd: workDir,
      }),
    });
    assert.equal(res.status, 201, `enroll ${credentialId}`);
    return (await res.json()).approver;
  };

  // 1. Valid Android StrongBox KeyDescription (attSec=2, kmSec=2, userAuthType=2, no [503], authTimeout=0) -> passes biometric_hardware
  const androidKey = genP256();
  const androidApprover = await enrollWith('k-prod-android', 'android_keystore', androidKey, (ch, k) => ({
    certChainPem: [makeAttestedLeaf(certDir, 'and-ok', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, attSec: 2, kmSec: 2, userAuthType: 2, authTimeout: 0 }) }).pem, trustedRoot.pem],
  }));
  assert.equal(androidApprover.biometryOnly, true); assert.equal(androidApprover.assuranceLevel, 'biometric_hardware');
  const okSig = crypto.sign('sha256', Buffer.from(canonicalOf(bioCh), 'utf8'), androidKey.privateKey).toString('base64');
  const okBio = await fetch(`${base}/api/canvas/approvals/ap-prod-bio-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-prod-android', signature: okSig, cwd: workDir }) });
  assert.equal(okBio.status, 200); assert.equal((await okBio.json()).receipt.assuranceLevel, 'biometric_hardware');

  // 2. Valid Android TEE KeyDescription (attSec=1, kmSec=1, authTimeout absent = per-use) -> biometric_hardware
  const teeKey = genP256();
  const teeApprover = await enrollWith('k-prod-android-tee', 'android_keystore', teeKey, (ch, k) => ({
    certChainPem: [makeAttestedLeaf(certDir, 'and-tee', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, attSec: 1, kmSec: 1, userAuthType: 2, authTimeout: null }) }).pem, trustedRoot.pem],
  }));
  assert.equal(teeApprover.biometryOnly, true); assert.equal(teeApprover.assuranceLevel, 'biometric_hardware');

  // 3. Valid Apple SE 2-cert intermediate chain (via GILD_HARDWARE_ATTESTATION_ROOTS_FILE) -> biometric_hardware
  delete process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM;
  process.env.GILD_HARDWARE_ATTESTATION_ROOTS_FILE = rootsFile;
  const appleKey = genP256();
  const appleApprover = await enrollWith('k-prod-apple', 'apple_secure_enclave', appleKey, (ch, k) => ({
    certChainPem: [makeAttestedLeaf(certDir, 'apl-ok', { privateKey: k.privateKey, issuer: trustedInter, oid: APPLE_OID, extDer: buildAppleSeExtDer({ challenge: ch, securityLevel: 1, biometryCurrentSet: true, passcodeFallbackDisabled: true }) }).pem, trustedInter.pem],
  }));
  assert.equal(appleApprover.biometryOnly, true); assert.equal(appleApprover.assuranceLevel, 'biometric_hardware');
  process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM = trustedRoot.pem;

  // 4. Valid native iOS App Attest CBOR enrollment (production AAGUID + required GILD_APPLE_APP_ID + required keyId)
  const appAttSeKey = genP256(), appAttKey = genP256();
  const prevAppId = process.env.GILD_APPLE_APP_ID;
  const prevAllowDev = process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV;
  delete process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV;
  process.env.GILD_APPLE_APP_ID = 'TEAMID.dev.gild.app';
  t.after(() => {
    if (prevAppId === undefined) delete process.env.GILD_APPLE_APP_ID;
    else process.env.GILD_APPLE_APP_ID = prevAppId;
    if (prevAllowDev === undefined) delete process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV;
    else process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV = prevAllowDev;
  });
  const appAttApprover = await enrollWith('k-prod-app-attest', 'apple_secure_enclave', appAttSeKey, (ch, k) =>
    makeAppleAppAttestBundle({ certDir, name: 'apl-aa-ok', challenge: ch, credentialId: 'k-prod-app-attest', seKey: k, aaKey: appAttKey, issuer: trustedInter, appId: 'TEAMID.dev.gild.app' }));
  assert.equal(appAttApprover.biometryOnly, true); assert.equal(appAttApprover.assuranceLevel, 'biometric_hardware');
  const { challenge: aaBioCh } = seedRunJournal(workDir, { workflowKey: 'prod-aa-bio', challengeId: 'ap-prod-aa-1', requireBiometricOnly: true });
  const aaResolveSig = crypto.sign('sha256', Buffer.from(canonicalOf(aaBioCh), 'utf8'), appAttSeKey.privateKey).toString('base64');
  const aaResolve = await fetch(`${base}/api/canvas/approvals/ap-prod-aa-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: 'k-prod-app-attest', signature: aaResolveSig, cwd: workDir }) });
  assert.equal(aaResolve.status, 200); assert.equal((await aaResolve.json()).receipt.assuranceLevel, 'biometric_hardware');

  // 4b. Valid dev AAGUID requires explicit GILD_APPLE_APP_ATTEST_ALLOW_DEV=1 opt-in + ED extension map + trailing newline PEM
  const appAttDevSe = genP256(), appAttDevKey = genP256();
  process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV = '1';
  try {
    const devApprover = await enrollWith('k-prod-aa-dev', 'apple_secure_enclave', appAttDevSe, (ch, k) =>
      makeAppleAppAttestBundle({
        certDir, name: 'apl-aa-dev', challenge: ch, credentialId: 'k-prod-aa-dev',
        seKey: { ...k, publicKeySpkiPem: `${k.publicKeySpkiPem}\n` }, aaKey: appAttDevKey, issuer: trustedRoot,
        appId: 'TEAMID.dev.gild.app', aaguid: APP_ATTEST_AAGUID_DEV, flags: 0xc0, extMap: cborMap([[cborText('apple_bundle_version_01'), cborText('1.0.0')]]),
      }));
    assert.equal(devApprover.biometryOnly, true); assert.equal(devApprover.assuranceLevel, 'biometric_hardware');
  } finally {
    delete process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV;
  }

  // 5. Negative cases: all MUST fail closed to biometryOnly=false and be rejected on requireBiometricOnly gate
  const otherKey = genP256();
  const nonCaLeaf = makeAttestedLeaf(certDir, 'non-ca-leaf', { privateKey: otherKey.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: 'x' }), isCa: false });
  const aaNeg = (cid, name, opts = {}) => [cid, 'apple_secure_enclave', (ch, k) =>
    makeAppleAppAttestBundle({ certDir, name, challenge: ch, credentialId: cid, seKey: k, aaKey: genP256(), issuer: opts.issuer || trustedRoot, appId: 'TEAMID.dev.gild.app', ...opts })];
  const negatives = [
    ['k-bare-and-oid', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'bare-and', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: derOctet(ch) }).pem, trustedRoot.pem] })],
    ['k-bare-apl-oid', 'apple_secure_enclave', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'bare-apl', { privateKey: k.privateKey, issuer: trustedRoot, oid: APPLE_OID, extDer: derOctet(ch) }).pem, trustedRoot.pem] })],
    ['k-and-sw-att', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-sw-a', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, attSec: 0, kmSec: 2 }) }).pem, trustedRoot.pem] })],
    ['k-and-sw-km', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-sw-k', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, attSec: 2, kmSec: 0 }) }).pem, trustedRoot.pem] })],
    ['k-and-503', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-503', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, noAuthRequired: true }) }).pem, trustedRoot.pem] })],
    ['k-and-auth-3', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-auth3', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, userAuthType: 3 }) }).pem, trustedRoot.pem] })],
    ['k-and-auth-1', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-auth1', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, userAuthType: 1 }) }).pem, trustedRoot.pem] })],
    ['k-and-no-504', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-no504', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, omitAuthType: true }) }).pem, trustedRoot.pem] })],
    ['k-and-timeout', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'and-to30', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch, authTimeout: 30 }) }).pem, trustedRoot.pem] })],
    ['k-apl-no-bio', 'apple_secure_enclave', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'apl-nobio', { privateKey: k.privateKey, issuer: trustedRoot, oid: APPLE_OID, extDer: buildAppleSeExtDer({ challenge: ch, biometryCurrentSet: false, passcodeFallbackDisabled: true }) }).pem, trustedRoot.pem] })],
    ['k-apl-passcode', 'apple_secure_enclave', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'apl-pass', { privateKey: k.privateKey, issuer: trustedRoot, oid: APPLE_OID, extDer: buildAppleSeExtDer({ challenge: ch, biometryCurrentSet: true, passcodeFallbackDisabled: false }) }).pem, trustedRoot.pem] })],
    ['k-apl-sw-sec', 'apple_secure_enclave', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'apl-swsec', { privateKey: k.privateKey, issuer: trustedRoot, oid: APPLE_OID, extDer: buildAppleSeExtDer({ challenge: ch, securityLevel: 0 }) }).pem, trustedRoot.pem] })],
    aaNeg('k-aa-bad-cdh', 'aa-bcdh', { overrideClientDataHash: Buffer.alloc(32, 0xaa) }),
    aaNeg('k-aa-bad-nonce', 'aa-bn', { overrideNonce: Buffer.alloc(32, 0x55) }),
    aaNeg('k-aa-3field', 'aa-3f', { extExtraFlags: true }),
    aaNeg('k-aa-no-bio', 'aa-nb', { biometryCurrentSet: false }),
    aaNeg('k-aa-passcode', 'aa-pc', { passcodeFallbackDisabled: false }),
    aaNeg('k-aa-bad-pop', 'aa-bp', { popKey: otherKey }),
    aaNeg('k-aa-bad-fmt', 'aa-bf', { fmt: 'packed' }),
    aaNeg('k-aa-hyph-fmt', 'aa-hf', { fmt: 'apple-app-attest' }),
    aaNeg('k-aa-old-outer', 'aa-oo', { outerFormat: 'apple-app-attest' }),
    aaNeg('k-aa-bad-keyid', 'aa-bki', { overrideKeyId: Buffer.alloc(32, 0x11).toString('base64') }),
    ['k-aa-no-keyid', 'apple_secure_enclave', (ch, k) => { const b = makeAppleAppAttestBundle({ certDir, name: 'aa-nki', challenge: ch, credentialId: 'k-aa-no-keyid', seKey: k, aaKey: genP256(), issuer: trustedRoot, appId: 'TEAMID.dev.gild.app' }); delete b.keyId; return b; }],
    aaNeg('k-aa-dev-noopt', 'aa-dev-noopt', { aaguid: APP_ATTEST_AAGUID_DEV }),
    aaNeg('k-aa-bad-credid', 'aa-bci', { credId: Buffer.alloc(32, 0x22) }),
    aaNeg('k-aa-no-at', 'aa-noat', { flags: 0x00 }),
    aaNeg('k-aa-counter', 'aa-cnt', { counter: 1 }),
    aaNeg('k-aa-aaguid', 'aa-aag', { aaguid: Buffer.alloc(16, 0x33) }),
    aaNeg('k-aa-bad-cose', 'aa-bcose', { coseKey: encodeCosePublicKey(otherKey.publicKey) }),
    aaNeg('k-aa-obj-tail', 'aa-otail', { objTail: Buffer.from([0xde, 0xad]) }),
    aaNeg('k-aa-auth-tail', 'aa-atail', { authTail: Buffer.from([0x00]) }),
    aaNeg('k-aa-untrusted', 'aa-untr', { issuer: untrustedRoot }),
    aaNeg('k-aa-no-oid', 'aa-noid', { oid: '' }),
    ['k-apl-bad-fmt', 'apple_secure_enclave', (ch, k) => ({ format: 'unknown-fmt', certChainPem: [makeAttestedLeaf(certDir, 'apl-uf', { privateKey: k.privateKey, issuer: trustedRoot, oid: APPLE_OID, extDer: buildAppleSeExtDer({ challenge: ch }) }).pem, trustedRoot.pem] })],
    ['k-untrusted', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'untr', { privateKey: k.privateKey, issuer: untrustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch }) }).pem, untrustedRoot.pem] })],
    ['k-bad-ch', 'android_keystore', (_ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'bad-ch', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: 'wrong-challenge' }) }).pem, trustedRoot.pem] })],
    ['k-bad-spki', 'android_keystore', (ch) => ({ certChainPem: [makeAttestedLeaf(certDir, 'bad-spki', { privateKey: otherKey.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch }) }).pem, trustedRoot.pem] })],
    ['k-no-oid', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'no-oid', { privateKey: k.privateKey, issuer: trustedRoot, subjectCn: ch }).pem, trustedRoot.pem] })],
    ['k-expired', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'exp', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch }), expired: true }).pem, trustedRoot.pem] })],
    ['k-non-ca', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'forged', { privateKey: k.privateKey, issuer: nonCaLeaf, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch }) }).pem, nonCaLeaf.pem, trustedRoot.pem] })],
    ['k-single', 'android_keystore', (ch, k) => ({ certChainPem: [makeAttestedLeaf(certDir, 'single', { privateKey: k.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: ch }) }).pem] })],
    ['k-raw-claim', 'android_keystore', null, { biometryAttested: true, biometryOnly: true }],
  ];
  seedRunJournal(workDir, { workflowKey: 'prod-bio-neg', challengeId: 'ap-prod-neg-1', requireBiometricOnly: true });
  const negCh = JSON.parse(fs.readFileSync(path.join(workDir, '.omo', 'dags', 'runs', 'prod-bio-neg.json'), 'utf8')).pending_approvals['ap-prod-neg-1'];
  for (const [cid, plat, attFn, extra] of negatives) {
    const key = genP256();
    const ap = await enrollWith(cid, plat, key, attFn, extra);
    assert.equal(ap.biometryOnly, false, `${cid} must fail closed`);
    assert.equal(ap.assuranceLevel, 'device_passcode', `${cid} assurance`);
    const sig = crypto.sign('sha256', Buffer.from(canonicalOf(negCh), 'utf8'), key.privateKey).toString('base64');
    const rej = await fetch(`${base}/api/canvas/approvals/ap-prod-neg-1/resolve`, { method: 'POST', headers: hdrs, body: JSON.stringify({ decision: 'approve', credentialId: cid, signature: sig, cwd: workDir }) });
    assert.equal(rej.status, 403, `${cid} rejected on gate`);
    assert.equal((await rej.json()).code, 'BIOMETRIC_HARDWARE_REQUIRED');
  }

  // 6. Empty trustedRootsPem strictly fails closed even with a valid KeyDescription chain
  const emptyVerifier = createProductionHardwareAttestationVerifier({ trustedRootsPem: '' });
  const validLeaf = makeAttestedLeaf(certDir, 'empty-roots', { privateKey: androidKey.privateKey, issuer: trustedRoot, oid: ANDROID_OID, extDer: buildAndroidKeyDescDer({ challenge: 'ch-ok' }) });
  assert.deepEqual(emptyVerifier({ platform: 'android_keystore', publicKeySpkiPem: androidKey.publicKeySpkiPem, challenge: 'ch-ok', attestation: { certChainPem: [validLeaf.pem, trustedRoot.pem] } }), { ok: false, biometryHardware: false, reason: 'unattested' });

  // 7. Duplicate-key / tampered raw cert bytes with challenge+OID outside X.509 Extensions fail closed
  const directVerifier = createProductionHardwareAttestationVerifier({ trustedRootsPem: trustedRoot.pem });
  const decoyLeaf = makeAttestedLeaf(certDir, 'decoy-cn', { privateKey: androidKey.privateKey, issuer: trustedRoot, subjectCn: 'ch-decoy' });
  assert.equal(directVerifier({ platform: 'android_keystore', publicKeySpkiPem: androidKey.publicKeySpkiPem, challenge: 'ch-decoy', attestation: { certChainPem: [decoyLeaf.pem, trustedRoot.pem] } }).biometryHardware, false);

  // 8. App Attest direct verifier checks: missing/wrong appleAppId, dev AAGUID without opt-in, swapped publicKeySpkiPem, and empty roots fail closed
  const aaDirectBundle = makeAppleAppAttestBundle({ certDir, name: 'aa-direct', challenge: 'ch-aa-dir', credentialId: 'cid-aa-dir', seKey: appAttSeKey, aaKey: appAttKey, issuer: trustedRoot, appId: 'TEAMID.dev.gild.app' });
  const appIdVerifier = createProductionHardwareAttestationVerifier({ trustedRootsPem: trustedRoot.pem, appleAppId: 'OTHER.dev.evil.app' });
  const noAppIdVerifier = createProductionHardwareAttestationVerifier({ trustedRootsPem: trustedRoot.pem, appleAppId: '' });
  assert.equal(appIdVerifier({ platform: 'apple_secure_enclave', publicKeySpkiPem: appAttSeKey.publicKeySpkiPem, challenge: 'ch-aa-dir', credentialId: 'cid-aa-dir', attestation: aaDirectBundle }).biometryHardware, false);
  assert.equal(noAppIdVerifier({ platform: 'apple_secure_enclave', publicKeySpkiPem: appAttSeKey.publicKeySpkiPem, challenge: 'ch-aa-dir', credentialId: 'cid-aa-dir', attestation: aaDirectBundle }).biometryHardware, false);
  assert.equal(directVerifier({ platform: 'apple_secure_enclave', publicKeySpkiPem: otherKey.publicKeySpkiPem, challenge: 'ch-aa-dir', credentialId: 'cid-aa-dir', attestation: aaDirectBundle }).biometryHardware, false);
  assert.equal(emptyVerifier({ platform: 'apple_secure_enclave', publicKeySpkiPem: appAttSeKey.publicKeySpkiPem, challenge: 'ch-aa-dir', credentialId: 'cid-aa-dir', attestation: aaDirectBundle }).biometryHardware, false);
});
