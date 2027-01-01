import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  base64UrlToBytes,
  bootCanvasApproval,
  buildWebAuthnCreateOptions,
  buildWebAuthnGetOptions,
  bytesToBase64,
  bytesToBase64Url,
  createBridgeClient,
  enrollApprovalKey,
  formatApprovalError,
  renderApprovalHeader,
  resolveApprovalChallenge,
  spkiDerToPem,
} from '../mods/chat-layout/studio/canvas-approval.js';
import { createCanvasStore } from '../mods/chat-layout/studio/canvas-state.js';
import { mergeSupersetRuns, partitionDagRuns, projectSwarmAsDagRun } from '../mods/chat-layout/lib/dag-superset.js';

function makeGpuiStubHooks() {
  const mkNode = (tag, initial = '') => {
    const node = { tag, text: initial, children: [], attrs: {}, click: null };
    const api = new Proxy(node, {
      get(target, prop) {
        if (prop === '__node') return target;
        if (prop === 'child') return (c) => { target.children.push(c); return api; };
        if (prop === 'children') return (cs) => { target.children.push(...(cs || [])); return api; };
        if (prop === 'id') return (v) => { target.attrs.id = v; return api; };
        if (prop === 'on_click') return (fn) => { target.click = fn; return api; };
        if (prop === 'when') return (cond, fn) => (cond ? fn(api) : api);
        if (prop in target) return target[prop];
        return () => api;
      },
    });
    return api;
  };
  globalThis.__gildApprovalGpuiMake = mkNode;
  return registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === 'herdr' || specifier === 'gpui-kit' || specifier === 'gpui-base') {
        return { url: `data:text/javascript,//apstub:${encodeURIComponent(specifier)}`, shortCircuit: true };
      }
      return next(specifier, ctx);
    },
    load(url, ctx, next) {
      if (url.startsWith('data:text/javascript,//apstub:')) {
        const name = decodeURIComponent(url.slice('data:text/javascript,//apstub:'.length));
        if (name === 'gpui-kit') {
          return { format: 'module', shortCircuit: true, source: 'export const div = () => globalThis.__gildApprovalGpuiMake("div"); export const image = (s) => globalThis.__gildApprovalGpuiMake("img", s); export const svg = (s) => globalThis.__gildApprovalGpuiMake("svg", s);' };
        }
        if (name === 'gpui-base') {
          return { format: 'module', shortCircuit: true, source: 'export const h_flex = () => globalThis.__gildApprovalGpuiMake("h_flex"); export const v_flex = () => globalThis.__gildApprovalGpuiMake("v_flex");' };
        }
        return { format: 'module', shortCircuit: true, source: 'export const appHome = () => ""; export const exec = async () => ({ code: 0, stdout: "" }); export const notify = () => {}; export const shared = () => null; export const setShared = () => {};' };
      }
      return next(url, ctx);
    },
  });
}

function collectGpuiText(el) {
  if (!el) return '';
  if (typeof el === 'string' || typeof el === 'number') return String(el);
  const n = el.__node || el;
  return [n.text || '', ...(n.children || []).map(collectGpuiText)].join(' ');
}

function findGpuiById(el, targetId) {
  if (!el || typeof el !== 'object') return null;
  const n = el.__node || el;
  if (n.attrs?.id === targetId) return n;
  for (const child of n.children || []) {
    const hit = findGpuiById(child, targetId);
    if (hit) return hit;
  }
  return null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(__dirname, '../mods/chat-layout/studio');
const DESIGN_TOKENS = new Set([
  '#090A0D', '#101217', '#15181F', '#222732', '#313847',
  '#F1F4F8', '#B6C0CE', '#929DAD', '#34D399', '#047857',
  '#065F46', '#FFFFFF', '#0C261E', '#6EE7B7', '#FBBF24',
  '#2A200B', '#B91C1C',
]);

function makeFakeDoc() {
  const byId = new Map();
  const makeEl = (tag, id = '') => {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      type: '',
      children: [],
      attrs: {},
      onclick: null,
      setAttribute(k, v) { el.attrs[k] = String(v); },
      getAttribute(k) { return el.attrs[k] ?? null; },
      append(...kids) { el.children.push(...kids); },
      appendChild(k) { el.children.push(k); return k; },
      insertBefore(node, ref) {
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, node);
        else el.children.push(node);
        if (node.id) byId.set(node.id, node);
      },
      querySelector(sel) {
        if (sel === '.dock-head') return el.children.find((c) => c.className.includes('dock-head')) || null;
        if (sel === 'h2 span') {
          const h2 = el.children.find((c) => c.tagName === 'H2');
          return h2 ? h2.children.find((c) => c.tagName === 'SPAN') || null : null;
        }
        return null;
      },
    };
    Object.defineProperty(el, 'id', {
      get: () => id,
      set: (v) => { id = v; if (v) byId.set(v, el); },
    });
    if (id) byId.set(id, el);
    return el;
  };
  const header = makeEl('div', 'approval-header');
  const dockHead = makeEl('div');
  dockHead.className = 'dock-head';
  const h2 = makeEl('h2');
  const titleSpan = makeEl('span');
  titleSpan.textContent = '오너 승인 게이트';
  const badge = makeEl('span', 'approval-badge');
  h2.append(titleSpan, badge);
  dockHead.append(h2);
  const grid = makeEl('div', 'approval-grid');
  header.append(dockHead, grid);
  return {
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => byId.get(id) || null,
    header,
    titleSpan,
    badge,
    grid,
    byId,
  };
}

