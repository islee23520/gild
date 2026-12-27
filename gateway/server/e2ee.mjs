import crypto from 'node:crypto';

export const E2EE_VERSION = 'v1';
const HKDF_INFO = Buffer.from('gonow-e2ee-v1', 'utf8');

// ASN.1 DER prefixes for raw 32-byte X25519 keys (RFC 8410).
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export const generateE2eeKeyPair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const rawPub = spki.subarray(spki.length - 32);
  const rawPriv = pkcs8.subarray(pkcs8.length - 32);
  return {
    pub: rawPub.toString('base64url'),
    priv: rawPriv.toString('base64url'),
  };
};

export const isValidPublicKey = (raw) => {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    return Buffer.from(raw.trim(), 'base64url').length === 32;
  } catch {
    return false;
  }
};

export const computeSafetyCode = (pubB64Url) => {
  const raw = Buffer.from(String(pubB64Url || '').trim(), 'base64url');
  if (raw.length !== 32) return '';
  const hex = crypto.createHash('sha256').update(raw).digest('hex').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
};

const importX25519Public = (pubB64Url) => {
  const raw = Buffer.from(String(pubB64Url || '').trim(), 'base64url');
  if (raw.length !== 32) throw new Error('Invalid X25519 public key length');
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
};

const importX25519Private = (privB64Url) => {
  const raw = Buffer.from(String(privB64Url || '').trim(), 'base64url');
  if (raw.length !== 32) throw new Error('Invalid X25519 private key length');
  return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, raw]), format: 'der', type: 'pkcs8' });
};

