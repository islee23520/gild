import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MAX_PURE_LOC,
  countLines,
  countPureLoc,
  runTsBuild,
  stripTsToJs,
} from '../scripts/ts-build.mjs';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TS_BUILD_SCRIPT = path.join(DESKTOP_DIR, 'scripts', 'ts-build.mjs');
const TSCONFIG_PATH = path.join(DESKTOP_DIR, 'tsconfig.ts.json');

test('ts-build.mjs --check passes with 1:1 line parity and <= 250 pure LOC', () => {
  const res = runTsBuild({ check: true });
  assert.equal(res.ok, true, res.errors.join('\n'));
  assert.ok(res.files.length >= 3, `expected at least 3 TS modules, got ${res.files.length}`);

  for (const item of res.files) {
    assert.equal(item.tsLines, item.jsLines, `${item.outRel} line count mismatch`);
    assert.ok(item.pureLoc <= MAX_PURE_LOC, `${item.outRel} pure LOC ${item.pureLoc} > ${MAX_PURE_LOC}`);
    const emitted = fs.readFileSync(item.outAbs, 'utf8');
    assert.equal(countLines(emitted), item.tsLines);
    assert.equal(countPureLoc(emitted), item.pureLoc);
  }

  const stdout = execFileSync(process.execPath, [TS_BUILD_SCRIPT, '--check'], { encoding: 'utf8' });
  assert.match(stdout, /\[ts-build\] verified \d+ file\(s\)/);
});

test('ts-build detects drift and >250 pure LOC violations in isolated temp dirs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-ts-pipe-'));
  try {
    const srcDir = path.join(tmpDir, 'src-ts');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(path.join(srcDir, 'lib'), { recursive: true });

    const sampleTs = 'export type Num = number;\nexport const add = (a: Num, b: Num): Num => a + b;\n';
    fs.writeFileSync(path.join(srcDir, 'lib', 'math.ts'), sampleTs, 'utf8');

    const emitRes = runTsBuild({ check: false, srcDir, outDir });
    assert.equal(emitRes.ok, true, emitRes.errors.join('\n'));
    assert.equal(runTsBuild({ check: true, srcDir, outDir }).ok, true);

    const emittedPath = path.join(outDir, 'lib', 'math.js');
    assert.equal(fs.readFileSync(emittedPath, 'utf8'), stripTsToJs(sampleTs));

    // Mutating emitted JS causes --check drift failure
    fs.writeFileSync(emittedPath, `${fs.readFileSync(emittedPath, 'utf8')}// drift\n`, 'utf8');
    const driftRes = runTsBuild({ check: true, srcDir, outDir });
    assert.equal(driftRes.ok, false);
    assert.match(driftRes.errors[0], /out of sync/);

    // Exceeding 250 pure LOC fails validation
    const hugeTs = Array.from({ length: 255 }, (_, i) => `export const v${i}: number = ${i};`).join('\n') + '\n';
    fs.writeFileSync(path.join(srcDir, 'lib', 'huge.ts'), hugeTs, 'utf8');
    const locRes = runTsBuild({ check: false, srcDir, outDir });
    assert.equal(locRes.ok, false);
    assert.ok(locRes.errors.some((e) => /pure LOC \d+ exceeds 250/.test(e)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('tsconfig.ts.json passes tsc --noEmit cleanly when tsc is installed', (t) => {
  try {
    execFileSync('tsc', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('tsc not installed in PATH');
    return;
  }
  const out = execFileSync('tsc', ['-p', TSCONFIG_PATH, '--noEmit'], { encoding: 'utf8' });
  assert.equal(out.trim(), '');
});
