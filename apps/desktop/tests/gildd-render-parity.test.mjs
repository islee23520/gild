import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_GILDD_URL,
  createGilddClient,
  renderMarkdownGildd,
  renderPromptGildd,
} from '../mods/chat-layout/lib/gildd-client.js';
import {
  hasGilddRenderOffload,
  isGilddLive,
  startGilddBridge,
  stopGilddBridge,
  tryGilddRenderMarkdown,
  tryGilddRenderPrompt,
} from '../mods/chat-layout/lib/gildd-bridge.js';
import {
  GILDD_RENDER_CACHE_MAX,
  GILDD_RENDER_MAX_CHARS,
  clearGilddRenderCache,
  getCachedRustBlocks,
  getGilddMarkdownBlocks,
  isValidRenderedBlocks,
  seedGilddRenderCache,
} from '../mods/chat-layout/lib/gildd-render-cache.js';
import { parseRenderedBlocks } from '../mods/chat-layout/lib/markdown-blocks.js';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const jsonResp = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  url: DEFAULT_GILDD_URL,
  json: async () => data,
  text: async () => JSON.stringify(data),
});

test('renderMarkdownGildd & renderPromptGildd respect GILDD_ENABLED=0 and loopback policy', async () => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; throw new Error('must not be called'); };

  const mdOff = await renderMarkdownGildd('# hi', { env: { GILDD_ENABLED: '0' }, fetchFn });
  assert.equal(mdOff.ok, false);
  assert.equal(mdOff.fallback, true);

  const prOff = await renderPromptGildd({ status: 'waiting', rawScreen: '1. Yes' }, { env: { GILDD_ENABLED: '0' }, fetchFn });
  assert.equal(prOff.ok, false);
  assert.equal(prOff.fallback, true);

  const mdRemote = await renderMarkdownGildd('# hi', { baseUrl: 'https://example.com', env: {}, fetchFn });
  assert.equal(mdRemote.ok, false);
  assert.equal(mdRemote.error, 'non_loopback_url');

  const prRemote = await renderPromptGildd({ status: 'waiting', rawScreen: 'x' }, { baseUrl: 'http://10.0.0.5:8787', env: {}, fetchFn });
  assert.equal(prRemote.ok, false);
  assert.equal(prRemote.error, 'non_loopback_url');
  assert.equal(calls, 0);
});

test('createGilddClient renderMarkdown & renderPrompt succeed and degrade gracefully on 404 vs transport error', async () => {
  const sampleMd = '# Title\n\n| A | B |\n|---|---|\n| 1 | 2 |\n';
  const expectedBlocks = parseRenderedBlocks(sampleMd);
  let mode = 'ok';
  const seen = [];

  const fetchFn = async (url, init) => {
    seen.push({ url, method: init?.method, body: init?.body });
    if (url.endsWith('/api/health')) {
      return jsonResp({ ok: true, version: '0.2.40', capabilities: ['rpc_v2', 'events_ws_loopback', 'render_offload_v1'] });
    }
    if (url.endsWith('/api/render/markdown')) {
      if (mode === '404') return jsonResp({ error: 'not found' }, 404);
      if (mode === 'down') throw new Error('ECONNREFUSED');
      const req = JSON.parse(String(init?.body || '{}'));
      return jsonResp({ ok: true, blocks: parseRenderedBlocks(req.text), elapsedUs: 420 });
    }
    if (url.endsWith('/api/render/prompt')) {
      if (mode === 'down') throw new Error('ECONNREFUSED');
      const req = JSON.parse(String(init?.body || '{}'));
      const prompt = req.rawScreen.includes('1. Allow') ? { kind: 'menu', options: ['Allow', 'Deny'] } : null;
      return jsonResp({ ok: true, prompt, elapsedUs: 180 });
    }
    return jsonResp({ error: 'not found' }, 404);
  };

  const client = createGilddClient({ baseUrl: DEFAULT_GILDD_URL, env: {}, fetchFn });
  await client.probe(true);
  assert.equal(client.isAvailable(), true);

  const md = await client.renderMarkdown(sampleMd, { maxTables: 6 });
  assert.equal(md.ok, true);
  assert.equal(md.elapsedUs, 420);
  assert.deepEqual(md.blocks, expectedBlocks);
  const mdCall = seen.find((s) => s.url.endsWith('/api/render/markdown'));
  assert.equal(mdCall.method, 'POST');
  assert.equal(JSON.parse(mdCall.body).maxTables, 6);

  const pr = await client.renderPrompt({ status: 'waiting', rawScreen: 'Choose:\n1. Allow\n2. Deny' });
  assert.equal(pr.ok, true);
  assert.equal(pr.prompt.kind, 'menu');
  assert.equal(pr.elapsedUs, 180);

  // Older daemon returning 404 on /api/render/markdown does NOT poison client availability
  mode = '404';
  const md404 = await client.renderMarkdown(sampleMd);
  assert.equal(md404.ok, false);
  assert.equal(md404.fallback, true);
  assert.equal(client.isAvailable(), true);

  // Transport failure transitions cleanly into fallback
  mode = 'down';
  const mdDown = await client.renderMarkdown(sampleMd);
  assert.equal(mdDown.ok, false);
  assert.equal(mdDown.fallback, true);
  assert.equal(client.isAvailable(), false);
});