export const deriveSharedKey = ({ myPriv, peerPub, hostId = '' }) => {
  const shared = crypto.diffieHellman({
    privateKey: importX25519Private(myPriv),
    publicKey: importX25519Public(peerPub),
  });
  const salt = Buffer.from(String(hostId || 'gonow-host'), 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', shared, salt, HKDF_INFO, 32));
};

export const encryptEnvelope = ({ myPriv, myPub, peerPub, hostId = '', plaintext, aad = '' }) => {
  const key = deriveSharedKey({ myPriv, peerPub, hostId });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const aadBuf = Buffer.from(`${E2EE_VERSION}|${hostId}|${aad}`, 'utf8');
  cipher.setAAD(aadBuf);
  const ptBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(typeof plaintext === 'string' ? plaintext : JSON.stringify(plaintext), 'utf8');
  const ct = Buffer.concat([cipher.update(ptBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    e2ee: E2EE_VERSION,
    pub: myPub,
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ct: ct.toString('base64url'),
  };
};

export const decryptEnvelope = ({ myPriv, hostId = '', envelope, aad = '' }) => {
  if (!isE2eeEnvelope(envelope)) throw new Error('Invalid E2EE envelope');
  const key = deriveSharedKey({ myPriv, peerPub: envelope.pub, hostId });
  const iv = Buffer.from(envelope.iv, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  const ct = Buffer.from(envelope.ct, 'base64url');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Malformed E2EE iv/tag');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(`${E2EE_VERSION}|${hostId}|${aad}`, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
};

export const isE2eeEnvelope = (val) =>
  Boolean(
    val &&
    typeof val === 'object' &&
    val.e2ee === E2EE_VERSION &&
    typeof val.pub === 'string' &&
    typeof val.iv === 'string' &&
    typeof val.tag === 'string' &&
    typeof val.ct === 'string',
  );

// --- gonow-e2ee-v2 (matches core/spec/wire-v2.md & core/spec/e2ee-v2-vectors.json) ---

export const E2EE_V2_VERSION = 'gonow-e2ee-v2';
export const E2EE_V2_DIR_C2H = 0x01;
export const E2EE_V2_DIR_H2C = 0x02;
export const E2EE_V2_BINARY_VERSION = 0x02;
export const E2EE_V2_BINARY_KIND_PTY_DATA = 0x10;
export const E2EE_V2_BINARY_KIND_PTY_CTRL = 0x11;
export const E2EE_V2_REPLAY_WINDOW = 64;
export const E2EE_V2_MAX_MEDIA_CHUNK_BYTES = 65536;
export const E2EE_V2_MAX_MEDIA_TOTAL_BYTES = 8388608;

const V2_ALLOWED_KINDS = new Set(['rpc_req', 'rpc_res', 'sse_event', 'pty_data', 'pty_ctrl', 'media_chunk']);
const ZERO_32 = Buffer.alloc(32, 0);
const U64_MAX = (1n << 64n) - 1n;

const e2eeV2Error = (code, message = code) => {
  const err = new Error(message);
  err.code = code;
  return err;
};

const toRawBytes = (val, expectedLen, code) => {
  let buf;
  if (Buffer.isBuffer(val)) buf = val;
  else if (typeof val === 'string' && val.length > 0) buf = Buffer.from(val.trim(), 'base64url');
  else throw e2eeV2Error(code, `Invalid byte field (${code})`);
  if (expectedLen && buf.length !== expectedLen) {
    throw e2eeV2Error(code, `Expected ${expectedLen} bytes, got ${buf.length}`);
  }
  return buf;
};

const lp = (input) => {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input ?? ''), 'utf8');
  const len = Buffer.allocUnsafe(4);
  len.writeUInt32BE(buf.length, 0);
  return Buffer.concat([len, buf]);
};

const dirToByte = (dir) => {
  if (dir === 'c2h' || dir === E2EE_V2_DIR_C2H) return E2EE_V2_DIR_C2H;
  if (dir === 'h2c' || dir === E2EE_V2_DIR_H2C) return E2EE_V2_DIR_H2C;
  throw e2eeV2Error('invalid_dir', `Invalid direction: ${String(dir)}`);
};

const byteToDir = (b) => {
  if (b === E2EE_V2_DIR_C2H) return 'c2h';
  if (b === E2EE_V2_DIR_H2C) return 'h2c';
  throw e2eeV2Error('invalid_dir', `Invalid direction byte: ${String(b)}`);
};

const toSeqBigInt = (seq) => {
  let s;
  if (typeof seq === 'bigint') s = seq;
  else if (typeof seq === 'number' && Number.isSafeInteger(seq)) s = BigInt(seq);
  else throw e2eeV2Error('invalid_seq', 'Sequence number must be a safe positive integer');
  if (s <= 0n || s > U64_MAX) throw e2eeV2Error('invalid_seq', 'Sequence number out of u64 range');
  return s;
};

const dhChecked = (privB64Url, pubB64Url) => {
  const out = crypto.diffieHellman({
    privateKey: importX25519Private(privB64Url),
    publicKey: importX25519Public(pubB64Url),
  });
  if (crypto.timingSafeEqual(out, ZERO_32)) {
    out.fill(0);
    throw e2eeV2Error('low_order_point', 'Rejected low-order X25519 shared secret');
  }
  return out;
};

export const deriveV2Keys = ({
  hostCoreId,
  deviceId,
  clientIdPub,
  hostIdPub,
  clientEphPub,
  hostEphPub,
  clientNonce,
  hostNonce,
  role,
  myIdPriv,
  myEphPriv,
}) => {
  const cIdRaw = toRawBytes(clientIdPub, 32, 'invalid_client_id_pub');
  const hIdRaw = toRawBytes(hostIdPub, 32, 'invalid_host_id_pub');
  const cEphRaw = toRawBytes(clientEphPub, 32, 'invalid_client_eph_pub');
  const hEphRaw = toRawBytes(hostEphPub, 32, 'invalid_host_eph_pub');
  const cNonceRaw = toRawBytes(clientNonce, 16, 'invalid_client_nonce');
  const hNonceRaw = toRawBytes(hostNonce, 16, 'invalid_host_nonce');
  const sessionIdRaw = Buffer.concat([cNonceRaw, hNonceRaw]);

  let dh1, dh2, dh3;
  if (role === 'client') {
    dh1 = dhChecked(myIdPriv, hostEphPub);
    dh2 = dhChecked(myEphPriv, hostIdPub);
    dh3 = dhChecked(myEphPriv, hostEphPub);
  } else if (role === 'host') {
    dh1 = dhChecked(myEphPriv, clientIdPub);
    dh2 = dhChecked(myIdPriv, clientEphPub);
    dh3 = dhChecked(myEphPriv, clientEphPub);
  } else {
    throw e2eeV2Error('invalid_role', `Expected role 'client' or 'host', got ${String(role)}`);
  }

  const ikm = Buffer.concat([dh1, dh2, dh3]);
  dh1.fill(0); dh2.fill(0); dh3.fill(0);

  const transcript = Buffer.concat([
    lp(hostCoreId), lp(deviceId), cIdRaw, hIdRaw, cEphRaw, hEphRaw,
  ]);
  const salt = crypto.createHash('sha256').update(Buffer.concat([sessionIdRaw, transcript])).digest();
  const infoC2h = Buffer.concat([Buffer.from(`${E2EE_V2_VERSION}|c2h|${hostCoreId}|${deviceId}|`, 'utf8'), sessionIdRaw]);
  const infoH2c = Buffer.concat([Buffer.from(`${E2EE_V2_VERSION}|h2c|${hostCoreId}|${deviceId}|`, 'utf8'), sessionIdRaw]);
  const c2hKey = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, infoC2h, 32));
  const h2cKey = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, infoH2c, 32));
  ikm.fill(0);

  const confirmHost = crypto.createHmac('sha256', h2cKey)
    .update(Buffer.concat([Buffer.from('confirm-host', 'utf8'), sessionIdRaw]))
    .digest('base64url');
  const confirmClient = crypto.createHmac('sha256', c2hKey)
    .update(Buffer.concat([Buffer.from('confirm-client', 'utf8'), sessionIdRaw]))
    .digest('base64url');

  return {
    sessionId: sessionIdRaw.toString('base64url'),
    sessionIdRaw,
    c2hKey,
    h2cKey,
    salt,
    infoC2h,
    infoH2c,
    confirmHost,
    confirmClient,
  };
};

