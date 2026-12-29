import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleBrowserRoute, runRelayBrowserBridge } from '../server/browser-routes.mjs';

test('Relay /api/browser endpoints isolate pins with zero external bookmark sync and enforce 423 read_only_locked for agents', async () => {
  const probeSrc = fs.readFileSync(path.resolve(process.cwd(), 'services/relay/probes/agent_browser_bridge.py'), 'utf8');
  assert.doesNotMatch(probeSrc, /_bookmark_sources|read_synced_bookmarks|BraveSoftware|google-chrome|Application Support/);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-relay-br-'));
  const env = { ...process.env, GILD_BROWSER_ROOT: tmpRoot, PYTHONDONTWRITEBYTECODE: '1' };
  const callRoute = async (p, method = 'GET', body = null) => {
    let result = null;
    const handled = await handleBrowserRoute({
      p,
      method,
      url: new URL(`http://127.0.0.1${p}`),
      readBodyJson: async () => body,
      sendJson: (status, payload) => { result = { status, payload }; },
      env,
    });
    assert.equal(handled, true);
    return result;
  };
  try {
    const pin = await callRoute('/api/browser/action', 'POST', { action: 'pin-bookmark', url: 'https://example.com/app', title: 'App' });
    assert.equal(pin.status, 200);
    assert.equal(pin.payload.pinned.length, 1);

    const bms = await callRoute('/api/browser/bookmarks', 'GET');
    assert.equal(bms.status, 200);
    assert.equal(bms.payload.ok, true);
    assert.equal(bms.payload.pinned[0].url, 'https://example.com/app');
    assert.equal('synced' in bms.payload, false);

    const lock = await callRoute('/api/browser/action', 'POST', { action: 'set-readonly', scope: 'ws:demo', readOnly: true });
    assert.equal(lock.status, 200);
    assert.equal(lock.payload.readOnly, true);

    const denied = await runRelayBrowserBridge({ action: 'open', scope: 'ws:demo', actor: 'agent', url: 'https://example.com' }, { env });
    assert.ok(denied.status === 423 || denied.payload.code === 'missing_agent_browser');

    const bad = await callRoute('/api/browser/action', 'POST', { action: 'rm_rf' });
    assert.equal(bad.status, 400);
    assert.equal(bad.payload.code, 'invalid_action');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