test('gildd-render-cache enforces O(1) LRU eviction, block validation, and non-blocking SWR with cx.spawn', async () => {
  clearGilddRenderCache();

  assert.equal(isValidRenderedBlocks([{ type: 'markdown', wrapped: 'ok' }]), true);
  assert.equal(isValidRenderedBlocks([{ type: 'bogus' }]), false);
  assert.equal(seedGilddRenderCache('bad', [{ type: 'bogus' }]), false);

  // LRU capacity & refresh ordering
  for (let i = 0; i < GILDD_RENDER_CACHE_MAX; i += 1) {
    assert.equal(seedGilddRenderCache(`k-${i}`, [{ type: 'markdown', wrapped: `v-${i}` }]), true);
  }
  assert.ok(getCachedRustBlocks('k-0')); // refresh k-0 so k-1 becomes oldest
  seedGilddRenderCache('k-new', [{ type: 'markdown', wrapped: 'v-new' }]);
  assert.ok(getCachedRustBlocks('k-0'));
  assert.equal(getCachedRustBlocks('k-1'), null);
  assert.ok(getCachedRustBlocks('k-new'));
  clearGilddRenderCache();

  // Short texts (< 600 chars) and offline mode never trigger offload
  let offloadCalls = 0;
  const longText = `${'Paragraph with detail. '.repeat(30)}\n| K | V |\n|---|---|\n| a | b |\n`;
  assert.ok(longText.length >= 600);

  let syncNotifies = 0;
  let asyncNotifies = 0;
  const spawned = [];
  const selCtx = {
    view: {
      _renderCx: {
        notify: () => { syncNotifies += 1; },
        spawn: (fn) => { spawned.push(fn); },
      },
    },
  };

  assert.equal(getGilddMarkdownBlocks('short text', selCtx, {
    isLive: () => true,
    renderMarkdown: async () => { offloadCalls += 1; return { ok: true, blocks: [] }; },
  }), null);
  assert.equal(offloadCalls, 0);

  assert.equal(getGilddMarkdownBlocks(longText, selCtx, {
    isLive: () => false,
    renderMarkdown: async () => { offloadCalls += 1; return { ok: true, blocks: [] }; },
  }), null);
  assert.equal(offloadCalls, 0);

  // Live SWR miss: returns null synchronously, deduplicates in-flight, never calls notify synchronously
  const expected = parseRenderedBlocks(longText);
  const deps = {
    isLive: () => true,
    renderMarkdown: async (txt) => {
      offloadCalls += 1;
      return { ok: true, blocks: parseRenderedBlocks(txt), elapsedUs: 250 };
    },
  };
  assert.equal(getGilddMarkdownBlocks(longText, selCtx, deps), null);
  assert.equal(getGilddMarkdownBlocks(longText, selCtx, deps), null); // deduplicated in-flight
  assert.equal(syncNotifies, 0);
  assert.equal(spawned.length, 1);

  await spawned[0]({ notify: () => { asyncNotifies += 1; } });
  assert.equal(offloadCalls, 1);
  assert.equal(asyncNotifies, 1);

  // Next render hits LRU cache synchronously
  const hit = getGilddMarkdownBlocks(longText, selCtx, deps);
  assert.deepEqual(hit, expected);
  assert.equal(offloadCalls, 1);

  // Also works via Promise.resolve fallback when _renderCx has notify() without spawn()
  clearGilddRenderCache();
  let microNotifies = 0;
  const microCtx = { view: { _renderCx: { notify: () => { microNotifies += 1; } } } };
  assert.equal(getGilddMarkdownBlocks(longText, microCtx, deps), null);
  assert.equal(microNotifies, 0);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(microNotifies, 1);
  assert.deepEqual(getGilddMarkdownBlocks(longText, microCtx, deps), expected);
  clearGilddRenderCache();
});

