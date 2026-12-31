import { applyGilddThemeTokens } from './theme-tokens.js';

export type GilddEnv = Record<string, string | undefined>;
export type FetchInit = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array };
export type FetchResp = { ok?: boolean; status?: number; json?: () => Promise<unknown>; text?: () => Promise<string> };
export type FetchLike = (url: string, init?: FetchInit) => Promise<FetchResp>;
export type WsSocketLike = { read: () => Promise<string | Uint8Array | null>; close?: () => Promise<void> };
export type WsConnectLike = (url: string, opts?: Record<string, unknown>) => Promise<WsSocketLike>;
export type GilddRequestOpts = { baseUrl?: string; env?: GilddEnv; fetchFn?: FetchLike };
export type RenderPromptPayload = { status?: string; rawScreen?: string };
export type RenderedBlock =
  | { type: 'markdown'; wrapped: string }
  | { type: 'code' | 'structure'; lang: string; code: string; codeW: number; shown: string[]; omittedLines: number }
  | { type: 'table'; aligns: string[]; widths: number[]; totalW: number; headerCells: string[]; bodyRows: string[][]; headerTokens: unknown[]; bodyTokens: unknown[]; omittedRows: number; rawMarkdown: string };
export type GilddWsHandle = { connected: boolean; fallback: boolean; reason: string | null; isConnected: () => boolean; done: Promise<void>; close: () => Promise<void> };
export type GilddEventHandlers = {
  applyTheme?: boolean; onEvent?: (ev: Record<string, unknown>) => void;
  onThemeChanged?: (ev: Record<string, unknown>, res: { applied: boolean; tokens?: unknown }) => void;
  onDisconnect?: (info: { reason: string; fallback: boolean }) => void; onResync?: (ev: Record<string, unknown>) => void;
};
type RuntimeGlobals = { process?: { env?: GilddEnv }; fetch?: FetchLike; TextDecoder?: new (label?: string) => { decode(input: Uint8Array): string } };

export const DEFAULT_GILDD_URL = 'http://127.0.0.1:8787';
export const GILDD_THEME_KEY = 'chat-layout.gildd-theme';
export const GILDD_STATUS_KEY = 'chat-layout.gildd-status';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const BACKOFF_STEPS_MS = [5000, 10000, 30000, 60000];
const NOOP_WS = (reason: string): GilddWsHandle => ({ connected: false, fallback: true, reason, isConnected: () => false, done: Promise.resolve(), close: async () => {} });
const globals = () => globalThis as unknown as RuntimeGlobals;
const readEnv = (env?: GilddEnv): GilddEnv => (env && typeof env === 'object' ? env : (globals().process?.env || {}));

export const isGilddEnabled = (env?: GilddEnv): boolean => {
  const raw = readEnv(env).GILDD_ENABLED;
  if (raw == null || raw === '') return true;
  return !['0', 'false', 'off', 'no'].includes(String(raw).trim().toLowerCase());
};

