import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GILD_APP_LICENSE,
  GILD_NOTICES_URL,
  GILD_OSS_DISCLAIMER,
  GILD_STACK_NOTICES,
} from '../mods/chat-layout/lib/oss-notices.js';

test('GILD_STACK_NOTICES includes Herdr, Doriterm, Lucide, Three.js, Rust, Node/Python, and Flutter attributions', () => {
  assert.equal(GILD_APP_LICENSE, 'Apache-2.0');
  assert.match(GILD_NOTICES_URL, /THIRD-PARTY-NOTICES$/);
  assert.match(GILD_OSS_DISCLAIMER, /호환성|공식 제휴/);
  assert.ok(Array.isArray(GILD_STACK_NOTICES) && GILD_STACK_NOTICES.length >= 7);

  const joined = GILD_STACK_NOTICES.map((x) => `${x.name} ${x.license} ${x.role}`).join('\n');
  assert.match(joined, /Herdr.*herdr-app.*herdr-core/i);
  assert.match(joined, /Doriterm.*doriface-host/i);
  assert.match(joined, /Lucide Icons.*ISC/i);
  assert.match(joined, /Three\.js.*MIT/i);
  assert.match(joined, /rustls.*x25519-dalek/i);
  assert.match(joined, /Node\.js.*Python 3/i);
  assert.match(joined, /Flutter.*xterm\.dart.*cryptography/i);
});
