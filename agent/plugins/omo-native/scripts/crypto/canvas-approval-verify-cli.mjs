/**
 * Stdin/stdout JSON verifier wrapper around `canvas-approval-crypto.mjs` for Python callers.
 */
import {
  buildCanonicalPayload, computeExpectedChallengeB64u, computeReceiptSha256,
  evaluateAssurancePolicy, sha256Hex, verifyApprovalSignature,
} from './canvas-approval-crypto.mjs';

const BOUND_KEYS = ['challengeId', 'workflowKey', 'nodeId', 'checkpointSeq', 'decision', 'actionDigestSha256', 'previewSha256'];
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

function verifyReceipt(req) {
  const r = req.receipt;
  if (!r || typeof r !== 'object') return { ok: false, code: 'INVALID_RECEIPT', error: 'receipt must be an object' };
  let hash;
  try { hash = computeReceiptSha256(r); } catch (err) { return { ok: false, code: 'INVALID_RECEIPT', error: err.message }; }
  if (typeof r.receiptSha256 !== 'string' || r.receiptSha256.toLowerCase() !== hash) {
    return { ok: false, code: 'INVALID_RECEIPT', error: 'receiptSha256 mismatch' };
  }
  const canonical = r.signedPayloadCanonical;
  if (typeof canonical !== 'string' || sha256Hex(canonical) !== String(r.signedPayloadSha256 || '').toLowerCase()) {
    return { ok: false, code: 'INVALID_RECEIPT', error: 'signedPayloadSha256 mismatch' };
  }
  let parsed;
  try { parsed = JSON.parse(canonical); } catch { return { ok: false, code: 'INVALID_RECEIPT', error: 'Invalid signedPayloadCanonical JSON' }; }
  for (const k of BOUND_KEYS) {
    if (parsed[k] !== r[k]) return { ok: false, code: 'INVALID_RECEIPT', error: `Receipt field mismatch: ${k}` };
  }
  const wm = r.webauthnMaterial;
  const biometryOnly = r.platform === 'webauthn' ? undefined : (typeof req.biometryOnly === 'boolean' ? req.biometryOnly : r.assuranceLevel === 'biometric_hardware');
  const origins = Array.isArray(req.expectedOrigins) && req.expectedOrigins.length ? req.expectedOrigins : (wm?.origin ? [wm.origin] : []);
  const vr = verifyApprovalSignature({
    publicKeySpkiPem: r.publicKeySpkiPem, signatureB64: r.signatureB64, payloadCanonical: canonical,
    platform: r.platform, webauthnMaterial: wm, expectedRpId: req.expectedRpId || wm?.rpId, expectedOrigins: origins, biometryOnly,
  });
  if (!vr.ok) return vr;
  if (vr.assuranceLevel !== r.assuranceLevel) return { ok: false, code: 'ASSURANCE_INSUFFICIENT', error: 'Receipt assuranceLevel mismatch' };
  const pol = evaluateAssurancePolicy(vr.assuranceLevel, req.requireBiometricOnly === true);
  return pol.ok ? { ...vr, receiptSha256: hash } : pol;
}

async function main() {
  const major = Number(String(process.versions.node || '0').split('.')[0]);
  if (!Number.isFinite(major) || major < 22) return out({ ok: false, code: 'NODE_VERSION_UNSUPPORTED', error: `Node >= 22 required, got ${process.versions.node}` });
  let req;
  try { req = JSON.parse(await readStdin()); } catch (err) { return out({ ok: false, code: 'INVALID_REQUEST', error: err.message }); }
  if (!req || typeof req !== 'object') return out({ ok: false, code: 'INVALID_REQUEST', error: 'Request must be a JSON object' });
  try {
    if (req.op === 'canonicalize') {
      const canonical = buildCanonicalPayload(req.payload);
      return out({ ok: true, canonical, sha256: sha256Hex(canonical), challengeB64u: computeExpectedChallengeB64u(canonical) });
    }
    if (req.op === 'receipt_hash') return out({ ok: true, receiptSha256: computeReceiptSha256(req.receipt) });
    if (req.op === 'verify') {
      const vr = verifyApprovalSignature(req);
      if (!vr.ok || req.evaluatePolicy === false) return out(vr);
      const pol = evaluateAssurancePolicy(vr.assuranceLevel, req.requireBiometricOnly === true);
      return out(pol.ok ? vr : pol);
    }
    if (req.op === 'verify_receipt') return out(verifyReceipt(req));
    return out({ ok: false, code: 'UNKNOWN_OP', error: `Unknown op: ${String(req.op || '')}` });
  } catch (err) {
    return out({ ok: false, code: 'VERIFIER_ERROR', error: String(err?.message || err) });
  }
}

main().catch((err) => out({ ok: false, code: 'VERIFIER_ERROR', error: String(err?.message || err) }));
