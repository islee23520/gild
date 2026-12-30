import { computeContainRect, mapCanvasPointToNorm } from './remote-view.js';

export const BROWSER_VIEWPORT_W = 1280;
export const BROWSER_VIEWPORT_H = 800;

export { computeContainRect, mapCanvasPointToNorm };

const slugify = (raw) =>
  String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^#+\s*/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);

export const resolveBrowserScope = (insp = null, mode = 'workspace') => {
  const isDori = Boolean(insp?.isDori || String(insp?.address || '').startsWith('dori://'));
  if (mode === 'global' || isDori) {
    return { mode: 'global', scope: 'global', sessionName: 'gild-global', label: '글로벌' };
  }
  const rawWs = insp?.spaceName || insp?.workspace || (insp?.cwd ? String(insp.cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '') || 'workspace';
  const slug = slugify(rawWs) || 'workspace';
  return { mode: 'workspace', scope: `ws:${slug}`, sessionName: `gild-ws-${slug}`, label: `#${slug}` };
};

export const normalizeBrowserUrl = (raw) => {
  const u = String(raw || '').trim();
  if (!u) return '';
  if (/^(?:javascript|file|chrome|edge|about|data):/i.test(u)) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:$|\/)/i.test(u) ? `http://${u}` : `https://${u}`;
};

export const formatBrowserContextForAgent = (state = {}) => {
  const scopeLabel = state.scope === 'global' ? '글로벌 격리 브라우저' : `워크스페이스 공용 브라우저 (${state.scope || 'ws'})`;
  const lines = [
    `[Gild Browser Context · ${scopeLabel}]`,
    `- Session: ${state.sessionName || 'gild-global'} (CLI: \`agent-browser --session ${state.sessionName || 'gild-global'} snapshot -i\`)`,
    `- Mode: ${state.readOnly ? '보기 전용 (Read-Only · 읽기/스냅샷만 허용)' : '제어 허용 (Read/Write · 클릭·입력 가능)'}`,
  ];
  if (state.url) lines.push(`- URL: ${state.url}`);
  if (state.title) lines.push(`- Title: ${state.title}`);
  if (state.cdpUrl) lines.push(`- CDP: ${state.cdpUrl}`);
  if (state.registryPath) lines.push(`- Registry: ${state.registryPath}`);
  if (state.errors && String(state.errors).trim()) {
    lines.push(`- Console Errors:\n${String(state.errors).trim().slice(0, 500)}`);
  }
  if (state.snapshot && String(state.snapshot).trim()) {
    lines.push(`- Interactive ARIA Snapshot:\n\`\`\`\n${String(state.snapshot).trim().slice(0, 1800)}\n\`\`\``);
  }
  return lines.join('\n');
};

export const filterBookmarks = (items = [], query = '') => {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return Array.isArray(items) ? items : [];
  return (Array.isArray(items) ? items : []).filter((b) =>
    `${b?.title || ''} ${b?.url || ''} ${b?.folder || ''}`.toLowerCase().includes(q)
  );
};

const parseBridgeJson = (stdout, stderr) => {
  const raw = String(stdout || '').trim();
  const idx = raw.lastIndexOf('{');
  if (idx >= 0) {
    try { return JSON.parse(raw.slice(idx)); } catch {}
  }
  try { return JSON.parse(raw); } catch {}
  return { ok: false, code: 'parse_error', error: String(stderr || raw || '브라우저 응답 파싱 실패').slice(0, 200) };
};

export const DEFAULT_BROWSER_STATE = (insp) => ({
  scopeMode: insp?.isDori ? 'global' : 'workspace',
  url: '', title: '', cdpUrl: '', sessionName: '', registryPath: '',
  frameRel: '', frameFiles: [], hash: '', width: BROWSER_VIEWPORT_W, height: BROWSER_VIEWPORT_H,
  canvasW: 380, canvasH: 250, readOnly: false, busy: false, error: '',
  snapshot: '', snapOpen: false, bmOpen: false, pinned: [], bmLoaded: false,
  seq: 0, lastScope: '',
});

export const ensureSharedBrowserState = (view, insp, { shared, key }) => {
  const cur = shared?.(key);
  const st = (cur && typeof cur === 'object') ? { ...DEFAULT_BROWSER_STATE(insp), ...cur } : (view.browserState || DEFAULT_BROWSER_STATE(insp));
  view.browserState = st;
  if (st.url && view.browserUrlInput && view.browserUrlInput.value?.() !== st.url && !view._brUrlDirty) {
    view.browserUrlInput.set_value?.(st.url);
  }
  return st;
};

export const publishSharedBrowserState = (view, st, { setShared, key }) => {
  view.browserState = st;
  setShared?.(key, { ...st, frameFiles: [...(st.frameFiles || [])], pinned: [...(st.pinned || [])] });
};

export const cleanupBrowserFrames = async (fs, paths = []) => {
  if (!fs?.unlink) return;
  for (const p of paths) {
    if (!p) continue;
    try { await fs.unlink(p); } catch {}
  }
};

export const runBrowserBridge = async ({ exec, fs, appHomePath = '', payload = {}, seq = 1, isWin = false } = {}) => {
  const base = String(appHomePath || '').replace(/[\\/]+$/, '');
  const script = `${base}/mods/chat-layout/providers/agent_browser_bridge.py`;
  const req = { ...payload };
  let rel = '', absOut = '';
  const needsFrame = ['open', 'frame', 'back', 'forward', 'reload', 'click', 'scroll', 'type', 'press'].includes(req.action);
  if (needsFrame && base) {
    const dir = `${base}/data/chat-layout/browser-frames`;
    try { await fs?.mkdir?.(dir, { recursive: true }); } catch {}
    const safeScope = String(req.scope || 'global').replace(/[^a-z0-9_-]+/gi, '_');
    const file = `${safeScope}-${seq}.png`;
    absOut = `${dir}/${file}`;
    rel = `data/chat-layout/browser-frames/${file}`;
    req.outPath = absOut;
  }
  const pyCmd = isWin ? 'python' : 'python3';
  const res = await exec(pyCmd, ['-B', script, JSON.stringify(req)], { timeout: 30000 });
  const parsed = parseBridgeJson(res?.stdout, res?.stderr);
  if (parsed?.ok && rel) {
    parsed.rel = rel;
    parsed.absOut = absOut;
  }
  return parsed;
};