function collectText(node) {
  if (!node) return '';
  return [node.textContent || '', ...(node.children || []).map(collectText)].join(' ');
}

function findButtons(node, out = []) {
  if (!node) return out;
  if (node.tagName === 'BUTTON') out.push(node);
  for (const child of node.children || []) findButtons(child, out);
  return out;
}

test('canvas-approval renders header counts, policy badges, actions, enroll CTA, and status banner', () => {
  const doc = makeFakeDoc();
  const events = [];
  const handlers = {
    onEnroll: () => events.push('enroll'),
    onInspect: (nid) => events.push(`inspect:${nid}`),
    onApprove: (ap) => events.push(`approve:${ap.challengeId}`),
    onDeny: (ap) => events.push(`deny:${ap.challengeId}`),
  };

  renderApprovalHeader(doc, { approvals: [], approvers: [] }, handlers);
  assert.equal(doc.titleSpan.textContent, 'ALL CLEAR');
  assert.equal(doc.badge.textContent, 'ALL CLEAR');
  assert.equal(doc.badge.className, 'chip em');
  const enrollBtn = doc.getElementById('btn-enroll-approver');
  assert.ok(enrollBtn);
  assert.equal(enrollBtn.textContent, '키 등록');
  enrollBtn.onclick();
  assert.deepEqual(events, ['enroll']);

  const approvals = [
    { challengeId: 'ap-1', nodeId: 'gate_bio', teammateId: 'mina', title: 'Production Deploy', preview: 'diff +12', requireBiometricOnly: true },
    { challengeId: 'ap-2', nodeId: 'gate_web', teammateId: 'leo', title: 'Tag Push', preview: 'v1.2.3', requireBiometricOnly: false },
  ];
  renderApprovalHeader(doc, { approvals, approvers: [{ credentialId: 'k1', status: 'active' }], status: { text: '테스트 안내', kind: 'warn' } }, handlers);
  assert.equal(doc.titleSpan.textContent, '2건의 결정이 필요합니다');
  assert.equal(doc.badge.textContent, '2 PENDING');
  assert.equal(doc.badge.className, 'chip');
  assert.equal(doc.getElementById('btn-enroll-approver').textContent, '키 등록 (1)');
  assert.equal(doc.getElementById('approval-status').hidden, false);
  assert.equal(doc.getElementById('approval-status').textContent, '테스트 안내');

  const text = collectText(doc.grid);
  assert.match(text, /BIOMETRIC ONLY/);
  assert.match(text, /WEBAUTHN UV/);
  assert.match(text, /gate_bio/);
  assert.match(text, /diff \+12/);

  const btns = findButtons(doc.grid);
  assert.equal(btns.length, 6);
  btns[0].onclick();
  btns[1].onclick();
  btns[2].onclick();
  assert.deepEqual(events, ['enroll', 'inspect:gate_bio', 'approve:ap-1', 'deny:ap-1']);
});

