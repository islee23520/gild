#!/usr/bin/env node
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SRC_DIR = path.join(DESKTOP_DIR, 'src-ts');
const DEFAULT_OUT_DIR = path.join(DESKTOP_DIR, 'mods', 'chat-layout');
export const MAX_PURE_LOC = 250;

export const countPureLoc = (source) =>
  String(source || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//') && !line.startsWith('#') && !line.startsWith('/*') && !line.startsWith('*'))
    .length;

export const countLines = (source) => String(source || '').split(/\r?\n/).length;

export const stripTsToJs = (tsSource) => {
  const stripped = stripTypeScriptTypes(String(tsSource || ''), { mode: 'strip' });
  return stripped.split('\n').map((line) => line.trimEnd()).join('\n');
};

const walkTsFiles = (dir, baseDir = dir) => {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTsFiles(full, baseDir));
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push({ abs: full, rel: path.relative(baseDir, full) });
    }
  }
  return out;
};

export const runTsBuild = ({ check = false, srcDir = DEFAULT_SRC_DIR, outDir = DEFAULT_OUT_DIR } = {}) => {
  const files = walkTsFiles(srcDir);
  const results = [];
  const errors = [];

  for (const file of files) {
    const tsSource = fs.readFileSync(file.abs, 'utf8');
    const jsSource = stripTsToJs(tsSource);
    const tsLines = countLines(tsSource);
    const jsLines = countLines(jsSource);
    const pureLoc = countPureLoc(jsSource);
    const outRel = file.rel.replace(/\.ts$/, '.js');
    const outAbs = path.join(outDir, outRel);

    if (tsLines !== jsLines) {
      errors.push(`${outRel}: line-count mismatch (.ts=${tsLines}, .js=${jsLines})`);
    }
    if (pureLoc > MAX_PURE_LOC) {
      errors.push(`${outRel}: pure LOC ${pureLoc} exceeds ${MAX_PURE_LOC}`);
    }

    if (check) {
      if (!fs.existsSync(outAbs)) {
        errors.push(`${outRel}: missing emitted file (${outAbs})`);
      } else {
        const existing = fs.readFileSync(outAbs, 'utf8');
        if (existing !== jsSource) {
          errors.push(`${outRel}: out of sync with ${file.rel} (run node apps/desktop/scripts/ts-build.mjs)`);
        }
      }
    }

    results.push({ srcRel: file.rel, outRel, outAbs, tsLines, jsLines, pureLoc, jsSource });
  }

  if (!check && errors.length === 0) {
    for (const item of results) {
      fs.mkdirSync(path.dirname(item.outAbs), { recursive: true });
      fs.writeFileSync(item.outAbs, item.jsSource, 'utf8');
    }
  }

  return { ok: errors.length === 0, files: results, errors };
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const check = process.argv.includes('--check');
  const res = runTsBuild({ check });
  if (!res.ok) {
    for (const err of res.errors) console.error(`[ts-build] ${err}`);
    process.exit(1);
  }
  const verb = check ? 'verified' : 'emitted';
  console.log(`[ts-build] ${verb} ${res.files.length} file(s)`);
}
