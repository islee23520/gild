/**
 * Single authoritative Node >= 22 `node:crypto` verifier for Gild Canvas HotL approvals.
 * Zero external dependencies. Mirrors between Agent and Relay via `scripts/release.py`.
 */
import crypto from 'node:crypto';

export const SCHEMA_VERSION = 'gild-approval-v1';
export const VALID_PLATFORMS = Object.freeze(['webauthn', 'apple_secure_enclave', 'android_keystore']);
export const VALID_DECISIONS = Object.freeze(['approve', 'deny']);
export const ASSURANCE_BIOMETRIC_HW = 'biometric_hardware';
export const ASSURANCE_WEBAUTHN_UV = 'webauthn_uv_hardware';
export const ASSURANCE_PASSCODE = 'device_passcode';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const B64_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;
const fail = (code, error) => ({ ok: false, code, error });
const cmpKey = (a, b) => (a < b ? -1 : (a > b ? 1 : 0));

export function canonicalizeJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number in canonical JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalizeJson(item)).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(cmpKey);
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalizeJson(value[k])).join(',') + '}';
  }
  throw new TypeError(`Unsupported value type in canonical JSON: ${typeof value}`);
}

export const sha256Buf = (input) => crypto.createHash('sha256').update(input).digest();
export const sha256Hex = (input) => sha256Buf(input).toString('hex');
export const toBase64Url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const computeExpectedChallengeB64u = (payloadCanonical) => toBase64Url(sha256Buf(Buffer.from(payloadCanonical, 'utf8')));

export function decodeStrictBase64(value, label = 'value') {
  if (typeof value !== 'string' || !value || value.trim() !== value || !B64_RE.test(value)) {
    throw new Error(`Invalid base64 ${label}`);
  }
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  if (padLen === 3) throw new Error(`Invalid base64 length for ${label}`);
  const buf = Buffer.from(normalized + '='.repeat(padLen), 'base64');
  if (!buf.length) throw new Error(`Empty decoded ${label}`);
  return buf;
}

export function buildApprovalPayload(fields) {
  if (!fields || typeof fields !== 'object') throw new Error('Approval payload fields must be an object');
  const reqStr = (key) => {
    if (typeof fields[key] !== 'string' || !fields[key].trim()) throw new Error(`Missing or invalid approval field: ${key}`);
    return fields[key];
  };
  const decision = reqStr('decision');
  if (!VALID_DECISIONS.includes(decision)) throw new Error(`Invalid approval decision: ${decision}`);
  const seq = fields.checkpointSeq;
  if (!Number.isInteger(seq) || seq < 0) throw new Error('checkpointSeq must be a non-negative integer');
  const actionDigest = reqStr('actionDigestSha256').toLowerCase();
  const previewDigest = reqStr('previewSha256').toLowerCase();
  if (!SHA256_HEX_RE.test(actionDigest) || !SHA256_HEX_RE.test(previewDigest)) {
    throw new Error('actionDigestSha256 and previewSha256 must be 64-char hex SHA-256 digests');
  }
  return {
    schema: SCHEMA_VERSION, challengeId: reqStr('challengeId'), workflowKey: reqStr('workflowKey'),
    nodeId: reqStr('nodeId'), checkpointSeq: seq, decision, actionDigestSha256: actionDigest,
    previewSha256: previewDigest, targetHost: reqStr('targetHost'), nonce: reqStr('nonce'), expiresAt: reqStr('expiresAt'),
  };
}

export const buildCanonicalPayload = (fields) => canonicalizeJson(buildApprovalPayload(fields));

function derEncodeInt(raw) {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start += 1;
  const trimmed = raw.subarray(start);
  if (trimmed.length === 1 && trimmed[0] === 0) throw new Error('Zero integer component in ECDSA signature');
  const body = (trimmed[0] & 0x80) !== 0 ? Buffer.concat([Buffer.from([0x00]), trimmed]) : trimmed;
  return Buffer.concat([Buffer.from([0x02, body.length]), body]);
}

export function rawP1363ToDer(sigBuf) {
  if (!Buffer.isBuffer(sigBuf) || sigBuf.length !== 64) throw new Error('IEEE P1363 P-256 signature must be 64 bytes');
  const r = derEncodeInt(sigBuf.subarray(0, 32));
  const s = derEncodeInt(sigBuf.subarray(32, 64));
  return Buffer.concat([Buffer.from([0x30, r.length + s.length]), r, s]);
}