test('gildd-bridge tryGilddRenderMarkdown & tryGilddRenderPrompt route through live bridge', async () => {
  const sample = '# Heading\n\n```js\nconst x = 1;\n```\n';
  const expected = parseRenderedBlocks(sample);
  const tasks = [];
  const view = {};
  const cx = {
    notify: () => {},
    spawn: (fn) => { tasks.push(fn()); },
    timer: { every: () => {} },
  };
  const fetchFn = async (url, init) => {
    if (url.endsWith('/api/health')) return jsonResp({ ok: true, capabilities: ['rpc_v2', 'events_ws_loopback', 'render_offload_v1'] });
    if (url.endsWith('/api/theme')) return jsonResp({ error: 'none' }, 404);
    if (url.endsWith('/api/render/markdown')) return jsonResp({ ok: true, blocks: parseRenderedBlocks(JSON.parse(init.body).text), elapsedUs: 99 });
    if (url.endsWith('/api/render/prompt')) return jsonResp({ ok: true, prompt: { kind: 'confirm' }, elapsedUs: 55 });
    return jsonResp({ error: 'not found' }, 404);
  };
  let closeResolve;
  const wsConnectFn = async () => ({
    read: () => new Promise((resolve) => { closeResolve = () => resolve(null); }),
    close: async () => { closeResolve?.(); },
  });

  startGilddBridge(view, cx, { baseUrl: DEFAULT_GILDD_URL, env: {}, fetchFn, wsConnectFn });
  await Promise.all(tasks);
  assert.equal(isGilddLive(), true);

  const md = await tryGilddRenderMarkdown(sample);
  assert.equal(md.ok, true);
  assert.deepEqual(md.blocks, expected);

  const pr = await tryGilddRenderPrompt({ status: 'waiting', rawScreen: 'Continue? [y/n]' });
  assert.equal(pr.ok, true);
  assert.deepEqual(pr.prompt, { kind: 'confirm' });

  stopGilddBridge(view);
});

test('table-view.js hooks getGilddMarkdownBlocks before falling back to parseRenderedBlocks', () => {
  const src = fs.readFileSync(path.join(DESKTOP_DIR, 'mods/chat-layout/ui/table-view.js'), 'utf8');
  assert.match(src, /import\s*\{\s*getGilddMarkdownBlocks\s*\}\s*from\s*'\.\.\/lib\/gildd-render-cache\.js'/);
  assert.match(src, /const blocks = getGilddMarkdownBlocks\(text, selCtx\) \|\| parseRenderedBlocks\(text\);/);
});

test('live local gildd parity check (skipped if gildd render_offload_v1 is not running)', async (t) => {
  let healthy = false;
  try {
    const res = await fetch(`${DEFAULT_GILDD_URL}/api/health`);
    if (res.ok) {
      const data = await res.json();
      healthy = Boolean(data?.ok && Array.isArray(data?.capabilities) && data.capabilities.includes('render_offload_v1'));
    }
  } catch {}
  if (!healthy) {
    t.skip('local gildd with render_offload_v1 not running');
    return;
  }

  const sample = '# Parity\n\n| Col A | Col B |\n|---|---:|\n| `code` | **bold** |\n\n```rust\nfn main() {}\n```\n';
  const rustRes = await renderMarkdownGildd(sample, { baseUrl: DEFAULT_GILDD_URL, env: {} });
  assert.equal(rustRes.ok, true);
  const localBlocks = parseRenderedBlocks(sample);
  assert.deepEqual(rustRes.blocks, localBlocks);

  const fourTables = Array.from({ length: 4 }, (_, i) => `| H${i} | V |\n|---|---|\n| r${i} | ok |`).join('\n\n');
  const capped = await renderMarkdownGildd(fourTables, { baseUrl: DEFAULT_GILDD_URL, env: {}, maxTables: 1 });
  assert.equal(capped.ok, true);
  assert.equal(capped.blocks.filter((b) => b.type === 'table').length, 1);
  assert.equal(capped.blocks.filter((b) => b.type === 'code' && b.lang === 'table').length, 3);
});

