import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ensureSharedBrowserState, filterBookmarks, formatBrowserContextForAgent, normalizeBrowserUrl,
  publishSharedBrowserState, resolveBrowserScope,
} from '../mods/chat-layout/lib/browser-state.js';

const BRIDGE = path.resolve(process.cwd(), 'mods/chat-layout/providers/agent_browser_bridge.py');

test('resolveBrowserScope isolates workspace vs global and pins Dori Direct to global', () => {
  assert.deepEqual(resolveBrowserScope({ isDori: true, address: 'dori://host' }, 'workspace'), {
    mode: 'global', scope: 'global', sessionName: 'gild-global', label: '글로벌',
  });
  assert.deepEqual(resolveBrowserScope({ spaceName: '# cura-platform' }, 'workspace'), {
    mode: 'workspace', scope: 'ws:cura-platform', sessionName: 'gild-ws-cura-platform', label: '#cura-platform',
  });
  assert.deepEqual(resolveBrowserScope({ spaceName: '# gild' }, 'global'), {
    mode: 'global', scope: 'global', sessionName: 'gild-global', label: '글로벌',
  });
});

test('normalizeBrowserUrl allows http/https/localhost and blocks dangerous schemes', () => {
  assert.equal(normalizeBrowserUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeBrowserUrl('example.com/docs'), 'https://example.com/docs');
  assert.equal(normalizeBrowserUrl('javascript:alert(1)'), '');
  assert.equal(normalizeBrowserUrl('file:///etc/passwd'), '');
  assert.equal(normalizeBrowserUrl('chrome://settings'), '');
});

test('formatBrowserContextForAgent includes session CLI, readOnly mode, URL, CDP, and ARIA snapshot', () => {
  const txt = formatBrowserContextForAgent({
    scope: 'ws:gild',
    sessionName: 'gild-ws-gild',
    readOnly: true,
    url: 'https://example.com',
    title: 'Example',
    cdpUrl: 'ws://127.0.0.1:9999/devtools/browser/abc',
    snapshot: '- button "Save" [ref=e1]',
  });
  assert.match(txt, /gild-ws-gild/);
  assert.match(txt, /Read-Only/);
  assert.match(txt, /https:\/\/example\.com/);
  assert.match(txt, /ref=e1/);
  assert.equal(filterBookmarks([{ title: 'Docs', url: 'https://a.dev' }, { title: 'App', url: 'https://b.dev' }], 'doc').length, 1);
});

test('agent_browser_bridge.py enforces isolated pins, zero external bookmark sync, and readOnly lock for agent actor', () => {
  const bridgeSrc = fs.readFileSync(BRIDGE, 'utf8');
  assert.doesNotMatch(bridgeSrc, /_bookmark_sources|read_synced_bookmarks|BraveSoftware|google-chrome|Application Support/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-br-test-'));
  const env = { ...process.env, GILD_BROWSER_ROOT: tmpRoot, PYTHONDONTWRITEBYTECODE: '1' };
  const run = (payload) => JSON.parse(execFileSync('python3', ['-B', BRIDGE, JSON.stringify(payload)], { env, encoding: 'utf8' }));
  try {
    const pinned = run({ action: 'pin-bookmark', url: 'https://example.com/guide', title: 'Guide' });
    assert.equal(pinned.ok, true);
    assert.equal(pinned.pinned.length, 1);
    assert.equal(pinned.pinned[0].url, 'https://example.com/guide');

    const bms = run({ action: 'bookmarks' });
    assert.equal(bms.ok, true);
    assert.equal(bms.pinned.length, 1);
    assert.equal('synced' in bms, false);

    const ro = run({ action: 'set-readonly', scope: 'ws:demo', readOnly: true });
    assert.equal(ro.ok, true);
    assert.equal(ro.readOnly, true);

    const blocked = run({ action: 'click', scope: 'ws:demo', actor: 'agent', x: 0.5, y: 0.5 });
    assert.equal(blocked.ok, false);
    assert.ok(blocked.code === 'read_only_locked' || blocked.code === 'missing_agent_browser');

    const unpin = run({ action: 'unpin-bookmark', url: 'https://example.com/guide' });
    assert.equal(unpin.pinned.length, 0);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('renderBrowserPanel passes fromRender:true so triggerBrowserAction never calls cx.notify() during render', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'mods/chat-layout/ui/browser-panel.js'), 'utf8');
  assert.match(src, /if \(!opts\?\.fromRender\) cx\?\.notify\?\.\(\);/);
  assert.match(src, /triggerBrowserAction\(view, insp, cx, \{ action: 'status' \}, null, \{ fromRender: true \}\)/);
  assert.match(src, /triggerBrowserAction\(view, insp, cx, \{ action: 'bookmarks' \}, null, \{ fromRender: true \}\)/);
  assert.match(src, /BROWSER_STATE_KEY/);
  assert.match(src, /메인 패널에서 브라우저 실행 중/);
});

test('ensureSharedBrowserState and publishSharedBrowserState unify state across Side Panel and Main Panel views', () => {
  const store = new Map();
  const shared = (k) => store.get(k);
  const setShared = (k, v) => store.set(k, v);
  const key = 'chat-layout:browser-state';
  const insp = { spaceName: '# gild' };

  const sideView = {};
  const mainView = {};
  const st1 = ensureSharedBrowserState(sideView, insp, { shared, key });
  st1.url = 'https://example.com/docs';
  st1.title = 'Docs';
  st1.readOnly = true;
  publishSharedBrowserState(sideView, st1, { setShared, key });

  const st2 = ensureSharedBrowserState(mainView, insp, { shared, key });
  assert.equal(st2.url, 'https://example.com/docs');
  assert.equal(st2.title, 'Docs');
  assert.equal(st2.readOnly, true);
});

test('renderFeedMainPanel never calls InputState.new synchronously during render and main.js initializes browser inputs in initFeed', () => {
  const fmp = fs.readFileSync(path.resolve(process.cwd(), 'mods/chat-layout/ui/feed-main-panel.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'mods/chat-layout/main.js'), 'utf8');
  assert.match(mainSrc, /initFeed\(cx\)[\s\S]*?initBrowserInputs\(this,\s*InputState\)/);
  assert.doesNotMatch(fmp, /^\s*initBrowserInputs\(view,\s*InputState\);/m);
  assert.match(fmp, /cx\.timer\.after\(0,[\s\S]*?initBrowserInputs\(view,\s*InputState\)/);
});
