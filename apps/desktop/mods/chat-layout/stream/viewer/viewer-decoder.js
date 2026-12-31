const VIDEO_HDR_LEN = 8;
const DEFAULT_AVC_CODEC = 'avc1.420028';
const KEYFRAME_THROTTLE_MS = 800;
const MAX_DECODE_QUEUE = 6;

const hex2 = (n) => (n & 0xff).toString(16).padStart(2, '0');

export const parseVideoPayload = (bytes) => {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (buf.byteLength < VIDEO_HDR_LEN) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return {
    width: view.getUint16(0, false), height: view.getUint16(2, false),
    displayIdx: view.getUint8(4), fpsOrQuality: view.getUint8(5),
    data: buf.subarray(VIDEO_HDR_LEN),
  };
};

export const splitAnnexB = (bytes) => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const starts = [];
  for (let i = 0; i + 3 < b.byteLength; i += 1) {
    if (b[i] === 0 && b[i + 1] === 0) {
      if (b[i + 2] === 1) { starts.push([i, i + 3]); i += 2; }
      else if (b[i + 2] === 0 && b[i + 3] === 1) { starts.push([i, i + 4]); i += 3; }
    }
  }
  if (!starts.length) return b.byteLength ? [b] : [];
  const out = [];
  for (let k = 0; k < starts.length; k += 1) {
    const end = k + 1 < starts.length ? starts[k + 1][0] : b.byteLength;
    if (end > starts[k][1]) out.push(b.subarray(starts[k][1], end));
  }
  return out;
};

export const buildAvcC = (sps, pps) => {
  if (!sps || sps.byteLength < 4 || !pps || !pps.byteLength) return null;
  const out = new Uint8Array(11 + sps.byteLength + pps.byteLength);
  out[0] = 1; out[1] = sps[1]; out[2] = sps[2]; out[3] = sps[3]; out[4] = 0xff; out[5] = 0xe1;
  out[6] = (sps.byteLength >> 8) & 0xff; out[7] = sps.byteLength & 0xff;
  out.set(sps, 8);
  const po = 8 + sps.byteLength;
  out[po] = 1; out[po + 1] = (pps.byteLength >> 8) & 0xff; out[po + 2] = pps.byteLength & 0xff;
  out.set(pps, po + 3);
  return out;
};

export const annexBToAvcc = (nalus) => {
  const vcl = nalus.filter((n) => { const t = n[0] & 0x1f; return t !== 7 && t !== 8 && t !== 9; });
  const list = vcl.length ? vcl : nalus;
  let total = 0;
  for (const n of list) total += 4 + n.byteLength;
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  let off = 0;
  for (const n of list) { dv.setUint32(off, n.byteLength, false); out.set(n, off + 4); off += 4 + n.byteLength; }
  return out;
};

export const extractH264Codec = (annexB) => {
  const sps = splitAnnexB(annexB).find((n) => n.byteLength >= 4 && (n[0] & 0x1f) === 7);
  return sps ? `avc1.${hex2(sps[1])}${hex2(sps[2])}${hex2(sps[3])}` : DEFAULT_AVC_CODEC;
};

const drawBlobFallback = (blob, canvas, ctx, onFrame, meta) => new Promise((resolve) => {
  const url = URL.createObjectURL(blob), img = new Image();
  const done = () => { URL.revokeObjectURL(url); resolve(); };
  img.onload = () => {
    const w = Math.max(1, (img.naturalWidth || meta.width || 1280) | 0), h = Math.max(1, (img.naturalHeight || meta.height || 720) | 0);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);
    onFrame?.({ width: canvas.width, height: canvas.height, encoder: 'JPEG' });
    done();
  };
  img.onerror = done;
  img.src = url;
});