test('capability gate skips POST without render_offload_v1 and negative cache prevents 404/413 storms', async () => {
  clearGilddRenderCache();
  let renderCalls = 0;
  const tasks = [];
  const view = {};
  const cx = { notify: () => {}, spawn: (fn) => { tasks.push(fn()); }, timer: { every: () => {} } };
  const fetchFn = async (url) => {
    if (url.endsWith('/api/health')) return jsonResp({ ok: true, capabilities: ['rpc_v2', 'events_ws_loopback'] });
    if (url.endsWith('/api/theme')) return jsonResp({ error: 'none' }, 404);
    if (url.includes('/api/render/')) { renderCalls += 1; return jsonResp({ error: 'not found' }, 404); }
    return jsonResp({ error: 'not found' }, 404);
  };
  let closeResolve;
  const wsConnectFn = async () => ({
    read: () => new Promise((resolve) => { closeResolve = () => resolve(null); }),
    close: async () => { closeResolve?.(); },
  });
  startGilddBridge(view, cx, { baseUrl: DEFAULT_GILDD_URL, env: {}, fetchFn, wsConnectFn });
  await Promise.all(tasks);
  assert.equal(isGilddLive(), true);
  assert.equal(hasGilddRenderOffload(), false);
  const md = await tryGilddRenderMarkdown('# hello');
  const pr = await tryGilddRenderPrompt({ status: 'idle', rawScreen: 'hi' });
  assert.equal(md.ok, false);
  assert.equal(pr.ok, false);
  assert.equal(renderCalls, 0);
  stopGilddBridge(view);

  // Negative cache on 404/413 & oversize guard
  let offloadAttempts = 0;
  let now = 10_000;
  const spawned = [];
  const selCtx = { view: { _renderCx: { spawn: (fn) => spawned.push(fn), notify: () => {} } } };
  const deps = {
    isLive: () => true,
    minChars: 10,
    maxChars: 100,
    nowFn: () => now,
    renderMarkdown: async () => { offloadAttempts += 1; return { ok: false, blocks: null }; },
  };
  assert.equal(getGilddMarkdownBlocks('x'.repeat(101), selCtx, deps), null);
  assert.equal(spawned.length, 0);
  assert.equal(GILDD_RENDER_MAX_CHARS <= 160_000, true);

  const failingText = 'fail-me-404-or-413-payload';
  assert.equal(getGilddMarkdownBlocks(failingText, selCtx, deps), null);
  assert.equal(spawned.length, 1);
  await spawned[0]();
  assert.equal(offloadAttempts, 1);
  // Subsequent renders within negative TTL must NOT re-POST
  assert.equal(getGilddMarkdownBlocks(failingText, selCtx, deps), null);
  assert.equal(getGilddMarkdownBlocks(failingText, selCtx, deps), null);
  assert.equal(spawned.length, 1);
  assert.equal(offloadAttempts, 1);
  // After TTL expires, retry is allowed once
  now += 61_000;
  assert.equal(getGilddMarkdownBlocks(failingText, selCtx, deps), null);
  assert.equal(spawned.length, 2);

  // Heavy >= 2400 char doc defers frame-1 parsing to lightweight preview while Rust offload runs
  clearGilddRenderCache();
  const heavyDoc = `# Heavy Doc\n\n${'| A | B |\n|---|---|\n| 1 | 2 |\n\n'.repeat(120)}`;
  const heavyExpected = parseRenderedBlocks(heavyDoc);
  const heavySpawned = [];
  const heavyCtx = { view: { _renderCx: { spawn: (fn) => heavySpawned.push(fn), notify: () => {} } } };
  const preview = getGilddMarkdownBlocks(heavyDoc, heavyCtx, {
    isLive: () => true,
    renderMarkdown: async () => ({ ok: true, blocks: heavyExpected, elapsedUs: 90 }),
  });
  assert.equal(Array.isArray(preview), true);
  assert.equal(preview.length, 1);
  assert.equal(preview[0].type, 'markdown');
  assert.equal(heavySpawned.length, 1);
  await heavySpawned[0]({ notify: () => {} });
  assert.deepEqual(getGilddMarkdownBlocks(heavyDoc, heavyCtx, { isLive: () => true }), heavyExpected);
  clearGilddRenderCache();
});