test('canvas-approval WebAuthn L2 SPKI PEM encoding, enroll options, and signed approve/deny payloads', async () => {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const pem = spkiDerToPem(new Uint8Array(spkiDer));
  assert.match(pem, /^-----BEGIN PUBLIC KEY-----\n/);
  assert.match(pem, /\n-----END PUBLIC KEY-----$/);
  const loaded = crypto.createPublicKey({ key: pem, format: 'pem', type: 'spki' });
  assert.equal(loaded.asymmetricKeyDetails.namedCurve, 'prime256v1');

  const rawBytes = new Uint8Array([0, 1, 251, 255, 62, 63]);
  assert.deepEqual(base64UrlToBytes(bytesToBase64Url(rawBytes)), rawBytes);

  const createOpts = buildWebAuthnCreateOptions({
    challenge: bytesToBase64Url(new Uint8Array([1, 2, 3, 4])),
    rp: { id: 'gild.example', name: 'Gild Canvas' },
    user: { id: bytesToBase64Url(Buffer.from('owner')), name: 'owner' },
  });
  assert.equal(createOpts.authenticatorSelection.userVerification, 'required');
  assert.equal(createOpts.rp.id, 'gild.example');
  assert.deepEqual(createOpts.pubKeyCredParams, [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }]);

  const approveCh = bytesToBase64Url(new Uint8Array([10, 11, 12]));
  const denyCh = bytesToBase64Url(new Uint8Array([20, 21, 22]));
  const challenge = { challengeId: 'ap-w1', workflowKey: 'wf-1', nodeId: 'gate', challengeB64u: approveCh, denyChallengeB64u: denyCh, requireBiometricOnly: false };
  const denyOpts = buildWebAuthnGetOptions(challenge, { decision: 'deny', rpId: 'localhost', allowCredentialIds: [bytesToBase64Url(new Uint8Array([9, 8]))] });
  assert.deepEqual(denyOpts.challenge, base64UrlToBytes(denyCh));
  assert.equal(denyOpts.userVerification, 'required');

  const rpcCalls = [];
  const fakeWin = {
    location: { origin: 'http://localhost:8765', hostname: 'localhost' },
    navigator: {
      credentials: {
        async create() {
          return {
            id: 'cred-web-1',
            rawId: new Uint8Array([1, 2]).buffer,
            response: {
              getPublicKey: () => spkiDer.buffer.slice(spkiDer.byteOffset, spkiDer.byteOffset + spkiDer.byteLength),
              clientDataJSON: Buffer.from('{"type":"webauthn.create"}'),
              attestationObject: Buffer.from('attest'),
              getAuthenticatorData: () => new Uint8Array(37).buffer,
            },
          };
        },
        async get(opts) {
          return {
            id: 'cred-web-1',
            rawId: new Uint8Array([1, 2]).buffer,
            response: {
              signature: Buffer.from('sig-bytes'),
              authenticatorData: Buffer.from('auth-bytes'),
              clientDataJSON: Buffer.from(JSON.stringify({ ch: bytesToBase64Url(opts.publicKey.challenge) })),
            },
          };
        },
      },
    },
  };
  const rpc = async (method, reqPath, body) => {
    rpcCalls.push({ method, reqPath, body });
    if (reqPath === '/api/canvas/approvers/enroll/options') {
      return { challenge: bytesToBase64Url(new Uint8Array([5, 6, 7])), rp: { id: 'localhost', name: 'Gild' }, user: { id: bytesToBase64Url(Buffer.from('owner')), name: 'owner' } };
    }
    return { ok: true };
  };

  await enrollApprovalKey({ rpc, envWin: fakeWin, cwd: '/ws', label: 'MacBook' });
  assert.equal(rpcCalls[0].reqPath, '/api/canvas/approvers/enroll/options');
  assert.equal(rpcCalls[1].reqPath, '/api/canvas/approvers/enroll/verify');
  assert.equal(rpcCalls[1].body.platform, 'webauthn');
  assert.equal(rpcCalls[1].body.credentialId, 'cred-web-1');
  assert.match(rpcCalls[1].body.publicKeySpkiPem, /BEGIN PUBLIC KEY/);
  assert.equal(rpcCalls[1].body.attestationObject, bytesToBase64(Buffer.from('attest')));

  await resolveApprovalChallenge({
    challenge, decision: 'deny', approvers: [{ credentialId: 'cred-web-1', platform: 'webauthn', status: 'active', rpId: 'localhost' }],
    rpc, envWin: fakeWin, cwd: '/ws', reason: 'risk',
  });
  assert.equal(rpcCalls[2].reqPath, '/api/canvas/approvals/ap-w1/resolve');
  assert.equal(rpcCalls[2].body.decision, 'deny');
  assert.equal(rpcCalls[2].body.signature, bytesToBase64(Buffer.from('sig-bytes')));
  assert.equal(rpcCalls[2].body.workflowKey, 'wf-1');
  assert.equal(JSON.parse(Buffer.from(rpcCalls[2].body.clientDataJSON, 'base64').toString('utf8')).ch, denyCh);

  // Fail closed when requireBiometricOnly is true on WebAuthn-only browser
  await assert.rejects(
    () => resolveApprovalChallenge({ challenge: { ...challenge, requireBiometricOnly: true }, decision: 'approve', approvers: [{ credentialId: 'cred-web-1', platform: 'webauthn', status: 'active' }], rpc, envWin: fakeWin }),
    (err) => err.code === 'BIOMETRIC_HARDWARE_REQUIRED' && err.status === 403,
  );
  // Fail closed when no approver credential enrolled
  await assert.rejects(
    () => resolveApprovalChallenge({ challenge, decision: 'approve', approvers: [], rpc, envWin: fakeWin }),
    (err) => err.code === 'NO_CREDENTIAL',
  );
});