export const verifyV2Confirm = (actualB64Url, expectedB64Url) => {
  if (typeof actualB64Url !== 'string' || typeof expectedB64Url !== 'string') return false;
  const a = Buffer.from(actualB64Url.trim(), 'base64url');
  const b = Buffer.from(expectedB64Url.trim(), 'base64url');
  return a.length === 32 && b.length === 32 && crypto.timingSafeEqual(a, b);
};

export const buildV2Nonce = (dir, seq) => {
  const dirByte = dirToByte(dir);
  const s = toSeqBigInt(seq);
  const out = Buffer.alloc(12, 0);
  out[0] = dirByte;
  out.writeBigUInt64BE(s, 4);
  return out;
};

export const buildV2Aad = ({
  sessionId, hostCoreId, deviceId, dir, seq, kind, streamId,
  chunkIndex, totalChunks, isFinal,
}) => {
  if (!V2_ALLOWED_KINDS.has(kind)) throw e2eeV2Error('invalid_kind', `Invalid kind: ${String(kind)}`);
  const sidRaw = toRawBytes(sessionId, 32, 'invalid_session_id');
  const dirByte = dirToByte(dir);
  const s = toSeqBigInt(seq);
  const seqBuf = Buffer.allocUnsafe(8);
  seqBuf.writeBigUInt64BE(s, 0);
  const base = Buffer.concat([
    lp(E2EE_V2_VERSION),
    sidRaw,
    lp(hostCoreId),
    lp(deviceId),
    Buffer.from([dirByte]),
    seqBuf,
    lp(kind),
    lp(streamId),
  ]);
  if (kind !== 'media_chunk') return base;
  if (!Number.isInteger(totalChunks) || totalChunks < 1) throw e2eeV2Error('invalid_media_chunk', 'totalChunks must be >= 1');
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    throw e2eeV2Error('invalid_media_chunk', 'chunkIndex out of bounds');
  }
  if (typeof isFinal !== 'boolean') throw e2eeV2Error('invalid_media_chunk', 'isFinal must be boolean');
  const tail = Buffer.allocUnsafe(9);
  tail.writeUInt32BE(chunkIndex, 0);
  tail.writeUInt32BE(totalChunks, 4);
  tail[8] = isFinal ? 1 : 0;
  return Buffer.concat([base, tail]);
};

