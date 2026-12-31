import { createCipheriv, createDecipheriv, createHash, hkdfSync } from 'node:crypto';

export const PROTO_VERSION = 1;
export const HEADER_SIZE = 16;
export const MAX_PAYLOAD_LEN = 8 * 1024 * 1024;
export const STDIO_PREFIX = 'RV1:';
export const KEY_FLAG_DOWN = 0x01;
export const KEY_FLAG_REPEAT = 0x02;
export const KEY_FLAG_RELEASE_ALL = 0x08;
export const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const MSG = Object.freeze({
  HELLO: 0x01, STATUS: 0x02,
  VIDEO_H264_KEY: 0x10, VIDEO_H264_DELTA: 0x11, VIDEO_JPEG: 0x12, AUDIO_PCM: 0x13,
  REQ_KEYFRAME: 0x20, STREAM_CTRL: 0x21,
  MOUSE_MOVE: 0x30, MOUSE_BUTTON: 0x31, MOUSE_WHEEL: 0x32, KEY_EVENT: 0x33, TEXT_COMMIT: 0x34,
  IME_STATE: 0x40, IME_SET: 0x41,
  CLIPBOARD_SYNC: 0x50,
  PING: 0x60, PONG: 0x61, CLOSE: 0x7f,
});

const MASK64 = (1n << 64n) - 1n;
const REPLAY_WINDOW = 64n;
const HKDF_SALT = Buffer.from('gild-rv-v1', 'utf8');

function toBuf(input) {
  if (!input) return Buffer.alloc(0);
  if (Buffer.isBuffer(input)) return input;
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return Buffer.from(input);
}

export function encodePacket({ type, flags = 0, seq = 0, tsMs = Date.now() >>> 0, payload }) {
  const body = toBuf(payload);
  if (body.length > MAX_PAYLOAD_LEN) throw new RangeError(`rv payload too large: ${body.length}`);
  const out = Buffer.allocUnsafe(HEADER_SIZE + body.length);
  out.writeUInt8(PROTO_VERSION, 0);
  out.writeUInt8(type & 0xff, 1);
  out.writeUInt16BE(flags & 0xffff, 2);
  out.writeUInt32BE(seq >>> 0, 4);
  out.writeUInt32BE(tsMs >>> 0, 8);
  out.writeUInt32BE(body.length >>> 0, 12);
  if (body.length > 0) body.copy(out, HEADER_SIZE);
  return out;
}

export function decodePacket(buf) {
  const raw = toBuf(buf);
  if (raw.length < HEADER_SIZE) throw new RangeError(`rv packet truncated: ${raw.length}`);
  const ver = raw.readUInt8(0);
  if (ver !== PROTO_VERSION) throw new Error(`unsupported rv protocol version: ${ver}`);
  const payloadLen = raw.readUInt32BE(12);
  if (payloadLen > MAX_PAYLOAD_LEN) throw new RangeError(`rv payloadLen exceeds limit: ${payloadLen}`);
  if (raw.length < HEADER_SIZE + payloadLen) throw new RangeError(`rv payload truncated: ${raw.length - HEADER_SIZE} < ${payloadLen}`);
  return {
    ver, type: raw.readUInt8(1), flags: raw.readUInt16BE(2),
    seq: raw.readUInt32BE(4), tsMs: raw.readUInt32BE(8), payloadLen,
    payload: raw.subarray(HEADER_SIZE, HEADER_SIZE + payloadLen),
  };
}

export function encodeJsonPacket(type, obj, opts = {}) {
  return encodePacket({ ...opts, type, payload: Buffer.from(JSON.stringify(obj ?? {}), 'utf8') });
}

export function decodeJsonPayload(pkt) {
  const raw = pkt && pkt.payload !== undefined ? toBuf(pkt.payload) : toBuf(pkt);
  return raw.length === 0 ? {} : JSON.parse(raw.toString('utf8'));
}

export function encodeStdioFrame(packetBuf) {
  return `${STDIO_PREFIX}${toBuf(packetBuf).toString('base64')}\n`;
}

export function createStdioFraming(onPacket, onError) {
  let carry = '';
  const maxCarry = Math.ceil((MAX_PAYLOAD_LEN + HEADER_SIZE) * 1.4) + 1024;
  return {
    push(chunk) {
      carry += typeof chunk === 'string' ? chunk : toBuf(chunk).toString('utf8');
      if (carry.length > maxCarry) {
        carry = '';
        if (onError) onError(new RangeError('stdio frame buffer overflow'));
        return;
      }
      let idx;
      while ((idx = carry.indexOf('\n')) !== -1) {
        const line = carry.slice(0, idx).replace(/\r$/, '');
        carry = carry.slice(idx + 1);
        if (!line.startsWith(STDIO_PREFIX)) continue;
        try {
          onPacket(decodePacket(Buffer.from(line.slice(STDIO_PREFIX.length), 'base64')));
        } catch (err) {
          if (onError) onError(err);
        }
      }
    },
    reset() { carry = ''; },
  };
}