export const createVideoDecoder = ({ canvas, onFrame, onCodec, onNeedKeyframe, onNeedJpegFallback, onError }) => {
  const ctx = canvas.getContext('2d', { alpha: false });
  let decoder = null, configuredCodec = '', avcDesc = null, waitingKey = true, lastKeyReq = 0, lastTsUs = 0;
  let lastW = 0, lastH = 0, encoderName = '', disposed = false, jpegBusy = false, jpegPending = null, fallbackTried = false, swFailed = false;

  const ensureSize = (w, h) => {
    const rw = Math.max(1, w | 0), rh = Math.max(1, h | 0);
    if (canvas.width !== rw || canvas.height !== rh) { canvas.width = rw; canvas.height = rh; }
    lastW = rw; lastH = rh;
  };
  const requestKey = () => { const now = performance.now(); if (now - lastKeyReq < KEYFRAME_THROTTLE_MS) return; lastKeyReq = now; onNeedKeyframe?.(); };
  const closeDecoder = () => { if (!decoder) return; const prev = decoder; decoder = null; configuredCodec = ''; try { if (prev.state !== 'closed') prev.close(); } catch {} };

  const configureDecoder = (codec, hw = 'prefer-hardware', desc = avcDesc) => {
    if (typeof VideoDecoder !== 'function') { onNeedJpegFallback?.('no_webcodecs'); return false; }
    closeDecoder();
    const next = new VideoDecoder({
      output: (frame) => {
        if (disposed) { frame.close(); return; }
        ensureSize(frame.displayWidth || lastW || 1280, frame.displayHeight || lastH || 720);
        ctx?.drawImage(frame, 0, 0, canvas.width, canvas.height);
        frame.close();
        onFrame?.({ width: canvas.width, height: canvas.height, encoder: encoderName || 'H.264' });
      },
      error: (err) => {
        if (disposed) return;
        closeDecoder(); waitingKey = true;
        if (!fallbackTried && hw === 'prefer-hardware') { fallbackTried = true; configureDecoder(codec || DEFAULT_AVC_CODEC, 'no-preference', desc); }
        else { swFailed = true; onNeedJpegFallback?.('decode_failed'); onError?.(`H.264 디코더 전환(JPEG): ${err?.message || err}`); }
        requestKey();
      },
    });
    try {
      next.configure({ codec: codec || DEFAULT_AVC_CODEC, hardwareAcceleration: hw, optimizeForLatency: true, ...(desc ? { description: desc } : {}) });
      decoder = next; configuredCodec = codec || DEFAULT_AVC_CODEC;
      encoderName = hw === 'prefer-hardware' ? 'H.264 HW' : 'H.264 SW';
      waitingKey = true; onCodec?.(configuredCodec, encoderName); return true;
    } catch (err) {
      try { next.close(); } catch {}
      if (hw === 'prefer-hardware') { fallbackTried = true; return configureDecoder(codec || DEFAULT_AVC_CODEC, 'no-preference', desc); }
      swFailed = true; onNeedJpegFallback?.('configure_failed');
      onError?.(`H.264 코덱 전환(JPEG): ${err?.message || err}`); return false;
    }
  };

  const decodeH264 = (payloadBytes, isKey) => {
    if (disposed || swFailed) return false;
    if (typeof VideoDecoder !== 'function') { onNeedJpegFallback?.('no_webcodecs'); return false; }
    const meta = parseVideoPayload(payloadBytes);
    if (!meta || meta.data.byteLength === 0) return false;
    if (meta.width > 0 && meta.height > 0) { lastW = meta.width; lastH = meta.height; }
    const nalus = splitAnnexB(meta.data);
    if (isKey) {
      const sps = nalus.find((n) => n.byteLength >= 4 && (n[0] & 0x1f) === 7);
      const pps = nalus.find((n) => n.byteLength >= 1 && (n[0] & 0x1f) === 8);
      const desc = buildAvcC(sps, pps);
      const codec = sps ? `avc1.${hex2(sps[1])}${hex2(sps[2])}${hex2(sps[3])}` : DEFAULT_AVC_CODEC;
      if (!decoder || decoder.state === 'closed' || codec !== configuredCodec || (desc && !avcDesc)) {
        avcDesc = desc || avcDesc; fallbackTried = false;
        if (!configureDecoder(codec, 'prefer-hardware', avcDesc)) return false;
      }
      waitingKey = false;
    } else if (waitingKey || !decoder || decoder.state !== 'configured') {
      requestKey(); return false;
    } else if (decoder.decodeQueueSize > MAX_DECODE_QUEUE) {
      waitingKey = true; requestKey(); return false;
    }
    const chunkData = avcDesc ? annexBToAvcc(nalus) : meta.data;
    if (!chunkData.byteLength) return false;
    const nowUs = Math.round(performance.now() * 1000);
    lastTsUs = nowUs > lastTsUs ? nowUs : lastTsUs + 1;
    try {
      decoder.decode(new EncodedVideoChunk({ type: isKey ? 'key' : 'delta', timestamp: lastTsUs, data: chunkData }));
      return true;
    } catch { waitingKey = true; requestKey(); return false; }
  };

  const pumpJpeg = async () => {
    if (jpegBusy || !jpegPending || disposed) return;
    jpegBusy = true; const meta = jpegPending; jpegPending = null;
    const blob = new Blob([meta.data], { type: 'image/jpeg' });
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(blob);
        if (disposed) { bmp.close(); return; }
        ensureSize(bmp.width || meta.width, bmp.height || meta.height);
        ctx?.drawImage(bmp, 0, 0, canvas.width, canvas.height); bmp.close();
        onFrame?.({ width: canvas.width, height: canvas.height, encoder: 'JPEG' });
      } else await drawBlobFallback(blob, canvas, ctx, onFrame, meta);
    } catch { try { await drawBlobFallback(blob, canvas, ctx, onFrame, meta); } catch {} } finally {
      jpegBusy = false; if (jpegPending && !disposed) pumpJpeg();
    }
  };

  const decodeJpeg = (payloadBytes) => {
    if (disposed) return false;
    const meta = parseVideoPayload(payloadBytes);
    if (!meta || meta.data.byteLength === 0) return false;
    jpegPending = meta; pumpJpeg(); return true;
  };
  const reset = () => { closeDecoder(); avcDesc = null; swFailed = false; waitingKey = true; jpegPending = null; };
  const dispose = () => { disposed = true; reset(); };
  return { decodeH264, decodeJpeg, reset, dispose, getSize: () => ({ width: lastW, height: lastH }) };
};