test('canvas-approval mobile bridge enroll & sign preserves existing __gildCanvasReceive handler and matches Relay createCanvasApprovalService', async () => {
  const { createCanvasApprovalService } = await import('../../../services/relay/server/canvas-approval.mjs');
  const { canonicalizeJson, computeReceiptSha256 } = await import('../../../services/relay/server/canvas-approval-crypto.mjs');
  const os = await import('node:os');
  const tmpCwd = fs.mkdtempSync(path.join(os.default.tmpdir(), 'gild-ap-bridge-'));
  const runsDir = path.join(tmpCwd, '.omo', 'dags', 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const preview = 'deploy production v2';
  fs.writeFileSync(path.join(runsDir, 'wf-b.json'), JSON.stringify({
    key: 'wf-b', status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: 'ap-b1',
    nodes: { gate: { status: 'paused', mode: 'approval_gate', pauseReason: 'awaiting_approval', pendingApprovalId: 'ap-b1' } },
    pending_approvals: {
      'ap-b1': {
        challengeId: 'ap-b1', schema: 'gild-approval-v1', workflowKey: 'wf-b', nodeId: 'gate',
        nodeMode: 'approval_gate', checkpointSeq: 0,
        actionDigestSha256: crypto.createHash('sha256').update('deploy-action').digest('hex'),
        previewSha256: crypto.createHash('sha256').update(preview).digest('hex'), preview,
        targetHost: 'local', nonce: '11223344556677889900aabbccddeeff', nonceConsumed: false,
        initiatorPrincipalId: '', requireBiometricOnly: true, preventSelfReview: true, status: 'pending',
        createdAt: '2027-01-01T00:00:00+00:00', expiresAt: '2099-01-01T00:00:00+00:00',
      },
    },
    approvals: [],
  }));

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' });
  const authUser = { id: 'owner-1', login: 'alice', isLocalOwner: true };
  const fakeReq = { headers: { host: 'localhost:8765' } };
  const svc = createCanvasApprovalService({
    validateCwd: (c) => fs.realpathSync(c),
    verifyHardwareAttestation: async ({ platform, attestation }) => (
      platform === 'apple_secure_enclave' && Array.isArray(attestation?.certChainPem) && attestation.certChainPem.length > 0
        ? { ok: true, biometryHardware: true }
        : { ok: false, biometryHardware: false }
    ),
  });

  const receivedByExisting = [];
  const posted = [];
  const rpcCalls = [];
  let skipPop = false;
  const fakeWin = {
    __gildCanvasReceive(raw) { receivedByExisting.push(raw); },
    GildCanvasBridge: {
      postMessage(raw) {
        const msg = JSON.parse(raw);
        posted.push(msg);
        if (msg.type === 'enroll_approval_key') {
          const canon = canonicalizeJson({ challenge: msg.challenge, credentialId: 'ios-se-1', platform: 'apple_secure_enclave', principalId: msg.principalId, schema: 'gild-enroll-v1' });
          const sig = crypto.sign('sha256', Buffer.from(canon, 'utf8'), privateKey).toString('base64');
          queueMicrotask(() => fakeWin.__gildCanvasReceive({ id: msg.id, ok: true, data: { credentialId: 'ios-se-1', platform: 'apple_secure_enclave', publicKeySpkiPem: pubPem, ...(skipPop ? {} : { enrollmentSignature: sig }), attestation: { certChainPem: ['verified-se-leaf', 'verified-se-root'] }, biometryAttested: true } }));
        } else if (msg.type === 'sign_approval_challenge') {
          const sig = crypto.sign('sha256', Buffer.from(msg.payloadCanonical, 'utf8'), privateKey).toString('base64');
          queueMicrotask(() => fakeWin.__gildCanvasReceive({ id: msg.id, ok: true, data: { signatureB64: sig } }));
        } else if (msg.type === 'canvas.rpc') {
          rpcCalls.push(msg);
          queueMicrotask(async () => {
            try {
              if (msg.path === '/api/canvas/approvers/enroll/options') {
                return fakeWin.__gildCanvasReceive({ reqId: msg.reqId, ok: true, data: svc.createEnrollOptions({ req: fakeReq, authUser }) });
              }
              if (msg.path === '/api/canvas/approvers/enroll/verify') {
                const approver = await svc.verifyEnrollment({ req: fakeReq, body: msg.body, authUser, cwd: tmpCwd });
                return fakeWin.__gildCanvasReceive({ reqId: msg.reqId, ok: true, data: { ok: true, status: 201, approver } });
              }
              const resMatch = /^\/api\/canvas\/approvals\/([^/]+)\/resolve$/.exec(msg.path);
              if (resMatch) {
                const out = svc.resolveApproval({ req: fakeReq, challengeId: decodeURIComponent(resMatch[1]), body: msg.body, authUser, cwd: tmpCwd });
                return fakeWin.__gildCanvasReceive({ reqId: msg.reqId, ok: true, data: { ok: true, status: 200, ...out } });
              }
              return fakeWin.__gildCanvasReceive({ reqId: msg.reqId, ok: true, data: { ok: true } });
            } catch (err) {
              return fakeWin.__gildCanvasReceive({ reqId: msg.reqId, ok: false, code: err.code || 'ERROR', error: err.message, status: err.status || 500 });
            }
          });
        }
      },
    },
  };
  try {
    const bridgeClient = createBridgeClient(fakeWin, { timeoutMs: 2000 });
    const enrolled = await enrollApprovalKey({ bridgeClient, rpc: bridgeClient.rpc, cwd: tmpCwd });
    assert.equal(enrolled.status, 201);
    assert.equal(enrolled.approver.status, 'active');
    assert.equal(enrolled.approver.credentialId, 'ios-se-1');
    assert.equal(enrolled.approver.principalId, 'alice');
    assert.equal(enrolled.approver.biometryOnly, true);
    assert.equal(enrolled.approver.assuranceLevel, 'biometric_hardware');
    assert.equal(posted[0].type, 'canvas.rpc');
    assert.equal(posted[0].path, '/api/canvas/approvers/enroll/options');
    assert.equal(posted[1].type, 'enroll_approval_key');
    assert.ok(posted[1].challenge);
    assert.equal(posted[1].principalId, 'alice');
    assert.equal(rpcCalls[1].path, '/api/canvas/approvers/enroll/verify');
    assert.equal(rpcCalls[1].body.challenge, posted[1].challenge);
    assert.ok(rpcCalls[1].body.enrollmentSignature);
    assert.deepEqual(rpcCalls[1].body.attestation, { certChainPem: ['verified-se-leaf', 'verified-se-root'] });
    assert.equal('biometryAttested' in rpcCalls[1].body, false);

    // Missing enrollmentSignature PoP fails closed with 401 INVALID_SIGNATURE
    skipPop = true;
    await assert.rejects(
      () => enrollApprovalKey({ bridgeClient, rpc: bridgeClient.rpc, cwd: tmpCwd }),
      (err) => err.code === 'INVALID_SIGNATURE' && err.status === 401,
    );

    // R3-H01: real challenge -> resolveApprovalChallenge -> real svc.resolveApproval() -> verified 200 receipt
    const [realChallenge] = svc.listPendingApprovals({ cwd: tmpCwd, workflowKey: 'wf-b' });
    assert.equal(realChallenge.challengeId, 'ap-b1');
    const resolved = await resolveApprovalChallenge({
      challenge: realChallenge,
      decision: 'approve',
      approvers: [enrolled.approver],
      bridgeClient, rpc: bridgeClient.rpc, cwd: tmpCwd, reason: 'verified ship',
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.receipt.decision, 'approve');
    assert.equal(resolved.receipt.credentialId, 'ios-se-1');
    assert.equal(resolved.receipt.principalId, 'alice');
    assert.equal(resolved.receipt.assuranceLevel, 'biometric_hardware');
    assert.equal(resolved.receipt.receiptSha256, computeReceiptSha256(resolved.receipt));
    const signMsg = posted.find((m) => m.type === 'sign_approval_challenge');
    assert.equal(signMsg.payloadCanonical, realChallenge.canonicalPayload);
    assert.equal(signMsg.credentialId, 'ios-se-1');
    const resolveCall = rpcCalls.find((c) => c.path === '/api/canvas/approvals/ap-b1/resolve');
    assert.equal(resolveCall.body.decision, 'approve');
    assert.ok(resolveCall.body.signature);
    const savedRun = JSON.parse(fs.readFileSync(path.join(runsDir, 'wf-b.json'), 'utf8'));
    assert.equal(savedRun.pending_approvals['ap-b1'].status, 'approved');
    assert.equal(savedRun.approvals[0].receiptSha256, resolved.receipt.receiptSha256);

    // Unrelated message still forwards to existing canvas-state receiver
    fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: 'c-99', ok: true }));
    assert.equal(receivedByExisting.length, 1);

    assert.match(formatApprovalError({ status: 401, code: 'INVALID_SIGNATURE' }), /401/);
    assert.match(formatApprovalError({ status: 403, code: 'SELF_REVIEW_FORBIDDEN' }), /403/);
    assert.match(formatApprovalError({ status: 409, code: 'ALREADY_RESOLVED' }), /409/);
    assert.match(formatApprovalError({ status: 410, code: 'CHALLENGE_EXPIRED' }), /410/);
  } finally {
    fs.rmSync(tmpCwd, { recursive: true, force: true });
  }
});

