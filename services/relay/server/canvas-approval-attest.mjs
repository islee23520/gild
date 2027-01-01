/**
 * Pure-JS WebAuthn registration attestation, hardware X.509 attestation verifier,
 * storage rwlock, and terminal approval outcome helpers. Zero external dependencies.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalizeJson, decodeStrictBase64, extractWebAuthnSpkiFromAuthData, rawP1363ToDer, sha256Buf } from './canvas-approval-crypto.mjs';
import { CanvasHttpError } from './canvas-store.mjs';

const PLATFORM_ATTESTATION_OIDS = Object.freeze({
  android_keystore: Buffer.from('060a2b06010401d679020111', 'hex'),
  apple_secure_enclave: Buffer.from('06092a864886f763640802', 'hex'),
});
const EC_P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
const APP_ATTEST_AAGUID_PROD = Buffer.from('appattest\0\0\0\0\0\0\0', 'ascii'), APP_ATTEST_AAGUID_DEV = Buffer.from('appattestdevelop', 'ascii');
const PEM_CERT_RE = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const normOrigin = (raw) => String(raw || '').trim().replace(/\/+$/, '');
const fail = (status, code, error) => ({ ok: false, status, code, error });
const unattested = (reason = 'unattested') => ({ ok: false, biometryHardware: false, reason });
const safeEq = (a, b) => Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.length === b.length && crypto.timingSafeEqual(a, b);
const spkiDer = (key, fmt = 'pem') => crypto.createPublicKey({ key, format: fmt, type: 'spki' }).export({ format: 'der', type: 'spki' });
const readDerSeqChildren = (buf) => { const s = readDerTlv(buf, 0); if (s.tag !== 0x30 || s.end !== buf.length) throw new Error('Expected DER SEQUENCE'); return readDerChildren(s.value); };

function readCbor(buf, st, d = 0) {
  if (d > 8 || st.pos >= buf.length) throw new Error('Invalid CBOR');
  const init = buf[st.pos++], m = init >> 5, ai = init & 0x1f, need = (n) => { if (n > buf.length - st.pos) throw new Error('Truncated CBOR'); };
  if (m === 7) { if (ai === 20 || ai === 21) return ai === 21; if (ai === 22) return null; throw new Error('Bad CBOR simple'); }
  let len = ai;
  if (ai === 24) { need(1); len = buf[st.pos++]; } else if (ai === 25) { need(2); len = buf.readUInt16BE(st.pos); st.pos += 2; }
  else if (ai === 26) { need(4); len = buf.readUInt32BE(st.pos); st.pos += 4; } else if (ai >= 27) throw new Error('Bad CBOR len');
  if (m === 0 || m === 1) return m === 0 ? len : -1 - len;
  if (m === 2 || m === 3) { need(len); const s = buf.subarray(st.pos, st.pos + len); st.pos += len; return m === 2 ? s : s.toString('utf8'); }
  if (m === 4) { need(len); return Array.from({ length: len }, () => readCbor(buf, st, d + 1)); }
  if (m === 5) { need(len); const mp = new Map(); for (let i = 0; i < len; i += 1) { const k = readCbor(buf, st, d + 1); if (mp.has(k)) throw new Error('Duplicate CBOR key'); mp.set(k, readCbor(buf, st, d + 1)); } return mp; }
  throw new Error('Bad CBOR major');
}

function readDerTlv(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) || offset < 0 || offset >= buf.length) throw new Error('Truncated DER TLV');
  const tag = buf[offset], cls = tag >> 6, constructed = (tag & 0x20) !== 0;
  let pos = offset + 1, num = tag & 0x1f;
  if (num === 0x1f) {
    if (pos >= buf.length || buf[pos] === 0x80) throw new Error('Invalid DER high-tag');
    num = 0; let seen = 0;
    for (;;) { if (pos >= buf.length || ++seen > 4) throw new Error('Invalid DER high-tag'); const b = buf[pos++]; num = num * 128 + (b & 0x7f); if ((b & 0x80) === 0) break; }
    if (num < 31) throw new Error('Non-minimal DER high-tag');
  }
  if (pos >= buf.length || buf[pos] === 0x80) throw new Error('Invalid DER length');
  let len = buf[pos++];
  if (len > 0x80) {
    const n = len & 0x7f; if (n > 4 || pos + n > buf.length || buf[pos] === 0x00) throw new Error('Invalid DER length');
    len = 0; for (let i = 0; i < n; i += 1) len = len * 256 + buf[pos++];
    if (len < 0x80) throw new Error('Non-minimal DER length');
  }
  const end = pos + len; if (end > buf.length) throw new Error('Truncated DER value');
  return { tag, cls, constructed, num, end, value: buf.subarray(pos, end), raw: buf.subarray(offset, end) };
}

const readDerChildren = (buf) => { const out = []; for (let p = 0; p < buf.length;) { const t = readDerTlv(buf, p); out.push(t); p = t.end; } return out; };
const readDerUint = (tlv, expectedTag) => {
  const v = tlv.value;
  if (tlv.tag !== expectedTag || !v.length || v.length > 8 || (v[0] & 0x80) !== 0 || (v.length > 1 && v[0] === 0 && (v[1] & 0x80) === 0)) throw new Error('Invalid DER integer');
  let out = 0n; for (const b of v) out = (out << 8n) | BigInt(b);
  if (out > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('DER integer overflow');
  return Number(out);
};
const readDerBool = (tlv) => { if (tlv.tag !== 0x01 || tlv.value.length !== 1 || (tlv.value[0] !== 0x00 && tlv.value[0] !== 0xff)) throw new Error('Invalid DER boolean'); return tlv.value[0] === 0xff; };
const unwrapExplicit = (tlv, num, innerTag) => { if (tlv.cls !== 2 || !tlv.constructed || tlv.num !== num) return null; const inner = readDerChildren(tlv.value); return inner.length === 1 && inner[0].tag === innerTag ? inner[0] : null; };

export function findX509ExtensionValue(certDer, oidDer) {
  if (!Buffer.isBuffer(certDer) || !Buffer.isBuffer(oidDer)) return null;
  try {
    const cf = readDerSeqChildren(certDer); if (cf.length !== 3 || cf[0].tag !== 0x30) return null;
    const tf = readDerChildren(cf[0].value), idx = (tf[0]?.cls === 2 && tf[0]?.constructed && tf[0]?.num === 0) ? 1 : 0;
    const wrappers = tf.length >= idx + 7 ? tf.slice(idx + 6).filter((f) => f.cls === 2 && f.constructed && f.num === 3) : [];
    if (wrappers.length !== 1) return null;
    let found = null;
    for (const ext of readDerSeqChildren(wrappers[0].value)) {
      if (ext.tag !== 0x30) return null;
      const ef = readDerChildren(ext.value);
      if (ef.length < 2 || ef.length > 3 || ef[0].tag !== 0x06 || (ef.length === 3 && (readDerBool(ef[1]), false)) || ef[ef.length - 1].tag !== 0x04) return null;
      if (safeEq(ef[0].raw, oidDer)) { if (found) return null; found = ef[ef.length - 1].value; }
    }
    return found;
  } catch { return null; }
}

function verifyAndroidKeyDescription(extnValue, challengeBuf) {
  const f = readDerSeqChildren(extnValue);
  if (f.length !== 8 || readDerUint(f[0], 0x02) < 1) return false;
  const attSec = readDerUint(f[1], 0x0a); readDerUint(f[2], 0x02); const kmSec = readDerUint(f[3], 0x0a);
  if ((attSec !== 1 && attSec !== 2) || (kmSec !== 1 && kmSec !== 2)) return false;
  if (f[4].tag !== 0x04 || !safeEq(f[4].value, challengeBuf) || f[5].tag !== 0x04 || f[6].tag !== 0x30 || f[7].tag !== 0x30) return false;
  readDerChildren(f[6].value);
  let hasAuthType = false, userAuthType = -1; const seen = new Set();
  for (const ent of readDerChildren(f[7].value)) {
    if (ent.cls !== 2 || !ent.constructed || seen.has(ent.num)) return false;
    seen.add(ent.num);
    if (ent.num === 503) return false; // noAuthRequired must be absent from teeEnforced
    if (ent.num === 504) { const inner = readDerChildren(ent.value); if (inner.length !== 1) return false; userAuthType = readDerUint(inner[0], 0x02); hasAuthType = true; }
    else if (ent.num === 505) { const inner = readDerChildren(ent.value); if (inner.length !== 1 || readDerUint(inner[0], 0x02) !== 0) return false; }
  }
  return hasAuthType && userAuthType === 2; // HW_AUTH_BIOMETRIC only
}

function verifyAppleSeExtension(extnValue, challengeBuf) {
  const f = readDerSeqChildren(extnValue);
  return f.length === 4 && f[0].tag === 0x04 && safeEq(f[0].value, challengeBuf)
    && readDerUint(f[1], 0x0a) >= 1 && readDerBool(f[2]) === true && readDerBool(f[3]) === true;
}

const verifyP256Sig = (pubKey, msg, sig) => {
  if (pubKey.asymmetricKeyType !== 'ec' || pubKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
  try { return (sig.length === 64 && !(sig[0] === 0x30 && sig[1] === 62)) ? crypto.verify('sha256', msg, pubKey, rawP1363ToDer(sig)) : crypto.verify('sha256', msg, { key: pubKey, dsaEncoding: 'der' }, sig); } catch { return false; }
};
const verifyCertChain = (chain, roots, nowMs) => {
  for (let i = 0; i < chain.length - 1; i += 1) if (!chain[i + 1].ca || !chain[i].checkIssued(chain[i + 1]) || !chain[i].verify(chain[i + 1].publicKey)) return 'invalid_chain';
  const top = chain[chain.length - 1];
  return roots.some((r) => isCertValidAt(r, nowMs) && (certBytesEqual(top, r) || (r.ca && top.checkIssued(r) && top.verify(r.publicKey)))) ? null : 'untrusted_root';
};
function verifyAppleAppAttestPayload({ attestation, publicKeySpkiPem, challenge, credentialId, roots, nowMs, appleAppId, allowDevAppAttest = false }) {
  if (attestation?.biometryCurrentSet !== true || attestation?.passcodeFallbackDisabled !== true) return unattested('biometry_policy_missing');
  const { attestationObjectB64: attB64, clientDataHashB64: cdhB64, popSignatureB64: popB64, keyId } = attestation;
  const effAppId = String(appleAppId ?? process.env.GILD_APPLE_APP_ID ?? '').trim();
  if (!effAppId) return unattested('apple_app_id_required');
  if (typeof credentialId !== 'string' || !credentialId || typeof keyId !== 'string' || !keyId.trim() || typeof attB64 !== 'string' || typeof cdhB64 !== 'string' || typeof popB64 !== 'string') return unattested('missing_app_attest_fields');
  const rawObj = decodeStrictBase64(attB64, 'attestationObjectB64'), clientDataHash = decodeStrictBase64(cdhB64, 'clientDataHashB64'), popSig = decodeStrictBase64(popB64, 'popSignatureB64');
  if (clientDataHash.length !== 32) return unattested('invalid_client_data_hash');
  const pem = publicKeySpkiPem.trim(), msgBuf = Buffer.from(canonicalizeJson({ biometryCurrentSet: true, challenge, credentialId, passcodeFallbackDisabled: true, publicKeySpkiPem: pem }), 'utf8');
  if (!safeEq(clientDataHash, sha256Buf(msgBuf))) return unattested('client_data_hash_mismatch');
  if (!verifyP256Sig(crypto.createPublicKey({ key: pem, format: 'pem', type: 'spki' }), msgBuf, popSig)) return unattested('invalid_pop_signature');
  const st = { pos: 0 }, attObj = readCbor(rawObj, st), attStmt = attObj instanceof Map ? attObj.get('attStmt') : null;
  const x5c = attStmt instanceof Map ? attStmt.get('x5c') : null, authData = attObj instanceof Map ? attObj.get('authData') : null;
  if (st.pos !== rawObj.length || !(attObj instanceof Map) || attObj.get('fmt') !== 'apple-appattest' || !Array.isArray(x5c) || x5c.length < 2 || x5c.length > 8 || !Buffer.isBuffer(authData) || authData.length < 87) return unattested('invalid_attestation_object');
  const chain = x5c.map((der) => { if (!Buffer.isBuffer(der) || !der.length) throw new Error('Invalid x5c'); const c = new crypto.X509Certificate(der); if (!safeEq(c.raw, der) || !isCertValidAt(c, nowMs)) throw new Error('Invalid x5c'); return c; });
  const chainErr = verifyCertChain(chain, roots, nowMs); if (chainErr) return unattested(chainErr);
  if (!safeEq(authData.subarray(0, 32), sha256Buf(Buffer.from(effAppId, 'utf8')))) return unattested('app_id_mismatch');
  const allowDev = allowDevAppAttest === true || process.env.GILD_APPLE_APP_ATTEST_ALLOW_DEV === '1';
  const aaguid = authData.subarray(37, 53), validAaguid = safeEq(aaguid, APP_ATTEST_AAGUID_PROD) || (allowDev && safeEq(aaguid, APP_ATTEST_AAGUID_DEV));
  if ((authData[32] & 0x40) === 0 || authData.readUInt32BE(33) !== 0 || authData.readUInt16BE(53) !== 32 || !validAaguid) return unattested('invalid_auth_data');
  const leafSpki = chain[0].publicKey.export({ format: 'der', type: 'spki' });
  if (leafSpki.length !== 91 || !safeEq(leafSpki.subarray(0, 26), EC_P256_SPKI_PREFIX) || leafSpki[26] !== 0x04) return unattested('invalid_leaf_key');
  const leafPubHash = sha256Buf(leafSpki.subarray(26));
  if (!safeEq(authData.subarray(55, 87), leafPubHash) || !safeEq(decodeStrictBase64(keyId, 'keyId'), leafPubHash)) return unattested('credential_id_mismatch');
  if (authData.length > 87) {
    const cs = { pos: 87 }, cose = readCbor(authData, cs);
    if (!(cose instanceof Map) || cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1 || !safeEq(cose.get(-2), leafSpki.subarray(27, 59)) || !safeEq(cose.get(-3), leafSpki.subarray(59, 91))) return unattested('cose_key_mismatch');
    if (cs.pos !== authData.length && ((authData[32] & 0x80) === 0 || !(readCbor(authData, cs) instanceof Map) || cs.pos !== authData.length)) return unattested('invalid_auth_data_tail');
  }
  const extnValue = findX509ExtensionValue(chain[0].raw, PLATFORM_ATTESTATION_OIDS.apple_secure_enclave), f = extnValue ? readDerSeqChildren(extnValue) : null, nTlv = f?.length === 1 ? unwrapExplicit(f[0], 1, 0x04) : null;
  return nTlv && safeEq(nTlv.value, sha256Buf(Buffer.concat([authData, clientDataHash]))) ? { ok: true, biometryHardware: true } : unattested(extnValue ? 'invalid_attestation_extension' : 'missing_attestation_oid');
}

export function verifyWebAuthnRegistration({ clientDataJSON, authenticatorData, expectedChallenge, expectedRpId, allowOrigins, reqOriginHeader = '', bodyRpId, publicKeySpkiPem }) {
  if (bodyRpId !== undefined && String(bodyRpId).trim() !== expectedRpId) return fail(403, 'INVALID_RP_ID', 'WebAuthn rpId mismatch');
  if (reqOriginHeader && !allowOrigins.includes(normOrigin(reqOriginHeader))) return fail(403, 'INVALID_ORIGIN', 'Untrusted WebAuthn Origin header');
  let clientData, ab, extractedDer, submittedDer;
  try { clientData = JSON.parse(decodeStrictBase64(clientDataJSON, 'clientDataJSON').toString('utf8')); } catch (err) { return fail(401, 'INVALID_CLIENT_DATA', err.message); }
  if (!clientData || typeof clientData !== 'object' || clientData.type !== 'webauthn.create') return fail(401, 'INVALID_CLIENT_DATA', 'WebAuthn clientData.type must be webauthn.create');
  if (clientData.challenge !== expectedChallenge) return fail(401, 'INVALID_CHALLENGE', 'WebAuthn enrollment challenge mismatch');
  const origin = normOrigin(clientData.origin); if (!origin || !allowOrigins.includes(origin)) return fail(403, 'INVALID_ORIGIN', 'Untrusted WebAuthn origin');
  try { ab = decodeStrictBase64(authenticatorData, 'authenticatorData'); } catch (err) { return fail(401, 'INVALID_ATTESTATION', err.message); }
  if (ab.length < 55) return fail(401, 'INVALID_ATTESTATION', 'WebAuthn authenticatorData too short');
  if (!safeEq(ab.subarray(0, 32), sha256Buf(Buffer.from(expectedRpId, 'utf8')))) return fail(403, 'INVALID_RP_ID', 'WebAuthn rpIdHash mismatch');
  if ((ab[32] & 0x01) === 0 || (ab[32] & 0x04) === 0 || (ab[32] & 0x40) === 0) return fail(401, 'INVALID_ATTESTATION', 'WebAuthn enrollment requires UP, UV, and AT flags');
  const ext = extractWebAuthnSpkiFromAuthData(authenticatorData); if (!ext.ok) return fail(401, 'INVALID_ATTESTATION', ext.error);
  try { extractedDer = spkiDer(ext.spkiPem); submittedDer = spkiDer(publicKeySpkiPem); } catch (err) { return fail(401, 'INVALID_ATTESTATION', err.message); }
  if (!safeEq(extractedDer, submittedDer)) return fail(401, 'INVALID_ATTESTATION', 'Submitted SPKI does not match attested COSE public key');
  return { ok: true, origin, signCount: ab.readUInt32BE(33) };
}

export function verifyEnrollmentPop({ publicKeySpkiPem, enrollmentSignature, challenge, credentialId, platform, principalId }) {
  if (typeof enrollmentSignature !== 'string' || !enrollmentSignature.trim()) return fail(401, 'INVALID_SIGNATURE', 'enrollmentSignature is required for hardware enrollment');
  let sigBuf; try { sigBuf = decodeStrictBase64(enrollmentSignature, 'enrollmentSignature'); } catch (err) { return fail(401, 'INVALID_SIGNATURE', err.message); }
  const msg = Buffer.from(canonicalizeJson({ challenge, credentialId, platform, principalId, schema: 'gild-enroll-v1' }), 'utf8');
  const pubKey = crypto.createPublicKey({ key: publicKeySpkiPem, format: 'pem', type: 'spki' });
  try {
    const valid = pubKey.asymmetricKeyType === 'ed25519' ? (sigBuf.length === 64 && crypto.verify(null, msg, pubKey, sigBuf)) : verifyP256Sig(pubKey, msg, sigBuf);
    return valid ? { ok: true } : fail(401, 'INVALID_SIGNATURE', 'Hardware enrollment proof-of-possession failed');
  } catch { return fail(401, 'INVALID_SIGNATURE', 'Hardware enrollment proof-of-possession failed'); }
}

const parsePemCerts = (raw) => {
  const blocks = (Array.isArray(raw) ? raw.map((s) => String(s || '')).join('\n') : String(raw || '')).match(PEM_CERT_RE) || [];
  const certs = []; for (const blk of blocks) { try { certs.push(new crypto.X509Certificate(blk)); } catch { return []; } } return certs;
};
const parseSingleCert = (raw) => {
  if (typeof raw !== 'string') return null; const t = raw.trim(), b = t.match(PEM_CERT_RE);
  if (!b || b.length !== 1 || b[0].length !== t.length) return null; try { return new crypto.X509Certificate(b[0]); } catch { return null; }
};
const isCertValidAt = (c, nowMs) => { const f = Date.parse(c.validFrom), to = Date.parse(c.validTo); return Number.isFinite(f) && Number.isFinite(to) && f <= nowMs && nowMs < to; };
const certBytesEqual = (a, b) => safeEq(a.raw, b.raw);
const loadTrustedRoots = (trustedRootsPem) => {
  if (trustedRootsPem !== null && trustedRootsPem !== undefined) return parsePemCerts(trustedRootsPem);
  const envPem = String(process.env.GILD_HARDWARE_ATTESTATION_ROOTS_PEM || '').trim(); if (envPem) return parsePemCerts(envPem);
  const envFile = String(process.env.GILD_HARDWARE_ATTESTATION_ROOTS_FILE || '').trim();
  if (!envFile) return []; try { return parsePemCerts(fs.readFileSync(envFile, 'utf8')); } catch { return []; }
};

export function createProductionHardwareAttestationVerifier({ trustedRootsPem = null, appleAppId = null, allowDevAppAttest = false } = {}) {
  return ({ platform, publicKeySpkiPem, challenge, credentialId, attestation } = {}) => {
    const oid = PLATFORM_ATTESTATION_OIDS[platform], fmt = attestation?.format;
    if (!oid || typeof challenge !== 'string' || !challenge || typeof publicKeySpkiPem !== 'string' || !publicKeySpkiPem.trim()) return unattested();
    const roots = loadTrustedRoots(trustedRootsPem); if (!roots.length) return unattested();
    const nowMs = Date.now();
    try {
      if (platform === 'apple_secure_enclave' && fmt === 'apple-appattest') return verifyAppleAppAttestPayload({ attestation, publicKeySpkiPem, challenge, credentialId, roots, nowMs, appleAppId, allowDevAppAttest });
      if (platform === 'apple_secure_enclave' && fmt !== undefined && fmt !== null && fmt !== '') return unattested('unsupported_attestation_format');
      const chainPem = attestation?.certChainPem; if (!Array.isArray(chainPem) || chainPem.length < 2 || chainPem.length > 8) return unattested();
      const chain = chainPem.map((pem) => { const c = parseSingleCert(pem); if (!c || !isCertValidAt(c, nowMs)) throw new Error('invalid_cert'); return c; });
      if (!safeEq(chain[0].publicKey.export({ format: 'der', type: 'spki' }), spkiDer(publicKeySpkiPem.trim()))) return unattested('spki_mismatch');
      const chainErr = verifyCertChain(chain, roots, nowMs); if (chainErr) return unattested(chainErr);
      const chBuf = Buffer.from(challenge, 'utf8'), extnValue = findX509ExtensionValue(chain[0].raw, oid); if (!extnValue) return unattested('missing_attestation_oid');
      return (platform === 'android_keystore' ? verifyAndroidKeyDescription(extnValue, chBuf) : verifyAppleSeExtension(extnValue, chBuf)) ? { ok: true, biometryHardware: true } : unattested('invalid_attestation_extension');
    } catch { return unattested('verification_error'); }
  };
}
const isPidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err?.code !== 'ESRCH'; } };
const rmStaleLockDir = (lp) => { try { for (const f of fs.readdirSync(lp)) if (f === 'owner.json' || (f.startsWith('owner') && f.endsWith('.tmp'))) try { fs.unlinkSync(path.join(lp, f)); } catch {} fs.rmdirSync(lp); } catch {} };
const tryReclaimStaleLock = (lp) => {
  let age, raw, meta; try { age = Date.now() - fs.statSync(lp).mtimeMs; } catch { return; }
  try { raw = fs.readFileSync(path.join(lp, 'owner.json'), 'utf8'); } catch (err) { if (err?.code === 'ENOENT' && age >= 30_000) rmStaleLockDir(lp); return; }
  try { meta = JSON.parse(raw); } catch { return; }
  const { pid, token: tok } = meta || {};
  if (Number.isInteger(pid) && pid > 0 && pid <= 0x7FFFFFFF && typeof tok === 'string' && tok.trim() && pid !== process.pid && age >= 1_000 && !isPidAlive(pid)) rmStaleLockDir(lp);
};
const releaseLockIfOwned = (lp, token) => { try { if (String(JSON.parse(fs.readFileSync(path.join(lp, 'owner.json'), 'utf8'))?.token || '') === token) { try { fs.unlinkSync(path.join(lp, 'owner.json')); } catch {} try { fs.rmdirSync(lp); } catch {} } } catch {} };

export function withRwLock(lockPath, fn) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 2_000, token = crypto.randomBytes(8).toString('hex'), wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      fs.mkdirSync(lockPath, { mode: 0o700 });
      const tmp = path.join(lockPath, `owner.${token}.tmp`), dst = path.join(lockPath, 'owner.json');
      try { fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, tid: 1, token, ts: Date.now() / 1000 }), { encoding: 'utf8', mode: 0o600 }); fs.renameSync(tmp, dst); }
      catch (wErr) { try { fs.unlinkSync(tmp); } catch {} try { fs.rmdirSync(lockPath); } catch {} throw wErr; }
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw new CanvasHttpError(409, 'LOCK_TIMEOUT', `Lock error: ${err?.message || err}`);
      tryReclaimStaleLock(lockPath);
      if (Date.now() >= deadline) throw new CanvasHttpError(409, 'LOCK_TIMEOUT', 'Approval storage lock busy');
      Atomics.wait(wait, 0, 0, 15);
    }
  }
  try { return fn(); } finally { releaseLockIfOwned(lockPath, token); }
}
