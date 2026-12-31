import crypto from 'node:crypto';
import net from 'node:net';
import { computeWsAccept, createAeadChannel, createWsFrameParser } from './rv-protocol.mjs';

function encodeMaskedWs(buf, opcode = 0x2) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || 0);
  const len = data.length;
  let hdr;
  if (len < 126) hdr = Buffer.from([0x80 | opcode, 0x80 | len]);
  else if (len <= 0xffff) { hdr = Buffer.allocUnsafe(4); hdr[0] = 0x80 | opcode; hdr[1] = 0x80 | 126; hdr.writeUInt16BE(len, 2); }
  else { hdr = Buffer.allocUnsafe(10); hdr[0] = 0x80 | opcode; hdr[1] = 0x80 | 127; hdr.writeBigUInt64BE(BigInt(len), 2); }
  const mask = crypto.randomBytes(4);
  const out = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) out[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([hdr, mask, out]);
}

function rankAddrs(addrs) {
  const score = (ip) => (/^192\.168\./.test(ip) || /^10\./.test(ip) ? 0 : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ? 1 : 2);
  return [...new Set((addrs || []).filter((ip) => typeof ip === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith('127.') && !ip.startsWith('169.254.')))].sort((a, b) => score(a) - score(b));
}

function attemptDirect({ targets, port, token, aead, timeoutMs, onPacket, onClose, onError }) {
  return new Promise((resolve, reject) => {
    let settled = false, closed = false, winner = null, pending = targets.length;
    const sockets = new Set();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      for (const s of sockets) { try { s.destroy(); } catch {} }
      reject(new Error(`direct connect timeout (${targets.join(', ')}:${port})`));
    }, timeoutMs);
    timer.unref?.();

    const failOne = (err) => {
      pending -= 1;
      if (!settled && pending <= 0) {
        settled = true; clearTimeout(timer);
        reject(err || new Error('all direct host addresses failed'));
      }
    };

    for (const host of targets) {
      const sock = net.connect({ host, port: Number(port) });
      sockets.add(sock);
      sock.setNoDelay(true);
      let upgraded = false, failed = false, hdrBuf = Buffer.alloc(0), wsKey = '';
      const failSock = (err) => { if (!failed && !upgraded) { failed = true; failOne(err); } };

      sock.on('connect', () => {
        if (settled) { sock.destroy(); return; }
        wsKey = crypto.randomBytes(16).toString('base64');
        sock.write(
          `GET /?token=${encodeURIComponent(token)} HTTP/1.1\r\n`
          + `Host: ${host}:${port}\r\n`
          + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
          + `Sec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        );
      });

      const wsParser = createWsFrameParser(({ opcode, payload }) => {
        if (closed) return;
        if (opcode === 0x8) { closed = true; sock.destroy(); onClose?.(); }
        else if (opcode === 0x9) { try { sock.write(encodeMaskedWs(payload, 0xa)); } catch {} }
        else if (opcode === 0x2) {
          try { onPacket?.(aead.decrypt(payload)); } catch (err) { onError?.(err); }
        }
      });

      sock.on('data', (chunk) => {
        if (!upgraded) {
          hdrBuf = Buffer.concat([hdrBuf, chunk]);
          const idx = hdrBuf.indexOf('\r\n\r\n');
          if (idx < 0) return;
          const head = hdrBuf.subarray(0, idx).toString('latin1');
          const acceptMatch = head.match(/^sec-websocket-accept:\s*([^\r\n]+)/im);
          if (!/^HTTP\/1\.1 101\b/.test(head) || !acceptMatch || acceptMatch[1].trim() !== computeWsAccept(wsKey)) { sock.destroy(); return failSock(new Error(`ws upgrade rejected: ${head.split('\r\n')[0]}`)); }
          if (settled) { sock.destroy(); return; }
          settled = true; upgraded = true; winner = sock; clearTimeout(timer);
          for (const other of sockets) if (other !== sock) { try { other.destroy(); } catch {} }
          const conn = {
            host, port: Number(port),
            send(pktBuf) {
              if (closed || sock.destroyed || !sock.writable) return false;
              try { sock.write(encodeMaskedWs(aead.encrypt(pktBuf), 0x2)); return true; } catch { return false; }
            },
            close() {
              if (closed) return;
              closed = true;
              try { sock.write(encodeMaskedWs(Buffer.alloc(0), 0x8)); } catch {}
              try { sock.end(); } catch {}
              setTimeout(() => { try { sock.destroy(); } catch {} }, 150).unref?.();
            },
          };
          resolve(conn);
          const rest = hdrBuf.subarray(idx + 4);
          hdrBuf = Buffer.alloc(0);
          if (rest.length) { try { wsParser.push(rest); } catch (err) { onError?.(err); conn.close(); } }
          return;
        }
        try { wsParser.push(chunk); } catch (err) { onError?.(err); sock.destroy(); }
      });

      sock.on('error', (err) => { if (!upgraded) failSock(err); else if (!closed) { closed = true; onError?.(err); onClose?.(); } });
      sock.on('close', () => {
        sockets.delete(sock);
        if (!upgraded) failSock(new Error(`closed before upgrade (${host})`));
        else if (sock === winner && !closed) { closed = true; onClose?.(); }
      });
    }
  });
}

export async function connectDirectHost({ addrs, port, token, secret, timeoutMs = 8000, onPacket, onClose, onError, isCancelled }) {
  const targets = rankAddrs(addrs);
  if (!targets.length || !port) throw new Error('no reachable host addresses');
  const aead = createAeadChannel(Buffer.from(String(secret || ''), 'hex'), 1);
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline && !isCancelled?.()) {
    try {
      return await attemptDirect({ targets, port, token, aead, timeoutMs: Math.min(1800, Math.max(400, deadline - Date.now())), onPacket, onClose, onError });
    } catch (err) {
      lastErr = err;
      if (/401|403/.test(String(err?.message || ''))) throw err;
      await new Promise((r) => setTimeout(r, 120));
    }
  }
  throw lastErr || new Error('direct connect timeout');
}