test('R3-M02: resolveApprovalChallenge prefers biometryOnly native credentials over device_passcode', async () => {
  const approvers = [
    { credentialId: 'c-pass', platform: 'apple_secure_enclave', biometryOnly: false, status: 'active' },
    { credentialId: 'c-bio', platform: 'apple_secure_enclave', biometryOnly: true, status: 'active' },
  ];
  const challenge = {
    challengeId: 'ap-sel-1', workflowKey: 'wf-sel', nodeId: 'gate',
    canonicalPayload: '{"decision":"approve"}', denyCanonicalPayload: '{"decision":"deny"}',
    requireBiometricOnly: false,
  };
  const signedIds = [];
  const rpcCalls = [];
  const bridgeClient = {
    async sendAction(type, fields) {
      assert.equal(type, 'sign_approval_challenge');
      signedIds.push(fields.credentialId);
      return { signatureB64: 'MEQCISIG==' };
    },
  };
  const rpc = async (m, p, b) => { rpcCalls.push({ m, p, b }); return { ok: true }; };

  // Default policy (requireBiometricOnly: false): c-pass must NOT shadow c-bio
  await resolveApprovalChallenge({ challenge, decision: 'approve', approvers, bridgeClient, rpc, cwd: '/ws' });
  assert.equal(signedIds.at(-1), 'c-bio');
  assert.equal(rpcCalls.at(-1).b.credentialId, 'c-bio');

  // Strict policy (requireBiometricOnly: true) with only device_passcode fails closed with BIOMETRIC_HARDWARE_REQUIRED
  await assert.rejects(
    () => resolveApprovalChallenge({ challenge: { ...challenge, requireBiometricOnly: true }, decision: 'approve', approvers: [approvers[0]], bridgeClient, rpc, cwd: '/ws' }),
    (err) => err.code === 'BIOMETRIC_HARDWARE_REQUIRED' && err.status === 403,
  );

  // Touch ID path prefers biometryOnly: true over biometryOnly: false and rejects explicit biometryOnly: false on strict policy
  await resolveApprovalChallenge({ challenge, decision: 'approve', approvers, touchIdAvailable: true, rpc, cwd: '/ws' });
  assert.equal(rpcCalls.at(-1).p, '/api/canvas/approvals/ap-sel-1/touchid-resolve');
  assert.equal(rpcCalls.at(-1).b.credentialId, 'c-bio');
  await assert.rejects(
    () => resolveApprovalChallenge({ challenge: { ...challenge, requireBiometricOnly: true }, decision: 'approve', approvers: [approvers[0]], touchIdAvailable: true, rpc, cwd: '/ws' }),
    (err) => err.code === 'BIOMETRIC_HARDWARE_REQUIRED' && err.status === 403,
  );
});

