import { GILDD_STATUS_KEY, GILDD_THEME_KEY, createGilddClient, isGilddEnabled } from './gildd-client.js';

import { syncTerminalThemeFromTokens } from './glass-mode.js';
import { getGilddThemeTokens } from './theme-tokens.js';























let singletonClient                             = null;
let bridgeOwner                    = null;

const readOptionalConfig = async ({ appHome, readTextFile }            )                                               => {
  if (typeof appHome !== 'function' || typeof readTextFile !== 'function') return {};
  try {
    const raw = await readTextFile(`${appHome().replace(/[\\/]+$/, '')}/data/chat-layout/gildd.json`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed                                       ) : {};
  } catch {
    return {};
  }
};

export const getGilddClient = ()                             => singletonClient;

export const isGilddLive = ()          => Boolean(singletonClient?.isAvailable?.());

export const hasGilddRenderOffload = ()          => {
  if (!isGilddLive()) return false;
  const caps = singletonClient?.getState?.().capabilities;
  return Array.isArray(caps) && caps.includes('render_offload_v1');
};

export const tryGilddChatRead = async (address        ) => {
  if (!address || !isGilddLive()) return { ok: false, data: null                                   };
  const res = await singletonClient.fetchChat(address).catch(() => ({ ok: false, data: null                                   }));
  if (!res?.ok || !res.data || typeof res.data !== 'object') return { ok: false, data: null                                   };
  return { ok: true, data: res.data };
};

export const tryGilddDoriRead = async () => {
  if (!isGilddLive()) return { ok: false, data: null                                   };
  const res = await singletonClient.fetchDori().catch(() => ({ ok: false, data: null                                   }));
  if (!res?.ok || !res.data) return { ok: false, data: null                                   };
  return { ok: true, data: res.data };
};

export const tryGilddRenderMarkdown = async (text        , opts                         ) => {
  if (!text || !hasGilddRenderOffload()) return { ok: false, blocks: null                          , elapsedUs: 0 };
  const res = await singletonClient.renderMarkdown(text, opts).catch(() => ({ ok: false, blocks: null                          , elapsedUs: 0 }));
  if (!res?.ok || !Array.isArray(res.blocks)) return { ok: false, blocks: null                          , elapsedUs: 0 };
  return { ok: true, blocks: res.blocks, elapsedUs: Number(res.elapsedUs || 0) };
};

export const tryGilddRenderPrompt = async (payload                     ) => {
  if (!payload || typeof payload !== 'object' || !hasGilddRenderOffload()) return { ok: false, prompt: null                                  , elapsedUs: 0 };
  const res = await singletonClient.renderPrompt(payload).catch(() => ({ ok: false, prompt: null                                  , elapsedUs: 0 }));
  if (!res?.ok) return { ok: false, prompt: null                                  , elapsedUs: 0 };
  return { ok: true, prompt: res.prompt ?? null, elapsedUs: Number(res.elapsedUs || 0) };
};

export const startGilddBridge = (view            , cx          , deps             = {}) => {
  if (!view || !cx || deps.checking?.() || view._gilddStarted) return;
  view._gilddStarted = true;
  bridgeOwner = view;

  let lastStatusSig = '';
  const publishStatus = (extra                          = {}) => {
    const st = singletonClient?.getState?.() || { available: false, fallback: true };
    const next                          = { ...st, ...extra };
    const sig = `${Boolean(next.available)}|${Boolean(next.fallback)}|${Boolean(next.disabled)}|${next.reason || ''}|${next.lastEventType || ''}`;
    if (sig === lastStatusSig) return;
    lastStatusSig = sig;
    try { deps.setShared?.(GILDD_STATUS_KEY, next); } catch {}
  };

  const syncOnce = async (force = false) => {
    if (deps.checking?.() || bridgeOwner !== view) return;
    if (!singletonClient) {
      const cfg = await readOptionalConfig(deps);
      const procEnv = (globalThis                                               ).process?.env || {};
      const env           = { ...procEnv, ...(deps.env || {}) };
      if (cfg.enabled === false && env.GILDD_ENABLED == null) env.GILDD_ENABLED = '0';
      const baseUrl = cfg.url || deps.baseUrl || env.GILDD_URL;
      if (!isGilddEnabled(env)) {
        singletonClient = createGilddClient({ baseUrl, env, fetchFn: deps.fetchFn, wsConnectFn: deps.wsConnectFn });
        publishStatus({ disabled: true, fallback: true, reason: 'disabled' });
        return;
      }
      singletonClient = createGilddClient({ baseUrl, env, fetchFn: deps.fetchFn, wsConnectFn: deps.wsConnectFn });
    }
    const st = await singletonClient.probe(force);
    publishStatus();
    if (!st.available) return;
    const th = await singletonClient.fetchTheme(true);
    if (th.ok && getGilddThemeTokens()) {
      const liveTok = getGilddThemeTokens();
      deps.setShared?.(GILDD_THEME_KEY, liveTok);
      await syncTerminalThemeFromTokens(liveTok, deps);
      cx.notify();
    }
    await singletonClient.connectEvents({
      onThemeChanged: (_ev, applied) => {
        if (applied?.applied && applied.tokens) {
          deps.setShared?.(GILDD_THEME_KEY, applied.tokens);
          syncTerminalThemeFromTokens(applied.tokens, deps).catch(() => {});
          cx.notify();
        }
      },
      onEvent: (ev) => {
        if (ev?.type === 'state' || ev?.type === 'resync') {
          publishStatus({ lastEventType: ev.type, lastEventTs: Date.now() });
          deps.onEvent?.(ev);
        }
      },
      onDisconnect: (info) => {
        publishStatus({ available: false, fallback: true, reason: info?.reason || 'ws_disconnected' });
      },
    });
  };

  cx.spawn(async () => { await syncOnce(true); });
  cx.timer.every(15000, () => {
    if (deps.checking?.() || deps.visible?.() === false || bridgeOwner !== view) return;
    if (singletonClient?.isAvailable?.()) return;
    cx.spawn(async () => { await syncOnce(false); });
  });
};

export const stopGilddBridge = (view            ) => {
  if (!view || bridgeOwner !== view) return;
  bridgeOwner = null;
  view._gilddStarted = false;
  const prev = singletonClient;
  singletonClient = null;
  prev?.close?.().catch?.(() => {});
};
