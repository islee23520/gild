import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOD_DIR = fileURLToPath(new URL('../mods/chat-layout/', import.meta.url));
const UI_DIR = path.join(MOD_DIR, 'ui');

const EXPLICIT_NULLABLE = new Set([
  'renderRoomComposerBar',
  'renderSlashMenu',
  'renderMentionMenu',
  'renderDoriAgentMentionMenu',
  'renderPersonaMentionMenu',
  'renderFileMentionMenu',
  'renderDoriHcTargetBanner',
  'renderDoriAgentReplyBanner',
  'renderDoriReplyBanner',
  'renderDoriComposerToBar',
  'renderPlanStrip',
  'renderQuoteReplyBanner',
  'splitPaneNumberBadge',
  'personaRolePill',
  'quoteBtn',
  'miniStatusTag',
  'renderAnswerCard',
  'renderArtifactViewer',
  'renderFeedTitleBar',
  'renderStatusInspector',
]);

function extractChildCalls(src) {
  const out = [];
  let idx = 0;
  while ((idx = src.indexOf('.child(', idx)) !== -1) {
    const start = idx + 7;
    let depth = 1;
    let i = start;
    let inStr = null;
    let esc = false;
    while (i < src.length && depth > 0) {
      const ch = src[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === inStr) inStr = null;
      } else if (ch === '\'' || ch === '"' || ch === '`') {
        inStr = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    const arg = src.slice(start, i - 1).trim();
    const line = src.slice(0, idx).split('\n').length;
    out.push({ line, arg });
    idx = start;
  }
  return out;
}

function topLevelScan(expr) {
  let depth = 0;
  let inStr = null;
  let esc = false;
  let hasTopAnd = false;
  let hasTopTernary = false;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (depth === 0) {
      if (ch === '&' && expr[i + 1] === '&') hasTopAnd = true;
      if (ch === '?' && expr[i + 1] !== '.' && expr[i + 1] !== '?') hasTopTernary = true;
    }
  }
  return { hasTopAnd, hasTopTernary };
}

function collectNullableFunctions(src, exportedOnly) {
  const names = new Set();
  const re = exportedOnly
    ? /export\s+(?:const|function)\s+([A-Za-z0-9_]+)/g
    : /(?:const|function)\s+([A-Za-z0-9_]+)\s*(?:=\s*\([^)]*\)\s*=>|\()/g;
  const decls = [];
  let m;
  while ((m = re.exec(src))) decls.push({ name: m[1], idx: m.index });
  for (let i = 0; i < decls.length; i += 1) {
    const body = src.slice(decls[i].idx, i + 1 < decls.length ? decls[i + 1].idx : src.length);
    const cleaned = body
      .replace(/\.catch\([^)]*\)/g, '')
      .replace(/\?[^:]+:\s*null\s*[,)\]]/g, '');
    if (/\breturn\s+(?:null|undefined|false)\b/.test(cleaned)) names.add(decls[i].name);
  }
  return names;
}

test('no main.js or ui/*.js module passes nullable helpers, bare &&, nullish ternaries, or raw numbers into GPUI .child()', async () => {
  const uiEntries = (await fs.readdir(UI_DIR)).filter((f) => f.endsWith('.js'));
  const files = [
    { rel: 'main.js', full: path.join(MOD_DIR, 'main.js') },
    ...uiEntries.map((f) => ({ rel: `ui/${f}`, full: path.join(UI_DIR, f) })),
  ];
  const sources = new Map();
  const nullableExports = new Set(EXPLICIT_NULLABLE);
  for (const f of files) {
    const src = await fs.readFile(f.full, 'utf8');
    sources.set(f.rel, src);
    for (const fn of collectNullableFunctions(src, true)) nullableExports.add(fn);
  }

  const offenders = [];
  for (const f of files) {
    const src = sources.get(f.rel);
    const localNullable = collectNullableFunctions(src, false);
    for (const { line, arg } of extractChildCalls(src)) {
      const fnMatch = /^([A-Za-z0-9_]+)\s*\(/.exec(arg);
      if (fnMatch && (nullableExports.has(fnMatch[1]) || localNullable.has(fnMatch[1]))) {
        if (!/\|\|\s*div\s*\(\)|\?\?\s*div\s*\(\)/.test(arg)) {
          offenders.push(`${f.rel}:${line}: direct nullable .child(${fnMatch[1]}(...))`);
        }
      }
      const { hasTopAnd, hasTopTernary } = topLevelScan(arg);
      if (hasTopAnd && !hasTopTernary) {
        offenders.push(`${f.rel}:${line}: bare && in .child(${arg.slice(0, 80)})`);
      }
      if (hasTopTernary && /:\s*(?:null|undefined|false)\s*$/.test(arg)) {
        offenders.push(`${f.rel}:${line}: nullable ternary in .child(${arg.slice(0, 80)})`);
      }
      if (/^\d+(?:\.\d+)?$/.test(arg)) {
        offenders.push(`${f.rel}:${line}: raw number in .child(${arg})`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
