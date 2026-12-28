import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { handleSiteRequest } from '../server/site-routes.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..', '..', '..', 'apps', 'web');

const runSiteGet = async (urlPath) => {
  let status = 0;
  let headers = {};
  let body = Buffer.alloc(0);
  const req = { method: 'GET', url: urlPath, headers: { host: 'gild.example' } };
  const res = {
    writeHead(code, hdrs) {
      status = code;
      headers = hdrs || {};
    },
    end(chunk) {
      if (chunk) body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    },
  };
  const handled = await handleSiteRequest(req, res, urlPath.split('?')[0], {});
  return { handled, status, headers, text: body.toString('utf8') };
};

test('site-routes serves English-first index.html with hashed i18n.js and backend stack / OSS licenses', async () => {
  const idx = await runSiteGet('/');
  assert.equal(idx.handled, true);
  assert.equal(idx.status, 200);
  assert.match(idx.text, /<html lang="en">/);
  assert.match(idx.text, /src="i18n\.js\?v=[0-9a-f]{8}"/);
  assert.match(idx.text, /src="app\.js\?v=[0-9a-f]{8}"/);
  assert.match(idx.text, /href="style\.css\?v=[0-9a-f]{8}"/);
  assert.match(idx.text, /id="stack"/);
  assert.match(idx.text, /id="licenses"/);
  assert.match(idx.text, /Herdr \(herdr-app/);
  assert.match(idx.text, /Doriterm \(doriface-host\)/);
  assert.match(idx.text, /THIRD-PARTY-NOTICES/);

  const i18nRes = await runSiteGet('/i18n.js?v=deadbeef');
  assert.equal(i18nRes.handled, true);
  assert.equal(i18nRes.status, 200);
  assert.match(i18nRes.headers['content-type'], /javascript/);
  assert.match(i18nRes.headers['cache-control'], /immutable/);
});

test('apps/web/i18n.js has complete EN <-> KO parity and covers every data-i18n* attribute in index.html', () => {
  const html = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const scriptSrc = fs.readFileSync(path.join(WEB_DIR, 'i18n.js'), 'utf8');

  const sandbox = {
    window: {
      location: { search: '' },
      localStorage: { getItem: () => null, setItem: () => {} },
    },
    document: {
      readyState: 'loading',
      addEventListener: () => {},
      documentElement: { lang: 'en' },
      title: '',
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    URLSearchParams,
  };
  vm.runInNewContext(scriptSrc, sandbox);
  const api = sandbox.window.GildI18n;
  assert.ok(api, 'window.GildI18n must be initialized');
  assert.equal(api.getLang(), 'en', 'Default language must be English');

  const enKeys = new Set(Object.keys(api.dict.en));
  const koKeys = new Set(Object.keys(api.dict.ko));
  const missingInKo = [...enKeys].filter((k) => !koKeys.has(k));
  const missingInEn = [...koKeys].filter((k) => !enKeys.has(k));
  assert.deepEqual(missingInKo, [], `Keys missing in ko: ${missingInKo.join(', ')}`);
  assert.deepEqual(missingInEn, [], `Keys missing in en: ${missingInEn.join(', ')}`);

  const referencedKeys = [...html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(referencedKeys.length > 40, 'Expected substantial i18n coverage in index.html');
  const unresolved = referencedKeys.filter((k) => !enKeys.has(k) || !koKeys.has(k));
  assert.deepEqual(unresolved, [], `Unresolved HTML i18n keys: ${unresolved.join(', ')}`);

  assert.match(api.dict.en['stack.c1.title'], /Herdr/);
  assert.match(api.dict.ko['stack.c1.title'], /Herdr/);
  assert.match(api.dict.en['stack.c2.title'], /Doriterm/);
  assert.match(api.dict.ko['stack.c2.title'], /Doriterm/);
});