function makeNonce(dir, seq) {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt8(dir & 0xff, 0);
  nonce.writeBigUInt64BE(seq, 4);
  return nonce;
}

export function createAeadChannel(secretBuf, dirOut = 0) {
  const secret = toBuf(secretBuf);
  if (secret.length === 0) throw new Error('aead secret required');
  const txDir = dirOut ? 1 : 0;
  const rxDir = txDir ^ 1;
  const txKey = Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, Buffer.from(`dir-${txDir}`), 32));
  const rxKey = Buffer.from(hkdfSync('sha256', secret, HKDF_SALT, Buffer.from(`dir-${rxDir}`), 32));
  let txSeq = 0n, seen = false, maxSeq = 0n, windowMask = 0n;

  function canAccept(seq) {
    if (!seen || seq > maxSeq) return true;
    const diff = maxSeq - seq;
    return diff < REPLAY_WINDOW && (windowMask & (1n << diff)) === 0n;
  }

  function recordSeq(seq) {
    if (!seen) { seen = true; maxSeq = seq; windowMask = 1n; return; }
    if (seq > maxSeq) {
      const shift = seq - maxSeq;
      windowMask = shift >= REPLAY_WINDOW ? 1n : (((windowMask << shift) | 1n) & MASK64);
      maxSeq = seq;
    } else {
      windowMask |= 1n << (maxSeq - seq);
    }
  }

  return {
    encrypt(buf) {
      const pt = toBuf(buf);
      const seq = txSeq++;
      const cipher = createCipheriv('aes-256-gcm', txKey, makeNonce(txDir, seq));
      const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
      const tag = cipher.getAuthTag();
      const out = Buffer.allocUnsafe(8 + ct.length + 16);
      out.writeBigUInt64BE(seq, 0);
      ct.copy(out, 8);
      tag.copy(out, 8 + ct.length);
      return out;
    },
    decrypt(buf) {
      const frame = toBuf(buf);
      if (frame.length < 24) throw new RangeError('aead frame too short');
      const seq = frame.readBigUInt64BE(0);
      if (!canAccept(seq)) throw new Error(`aead replay rejected: ${seq}`);
      const decipher = createDecipheriv('aes-256-gcm', rxKey, makeNonce(rxDir, seq));
      decipher.setAuthTag(frame.subarray(frame.length - 16));
      const pt = Buffer.concat([decipher.update(frame.subarray(8, frame.length - 16)), decipher.final()]);
      recordSeq(seq);
      return pt;
    },
  };
}

export function computeWsAccept(key) {
  return createHash('sha1').update(`${String(key || '').trim()}${WS_GUID}`).digest('base64');
}

export function encodeWsFrame(buf, opcode = 0x2) {
  const payload = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : toBuf(buf);
  const len = payload.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.allocUnsafe(2);
    hdr[1] = len;
  } else if (len <= 0xffff) {
    hdr = Buffer.allocUnsafe(4);
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
  } else {
    hdr = Buffer.allocUnsafe(10);
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  hdr[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([hdr, payload]);
}

export function createWsFrameParser(onFrame) {
  let buf = Buffer.alloc(0), fragOp = 0, fragParts = [], fragLen = 0;
  const maxFrame = MAX_PAYLOAD_LEN + 65536;

  return {
    push(chunk) {
      const part = toBuf(chunk);
      if (part.length === 0) return;
      buf = buf.length === 0 ? part : Buffer.concat([buf, part]);
      while (buf.length >= 2) {
        const fin = (buf[0] & 0x80) !== 0, opcode = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f, off = 2;
        if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) {
          if (buf.length < 10) break;
          const bigLen = buf.readBigUInt64BE(2);
          if (bigLen > BigInt(maxFrame)) throw new RangeError('ws frame too large');
          len = Number(bigLen); off = 10;
        }
        if (len > maxFrame) throw new RangeError('ws frame too large');
        const maskLen = masked ? 4 : 0;
        if (buf.length < off + maskLen + len) break;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        off += maskLen;
        const payload = Buffer.from(buf.subarray(off, off + len));
        buf = buf.subarray(off + len);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        if (opcode >= 0x8) onFrame({ opcode, payload, fin: true });
        else if (opcode === 0x0) {
          fragLen += payload.length;
          if (fragLen > maxFrame) throw new RangeError('ws fragmented frame too large');
          fragParts.push(payload);
          if (fin) { onFrame({ opcode: fragOp, payload: Buffer.concat(fragParts), fin: true }); fragOp = 0; fragParts = []; fragLen = 0; }
        } else if (!fin) { fragOp = opcode; fragParts = [payload]; fragLen = payload.length; }
        else onFrame({ opcode, payload, fin: true });
      }
    },
    reset() { buf = Buffer.alloc(0); fragOp = 0; fragParts = []; fragLen = 0; },
  };
}
