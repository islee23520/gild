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
