export const createWebAudioPlayer = () => {
  let ctx = null, nextAt = 0, muted = false, disposed = false;

  const ensure = () => {
    if (disposed || muted) return null;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) { try { ctx = new AC({ sampleRate: 48000 }); } catch { ctx = new AC(); } }
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch {} }
    return ctx;
  };

  const push = (bytes) => {
    if (disposed || muted || !bytes || bytes.byteLength < 4) return;
    const c = ensure();
    if (!c || c.state !== 'running') return;
    const frames = (bytes.byteLength / 4) | 0;
    if (frames <= 0) return;
    const buf = c.createBuffer(2, frames, 48000);
    const chL = buf.getChannelData(0), chR = buf.getChannelData(1);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, frames * 4);
    for (let i = 0; i < frames; i += 1) {
      chL[i] = dv.getInt16(i * 4, true) / 32768;
      chR[i] = dv.getInt16(i * 4 + 2, true) / 32768;
    }
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);
    const now = c.currentTime;
    if (nextAt < now + 0.01 || nextAt > now + 0.22) nextAt = now + 0.03;
    try { src.start(nextAt); } catch {}
    nextAt += frames / 48000;
  };

  return {
    unlock: () => { ensure(); },
    push,
    setMuted: (m) => { muted = Boolean(m); if (muted) nextAt = 0; else ensure(); },
    dispose: () => { disposed = true; try { ctx?.close?.(); } catch {} ctx = null; },
  };
};