test('R4-H02: multi-device native credential fallback tries next eligible key on local-key-missing error and stops on user cancel', async () => {
  const challenge = {
    challengeId: 'ap-md-1', workflowKey: 'wf-md', nodeId: 'gate',
    canonicalPayload: '{"decision":"approve"}', denyCanonicalPayload: '{"decision":"deny"}',
    requireBiometricOnly: true,
  };
  const approvers = [
    { credentialId: 'ios-1', platform: 'apple_secure_enclave', biometryOnly: true, status: 'active' },
    { credentialId: 'android-A', platform: 'android_keystore', biometryOnly: true, status: 'active' },
    { credentialId: 'android-B', platform: 'android_keystore', biometryOnly: true, status: 'active' },
  ];

  // 1. Multi-device fallback: android-A fails locally ("unavailable locally"), falls through to android-B and succeeds;
  //    and with Android bridge platform, Android keys are tried before foreign iOS key.
  const attempted = [];
  const rpcCalls = [];
  const bridgeClient = {
    platform: 'android',
    async sendAction(type, fields) {
      assert.equal(type, 'sign_approval_challenge');
      attempted.push(fields.credentialId);
      if (fields.credentialId === 'android-A') {
        throw Object.assign(new Error('credential android-A unavailable locally'), { code: 'BIOMETRIC_SIGN_FAILED', status: 500 });
      }
      return { signatureB64: 'MEQCI_ANDROID_B==' };
    },
  };
  const rpc = async (m, p, b) => { rpcCalls.push({ m, p, b }); return { ok: true, resolvedBy: b.credentialId }; };

  const out = await resolveApprovalChallenge({ challenge, decision: 'approve', approvers, bridgeClient, rpc, cwd: '/ws' });
  assert.equal(out.resolvedBy, 'android-B');
  assert.deepEqual(attempted, ['android-A', 'android-B']);
  assert.equal(rpcCalls.at(-1).b.credentialId, 'android-B');
  assert.equal(rpcCalls.at(-1).b.signature, 'MEQCI_ANDROID_B==');

  // 2. User cancellation MUST stop immediately and NOT silently retry another credential
  const cancelAttempts = [];
  const cancelBridge = {
    async sendAction(_type, fields) {
      cancelAttempts.push(fields.credentialId);
      throw Object.assign(new Error('User cancelled biometric prompt'), { code: 'USER_CANCEL', status: 403 });
    },
  };
  await assert.rejects(
    () => resolveApprovalChallenge({
      challenge,
      decision: 'approve',
      approvers: approvers.slice(1), // [android-A, android-B]
      bridgeClient: cancelBridge,
      rpc,
      cwd: '/ws',
    }),
    (err) => err.code === 'USER_CANCEL',
  );
  assert.deepEqual(cancelAttempts, ['android-A']);

  // 3. R5-H01: exact Korean native Android & iOS missing-key messages wrapped with BIOMETRIC_SIGN_FAILED still fall through
  for (const [plat, koMsg] of [
    ['android_keystore', '등록된 Android Keystore 승인 키를 찾을 수 없습니다.'],
    ['apple_secure_enclave', '등록된 Secure Enclave 승인 키를 찾을 수 없습니다.'],
  ]) {
    const koAttempts = [];
    const koApprovers = [
      { credentialId: 'k-other', status: 'active', platform: plat, biometryOnly: true },
      { credentialId: 'k-local', status: 'active', platform: plat, biometryOnly: true },
    ];
    let koSent = null;
    await resolveApprovalChallenge({
      challenge,
      decision: 'approve',
      approvers: koApprovers,
      bridgeClient: {
        platform: plat.startsWith('android') ? 'android' : 'ios',
        async sendAction(_type, fields) {
          koAttempts.push(fields.credentialId);
          if (fields.credentialId === 'k-other') {
            throw Object.assign(new Error(koMsg), { code: 'BIOMETRIC_SIGN_FAILED' });
          }
          return { credentialId: fields.credentialId, platform: plat, signatureB64: 'MEQCI_KO_OK==' };
        },
      },
      rpc: async (_m, _p, body) => { koSent = body; return { ok: true }; },
      cwd: '/ws',
    });
    assert.deepEqual(koAttempts, ['k-other', 'k-local']);
    assert.equal(koSent.credentialId, 'k-local');
  }
});

test('dag-superset propagates pauseReason & pendingApprovalId and canvas-approval-bar renders conditionally', async () => {
  const hooks = makeGpuiStubHooks();
  try {
    const { findApprovalNode, formatApprovalBannerMeta, isAwaitingApproval, renderCanvasApprovalBar } = await import(`../mods/chat-layout/ui/canvas-approval-bar.js?t=${Date.now()}`);
    const swarm = {
      swarmId: 'sw-1',
      title: 'Release',
      pauseReason: 'awaiting_approval',
      pendingApprovalId: 'ap-sw-1',
      counts: { live: 0, working: 0 },
      allMembers: [
        { name: 'gate', phase: 'stopped', pauseReason: 'awaiting_approval', pendingApprovalId: 'ap-sw-1' },
      ],
    };
    const proj = projectSwarmAsDagRun(swarm);
    assert.equal(proj.status, 'paused');
    assert.equal(proj.pauseReason, 'awaiting_approval');
    assert.equal(proj.pendingApprovalId, 'ap-sw-1');
    const gateNode = proj.nodes.find((n) => n.id === 'gate');
    assert.ok(gateNode);
    assert.equal(gateNode.pauseReason, 'awaiting_approval');
    assert.equal(gateNode.pendingApprovalId, 'ap-sw-1');
    assert.equal(isAwaitingApproval(proj), true);
    assert.equal(findApprovalNode(proj)?.id, 'gate');
    assert.match(formatApprovalBannerMeta(proj).detail, /gate/);
    assert.equal(isAwaitingApproval({ status: 'running', pauseReason: '' }), false);

    const theme = { accent: '#34D399', foreground: '#F1F4F8', muted: '#929DAD', surface: '#101217', border: '#222732', raised: '#15181F' };
    assert.equal(renderCanvasApprovalBar({ curRun: { status: 'running', pauseReason: '' }, t: theme }), null);
    let openedRun = null;
    const banner = renderCanvasApprovalBar({ curRun: proj, t: theme, onOpenCanvas: (r) => { openedRun = r; } });
    assert.ok(banner);
    const txt = collectGpuiText(banner);
    assert.match(txt, /생체 승인 대기 중/);
    assert.match(txt, /캔버스에서 생체 승인/);
    assert.match(txt, /gate/);
    const actionBtn = findGpuiById(banner, 'dag-open-canvas-approval-swarm:sw-1');
    assert.ok(actionBtn?.click);
    actionBtn.click({}, { notify() {} });
    assert.equal(openedRun?.key, 'swarm:sw-1');

    const { activeRuns, completedRuns } = partitionDagRuns([proj, { key: 'done-1', status: 'completed', counts: {} }]);
    assert.equal(activeRuns.length, 1);
    assert.equal(completedRuns.length, 1);
    assert.equal(mergeSupersetRuns([{ key: 'wf', kind: 'hybrid', status: 'paused', counts: {} }], swarm).length, 1);
  } finally {
    hooks.deregister();
  }
});

