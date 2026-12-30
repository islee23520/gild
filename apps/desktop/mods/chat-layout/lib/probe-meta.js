const metaCache = new Map();
const META_TTL_MS = 10_000;

export const parseHcTerminalMeta = (stdout) => {
  const s = String(stdout || '').trim();
  if (!s) return null;
  try {
    const obj = JSON.parse(s);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
};

export const enrichTargetWithHcMeta = async (target, hcFn, { force = false } = {}) => {
  if (!target?.address || target.isDori || target.isRoom || typeof hcFn !== 'function') return target;
  const hasPid = Number(target.fgPid || 0) > 0;
  const hasTitle = Boolean(String(target.statusTitle || target.title || '').trim());
  const hasCwd = Boolean(String(target.cwd || '').trim());
  if (!force && hasPid && hasTitle && hasCwd) return target;
  const now = Date.now();
  const cached = metaCache.get(target.address);
  let meta = (!force && cached && (now - cached.at) < META_TTL_MS) ? cached.meta : null;
  if (!meta) {
    try {
      const res = await hcFn(['get', '--json', target.address]);
      meta = res?.code === 0 ? parseHcTerminalMeta(res.stdout) : null;
      metaCache.set(target.address, { at: now, meta });
      if (metaCache.size > 64) metaCache.delete(metaCache.keys().next().value);
    } catch {
      meta = null;
    }
  }
  if (!meta) return target;
  const fg = meta.foreground && typeof meta.foreground === 'object' ? meta.foreground : {};
  const st = meta.status && typeof meta.status === 'object' ? meta.status : {};
  const fgArgv = Array.isArray(fg.argv) ? fg.argv : (Array.isArray(meta.argv) ? meta.argv : target.fgArgv);
  return {
    ...target,
    cwd: fg.cwd || meta.cwd || target.cwd || '',
    fgPid: Number(fg.pid || target.fgPid || 0) || null,
    fgArgv: fgArgv || null,
    createdMs: Number(meta.created_ms || target.createdMs || 0) || null,
    title: String(meta.title || target.title || '').trim() || null,
    statusTitle: String(st.title || target.statusTitle || '').trim() || null,
    status: typeof meta.status === 'string' ? meta.status : (st.state || target.status || 'idle'),
  };
};
