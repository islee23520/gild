import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const SUBMAP = 'gild-rv-lock';
const DEFINE_LUA = `eval hl.define_submap("${SUBMAP}", function() hl.bind("CTRL + ALT + ESCAPE", function() hl.dispatch(hl.dsp.submap("reset")) end) end)`;
const ENTER_LUA = `eval hl.dispatch(hl.dsp.submap("${SUBMAP}"))`;
const RESET_LUA = 'eval hl.dispatch(hl.dsp.submap("reset"))';

const findHyprSocket = () => {
  if (process.platform !== 'linux') return '';
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const rt = process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`;
  const sig = String(process.env.HYPRLAND_INSTANCE_SIGNATURE || '').trim();
  if (sig) {
    const sp = path.join(rt, 'hypr', sig, '.socket.sock');
    if (fs.existsSync(sp)) return sp;
  }
  try {
    const dir = path.join(rt, 'hypr');
    const ents = fs.readdirSync(dir).map((name) => {
      const sp = path.join(dir, name, '.socket.sock');
      try { return { sp, mtime: fs.statSync(sp).mtimeMs }; } catch { return null; }
    }).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
    return ents[0]?.sp || '';
  } catch { return ''; }
};

const hyprSend = (sockPath, cmd, timeoutMs = 250) => new Promise((resolve) => {
  if (!sockPath) return resolve('');
  let out = '', done = false;
  const finish = (v) => { if (done) return; done = true; clearTimeout(t); try { s.destroy(); } catch {} resolve(v); };
  const s = net.createConnection(sockPath);
  const t = setTimeout(() => finish(out), timeoutMs);
  t.unref?.();
  s.on('connect', () => { try { s.write(cmd); } catch { finish(''); } });
  s.on('data', (c) => { out += c.toString('utf8'); });
  s.on('end', () => finish(out));
  s.on('error', () => finish(''));
});

const resetSyncFallback = (sockPath) => {
  if (!sockPath || process.platform !== 'linux') return;
  const sig = path.basename(path.dirname(sockPath));
  const rt = path.dirname(path.dirname(path.dirname(sockPath)));
  const env = { ...process.env, XDG_RUNTIME_DIR: rt, HYPRLAND_INSTANCE_SIGNATURE: sig };
  try {
    const r = spawnSync('hyprctl', ['eval', 'hl.dispatch(hl.dsp.submap("reset"))'], { env, timeout: 400, stdio: 'ignore' });
    if (r.status !== 0) spawnSync('hyprctl', ['dispatch', 'submap', 'reset'], { env, timeout: 400, stdio: 'ignore' });
  } catch {}
};

export const createCompositorKeyLock = ({ onUnlocked } = {}) => {
  const noop = { setLocked: () => false, heartbeat: () => {}, isLocked: () => false, stop: () => {} };
  if (process.platform !== 'linux') return noop;
  let locked = false, winAddr = '', lastHb = 0, watchTimer = null, sock = '', submapDefined = false;

  const unlock = async (notify = false) => {
    clearInterval(watchTimer); watchTimer = null;
    const wasLocked = locked;
    locked = false; winAddr = '';
    const sp = sock || findHyprSocket();
    if (sp && wasLocked) {
      const r = await hyprSend(sp, RESET_LUA);
      if (!r.startsWith('ok')) await hyprSend(sp, 'dispatch submap reset');
    }
    if (notify && wasLocked && typeof onUnlocked === 'function') onUnlocked();
  };

  const pollGuard = async () => {
    if (!locked) return;
    if ((Date.now() - lastHb) > 5000) return unlock(true);
    const sp = sock || findHyprSocket();
    if (!sp) return unlock(true);
    const sm = (await hyprSend(sp, 'submap')).trim();
    if (!sm || sm === 'default') return unlock(true);
    if (winAddr) {
      try {
        const aw = JSON.parse(await hyprSend(sp, 'j/activewindow') || '{}');
        if (aw?.address && aw.address !== winAddr) return unlock(true);
      } catch {}
    }
  };

  const setLocked = async (next) => {
    if (!next) { await unlock(false); return false; }
    sock = findHyprSocket();
    if (!sock) return false;
    try { const aw = JSON.parse(await hyprSend(sock, 'j/activewindow') || '{}'); winAddr = String(aw?.address || ''); } catch { winAddr = ''; }
    if (!submapDefined) {
      const defRes = await hyprSend(sock, DEFINE_LUA);
      if (defRes.startsWith('ok')) submapDefined = true;
    }
    let ent = await hyprSend(sock, ENTER_LUA);
    if (!ent.startsWith('ok')) ent = await hyprSend(sock, `dispatch submap ${SUBMAP}`);
    if (!ent.startsWith('ok')) return false;
    locked = true; lastHb = Date.now();
    clearInterval(watchTimer);
    watchTimer = setInterval(() => { pollGuard().catch(() => {}); }, 450);
    watchTimer.unref?.();
    return true;
  };

  const onExit = () => { if (locked) { locked = false; resetSyncFallback(sock || findHyprSocket()); } };
  process.on('exit', onExit);

  return {
    setLocked,
    heartbeat: () => { lastHb = Date.now(); },
    isLocked: () => locked,
    stop: () => {
      clearInterval(watchTimer); watchTimer = null;
      process.off('exit', onExit);
      if (locked) { locked = false; winAddr = ''; resetSyncFallback(sock || findHyprSocket()); }
    },
  };
};