export const resolveGilddUrl = (baseUrl?: string, env?: GilddEnv): string | null => {
  const raw = String(baseUrl || readEnv(env).GILDD_URL || DEFAULT_GILDD_URL).trim();
  const m = /^(https?):\/\/(\[::1\]|[^/:?#]+)(?::(\d+))?(?:\/.*)?$/i.exec(raw);
  if (!m || !LOOPBACK_HOSTS.has(m[2].toLowerCase())) return null;
  return `${m[1].toLowerCase()}://${m[2].toLowerCase()}${m[3] ? `:${m[3]}` : ''}`;
};

export const toEventsWsUrl = (baseUrl?: string, lastEventId: string | number = ''): string | null => {
  const clean = resolveGilddUrl(baseUrl);
  if (!clean) return null;
  const wsBase = clean.replace(/^http/i, (s) => (s.toLowerCase() === 'https' ? 'wss' : 'ws'));
  return `${wsBase}/api/events/ws${lastEventId ? `?lastEventId=${encodeURIComponent(String(lastEventId))}` : ''}`;
};

const loadDefaultWsConnect = async (): Promise<WsConnectLike | null> => {
  try {
    const mod = await import('websocket');
    if (typeof mod?.WebSocket?.connect === 'function') return (url, opts) => mod.WebSocket.connect(url, opts);
  } catch {}
  return null;
};

const decodeFrameText = (frame: unknown): string => {
  if (typeof frame === 'string') return frame;
  if (!(frame instanceof Uint8Array)) return '';
  const Dec = globals().TextDecoder;
  if (typeof Dec === 'function') return new Dec('utf-8').decode(frame);
  let out = '';
  for (let i = 0; i < frame.length; i += 1) out += String.fromCharCode(frame[i]);
  return out;
};

const fetchJson = async (url: string, fetchFn?: FetchLike, init: FetchInit = { method: 'GET' }) => {
  const fn = fetchFn || (typeof globals().fetch === 'function' ? globals().fetch : null);
  if (typeof fn !== 'function') return { ok: false, status: 0, data: null as Record<string, unknown> | null, error: 'fetch_unavailable' };
  try {
    const res = await fn(url, init);
    const status = Number(res?.status || 0);
    if (!res?.ok) return { ok: false, status, data: null as Record<string, unknown> | null, error: `http_${status || 'error'}` };
    const data = (typeof res.json === 'function' ? await res.json() : JSON.parse(await res.text())) as Record<string, unknown>;
    return { ok: true, status, data, error: null as string | null };
  } catch (err) {
    return { ok: false, status: 0, data: null as Record<string, unknown> | null, error: String((err as Error)?.message || err || 'fetch_failed') };
  }
};

export const probeGilddCapability = async ({ baseUrl, env, fetchFn }: GilddRequestOpts = {}) => {
  if (!isGilddEnabled(env)) return { available: false, disabled: true, fallback: true, reason: 'disabled', baseUrl: null as string | null };
  const url = resolveGilddUrl(baseUrl, env);
  if (!url) return { available: false, disabled: false, fallback: true, reason: 'non_loopback_url', baseUrl: null as string | null };
  const res = await fetchJson(`${url}/api/health`, fetchFn);
  if (!res.ok || !res.data || res.data.ok !== true) {
    return { available: false, disabled: false, fallback: true, reason: res.error || 'unhealthy', baseUrl: url };
  }
  const caps = Array.isArray(res.data.capabilities) ? res.data.capabilities.map(String) : [];
  if (caps.length > 0 && !caps.includes('events_ws_loopback') && !caps.includes('rpc_v2')) {
    return { available: false, disabled: false, fallback: true, reason: 'incompatible_capabilities', baseUrl: url };
  }
  return {
    available: true, disabled: false, fallback: false, reason: null as string | null, baseUrl: url,
    version: String(res.data.version || ''), coreId: String(res.data.coreId || ''),
    capabilities: caps, doriDetected: Boolean(res.data.doriDetected),
    hcConnected: Boolean(res.data.hcConnected), requireE2ee: Boolean(res.data.requireE2ee),
  };
};

export const fetchGilddChat = async (address: string, { baseUrl, env, fetchFn }: GilddRequestOpts = {}) => {
  if (!isGilddEnabled(env) || !address) return { ok: false, fallback: true, data: null as Record<string, unknown> | null, error: 'disabled_or_empty' };
  const url = resolveGilddUrl(baseUrl, env);
  if (!url) return { ok: false, fallback: true, data: null as Record<string, unknown> | null, error: 'non_loopback_url' };
  const res = await fetchJson(`${url}/api/chat?address=${encodeURIComponent(String(address))}`, fetchFn);
  if (!res.ok || !res.data || typeof res.data !== 'object') return { ok: false, fallback: true, data: null, error: res.error || 'chat_failed' };
  return { ok: true, fallback: false, data: res.data, error: null as string | null };
};

export const fetchGilddDori = async ({ baseUrl, env, fetchFn }: GilddRequestOpts = {}) => {
  if (!isGilddEnabled(env)) return { ok: false, fallback: true, data: null as Record<string, unknown> | null, error: 'disabled' };
  const url = resolveGilddUrl(baseUrl, env);
  if (!url) return { ok: false, fallback: true, data: null as Record<string, unknown> | null, error: 'non_loopback_url' };
  const res = await fetchJson(`${url}/api/dori`, fetchFn);
  if (!res.ok || !res.data || res.data.ok !== true) return { ok: false, fallback: true, data: null, error: res.error || 'dori_failed' };
  return { ok: true, fallback: false, data: res.data, error: null as string | null };
};

export const fetchGilddTheme = async ({ baseUrl, env, fetchFn, apply = true }: GilddRequestOpts & { apply?: boolean } = {}) => {
  if (!isGilddEnabled(env)) return { ok: false, fallback: true, tokens: null as Record<string, unknown> | null, error: 'disabled' };
  const url = resolveGilddUrl(baseUrl, env);
  if (!url) return { ok: false, fallback: true, tokens: null as Record<string, unknown> | null, error: 'non_loopback_url' };
  const res = await fetchJson(`${url}/api/theme`, fetchFn);
  if (!res.ok || !res.data || typeof res.data !== 'object') return { ok: false, fallback: true, tokens: null, error: res.error || 'theme_failed' };
  const applied = apply ? applyGilddThemeTokens(res.data) : { applied: false, tokens: res.data };
  return { ok: true, fallback: false, applied: applied.applied, tokens: applied.tokens || res.data, error: null as string | null };
};

const postJson = (url: string, body: unknown, fetchFn?: FetchLike) =>
  fetchJson(url, fetchFn, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const renderMarkdownGildd = async (text: string, { baseUrl, env, fetchFn, maxTables }: GilddRequestOpts & { maxTables?: number } = {}) => {
  if (!isGilddEnabled(env) || !text) return { ok: false, fallback: true, blocks: null as RenderedBlock[] | null, elapsedUs: 0, error: 'disabled_or_empty' };
  const url = resolveGilddUrl(baseUrl, env);
  if (!url) return { ok: false, fallback: true, blocks: null as RenderedBlock[] | null, elapsedUs: 0, error: 'non_loopback_url' };
  const res = await postJson(`${url}/api/render/markdown`, maxTables != null ? { text: String(text), maxTables } : { text: String(text) }, fetchFn);
  if (!res.ok || !res.data || res.data.ok !== true || !Array.isArray(res.data.blocks)) return { ok: false, fallback: true, blocks: null as RenderedBlock[] | null, elapsedUs: 0, error: res.error || 'render_markdown_failed' };
  return { ok: true, fallback: false, blocks: res.data.blocks as RenderedBlock[], elapsedUs: Number(res.data.elapsedUs || 0), error: null as string | null };
};

export const renderPromptGildd = async (payload: RenderPromptPayload, { baseUrl, env, fetchFn }: GilddRequestOpts = {}) => {
  if (!isGilddEnabled(env) || !payload || typeof payload !== 'object') return { ok: false, fallback: true, prompt: null as Record<string, unknown> | null, elapsedUs: 0, error: 'disabled_or_empty' };
  const url = resolveGilddUrl(baseUrl, env);
  if (!url) return { ok: false, fallback: true, prompt: null as Record<string, unknown> | null, elapsedUs: 0, error: 'non_loopback_url' };
  const res = await postJson(`${url}/api/render/prompt`, { status: String(payload.status || ''), rawScreen: String(payload.rawScreen || '') }, fetchFn);
  if (!res.ok || !res.data || res.data.ok !== true) return { ok: false, fallback: true, prompt: null as Record<string, unknown> | null, elapsedUs: 0, error: res.error || 'render_prompt_failed' };
  const prompt = res.data.prompt && typeof res.data.prompt === 'object' ? (res.data.prompt as Record<string, unknown>) : null;
  return { ok: true, fallback: false, prompt, elapsedUs: Number(res.data.elapsedUs || 0), error: null as string | null };
};

export const connectGilddEventsWs = async ({
  baseUrl, env, wsConnectFn, lastEventId = '', onEvent, onThemeChanged, onDisconnect, onResync, applyTheme = true,
}: GilddRequestOpts & GilddEventHandlers & { wsConnectFn?: WsConnectLike; lastEventId?: string } = {}): Promise<GilddWsHandle> => {
  if (!isGilddEnabled(env)) return NOOP_WS('disabled');
  const wsUrl = toEventsWsUrl(resolveGilddUrl(baseUrl, env), lastEventId);
  if (!wsUrl) return NOOP_WS('non_loopback_url');
  const connect = typeof wsConnectFn === 'function' ? wsConnectFn : await loadDefaultWsConnect();
  if (typeof connect !== 'function') return NOOP_WS('ws_unavailable');
  let sock: WsSocketLike;
  try {
    sock = await connect(wsUrl, {});
  } catch (err) {
    const reason = String((err as Error)?.message || err || 'ws_connect_failed');
    try { onDisconnect?.({ reason, fallback: true }); } catch {}
    return NOOP_WS(reason);
  }
  let active = true;
  let closedByClient = false;
  const close = async () => { closedByClient = true; active = false; try { await sock?.close?.(); } catch {} };
  const done = (async () => {
    let reason = 'eof';
    try {
      while (active) {
        const frame = await sock.read();
        if (frame == null) { reason = 'eof'; break; }
        const raw = decodeFrameText(frame).trim();
        if (!raw) continue;
        let ev: Record<string, unknown> | null = null;
        try { ev = JSON.parse(raw) as Record<string, unknown>; } catch { continue; }
        if (!ev || typeof ev !== 'object') continue;
        if (ev.type === 'theme.changed') {
          const res = applyTheme ? applyGilddThemeTokens(ev) : { applied: false, tokens: ev.tokens || ev };
          try { onThemeChanged?.(ev, res); } catch {}
        } else if (ev.type === 'resync') {
          try { onResync?.(ev); } catch {}
        }
        try { onEvent?.(ev); } catch {}
      }
    } catch (err) {
      reason = String((err as Error)?.message || err || 'ws_read_error');
    } finally {
      active = false;
      try { await sock?.close?.(); } catch {}
      if (!closedByClient) { try { onDisconnect?.({ reason, fallback: true }); } catch {} }
    }
  })();
  return { connected: true, fallback: false, reason: null, isConnected: () => active, done, close };
};

export const createGilddClient = ({ baseUrl, env, fetchFn, wsConnectFn, nowFn = () => Date.now() }: GilddRequestOpts & { wsConnectFn?: WsConnectLike; nowFn?: () => number } = {}) => {
  let state = {
    available: false, disabled: !isGilddEnabled(env), fallback: true,
    baseUrl: resolveGilddUrl(baseUrl, env), version: '', coreId: '', capabilities: [] as string[],
    lastEventId: '', failures: 0, nextRetryAt: 0, reason: null as string | null,
  };
  let wsHandle: GilddWsHandle | null = null;
  const markFallback = (reason: string) => {
    const step = BACKOFF_STEPS_MS[Math.min(state.failures, BACKOFF_STEPS_MS.length - 1)];
    state = { ...state, available: false, fallback: true, failures: state.failures + 1, nextRetryAt: nowFn() + step, reason };
  };
  const probe = async (force = false) => {
    if (!isGilddEnabled(env)) { state = { ...state, available: false, disabled: true, fallback: true, reason: 'disabled' }; return state; }
    if (!force && state.fallback && nowFn() < state.nextRetryAt) return state;
    const res = await probeGilddCapability({ baseUrl: state.baseUrl || baseUrl, env, fetchFn });
    if (res.available) state = { ...state, ...res, failures: 0, nextRetryAt: 0 };
    else markFallback(res.reason || 'unavailable');
    return state;
  };
  const connectEvents = async (handlers: GilddEventHandlers = {}) => {
    await wsHandle?.close?.();
    if (!state.available) return NOOP_WS(state.reason || 'unavailable');
    wsHandle = await connectGilddEventsWs({
      baseUrl: state.baseUrl, env, wsConnectFn, lastEventId: state.lastEventId,
      applyTheme: handlers.applyTheme !== false,
      onEvent: (ev) => { if (ev?.id) state = { ...state, lastEventId: String(ev.id) }; handlers.onEvent?.(ev); },
      onThemeChanged: handlers.onThemeChanged,
      onResync: handlers.onResync,
      onDisconnect: (info) => { markFallback(info?.reason || 'ws_disconnected'); handlers.onDisconnect?.(info); },
    });
    if (!wsHandle.connected) markFallback(wsHandle.reason || 'ws_connect_failed');
    return wsHandle;
  };
  const guarded = async <T extends { ok: boolean; error?: string | null }>(fn: () => Promise<T>, fallbackRes: T): Promise<T & { fallback?: boolean }> => {
    if (!state.available || state.fallback) return { ...fallbackRes, fallback: true, error: state.reason || 'fallback' };
    const res = await fn();
    if (!res.ok && !/^http_4\d\d$|^disabled_or_empty$/.test(res.error || '')) markFallback(res.error || 'request_failed');
    return res;
  };
  return {
    probe,
    connectEvents,
    fetchChat: (address: string) => guarded(() => fetchGilddChat(address, { baseUrl: state.baseUrl, env, fetchFn }), { ok: false, fallback: true, data: null, error: null }),
    fetchDori: () => guarded(() => fetchGilddDori({ baseUrl: state.baseUrl, env, fetchFn }), { ok: false, fallback: true, data: null, error: null }),
    fetchTheme: (apply = true) => guarded(() => fetchGilddTheme({ baseUrl: state.baseUrl, env, fetchFn, apply }), { ok: false, fallback: true, tokens: null, error: null }),
    renderMarkdown: (text: string, opts?: { maxTables?: number }) => guarded(() => renderMarkdownGildd(text, { baseUrl: state.baseUrl, env, fetchFn, maxTables: opts?.maxTables }), { ok: false, fallback: true, blocks: null, elapsedUs: 0, error: null }),
    renderPrompt: (payload: RenderPromptPayload) => guarded(() => renderPromptGildd(payload, { baseUrl: state.baseUrl, env, fetchFn }), { ok: false, fallback: true, prompt: null, elapsedUs: 0, error: null }),
    close: async () => { await wsHandle?.close?.(); wsHandle = null; },
    isAvailable: () => state.available && !state.fallback,
    isFallback: () => state.fallback,
    getState: () => ({ ...state }),
  };
};