export const createReplayWindow = (windowSize = E2EE_V2_REPLAY_WINDOW) => {
  const winBig = BigInt(windowSize);
  const winMask = (1n << winBig) - 1n;
  let maxSeq = 0n;
  let windowBits = 0n;
  return {
    check(seq) {
      const s = toSeqBigInt(seq);
      if (s <= maxSeq) {
        const diff = maxSeq - s;
        if (diff >= winBig) throw e2eeV2Error('seq_out_of_window', `seq ${s} outside replay window`);
        if (((windowBits >> diff) & 1n) === 1n) throw e2eeV2Error('seq_replayed', `seq ${s} already accepted`);
      }
      return true;
    },
    accept(seq) {
      const s = toSeqBigInt(seq);
      if (s > maxSeq) {
        const shift = s - maxSeq;
        windowBits = shift >= winBig ? 1n : (((windowBits << shift) | 1n) & winMask);
        maxSeq = s;
      } else {
        windowBits |= (1n << (maxSeq - s));
      }
    },
    state: () => ({ maxSeq, windowBits }),
  };
};

export const createSessionIdStore = (maxEntries = 1024) => {
  const seen = new Set();
  return {
    has: (sid) => seen.has(String(sid || '')),
    claim(sid) {
      const key = String(sid || '').trim();
      if (!key) throw e2eeV2Error('invalid_session_id', 'Empty sessionId');
      if (seen.has(key)) throw e2eeV2Error('session_id_reused', 'sessionId already used');
      seen.add(key);
      while (seen.size > maxEntries) seen.delete(seen.values().next().value);
    },
  };
};

export const isE2eeV2Envelope = (val) => {
  if (!val || typeof val !== 'object') return false;
  if (val.v !== E2EE_V2_VERSION) return false;
  if (typeof val.sid !== 'string' || typeof val.streamId !== 'string') return false;
  if (typeof val.ct !== 'string' || typeof val.tag !== 'string') return false;
  if (val.dir !== 'c2h' && val.dir !== 'h2c') return false;
  if (!Number.isSafeInteger(val.seq) || val.seq < 1) return false;
  if (!V2_ALLOWED_KINDS.has(val.kind)) return false;
  if (Buffer.from(val.sid, 'base64url').length !== 32) return false;
  if (Buffer.from(val.tag, 'base64url').length !== 16) return false;
  if (val.kind === 'media_chunk') {
    if (!Number.isInteger(val.totalChunks) || val.totalChunks < 1) return false;
    if (!Number.isInteger(val.chunkIndex) || val.chunkIndex < 0 || val.chunkIndex >= val.totalChunks) return false;
    if (typeof val.isFinal !== 'boolean') return false;
  }
  return true;
};

export const isE2eeV2Handshake = (val) => Boolean(
  val && typeof val === 'object' && val.v === E2EE_V2_VERSION &&
  (val.type === 'e2ee_hello' || val.type === 'e2ee_hello_ack'),
);

export const classifyRelayEnvelope = (val) => {
  if (isE2eeV2Envelope(val)) return 'v2';
  if (isE2eeEnvelope(val) || (val && typeof val === 'object' && val.v === 'v1')) return 'v1';
  return 'invalid';
};

