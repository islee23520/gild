export const RV_KEYLOCK_CTX = 'RemoteViewKeyLock';
export const RV_UNLOCK_ACTION = 'rv_unlock_keylock';
export const RV_MOD_HIDS = { control: 0xE0, shift: 0xE1, alt: 0xE2, platform: 0xE3 };

export const RV_INTERCEPT_CHORDS = [
  ['ctrl-shift-t', 0x17, 3], ['ctrl-shift-w', 0x1A, 3], ['ctrl-shift-n', 0x11, 3], ['ctrl-shift-b', 0x05, 3],
  ['ctrl-shift-p', 0x13, 3], ['ctrl-shift-k', 0x0E, 3], ['ctrl-shift-o', 0x12, 3], ['ctrl-shift-e', 0x08, 3],
  ['ctrl-shift-x', 0x1B, 3], ['ctrl-shift-z', 0x1D, 3], ['ctrl-shift-i', 0x0C, 3], ['ctrl-shift-/', 0x38, 3],
  ['ctrl-shift-?', 0x38, 3], ['ctrl-shift-\\', 0x31, 3], ['ctrl-shift-|', 0x31, 3], ['ctrl-shift-tab', 0x2B, 3],
  ['ctrl-tab', 0x2B, 2], ['ctrl-pageup', 0x4B, 2], ['ctrl-pagedown', 0x4E, 2], ['ctrl-,', 0x36, 2],
  ['ctrl-=', 0x2E, 2], ['ctrl-+', 0x2E, 3], ['ctrl--', 0x2D, 2], ['ctrl-0', 0x27, 2],
  ['f2', 0x3B, 0], ['shift-f2', 0x3B, 1],
  ['alt-1', 0x1E, 4], ['alt-2', 0x1F, 4], ['alt-3', 0x20, 4], ['alt-4', 0x21, 4], ['alt-5', 0x22, 4],
  ['alt-6', 0x23, 4], ['alt-7', 0x24, 4], ['alt-8', 0x25, 4], ['alt-9', 0x26, 4],
  ['alt-h', 0x0B, 4], ['alt-j', 0x0D, 4], ['alt-k', 0x0E, 4], ['alt-l', 0x0F, 4],
  ['alt-shift-h', 0x0B, 5], ['alt-shift-j', 0x0D, 5], ['alt-shift-k', 0x0E, 5], ['alt-shift-l', 0x0F, 5],
  ['alt-shift-up', 0x52, 5], ['alt-shift-down', 0x51, 5], ['alt-[', 0x2F, 4], ['alt-]', 0x30, 4],
  ['alt-enter', 0x28, 4], ['alt-shift-enter', 0x28, 5], ['alt-escape', 0x29, 4],
  ['alt-m', 0x10, 4], ['alt-v', 0x19, 4], ['alt-shift-v', 0x19, 5],
  ['cmd-e', 0x08, 8], ['cmd-o', 0x12, 8], ['cmd-shift-e', 0x08, 9], ['cmd-i', 0x0C, 8],
  ['cmd-w', 0x1A, 8], ['cmd-t', 0x17, 8], ['cmd-c', 0x06, 8], ['cmd-v', 0x19, 8],
  ['cmd-a', 0x04, 8], ['cmd-z', 0x1D, 8], ['cmd-f', 0x09, 8], ['cmd-s', 0x16, 8],
  ['cmd-r', 0x15, 8], ['cmd-l', 0x0F, 8], ['cmd-space', 0x2C, 8], ['cmd-tab', 0x2B, 8],
];

let keyLockBound = false;

export const swapViewerMods = (mods, swapCmdCtrl = false) => {
  const m = Number(mods) || 0;
  if (!swapCmdCtrl) return m;
  return (m & ~10) | ((m & 2) ? 8 : 0) | ((m & 8) ? 2 : 0);
};

export const buildRemoteKeyLockBindings = () => [
  { keystroke: 'ctrl-shift-l', action: RV_UNLOCK_ACTION, context: RV_KEYLOCK_CTX },
  { keystroke: 'cmd-shift-l', action: RV_UNLOCK_ACTION, context: RV_KEYLOCK_CTX },
  ...RV_INTERCEPT_CHORDS.map(([keystroke], i) => ({ keystroke, action: `rv_pass_${i}`, context: RV_KEYLOCK_CTX })),
];

export const bindRemoteKeyLock = (cx) => {
  if (keyLockBound || typeof cx?.bind_keys !== 'function') return false;
  let ok = 0;
  for (const b of buildRemoteKeyLockBindings()) {
    try { ok += Number(cx.bind_keys([b]) || 0); } catch {}
  }
  keyLockBound = ok > 0;
  return keyLockBound;
};

export const diffModifierEvents = (prev, next, { swapCmdCtrl = false } = {}) => {
  const p = prev || {}, n = next || {}, out = [];
  const norm = {
    control: Boolean(n.control), shift: Boolean(n.shift),
    alt: Boolean(n.alt), platform: Boolean(n.platform || n.meta),
  };
  const mods = swapViewerMods(
    (norm.shift ? 1 : 0) | (norm.control ? 2 : 0) | (norm.alt ? 4 : 0) | (norm.platform ? 8 : 0),
    swapCmdCtrl,
  );
  for (const k of ['control', 'shift', 'alt', 'platform']) {
    if (Boolean(p[k]) === norm[k]) continue;
    const mapped = swapCmdCtrl ? (k === 'control' ? 'platform' : (k === 'platform' ? 'control' : k)) : k;
    out.push({ t: 'key', action: norm[k] ? 'down' : 'up', hid: RV_MOD_HIDS[mapped], mods });
  }
  return { events: out, next: norm };
};

export const attachRemoteKeyLockActions = (el, { onUnlock, onForwardChord }) => {
  let cur = el.on_action(RV_UNLOCK_ACTION, (ev, cx) => onUnlock?.(ev, cx));
  for (let i = 0; i < RV_INTERCEPT_CHORDS.length; i += 1) {
    const [, hid, mods] = RV_INTERCEPT_CHORDS[i];
    cur = cur.on_action(`rv_pass_${i}`, (ev, cx) => onForwardChord?.({ hid, mods }, ev, cx));
  }
  return cur;
};