test('H-05: bootCanvasApproval before createCanvasStore preserves initial pending bridge replies', async () => {
  const doc = makeFakeDoc();
  const cfgEl = { textContent: '{}' };
  const origGet = doc.getElementById;
  doc.getElementById = (id) => (id === 'studio-config' ? cfgEl : origGet(id));
  const pendingReplies = [];
  const fakeWin = {
    document: doc,
    GildCanvasBridge: {
      postMessage(raw) {
        const msg = JSON.parse(raw);
        pendingReplies.push(() => {
          if (msg.path === '/api/canvas/approvals') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { approvals: [{ challengeId: 'ap-race-1', nodeId: 'gate', title: 'Race Gate', preview: 'deploy?', requireBiometricOnly: true }] } }));
          if (msg.path === '/api/canvas/approvers') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { approvers: [{ credentialId: 'se-1', platform: 'apple_secure_enclave', status: 'active' }] } }));
          if (msg.path === '/canvas/list') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { items: [{ id: 'wf-race' }] } }));
          if (msg.path === '/canvas/wf-race') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { canvas: { id: 'wf-race', rev: 2, title: 'Race', nodes: {}, edges: {} } } }));
        });
      },
    },
  };
  const approval = bootCanvasApproval(fakeWin);
  const store = createCanvasStore(null, {}, fakeWin);
  let loadDone = false;
  const loadP = store.loadCanonical().finally(() => { loadDone = true; });
  for (let i = 0; i < 20 && (!loadDone || pendingReplies.length); i += 1) {
    while (pendingReplies.length) pendingReplies.shift()();
    await new Promise((r) => setTimeout(r, 5));
  }
  await loadP;
  assert.equal(approval.getState().approvals.length, 1);
  assert.equal(doc.badge.textContent, '1 PENDING');
  assert.equal(store.getState().doc.id, 'wf-race');
  assert.equal(store.getState().doc.rev, 2);
});

test('M-01: run updates trigger live approval refresh and H-04 Touch ID routes with WebAuthn fallback', async () => {
  const doc = makeFakeDoc();
  const cfgEl = { textContent: JSON.stringify({ apiBase: '/api', cwd: '/repo', canvasId: 'wf-live', touchIdAvailable: true }) };
  const origGet = doc.getElementById;
  doc.getElementById = (id) => (id === 'studio-config' ? cfgEl : origGet(id));
  const evListeners = new Map();
  let approvalFetches = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/canvas/approvals')) {
      approvalFetches += 1;
      const list = approvalFetches === 1 ? [] : [{ challengeId: 'ap-live-1', nodeId: 'gate', title: 'Live Gate', preview: 'approve ship', requireBiometricOnly: true }];
      return { ok: true, json: async () => ({ ok: true, approvals: list }) };
    }
    return { ok: true, json: async () => ({ ok: true, approvers: [] }) };
  };
  try {
    const fakeWin = {
      document: doc,
      addEventListener: (t, fn) => evListeners.set(t, [...(evListeners.get(t) || []), fn]),
      dispatchEvent: (ev) => { for (const fn of evListeners.get(ev.type) || []) fn(ev); },
    };
    const approval = bootCanvasApproval(fakeWin);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(approvalFetches, 1);
    assert.equal(doc.badge.textContent, 'ALL CLEAR');
    const store = createCanvasStore({ id: 'wf-live', rev: 1, nodes: {}, edges: {} }, { apiBase: '/api' }, fakeWin);
    store.applyServerDelta({ type: 'canvas.run_update', canvasId: 'wf-live', overlay: { statuses: { gate: 'paused' } } });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(approvalFetches, 2);
    assert.equal(approval.getState().approvals.length, 1);
    assert.equal(doc.badge.textContent, '1 PENDING');
    assert.match(collectText(doc.grid), /Live Gate/);
    store.applyServerDelta({ type: 'canvas.approval_required', canvasId: 'wf-live', approval: { challengeId: 'ap-ev-1' } });
    assert.equal(store.getState().runOverlay.pendingApprovals.length, 1);
    store.applyServerDelta({ type: 'canvas.approval_resolved', canvasId: 'wf-live', challengeId: 'ap-ev-1' });
    assert.equal(store.getState().runOverlay.pendingApprovals.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }

  const rpcCalls = [];
  const rpc = async (m, p, b) => { rpcCalls.push({ m, p, b }); return { ok: true }; };
  await enrollApprovalKey({ touchIdAvailable: true, rpc, cwd: '/ws', label: 'Mac' });
  assert.equal(rpcCalls[0].p, '/api/canvas/approvers/touchid/enroll');
  const ch = { challengeId: 'ap-tid-1', workflowKey: 'wf-1', nodeId: 'gate', requireBiometricOnly: true, challengeB64u: bytesToBase64Url(new Uint8Array([1, 2, 3])) };
  await resolveApprovalChallenge({ challenge: ch, decision: 'approve', approvers: [{ credentialId: 'tid-1', platform: 'apple_secure_enclave', status: 'active' }], touchIdAvailable: true, rpc, cwd: '/ws' });
  assert.equal(rpcCalls[1].p, '/api/canvas/approvals/ap-tid-1/touchid-resolve');
  assert.equal(rpcCalls[1].b.credentialId, 'tid-1');
  await assert.rejects(() => resolveApprovalChallenge({ challenge: ch, decision: 'approve', approvers: [], touchIdAvailable: true, rpc }), (e) => e.code === 'NO_CREDENTIAL' && e.status === 403);
  const webCredId = bytesToBase64Url(new Uint8Array([4, 5, 6]));
  const webWin = { location: { hostname: 'localhost' }, navigator: { credentials: { async get() { return { id: webCredId, rawId: new Uint8Array([4, 5, 6]).buffer, response: { signature: Buffer.from('s'), authenticatorData: Buffer.from('a'), clientDataJSON: Buffer.from('c') } }; } } } };
  await resolveApprovalChallenge({ challenge: { ...ch, requireBiometricOnly: false }, decision: 'approve', approvers: [{ credentialId: webCredId, platform: 'webauthn', status: 'active', rpId: 'localhost' }], touchIdAvailable: true, rpc, envWin: webWin });
  assert.equal(rpcCalls[2].p, '/api/canvas/approvals/ap-tid-1/resolve');
});