export const encryptV2Envelope = ({
  key, sessionId, hostCoreId, deviceId, dir, seq, kind, streamId, plaintext,
  chunkIndex, totalChunks, isFinal,
}) => {
  const keyBuf = toRawBytes(key, 32, 'invalid_key');
  const sidRaw = toRawBytes(sessionId, 32, 'invalid_session_id');
  const s = toSeqBigInt(seq);
  const ptBuf = Buffer.isBuffer(plaintext)
    ? plaintext
    : Buffer.from(typeof plaintext === 'string' ? plaintext : JSON.stringify(plaintext), 'utf8');
  if (kind === 'media_chunk') {
    if (ptBuf.length > E2EE_V2_MAX_MEDIA_CHUNK_BYTES) {
      throw e2eeV2Error('media_chunk_too_large', `media chunk exceeds ${E2EE_V2_MAX_MEDIA_CHUNK_BYTES} bytes`);
    }
    if (isFinal !== (chunkIndex === totalChunks - 1)) {
      throw e2eeV2Error('invalid_media_chunk', 'isFinal mismatch');
    }
  }
  const nonce = buildV2Nonce(dir, s);
  const aad = buildV2Aad({ sessionId: sidRaw, hostCoreId, deviceId, dir, seq: s, kind, streamId, chunkIndex, totalChunks, isFinal });
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, nonce);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(ptBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  const env = {
    v: E2EE_V2_VERSION,
    sid: sidRaw.toString('base64url'),
    dir: byteToDir(dirToByte(dir)),
    seq: Number(s),
    kind,
    streamId,
    ct: ct.toString('base64url'),
    tag: tag.toString('base64url'),
  };
  if (kind === 'media_chunk') {
    env.chunkIndex = chunkIndex;
    env.totalChunks = totalChunks;
    env.isFinal = isFinal;
  }
  return env;
};

export const decryptV2Envelope = ({
  key, sessionId = null, hostCoreId, deviceId, envelope,
  replayWindow = null, expectedDir = null, expectedKind = null, isRevoked = null,
}) => {
  if (typeof isRevoked === 'function' && isRevoked()) {
    throw e2eeV2Error('revoked', 'Peer device or host is revoked');
  }
  if (!isE2eeV2Envelope(envelope)) throw e2eeV2Error('invalid_envelope', 'Invalid gonow-e2ee-v2 envelope');
  const sidRaw = toRawBytes(envelope.sid, 32, 'invalid_session_id');
  if (sessionId !== null) {
    const wantSid = toRawBytes(sessionId, 32, 'invalid_session_id');
    if (!crypto.timingSafeEqual(sidRaw, wantSid)) throw e2eeV2Error('session_id_mismatch', 'Session ID mismatch');
  }
  if (expectedDir && envelope.dir !== expectedDir) throw e2eeV2Error('invalid_dir', 'Unexpected envelope direction');
  if (expectedKind && envelope.kind !== expectedKind) throw e2eeV2Error('invalid_kind', 'Unexpected envelope kind');
  if (replayWindow) replayWindow.check(envelope.seq);

  const keyBuf = toRawBytes(key, 32, 'invalid_key');
  const tag = toRawBytes(envelope.tag, 16, 'invalid_tag');
  const ct = Buffer.from(envelope.ct, 'base64url');
  if (envelope.kind === 'media_chunk' && ct.length > E2EE_V2_MAX_MEDIA_CHUNK_BYTES) {
    throw e2eeV2Error('media_chunk_too_large', `media chunk exceeds ${E2EE_V2_MAX_MEDIA_CHUNK_BYTES} bytes`);
  }
  const nonce = buildV2Nonce(envelope.dir, envelope.seq);
  const aad = buildV2Aad({
    sessionId: sidRaw, hostCoreId, deviceId, dir: envelope.dir, seq: envelope.seq,
    kind: envelope.kind, streamId: envelope.streamId,
    chunkIndex: envelope.chunkIndex, totalChunks: envelope.totalChunks, isFinal: envelope.isFinal,
  });
  let pt;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, nonce);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw e2eeV2Error('auth_failed', 'AES-256-GCM authentication failed');
  }
  if (replayWindow) replayWindow.accept(envelope.seq);
  return pt;
};

