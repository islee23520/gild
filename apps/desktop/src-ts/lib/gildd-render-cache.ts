import { hasGilddRenderOffload, tryGilddRenderMarkdown } from './gildd-bridge.js';
import type { RenderedBlock } from './gildd-client.js';

export type RenderCxLike = {
  notify?: () => void;
  spawn?: (fn: (cx?: RenderCxLike) => Promise<void> | void) => void;
};
export type RenderSelCtx = {
  view?: { _renderCx?: RenderCxLike } | null;
};
export type RenderCacheDeps = {
  isLive?: () => boolean;
  renderMarkdown?: (text: string) => Promise<{ ok: boolean; blocks: RenderedBlock[] | null; elapsedUs?: number }>;
  minChars?: number;
  maxChars?: number;
  nowFn?: () => number;
};

export const GILDD_RENDER_CACHE_MAX = 128;
export const GILDD_RENDER_MIN_CHARS = 600;
export const GILDD_FAST_DEFER_CHARS = 2400;
export const GILDD_RENDER_MAX_CHARS = 160_000;
const MAX_IN_FLIGHT = 32;
const NEGATIVE_CACHE_MAX = 64;
const NEGATIVE_CACHE_TTL_MS = 60_000;

const cache = new Map<string, RenderedBlock[]>();
const failedCache = new Map<string, number>();
const inFlight = new Set<string>();

const isValidBlock = (blk: unknown): blk is RenderedBlock => {
  if (!blk || typeof blk !== 'object') return false;
  const rec = blk as Record<string, unknown>;
  if (rec.type === 'markdown') return typeof rec.wrapped === 'string';
  if (rec.type === 'code' || rec.type === 'structure') return typeof rec.code === 'string';
  if (rec.type === 'table') return Array.isArray(rec.headerCells) && Array.isArray(rec.bodyRows);
  return false;
};

export const isValidRenderedBlocks = (blocks: unknown): blocks is RenderedBlock[] => {
  if (!Array.isArray(blocks)) return false;
  for (let i = 0; i < blocks.length; i += 1) {
    if (!isValidBlock(blocks[i])) return false;
  }
  return true;
};

export const getCachedRustBlocks = (text: string): RenderedBlock[] | null => {
  const src = typeof text === 'string' ? text : String(text || '');
  if (!src) return null;
  const hit = cache.get(src);
  if (!hit) return null;
  cache.delete(src);
  cache.set(src, hit);
  return hit;
};

export const seedGilddRenderCache = (text: string, blocks: RenderedBlock[]): boolean => {
  const src = typeof text === 'string' ? text : String(text || '');
  if (!src || !isValidRenderedBlocks(blocks)) return false;
  if (cache.has(src)) cache.delete(src);
  else if (cache.size >= GILDD_RENDER_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(src, blocks);
  return true;
};

const rememberFailure = (src: string, now: number): void => {
  if (failedCache.has(src)) failedCache.delete(src);
  else if (failedCache.size >= NEGATIVE_CACHE_MAX) {
    const oldest = failedCache.keys().next().value;
    if (oldest !== undefined) failedCache.delete(oldest);
  }
  failedCache.set(src, now + NEGATIVE_CACHE_TTL_MS);
};

export const clearGilddRenderCache = (): void => {
  cache.clear();
  failedCache.clear();
  inFlight.clear();
};

export const getGilddMarkdownBlocks = (
  text: string,
  selCtx?: RenderSelCtx | null,
  deps?: RenderCacheDeps,
): RenderedBlock[] | null => {
  const src = typeof text === 'string' ? text : String(text || '');
  if (!src) return null;
  const hit = getCachedRustBlocks(src);
  if (hit) return hit;

  const minChars = deps?.minChars ?? GILDD_RENDER_MIN_CHARS;
  const maxChars = deps?.maxChars ?? GILDD_RENDER_MAX_CHARS;
  if (src.length < minChars || src.length > maxChars) return null;
  const nowFn = deps?.nowFn || (() => Date.now());
  const now = nowFn();
  const negExp = failedCache.get(src);
  if (negExp != null) {
    if (now < negExp) return null;
    failedCache.delete(src);
  }
  const live = deps?.isLive ? deps.isLive() : hasGilddRenderOffload();
  if (!live || !selCtx?.view) return null;
  const fastPlaceholder = (): RenderedBlock[] | null => (
    src.length >= GILDD_FAST_DEFER_CHARS
      ? [{ type: 'markdown', wrapped: `${src.slice(0, 1200).trimEnd()}\n\n…` }]
      : null
  );
  if (inFlight.has(src)) return fastPlaceholder();
  if (inFlight.size >= MAX_IN_FLIGHT) return null;

  inFlight.add(src);
  const renderFn = deps?.renderMarkdown || tryGilddRenderMarkdown;
  const cx = selCtx.view._renderCx;
  const run = async (taskCx?: RenderCxLike) => {
    try {
      const res = await renderFn(src);
      if (res?.ok && isValidRenderedBlocks(res.blocks)) {
        failedCache.delete(src);
        seedGilddRenderCache(src, res.blocks);
        const notifyTarget = taskCx?.notify ? taskCx : cx;
        notifyTarget?.notify?.();
      } else {
        rememberFailure(src, nowFn());
      }
    } catch {
      rememberFailure(src, nowFn());
    } finally {
      inFlight.delete(src);
    }
  };

  if (typeof cx?.spawn === 'function') {
    try {
      cx.spawn((taskCx) => run(taskCx));
    } catch {
      inFlight.delete(src);
      return null;
    }
  } else {
    Promise.resolve().then(() => run());
  }
  return fastPlaceholder();
};
