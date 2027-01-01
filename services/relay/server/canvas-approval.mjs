/**
 * Fail-closed HotL approver enrollment, revocation, and WebAuthn/hardware approval verification.
 * Uses `canvas-approval-crypto.mjs` as the single authoritative `node:crypto` verifier.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createProductionHardwareAttestationVerifier, verifyEnrollmentPop, verifyWebAuthnRegistration, withRwLock } from './canvas-approval-attest.mjs';
import { ASSURANCE_BIOMETRIC_HW, ASSURANCE_PASSCODE, ASSURANCE_WEBAUTHN_UV, VALID_DECISIONS, VALID_PLATFORMS, buildCanonicalPayload, canonicalizeJson, computeExpectedChallengeB64u, computeReceiptSha256, decodeStrictBase64, evaluateAssurancePolicy, sha256Hex, toBase64Url, verifyApprovalSignature } from './canvas-approval-crypto.mjs';
import { CanvasHttpError } from './canvas-store.mjs';

const CRED_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const AGENT_SOURCES = new Set(['agent', 'mcp', 'bot', 'llm', 'system', 'auto', 'voice']);
const STATUS_MAP = {
  INVALID_SIGNATURE: 401, INVALID_CHALLENGE: 401, INVALID_CLIENT_DATA: 401, INVALID_AUTHENTICATOR_DATA: 401, INVALID_ATTESTATION: 401,
  APPROVAL_AUTH_REQUIRED: 403, APPROVAL_OWNER_REQUIRED: 403, SELF_REVIEW_FORBIDDEN: 403, CREDENTIAL_NOT_FOUND: 403, CREDENTIAL_REVOKED: 403, CREDENTIAL_OWNER_MISMATCH: 403, INVALID_ORIGIN: 403, INVALID_RP_ID: 403, BIOMETRIC_HARDWARE_REQUIRED: 403, ASSURANCE_INSUFFICIENT: 403,
  CHALLENGE_NOT_FOUND: 404, CONTINUATION_NOT_FOUND: 404, ALREADY_RESOLVED: 409, CREDENTIAL_EXISTS: 409, APPROVAL_PENDING: 409, APPROVAL_DENIED: 409, APPROVAL_EXPIRED: 409, LOCK_TIMEOUT: 409, CHALLENGE_EXPIRED: 410,
};
const fail = (status, code, msg) => { throw new CanvasHttpError(status, code, msg); };
const normOrigin = (raw) => String(raw || '').trim().replace(/\/+$/, '');
const safeName = (v) => (String(v || 'default').trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'default').slice(0, 120);
const pendingIdsOf = (pa) => Object.entries(pa || {}).filter(([, c]) => c?.status === 'pending').map(([k]) => k);
const hasTerminalChallenge = (doc) => doc?.status === 'failed' || Object.values(doc?.pending_approvals || {}).some((c) => c && typeof c === 'object' && (c.status === 'denied' || c.status === 'expired'));
export const mapApprovalErrorStatus = (code) => STATUS_MAP[String(code || '').trim().toUpperCase()] || 422;

export const requireApprovalOwner = (authUser) => {
  if (!authUser || typeof authUser !== 'object' || authUser.id === 'open') fail(403, 'APPROVAL_AUTH_REQUIRED', 'Authenticated session required');
  if (authUser.isLocalOwner !== true && authUser.isAccountOwner !== true) fail(403, 'APPROVAL_OWNER_REQUIRED', 'Owner authorization required');
  const login = typeof authUser.login === 'string' ? authUser.login.trim() : '';
  const pid = (login && login !== '__local__') ? login : (String(authUser.id || '').trim() || 'local-owner');
  if (pid.toLowerCase().startsWith('agent:')) fail(403, 'SELF_REVIEW_FORBIDDEN', 'Agent principal cannot own or resolve approvals');
  return pid;
};

const isAgentSource = (raw) => { const v = String(raw || '').trim().toLowerCase(); return Boolean(v && (AGENT_SOURCES.has(v) || v.startsWith('agent:'))); };
const assertHumanSource = (req, body) => {
  const h = req?.headers || {}, badSrc = [h['x-gild-source'], h['x-canvas-source'], h['x-agent-source'], body?.source].some(isAgentSource);
  const badFlag = [h['x-gild-agent'], h['x-mcp-client']].some((f) => { const v = String(f || '').trim().toLowerCase(); return Boolean(v && v !== '0' && v !== 'false'); });
  if (badSrc || badFlag) fail(403, 'SELF_REVIEW_FORBIDDEN', 'Agent or automated source cannot resolve approvals');
};

export const resolveRpContext = (req, { rpId = '', trustedOrigins = null } = {}) => {
  const effRpId = String(rpId || process.env.GILD_CANVAS_RP_ID || 'localhost').trim() || 'localhost';
  const raw = trustedOrigins ?? process.env.GILD_CANVAS_TRUSTED_ORIGINS;
  const list = (Array.isArray(raw) ? raw : String(raw || '').split(',')).map(normOrigin).filter(Boolean);
  if (list.length) return { rpId: effRpId, trustedOrigins: [...new Set(list)] };
  const origins = new Set(['http://localhost', 'http://127.0.0.1']), host = String(req?.headers?.host || '').trim();
  if (host && !/[\s/@\\]/.test(host)) {
    try {
      const p = new URL(`http://${host}`), hn = p.hostname.toLowerCase(), rp = effRpId.toLowerCase();
      if (hn === rp || (rp === 'localhost' && hn === '127.0.0.1')) { origins.add(`http://${p.host}`); origins.add(`https://${p.host}`); }
    } catch {}
  }
  return { rpId: effRpId, trustedOrigins: [...origins] };
};

const assertSafeSubpath = (rootReal, ...segs) => {
  let cur = rootReal;
  for (const seg of segs) {
    cur = path.join(cur, seg);
    try { if (fs.lstatSync(cur).isSymbolicLink()) fail(403, 'FORBIDDEN', 'Symlink rejected in approval path'); }
    catch (err) { if (err instanceof CanvasHttpError) throw err; if (err?.code !== 'ENOENT') fail(403, 'FORBIDDEN', 'Cannot inspect storage path'); }
  }
  const parent = path.dirname(cur), prefix = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  if (fs.existsSync(parent)) { const pr = fs.realpathSync(parent); if (pr !== rootReal && !pr.startsWith(prefix)) fail(403, 'FORBIDDEN', 'Path escape rejected'); }
  return cur;
};

const atomicWriteJson0600 = (filePath, doc) => {
  const dir = path.dirname(filePath); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try { fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 }); fs.renameSync(tmp, filePath); }
  catch (err) { try { fs.unlinkSync(tmp); } catch {} throw err; }
};

const validateCredentialId = (raw) => { const cid = String(raw ?? '').trim(); if (!cid || cid === '.' || cid === '..' || !CRED_ID_RE.test(cid)) fail(422, 'INVALID_ID', 'Invalid credentialId format'); return cid; };

const validateSpkiPublicKey = (rawPem) => {
  const pem = String(rawPem ?? '').trim(); if (!pem.includes('BEGIN PUBLIC KEY')) fail(422, 'INVALID_KEY', 'publicKeySpkiPem must be SPKI PEM');
  let key; try { key = crypto.createPublicKey({ key: pem, format: 'pem', type: 'spki' }); } catch (err) { fail(422, 'INVALID_KEY', err.message); }
  if (key.asymmetricKeyType === 'ed25519' || (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1')) return pem;
  fail(422, 'INVALID_KEY', `Unsupported public key type: ${key.asymmetricKeyType}`);
};

const readApproversDoc = (storePath) => {
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.credentials || typeof parsed.credentials !== 'object') fail(500, 'INVALID_SCHEMA', 'Invalid approver store');
    return parsed;
  } catch (err) { if (err instanceof CanvasHttpError) throw err; if (err?.code === 'ENOENT') return { schemaVersion: 1, credentials: {} }; fail(500, 'INVALID_SCHEMA', `Corrupt approver store: ${err.message}`); }
};

const challengeFields = (ch, fid = '', fkey = '') => ({
  challengeId: String(ch.challengeId || fid), workflowKey: String(ch.workflowKey || fkey), nodeId: String(ch.nodeId || ''), checkpointSeq: Number(ch.checkpointSeq ?? 0),
  actionDigestSha256: String(ch.actionDigestSha256 || '').toLowerCase(), previewSha256: String(ch.previewSha256 || '').toLowerCase(),
  targetHost: String(ch.targetHost || 'local'), nonce: String(ch.nonce || ''), expiresAt: String(ch.expiresAt || ''),
});

const scanRunFiles = (rdir, wk = '') => (!fs.existsSync(rdir) ? [] : (wk ? [`${safeName(wk)}.json`] : fs.readdirSync(rdir).filter((f) => f.endsWith('.json') && !f.endsWith('.continuation.json')).sort()).map((f) => path.join(rdir, f)).filter((full) => fs.existsSync(full)));
const depsOf = (ent) => [...(Array.isArray(ent.deps) ? ent.deps : []), ...(Array.isArray(ent.dependsOn) ? ent.dependsOn : [])];

const applyTerminalOutcome = (doc, ch, status, reason, nowIso) => {
  const nodes = (doc.nodes && typeof doc.nodes === 'object') ? doc.nodes : (doc.nodes = {}), nid = String(ch.nodeId || '');
  const markNode = (ent, st) => { Object.assign(ent, { status: st, error: reason, completed_at: nowIso, updated_at: nowIso }); delete ent.pauseReason; delete ent.pendingApprovalId; };
  ch.status = status; ch.nonceConsumed = true; ch.resolvedAt = nowIso;
  if (nodes[nid] && typeof nodes[nid] === 'object') markNode(nodes[nid], 'failed');
  const rootSkipped = new Set(nid ? [nid] : []);
  for (const o of Object.values(doc.pending_approvals || {})) {
    if (!o || typeof o !== 'object' || o === ch || o.status !== 'pending') continue;
    Object.assign(o, { status: 'cancelled', nonceConsumed: true, resolvedAt: nowIso });
    const onid = String(o.nodeId || ''), on = nodes[onid];
    if (onid) rootSkipped.add(onid);
    if (on && typeof on === 'object' && ((on.status || 'pending') === 'pending' || on.status === 'paused')) markNode(on, 'skipped');
  }
  // Propagate skip across denied gate and all cancelled sibling gates via both `deps` and `dependsOn`.
  for (const q = [...rootSkipped], seen = new Set(rootSkipped); q.length;) {
    const cur = q.shift();
    for (const [k, ent] of Object.entries(nodes)) {
      if (!ent || typeof ent !== 'object' || seen.has(k) || !depsOf(ent).includes(cur)) continue;
      const st = ent.status || 'pending';
      if (st === 'pending' || st === 'paused') { seen.add(k); q.push(k); markNode(ent, 'skipped'); }
    }
  }
  delete doc.pauseReason; delete doc.pendingApprovalId; doc.status = 'failed'; doc.phase = `Failed: ${reason}`;
};

export const createCanvasApprovalService = ({ validateCwd, events = null, resumeFn = null, rpId = '', trustedOrigins = null, autoResume = true, verifyHardwareAttestation = null } = {}) => {
  const hwVerifier = typeof verifyHardwareAttestation === 'function' ? verifyHardwareAttestation : createProductionHardwareAttestationVerifier();
  const enrollChallenges = new Map(), approversPath = (c) => assertSafeSubpath(c, '.omo', 'canvas-approvers.json'), runsDirOf = (c) => assertSafeSubpath(c, '.omo', 'dags', 'runs');

  const createEnrollOptions = ({ req, authUser }) => {
    const principalId = requireApprovalOwner(authUser), { rpId: effRpId } = resolveRpContext(req, { rpId, trustedOrigins });
    const now = Date.now(), challenge = toBase64Url(crypto.randomBytes(32)), expiresAtMs = now + 300_000;
    for (const [k, v] of enrollChallenges) if (v.expiresAtMs <= now) enrollChallenges.delete(k);
    while (enrollChallenges.size >= 256) enrollChallenges.delete(enrollChallenges.keys().next().value);
    enrollChallenges.set(challenge, { challenge, principalId, rpId: effRpId, expiresAtMs });
    return { challenge, rp: { id: effRpId, name: 'Gild Canvas' }, user: { id: toBase64Url(Buffer.from(principalId, 'utf8')), name: principalId }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }], authenticatorSelection: { userVerification: 'required' }, expiresAt: new Date(expiresAtMs).toISOString() };
  };

  const verifyEnrollment = async ({ req, body = {}, authUser, cwd = '' }) => {
    const principalId = requireApprovalOwner(authUser), validCwd = validateCwd(cwd), { rpId: effRpId, trustedOrigins: allowOrigins } = resolveRpContext(req, { rpId, trustedOrigins });
    const platform = String(body.platform || '').trim(); if (!VALID_PLATFORMS.includes(platform)) fail(422, 'INVALID_PLATFORM', `Unsupported platform: ${platform}`);
    const credentialId = validateCredentialId(body.credentialId), pem = validateSpkiPublicKey(body.publicKeySpkiPem);
    let clientCh = '';
    if (body.clientDataJSON != null) { try { clientCh = String(JSON.parse(decodeStrictBase64(body.clientDataJSON, 'clientDataJSON').toString('utf8'))?.challenge || '').trim(); } catch (err) { fail(401, 'INVALID_CLIENT_DATA', err.message); } }
    const rawCh = String(body.challenge || clientCh || '').trim(), stored = rawCh ? enrollChallenges.get(rawCh) : null;
    if (rawCh) enrollChallenges.delete(rawCh);
    if (!stored || stored.expiresAtMs <= Date.now() || stored.principalId !== principalId) fail(401, 'INVALID_CHALLENGE', 'Missing, unknown, expired, or wrong-owner enrollment challenge');
    if (stored.rpId !== effRpId) fail(403, 'INVALID_RP_ID', 'Enrollment rpId mismatch');
    let biometryOnly = false;
    if (platform === 'webauthn') {
      const reg = verifyWebAuthnRegistration({ clientDataJSON: body.clientDataJSON, authenticatorData: body.authenticatorData, expectedChallenge: rawCh, expectedRpId: effRpId, allowOrigins, reqOriginHeader: req?.headers?.origin || '', bodyRpId: body.rpId, publicKeySpkiPem: pem });
      if (!reg.ok) fail(reg.status, reg.code, reg.error);
    } else {
      const pop = verifyEnrollmentPop({ publicKeySpkiPem: pem, enrollmentSignature: body.enrollmentSignature, challenge: rawCh, credentialId, platform, principalId });
      if (!pop.ok) fail(pop.status, pop.code, pop.error);
      const hw = await hwVerifier({ platform, credentialId, principalId, publicKeySpkiPem: pem, challenge: rawCh, attestation: body.attestation ?? null });
      if (hw?.ok === true && hw.biometryHardware === true) biometryOnly = true;
      else if (hw?.ok === false && hw.code) fail(mapApprovalErrorStatus(hw.code), hw.code, hw.error || 'Hardware attestation rejected');
    }
    const assuranceLevel = platform === 'webauthn' ? ASSURANCE_WEBAUTHN_UV : (biometryOnly ? ASSURANCE_BIOMETRIC_HW : ASSURANCE_PASSCODE), storePath = approversPath(validCwd);
    return withRwLock(`${storePath}.rwlock`, () => {
      const doc = readApproversDoc(storePath);
      if (doc.credentials[credentialId]?.status === 'active') fail(409, 'CREDENTIAL_EXISTS', `Credential already active: ${credentialId}`);
      const rec = { credentialId, principalId, publicKeySpkiPem: pem, platform, biometryOnly, assuranceLevel, rpId: effRpId, label: String(body.label || '').slice(0, 80), status: 'active', createdAt: new Date().toISOString(), revokedAt: null };
      doc.credentials[credentialId] = rec; atomicWriteJson0600(storePath, doc); return { ...rec };
    });
  };

  const listApprovers = ({ authUser, cwd = '' }) => {
    if (!authUser || typeof authUser !== 'object') fail(403, 'APPROVAL_AUTH_REQUIRED', 'Authentication required');
    const creds = readApproversDoc(approversPath(validateCwd(cwd))).credentials;
    return Object.keys(creds).sort().map((k) => ({ ...creds[k] })).filter((v) => v && typeof v === 'object');
  };

  const revokeApprover = ({ credentialId, authUser, cwd = '' }) => {
    const principalId = requireApprovalOwner(authUser), cid = validateCredentialId(credentialId), storePath = approversPath(validateCwd(cwd));
    return withRwLock(`${storePath}.rwlock`, () => {
      const doc = readApproversDoc(storePath), rec = doc.credentials[cid];
      if (!rec || typeof rec !== 'object') fail(404, 'CREDENTIAL_NOT_FOUND', `Credential not found: ${cid}`);
      if (String(rec.principalId || '') !== principalId) fail(403, 'CREDENTIAL_OWNER_MISMATCH', 'Credential owner mismatch');
      rec.status = 'revoked'; rec.revokedAt = new Date().toISOString(); atomicWriteJson0600(storePath, doc); return { ...rec };
    });
  };

  const listPendingApprovals = ({ cwd = '', workflowKey = '' } = {}) => {
    const out = [];
    for (const full of scanRunFiles(runsDirOf(validateCwd(cwd)), String(workflowKey || '').trim())) {
      let doc; try { doc = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { continue; }
      const pa = doc?.pending_approvals; if (!pa || typeof pa !== 'object') continue;
      for (const cid of Object.keys(pa).sort()) {
        const ch = pa[cid]; if (!ch || typeof ch !== 'object' || ch.status !== 'pending') continue;
        const fields = challengeFields(ch, cid, doc.key || '');
        let canonicalPayload = '', challengeB64u = '', denyCanonicalPayload = '', denyChallengeB64u = '';
        try { canonicalPayload = buildCanonicalPayload({ ...fields, decision: 'approve' }); challengeB64u = computeExpectedChallengeB64u(canonicalPayload); denyCanonicalPayload = buildCanonicalPayload({ ...fields, decision: 'deny' }); denyChallengeB64u = computeExpectedChallengeB64u(denyCanonicalPayload); } catch {}
        out.push({ ...fields, preview: String(ch.preview || ''), requireBiometricOnly: ch.requireBiometricOnly === true, preventSelfReview: ch.preventSelfReview !== false, status: String(ch.status), createdAt: String(ch.createdAt || ''), canonicalPayload, challengeB64u, denyCanonicalPayload, denyChallengeB64u });
      }
    }
    return out;
  };

  const resolveApproval = ({ req, challengeId, body = {}, authUser, cwd = '' }) => {
    const principalId = requireApprovalOwner(authUser); assertHumanSource(req, body);
    const decision = String(body.decision || '').trim().toLowerCase(); if (!VALID_DECISIONS.includes(decision)) fail(422, 'INVALID_DECISION', `Invalid decision: ${decision}`);
    if (typeof body.signature !== 'string' || !body.signature.trim()) fail(401, 'INVALID_SIGNATURE', 'Signature must be a non-empty string');
    const cid = String(body.credentialId || '').trim(), validCwd = validateCwd(cwd), cred = cid ? readApproversDoc(approversPath(validCwd)).credentials[cid] : null;
    if (!cred || typeof cred !== 'object') fail(403, 'CREDENTIAL_NOT_FOUND', `Credential not found: ${cid}`);
    if (cred.status !== 'active') fail(403, 'CREDENTIAL_REVOKED', `Credential revoked: ${cid}`);
    if (String(cred.principalId || '') !== principalId) fail(403, 'CREDENTIAL_OWNER_MISMATCH', 'Credential owner mismatch');
    const rdir = runsDirOf(validCwd), runFile = scanRunFiles(rdir, String(body.workflowKey || '').trim()).find((f) => { try { const pa = JSON.parse(fs.readFileSync(f, 'utf8'))?.pending_approvals; return Boolean(pa && typeof pa === 'object' && Object.hasOwn(pa, challengeId)); } catch { return false; } });
    if (!runFile) fail(404, 'CHALLENGE_NOT_FOUND', `Challenge not found: ${challengeId}`);
    const { rpId: effRpId, trustedOrigins: allowOrigins } = resolveRpContext(req, { rpId, trustedOrigins });
    if (cred.platform === 'webauthn' && ((cred.rpId && cred.rpId !== effRpId) || (req?.headers?.origin && !allowOrigins.includes(normOrigin(req.headers.origin))))) fail(403, cred.rpId && cred.rpId !== effRpId ? 'INVALID_RP_ID' : 'INVALID_ORIGIN', 'WebAuthn RP ID or Origin rejected');
    const res = withRwLock(`${runFile}.rwlock`, () => {
      const doc = JSON.parse(fs.readFileSync(runFile, 'utf8')), pa = doc?.pending_approvals, ch = pa && typeof pa === 'object' ? pa[challengeId] : null;
      if (!ch || typeof ch !== 'object') fail(404, 'CHALLENGE_NOT_FOUND', `Challenge not found: ${challengeId}`);
      if (hasTerminalChallenge(doc)) fail(409, 'APPROVAL_DENIED', 'Workflow run already failed due to denied or expired approval');
      if (ch.status !== 'pending' || ch.nonceConsumed === true) fail(409, 'ALREADY_RESOLVED', `Challenge already resolved: ${challengeId}`);
      const nowIso = new Date().toISOString(), expMs = Date.parse(String(ch.expiresAt || ''));
      if (!Number.isFinite(expMs) || expMs <= Date.now()) { applyTerminalOutcome(doc, ch, 'expired', 'approval_expired', nowIso); doc.updated_at = nowIso; atomicWriteJson0600(runFile, doc); fail(410, 'CHALLENGE_EXPIRED', 'Approval challenge expired'); }
      if (ch.preventSelfReview !== false && ch.initiatorPrincipalId && String(ch.initiatorPrincipalId) === principalId) fail(403, 'SELF_REVIEW_FORBIDDEN', 'Initiator cannot approve own challenge');
      const fields = challengeFields(ch, challengeId, doc.key || ''), canonical = buildCanonicalPayload({ ...fields, decision });
      const wm = cred.platform === 'webauthn' ? { authenticatorDataB64: body.authenticatorData ?? body.webauthnMaterial?.authenticatorDataB64, clientDataJSONB64: body.clientDataJSON ?? body.webauthnMaterial?.clientDataJSONB64 } : undefined;
      const vr = verifyApprovalSignature({ publicKeySpkiPem: cred.publicKeySpkiPem, signatureB64: body.signature, payloadCanonical: canonical, platform: cred.platform, webauthnMaterial: wm, expectedRpId: effRpId, expectedOrigins: allowOrigins, expectedChallengeB64u: computeExpectedChallengeB64u(canonical), biometryOnly: cred.platform === 'webauthn' ? undefined : cred.biometryOnly === true });
      if (!vr.ok) fail(mapApprovalErrorStatus(vr.code), vr.code, vr.error);
      const pol = evaluateAssurancePolicy(vr.assuranceLevel, ch.requireBiometricOnly === true); if (!pol.ok) fail(403, pol.code, pol.error);

      const receiptId = `rcpt-${crypto.randomBytes(8).toString('hex')}`;
      const receipt = { receiptId, challengeId, workflowKey: fields.workflowKey, nodeId: fields.nodeId, checkpointSeq: fields.checkpointSeq, decision, actionDigestSha256: fields.actionDigestSha256, previewSha256: fields.previewSha256, principalId: String(cred.principalId), credentialId: String(cred.credentialId), platform: String(cred.platform), assuranceLevel: String(vr.assuranceLevel), signedPayloadCanonical: canonical, signedPayloadSha256: sha256Hex(canonical), publicKeySpkiPem: String(cred.publicKeySpkiPem), signatureB64: body.signature, issuedAt: nowIso, ...(body.reason ? { reason: String(body.reason).slice(0, 280) } : {}), ...(cred.platform === 'webauthn' ? { webauthnMaterial: { authenticatorDataB64: String(wm.authenticatorDataB64), clientDataJSONB64: String(wm.clientDataJSONB64), rpId: String(vr.rpId), origin: String(vr.origin) } } : {}) };
      receipt.receiptSha256 = computeReceiptSha256(receipt);
      if (!Array.isArray(doc.approvals)) doc.approvals = []; doc.approvals.push(receipt);
      Object.assign(ch, { status: decision === 'approve' ? 'approved' : 'denied', nonceConsumed: true, resolvedAt: nowIso, receiptId });
      if (decision === 'approve') {
        const nodes = (doc.nodes && typeof doc.nodes === 'object') ? doc.nodes : (doc.nodes = {}), ent = (nodes[fields.nodeId] && typeof nodes[fields.nodeId] === 'object') ? nodes[fields.nodeId] : {};
        delete ent.pauseReason; delete ent.pendingApprovalId; ent.receiptId = receiptId; ent.updated_at = nowIso;
        if ((ch.nodeMode || 'approval_gate') === 'approval_gate') { ent.status = 'completed'; ent.completed_at = nowIso; ent.result = canonicalizeJson({ approved: true, assuranceLevel: receipt.assuranceLevel, principalId: receipt.principalId, receiptId }); } else ent.status = 'pending';
        nodes[fields.nodeId] = ent;
        const remNow = pendingIdsOf(pa);
        if (!remNow.length) { delete doc.pauseReason; delete doc.pendingApprovalId; doc.status = 'pending'; doc.phase = 'Approved: ready to resume'; } else doc.pendingApprovalId = remNow[0];
      } else applyTerminalOutcome(doc, ch, 'denied', 'approval_denied', nowIso);
      doc.updated_at = nowIso; atomicWriteJson0600(runFile, doc);
      return { receipt, workflowKey: fields.workflowKey, nodeId: fields.nodeId, remainingPending: pendingIdsOf(pa), runStatus: doc.status, hasTerminal: hasTerminalChallenge(doc), nowIso };
    });

    events?.emit?.({ type: 'canvas.approval_resolved', canvasId: res.workflowKey, workflowKey: res.workflowKey, challengeId, nodeId: res.nodeId, decision, receiptId: res.receipt.receiptId, principalId: res.receipt.principalId, assuranceLevel: res.receipt.assuranceLevel, remainingPending: res.remainingPending, at: res.nowIso });
    let resumed = false;
    if (decision === 'approve' && res.runStatus !== 'failed' && !res.hasTerminal && !res.remainingPending.length && autoResume !== false && fs.existsSync(path.join(rdir, `${safeName(res.workflowKey)}.continuation.json`)) && typeof resumeFn === 'function') {
      try { resumed = true; Promise.resolve(resumeFn({ id: res.workflowKey, cwd: validCwd })).then((out) => { if (out) events?.emit?.({ type: 'canvas.run_update', canvasId: res.workflowKey, resumed: true, run: out, overlay: out.overlay || {} }); }).catch(() => {}); } catch { resumed = false; }
    }
    return { receipt: res.receipt, resumed, remainingPending: res.remainingPending };
  };

  return { createEnrollOptions, verifyEnrollment, listApprovers, revokeApprover, listPendingApprovals, resolveApproval };
};