export const encodeV2BinaryFrame = ({ dir, kind, seq, sessionId, streamId, ct, tag }) => {
  const dirByte = dirToByte(dir);
  const kindByte = kind === 'pty_data' || kind === E2EE_V2_BINARY_KIND_PTY_DATA
    ? E2EE_V2_BINARY_KIND_PTY_DATA
    : (kind === 'pty_ctrl' || kind === E2EE_V2_BINARY_KIND_PTY_CTRL ? E2EE_V2_BINARY_KIND_PTY_CTRL : null);
  if (kindByte === null) throw e2eeV2Error('invalid_kind', 'Binary frame supports only pty_data or pty_ctrl');
  const s = toSeqBigInt(seq);
  const sidRaw = toRawBytes(sessionId, 32, 'invalid_session_id');
  const streamBuf = Buffer.from(String(streamId ?? ''), 'utf8');
  if (streamBuf.length > 0xffff) throw e2eeV2Error('invalid_stream_id', 'streamId too long');
  const ctBuf = Buffer.isBuffer(ct) ? ct : Buffer.from(String(ct || ''), 'base64url');
  const tagBuf = toRawBytes(tag, 16, 'invalid_tag');
  const hdr = Buffer.allocUnsafe(11);
  hdr[0] = E2EE_V2_BINARY_VERSION;
  hdr[1] = dirByte;
  hdr[2] = kindByte;
  hdr.writeBigUInt64BE(s, 3);
  const sidLenBuf = Buffer.allocUnsafe(2);
  sidLenBuf.writeUInt16BE(streamBuf.length, 0);
  const ctLenBuf = Buffer.allocUnsafe(4);
  ctLenBuf.writeUInt32BE(ctBuf.length, 0);
  return Buffer.concat([hdr, sidRaw, sidLenBuf, streamBuf, ctLenBuf, ctBuf, tagBuf]);
};

export const isE2eeV2BinaryFrame = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 65) return false;
  if (buf[0] !== E2EE_V2_BINARY_VERSION) return false;
  if (buf[1] !== E2EE_V2_DIR_C2H && buf[1] !== E2EE_V2_DIR_H2C) return false;
  if (buf[2] !== E2EE_V2_BINARY_KIND_PTY_DATA && buf[2] !== E2EE_V2_BINARY_KIND_PTY_CTRL) return false;
  const streamLen = buf.readUInt16BE(43);
  const ctLenOff = 45 + streamLen;
  if (buf.length < ctLenOff + 4 + 16) return false;
  const ctLen = buf.readUInt32BE(ctLenOff);
  return buf.length === ctLenOff + 4 + ctLen + 16;
};

export const decodeV2BinaryFrame = (buf) => {
  if (!isE2eeV2BinaryFrame(buf)) throw e2eeV2Error('invalid_binary_frame', 'Malformed gonow-e2ee-v2 binary frame');
  const dir = byteToDir(buf[1]);
  const kind = buf[2] === E2EE_V2_BINARY_KIND_PTY_DATA ? 'pty_data' : 'pty_ctrl';
  const seq = buf.readBigUInt64BE(3);
  const sessionIdRaw = Buffer.from(buf.subarray(11, 43));
  const streamLen = buf.readUInt16BE(43);
  const streamId = buf.subarray(45, 45 + streamLen).toString('utf8');
  const ctLenOff = 45 + streamLen;
  const ctLen = buf.readUInt32BE(ctLenOff);
  const ct = Buffer.from(buf.subarray(ctLenOff + 4, ctLenOff + 4 + ctLen));
  const tag = Buffer.from(buf.subarray(ctLenOff + 4 + ctLen, ctLenOff + 4 + ctLen + 16));
  return {
    v: E2EE_V2_VERSION,
    sid: sessionIdRaw.toString('base64url'),
    sessionIdRaw,
    dir,
    seq: Number(seq),
    kind,
    streamId,
    ct: ct.toString('base64url'),
    ctRaw: ct,
    tag: tag.toString('base64url'),
    tagRaw: tag,
  };
};