function loadPublicKey(pem) {
  if (typeof pem !== 'string' || !pem.includes('BEGIN PUBLIC KEY')) throw new Error('publicKeySpkiPem must be an SPKI PEM public key');
  const key = crypto.createPublicKey({ key: pem, format: 'pem', type: 'spki' });
  if (key.asymmetricKeyType === 'ed25519') return key;
  if (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1') return key;
  throw new Error(`Unsupported key type/curve: ${key.asymmetricKeyType}/${key.asymmetricKeyDetails?.namedCurve || ''}`);
}

function verifyKeySignature(pubKey, messageBuf, sigBuf) {
  if (pubKey.asymmetricKeyType === 'ed25519') return sigBuf.length === 64 && crypto.verify(null, messageBuf, pubKey, sigBuf);
  try {
    if (sigBuf.length === 64) return crypto.verify('sha256', messageBuf, pubKey, rawP1363ToDer(sigBuf));
    return crypto.verify('sha256', messageBuf, { key: pubKey, dsaEncoding: 'der' }, sigBuf);
  } catch {
    return false;
  }
}

export function verifyApprovalSignature({
  publicKeySpkiPem, signatureB64, payloadCanonical, platform,
  webauthnMaterial, expectedRpId, expectedOrigins, expectedChallengeB64u, biometryOnly = false,
} = {}) {
  if (typeof signatureB64 !== 'string' || !signatureB64.trim()) return fail('INVALID_SIGNATURE', 'Signature must be a non-empty base64 string');
  if (typeof payloadCanonical !== 'string' || !payloadCanonical.trim()) return fail('INVALID_PAYLOAD', 'payloadCanonical must be a non-empty string');
  if (!VALID_PLATFORMS.includes(platform)) return fail('INVALID_PLATFORM', `Unsupported approval platform: ${String(platform)}`);
  let pubKey;
  let sigBuf;
  try {
    pubKey = loadPublicKey(publicKeySpkiPem);
    sigBuf = decodeStrictBase64(signatureB64, 'signature');
  } catch (err) {
    return fail('INVALID_SIGNATURE', err.message);
  }

  if (platform === 'webauthn') {
    if (!webauthnMaterial || typeof webauthnMaterial !== 'object') return fail('INVALID_SIGNATURE', 'Missing webauthnMaterial');
    if (typeof expectedRpId !== 'string' || !expectedRpId.trim()) return fail('INVALID_RP_ID', 'expectedRpId is required for WebAuthn');
    if (!Array.isArray(expectedOrigins) || expectedOrigins.length === 0) return fail('INVALID_ORIGIN', 'expectedOrigins allowlist is required for WebAuthn');
    let authDataBuf;
    let clientRawBuf;
    let clientData;
    try {
      authDataBuf = decodeStrictBase64(webauthnMaterial.authenticatorDataB64, 'authenticatorData');
      clientRawBuf = decodeStrictBase64(webauthnMaterial.clientDataJSONB64, 'clientDataJSON');
      clientData = JSON.parse(clientRawBuf.toString('utf8'));
    } catch (err) {
      return fail('INVALID_SIGNATURE', err.message);
    }
    const payloadChallenge = computeExpectedChallengeB64u(payloadCanonical);
    if (expectedChallengeB64u && expectedChallengeB64u !== payloadChallenge) return fail('INVALID_CHALLENGE', 'expectedChallengeB64u does not match payloadCanonical digest');
    if (!clientData || typeof clientData !== 'object' || clientData.type !== 'webauthn.get') return fail('INVALID_CLIENT_DATA', 'WebAuthn clientData.type must be webauthn.get');
    if (clientData.challenge !== payloadChallenge) return fail('INVALID_CHALLENGE', 'WebAuthn challenge mismatch');
    if (typeof clientData.origin !== 'string' || !expectedOrigins.includes(clientData.origin)) return fail('INVALID_ORIGIN', `Untrusted WebAuthn origin: ${String(clientData.origin || '')}`);
    if (authDataBuf.length < 37) return fail('INVALID_AUTHENTICATOR_DATA', 'WebAuthn authenticatorData must be at least 37 bytes');
    if (!crypto.timingSafeEqual(authDataBuf.subarray(0, 32), sha256Buf(Buffer.from(expectedRpId, 'utf8')))) return fail('INVALID_RP_ID', 'WebAuthn rpIdHash mismatch');
    const flags = authDataBuf[32];
    if ((flags & 0x01) === 0 || (flags & 0x04) === 0) return fail('ASSURANCE_INSUFFICIENT', 'WebAuthn UP (0x01) and UV (0x04) flags are required');
    if (!verifyKeySignature(pubKey, Buffer.concat([authDataBuf, sha256Buf(clientRawBuf)]), sigBuf)) {
      return fail('INVALID_SIGNATURE', 'WebAuthn signature verification failed');
    }
    return {
      ok: true, platform: 'webauthn', assuranceLevel: ASSURANCE_WEBAUTHN_UV,
      signCount: authDataBuf.readUInt32BE(33), rpId: expectedRpId, origin: clientData.origin,
    };
  }

  if (!verifyKeySignature(pubKey, Buffer.from(payloadCanonical, 'utf8'), sigBuf)) {
    return fail('INVALID_SIGNATURE', 'Hardware approval signature verification failed');
  }
  return { ok: true, platform, assuranceLevel: biometryOnly === true ? ASSURANCE_BIOMETRIC_HW : ASSURANCE_PASSCODE };
}

const EC_P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function readCbor(buf, st, depth = 0) {
  if (depth > 8 || st.pos >= buf.length) throw new Error('Invalid or truncated CBOR data');
  const init = buf[st.pos++]; const major = init >> 5; const ai = init & 0x1f;
  const need = (n) => { if (n > buf.length - st.pos) throw new Error('Truncated CBOR data'); };
  let len = ai;
  if (ai === 24) { need(1); len = buf[st.pos++]; }
  else if (ai === 25) { need(2); len = buf.readUInt16BE(st.pos); st.pos += 2; }
  else if (ai === 26) { need(4); len = buf.readUInt32BE(st.pos); st.pos += 4; }
  else if (ai >= 27) throw new Error(`Unsupported CBOR length: ${ai}`);
  if (major === 0 || major === 1) return major === 0 ? len : -1 - len;
  if (major === 2 || major === 3) { need(len); const s = buf.subarray(st.pos, st.pos + len); st.pos += len; return major === 2 ? s : s.toString('utf8'); }
  if (major === 4) { need(len); return Array.from({ length: len }, () => readCbor(buf, st, depth + 1)); }
  if (major === 5) {
    need(len); const map = new Map();
    for (let i = 0; i < len; i += 1) {
      const k = readCbor(buf, st, depth + 1); if (map.has(k)) throw new Error(`Duplicate CBOR key: ${String(k)}`);
      map.set(k, readCbor(buf, st, depth + 1));
    }
    return map;
  }
  throw new Error(`Unsupported CBOR major: ${major}`);
}

export function extractWebAuthnSpkiFromAuthData(authenticatorDataB64) {
  let buf;
  try { buf = decodeStrictBase64(authenticatorDataB64, 'authenticatorData'); } catch (err) { return fail('INVALID_AUTHENTICATOR_DATA', err.message); }
  if (buf.length < 37 || (buf[32] & 0x40) === 0 || buf.length < 55) return fail('INVALID_AUTHENTICATOR_DATA', 'authenticatorData missing AT flag (0x40) or attested credential data');
  const flags = buf[32]; const credIdLen = buf.readUInt16BE(53); const coseStart = 55 + credIdLen;
  if (credIdLen === 0 || coseStart >= buf.length) return fail('INVALID_AUTHENTICATOR_DATA', 'Invalid credentialId length');
  const st = { pos: coseStart }; let cose;
  try { cose = readCbor(buf, st); } catch (err) { return fail('INVALID_KEY', err.message); }
  if (!(cose instanceof Map)) return fail('INVALID_KEY', 'COSE public key must be a CBOR map');
  if ((flags & 0x80) === 0 && st.pos !== buf.length) return fail('INVALID_AUTHENTICATOR_DATA', 'Trailing bytes after COSE key');
  const [kty, alg, crv, x, y] = [cose.get(1), cose.get(3), cose.get(-1), cose.get(-2), cose.get(-3)];
  const der = (kty === 2 && alg === -7 && crv === 1 && Buffer.isBuffer(x) && x.length === 32 && Buffer.isBuffer(y) && y.length === 32)
    ? Buffer.concat([EC_P256_SPKI_PREFIX, Buffer.from([0x04]), x, y])
    : (kty === 1 && alg === -8 && crv === 6 && Buffer.isBuffer(x) && x.length === 32 ? Buffer.concat([ED25519_SPKI_PREFIX, x]) : null);
  if (!der) return fail('INVALID_KEY', 'Unsupported COSE key (expected EC2 P-256 or OKP Ed25519)');
  try {
    const spkiPem = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }).export({ type: 'spki', format: 'pem' });
    return { ok: true, credentialIdB64u: toBase64Url(buf.subarray(55, coseStart)), spkiPem, flags, rpIdHashHex: buf.subarray(0, 32).toString('hex') };
  } catch (err) { return fail('INVALID_KEY', `Invalid COSE public key material: ${err.message}`); }
}

export function evaluateAssurancePolicy(assuranceLevel, requireBiometricOnly = false) {
  if (requireBiometricOnly === true) {
    return assuranceLevel === ASSURANCE_BIOMETRIC_HW
      ? { ok: true, assuranceLevel }
      : fail('BIOMETRIC_HARDWARE_REQUIRED', `Policy requires biometric_hardware, got ${String(assuranceLevel || '')}`);
  }
  return (assuranceLevel === ASSURANCE_BIOMETRIC_HW || assuranceLevel === ASSURANCE_WEBAUTHN_UV)
    ? { ok: true, assuranceLevel }
    : fail('ASSURANCE_INSUFFICIENT', `Assurance level rejected by policy: ${String(assuranceLevel || '')}`);
}

export function computeReceiptSha256(receiptCore) {
  if (!receiptCore || typeof receiptCore !== 'object') throw new Error('receiptCore must be an object');
  const copy = { ...receiptCore };
  delete copy.receiptSha256;
  return sha256Hex(canonicalizeJson(copy));
}
