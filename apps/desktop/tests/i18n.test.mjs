import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  detectSystemLocale,
  getI18nCatalog,
  normalizeLocale,
  resolveActiveLocale,
  tr,
} from '../mods/chat-layout/lib/i18n.js';

test('i18n catalog has complete EN / KO / JA key parity and interpolates variables', () => {
  const catalog = getI18nCatalog();
  const enKeys = Object.keys(catalog.en).sort();
  assert.ok(enKeys.length >= 40);
  for (const lang of ['ko', 'ja']) {
    assert.deepEqual(Object.keys(catalog[lang]).sort(), enKeys, `missing/extra keys in ${lang}`);
  }
  assert.deepEqual(SUPPORTED_LOCALES, ['auto', 'en', 'ko', 'ja']);
  assert.equal(LOCALE_LABELS.ja, '日本語');

  assert.equal(tr('sb.footerFull', { m: 6, a: 5 }, 'en'), 'Hosts 6 · Agents 5');
  assert.equal(tr('sb.footerFull', { m: 6, a: 5 }, 'ko'), '머신 6 · 에이전트 5');
  assert.equal(tr('sb.footerFull', { m: 6, a: 5 }, 'ja'), 'マシン 6 · エージェント 5');
  assert.equal(tr('br.global', null, 'en'), 'Global');
  assert.equal(tr('br.global', null, 'ko'), '글로벌');
  assert.equal(tr('br.global', null, 'ja'), 'グローバル');
  assert.equal(tr('unknown.key', null, 'en'), 'unknown.key');
});

test('normalizeLocale and resolveActiveLocale detect OS locale cleanly on auto mode', () => {
  assert.equal(normalizeLocale('KO_KR.UTF-8'), 'ko');
  assert.equal(normalizeLocale('ja-JP'), 'ja');
  assert.equal(normalizeLocale('en-US'), 'en');
  assert.equal(normalizeLocale('fr-FR'), 'auto');
  assert.equal(detectSystemLocale('ko-KR'), 'ko');
  assert.equal(detectSystemLocale('ja_JP'), 'ja');
  assert.equal(detectSystemLocale('en-US'), 'en');
  assert.equal(detectSystemLocale('de-DE'), 'en');
  assert.equal(resolveActiveLocale('auto', 'ja-JP'), 'ja');
  assert.equal(resolveActiveLocale('ko', 'en-US'), 'ko');
  assert.equal(resolveActiveLocale('en', 'ko-KR'), 'en');
});