test('R2-H06: store.run() and store.resume() in Mobile bridge mode refresh approvals without EventSource', async () => {
  const doc = makeFakeDoc();
  const cfgEl = { textContent: '{}' };
  const origGet = doc.getElementById;
  doc.getElementById = (id) => (id === 'studio-config' ? cfgEl : origGet(id));
  let approvalFetches = 0;
  const fakeWin = {
    document: doc,
    GildCanvasBridge: {
      postMessage(raw) {
        const msg = JSON.parse(raw);
        queueMicrotask(() => {
          if (msg.path === '/api/canvas/approvals') {
            approvalFetches += 1;
            const list = approvalFetches === 1 ? [] : [{ challengeId: 'ap-mob-1', nodeId: 'gate', title: 'Mobile Gate', preview: 'ship prod?', requireBiometricOnly: true }];
            return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { approvals: list } }));
          }
          if (msg.path === '/api/canvas/approvers') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { approvers: [] } }));
          if (msg.path === '/canvas/wf-mob/run') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { ok: true, status: 'paused', pauseReason: 'awaiting_approval', pendingApprovalId: 'ap-mob-1' } }));
          if (msg.path === '/canvas/wf-mob/resume') return fakeWin.__gildCanvasReceive(JSON.stringify({ reqId: msg.reqId, ok: true, data: { ok: true, status: 'completed' } }));
        });
      },
    },
  };
  const approval = bootCanvasApproval(fakeWin);
  const store = createCanvasStore({ id: 'wf-mob', rev: 1, nodes: {}, edges: {} }, {}, fakeWin);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(approvalFetches, 1);
  assert.equal(doc.badge.textContent, 'ALL CLEAR');

  const runOut = await store.run({ cwd: '/repo' });
  assert.equal(runOut.status, 'paused');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(approvalFetches, 2);
  assert.equal(approval.getState().approvals.length, 1);
  assert.equal(doc.badge.textContent, '1 PENDING');
  assert.match(collectText(doc.grid), /Mobile Gate/);

  const resOut = await store.resume({ cwd: '/repo' });
  assert.equal(resOut.status, 'completed');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(approvalFetches, 3);
});

test('canvas-approval.js, canvas-approval-bar.js, dag-graph-view.js, canvas.html, and canvas.css obey LOC caps, 17-token palette, and zero external URLs', () => {
  const countPure = (p) => fs.readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*')).length;
  const apPath = path.join(STUDIO_DIR, 'canvas-approval.js');
  const stPath = path.join(STUDIO_DIR, 'canvas-state.js');
  const barPath = path.resolve(STUDIO_DIR, '../ui/canvas-approval-bar.js');
  const dagViewPath = path.resolve(STUDIO_DIR, '../ui/dag-graph-view.js');
  assert.ok(countPure(apPath) <= 220, `canvas-approval.js pure LOC ${countPure(apPath)} > 220`);
  assert.ok(countPure(stPath) <= 250, `canvas-state.js pure LOC ${countPure(stPath)} > 250`);
  assert.ok(countPure(barPath) <= 150, `canvas-approval-bar.js pure LOC ${countPure(barPath)} > 150`);
  assert.ok(countPure(dagViewPath) <= 240, `dag-graph-view.js pure LOC ${countPure(dagViewPath)} > 240`);
  const apJs = fs.readFileSync(apPath, 'utf8');
  const html = fs.readFileSync(path.join(STUDIO_DIR, 'canvas.html'), 'utf8');
  assert.match(html, /canvas-approval\.js/);
  for (const [name, src] of [['canvas-approval.js', apJs], ['canvas.css', fs.readFileSync(path.join(STUDIO_DIR, 'canvas.css'), 'utf8')]]) {
    const urls = src.match(/https?:\/\/[^\s"'<>]+/g) || [];
    assert.deepEqual(urls, [], `${name} has external URLs: ${urls.join(', ')}`);
    const badHex = (src.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((h) => h.toUpperCase()).filter((h) => !DESIGN_TOKENS.has(h));
    assert.deepEqual(badHex, [], `${name} has off-palette hex: ${badHex.join(', ')}`);
  }
});
