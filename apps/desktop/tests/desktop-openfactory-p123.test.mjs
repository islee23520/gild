import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_HARNESS_TOOLS,
  computeQuotaPace,
  enrichHarnessQuotaPace,
  formatQuotaPaceLabel,
  launchHarnessLogin,
  loadHarnessesStatus,
  resolveSafeLoginCommand,
  runHarnessAction,
  sanitizeSemverVersion,
} from '../mods/chat-layout/lib/harnesses-client.js';
import {
  ALLOWED_HANDOFF_PROVIDERS,
  buildHandoffPrompt,
  classifyDesktopAgentRadar,
  extractScreenSummary,
  formatRadarIdle,
  handoffDesktopSession,
} from '../mods/chat-layout/lib/agent-radar.js';
import {
  FACTORY_SPEC_ROWS,
  auditDesktopFactory,
  ensureFactoryAuditLoaded,
  parseWorkflowMarkdown,
  redactSecretsDeep,
} from '../mods/chat-layout/lib/factory-audit-client.js';
import {
  buildHerdrThemeFromTokens,
  patchLayoutTreeForGlass,
  syncTerminalThemeFromTokens,
} from '../mods/chat-layout/lib/glass-mode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const makeFakeStore = () => {
  const map = new Map();
  return {
    map,
    shared: (k) => map.get(k),
    setShared: (k, v) => map.set(k, v),
  };
};

test('fullscreen HUD and side-panel toggle helpers allow toggling panels without breaking restore', async () => {
  const fmp = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/feed-main-panel.js'), 'utf8');
  const rvBar = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view-bar.js'), 'utf8');
  const rvUi = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view.js'), 'utf8');
  const feedbar = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/feedbar.js'), 'utf8');

  assert.ok(fmp.includes('export const toggleFullscreenPanel'), 'feed-main-panel must export toggleFullscreenPanel');
  assert.ok(fmp.includes('renderFullscreenEdgeHandles') && !fmp.includes("'feed-main-br-sb'"), 'browser fullscreen must use contextual left/right edge handles without duplicate header buttons');
  assert.ok(fmp.includes('onToggleSidebar') && fmp.includes('onToggleRightPanel'), 'feed-main-panel must pass panel toggle callbacks to remote-view');
  assert.ok(rvBar.includes('export const renderFullscreenEdgeHandles') && rvBar.includes("'fs-edge-left-sb'") && rvBar.includes("'fs-edge-right-rp'"), 'remote-view-bar must export contextual left/right edge handles');
  assert.ok(rvBar.includes('export const renderRvFullscreenHud') && !rvBar.includes("'rv-fs-sb'"), 'top HUD must stay focused on remote-view controls without duplicating side-panel buttons');
  assert.ok(rvUi.includes('pt.y <= 24') && rvUi.includes('pt.y > 56'), 'remote-view must widen fullscreen HUD hover zone');
  assert.ok(rvUi.includes('renderRvFullscreenHud') && rvUi.includes('renderFullscreenEdgeHandles'), 'remote-view must render fullscreen HUD and edge handles');
  assert.ok(!feedbar.includes('feed-fs-sb-') && !feedbar.includes('feed-fs-rp-'), 'feedbar must not duplicate topbar side-panel buttons');

  const store = makeFakeStore();
  const calls = [];
  const tree = {
    id: 'root',
    children: [
      { id: 'top', hidden: false },
      { id: 'sidebar', hidden: false },
      { id: 'artifact-pane', hidden: true },
    ],
  };
  const setHidden = (id, val) => {
    const node = tree.children.find((c) => c.id === id);
    if (node) node.hidden = val;
  };
  const runStub = (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'layout.hide') setHidden(args.id, true);
    if (cmd === 'layout.show') setHidden(args.id, false);
  };
  const closeOv = (id) => calls.push(['closeOverlay', id]);

  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (specifier === 'herdr' || specifier === 'gpui-kit' || specifier === 'gpui-base') {
        return { url: `data:text/javascript,//stub:${encodeURIComponent(specifier)}`, shortCircuit: true };
      }
      return next(specifier, ctx);
    },
    load(url, ctx, next) {
      if (url.startsWith('data:text/javascript,//stub:')) {
        const name = decodeURIComponent(url.slice('data:text/javascript,//stub:'.length));
        if (name === 'herdr') {
          return {
            format: 'module',
            shortCircuit: true,
            source: `
              export const layout = () => globalThis.__gildTestState.layout();
              export const run = (...a) => globalThis.__gildTestState.run(...a);
              export const shared = (k) => globalThis.__gildTestState.shared(k);
              export const setShared = (k, v) => globalThis.__gildTestState.setShared(k, v);
              export const openOverlay = (cfg) => globalThis.__gildTestState.openOverlay(cfg);
              export const closeOverlay = (id) => globalThis.__gildTestState.closeOverlay(id);
              export const appHome = () => '';
              export const home = () => '';
              export const checking = () => true;
              export const exec = async () => ({ code: 0, stdout: '' });
              export const hc = async () => ({ code: 0, stdout: '' });
              export const notify = () => {};
              export const props = () => ({});
              export const settings = () => ({ zoom: 1 });
              export const machines = () => [];
              export const agents = () => [];
              export const knownAgents = async () => [];
              export const panes = () => [];
              export const spaces = () => [];
              export const terminals = () => [];
              export const focused = () => null;
              export const readTextFile = async () => '';
              export const writeTextFile = async () => {};
              export const pickFiles = async () => [];
              export const pickFolder = async () => null;
              export const watchFolder = () => {};
              export const window = () => ({});
              export const themes = () => [];
              export const theme = () => ({});
              export const layouts = () => [];
            `,
          };
        }
        if (name === 'gpui-kit') {
          return { format: 'module', shortCircuit: true, source: 'export class PathBuilder {} export const div = () => ({}); export const image = () => ({}); export const svg = () => ({});' };
        }
        return {
          format: 'module',
          shortCircuit: true,
          source: 'export const InputState = {}; export const Input = {}; export const ScrollHandle = class {}; export const Scrollbar = () => ({}); export const TextView = () => ({}); export const Textarea = () => ({}); export const TextareaState = class {}; export const h_flex = () => ({}); export const v_flex = () => ({});',
        };
      }
      return next(url, ctx);
    },
  });

  globalThis.__gildTestState = {
    layout: () => tree,
    run: runStub,
    shared: store.shared,
    setShared: store.setShared,
    openOverlay: () => 'ov-1',
    closeOverlay: closeOv,
  };
  try {
    const mod = await import(`../mods/chat-layout/ui/feed-main-panel.js?test=${Date.now()}`);
    const view = {};
    // Enter fullscreen: top(false), sidebar(false), artifact-pane(true) all hidden
    mod.setMainPanelFullscreen(view, true);
    assert.equal(view._mainPanelFull, true);
    assert.equal(tree.children.find((c) => c.id === 'sidebar').hidden, true);
    assert.equal(tree.children.find((c) => c.id === 'artifact-pane').hidden, true);

    // Toggle sidebar open while already fullscreen, then re-calling setMainPanelFullscreen(true) must NOT re-hide it
    assert.equal(mod.toggleFullscreenPanel('sidebar'), 'shown');
    assert.equal(tree.children.find((c) => c.id === 'sidebar').hidden, false);
    mod.setMainPanelFullscreen(view, true);
    assert.equal(tree.children.find((c) => c.id === 'sidebar').hidden, false);

    // Toggle right panel open as drawer overlay during fullscreen
    store.setShared('chat-layout.right-drawer-overlay', { id: 'ov-fs' });
    assert.equal(mod.toggleFullscreenPanel('artifact-pane'), 'closed');
    assert.ok(calls.some((c) => c[0] === 'closeOverlay' && c[1] === 'ov-fs'));

    // Re-open right panel docked via toggleFullscreenPanel (wide viewport / no window width)
    assert.equal(mod.toggleFullscreenPanel('artifact-pane'), 'docked');
    assert.equal(tree.children.find((c) => c.id === 'artifact-pane').hidden, false);

    // Exiting fullscreen restores exact pre-fs visibility (top shown, sidebar shown, artifact-pane hidden)
    mod.setMainPanelFullscreen(view, false);
    assert.equal(view._mainPanelFull, false);
    assert.equal(tree.children.find((c) => c.id === 'top').hidden, false);
    assert.equal(tree.children.find((c) => c.id === 'sidebar').hidden, false);
    assert.equal(tree.children.find((c) => c.id === 'artifact-pane').hidden, true);
  } finally {
    delete globalThis.__gildTestState;
    hooks.deregister();
  }
});

test('harnesses-client sanitizes semver, checks unrounded ETA pace, validates login allowlist, and keeps partial fleet', async () => {
  assert.deepEqual([...ALLOWED_HARNESS_TOOLS], ['agy', 'codex', 'claude', 'omo', 'grok']);
  assert.equal(sanitizeSemverVersion('v1.4.2'), '1.4.2');
  assert.equal(sanitizeSemverVersion('2.0.0-beta.1'), '2.0.0-beta.1');
  assert.equal(sanitizeSemverVersion('env: node: No such file or directory'), null);
  assert.equal(sanitizeSemverVersion(''), null);
  assert.equal(sanitizeSemverVersion('1.' + '2'.repeat(50)), null);

  // Unrounded ETA edge case: used=80.5%, elapsed=4h, resetIn=1h -> rawEta=19.5/20.125=0.9689h < 1h
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const reset1h = nowMs + 3_600_000;
  const tight = computeQuotaPace({ usedPct: 80.5, windowHours: 5, resetAtMs: reset1h, nowMs });
  assert.equal(tight.lasts, false, 'unrounded rawEtaHours (0.969) < hoursUntilReset (1.0) must not round into lasts=true');
  assert.equal(tight.paceStatus, 'critical');
  assert.equal(tight.etaHours, 1.0);

  const exact = computeQuotaPace({ usedPct: 80.0, windowHours: 5, resetAtMs: reset1h, nowMs });
  assert.equal(exact.lasts, true);
  assert.equal(exact.paceStatus, 'safe');
  assert.equal(formatQuotaPaceLabel('5h', exact), '5h 리셋 전 여유');

  const burn = computeQuotaPace({ usedPct: 90.0, windowHours: 5, resetAtMs: nowMs + 2 * 3_600_000, nowMs });
  assert.equal(burn.lasts, false);
  assert.match(formatQuotaPaceLabel('5h', burn), /^5h \d+(?:\.\d+)?h 후 소진$/);

  const full = computeQuotaPace({ usedPct: 100, windowHours: 5, resetAtMs: reset1h, nowMs });
  assert.equal(full.exhausted, true);
  assert.equal(full.paceStatus, 'critical');
  assert.equal(formatQuotaPaceLabel('5h', full), '5h 소진');

  const enriched = enrichHarnessQuotaPace({
    ok: true,
    machines: [{
      machine: 'local',
      harnesses: {
        codex: {
          installed: true,
          version: 'env: node: No such file or directory',
          latest: 'v0.9.1',
          quota: { pct5h: 80.5, reset5hAtMs: reset1h, pct7d: 20, reset7dAtMs: nowMs + 5 * 86_400_000 },
        },
      },
    }],
  }, nowMs);
  assert.equal(enriched.machines[0].harnesses.codex.version, null);
  assert.equal(enriched.machines[0].harnesses.codex.latest, '0.9.1');
  assert.equal(enriched.machines[0].harnesses.codex.pace.window5h.lasts, false);
  assert.equal(enriched.machines[0].harnesses.codex.pace.summaryStatus, 'critical');

  // Login command allowlist
  assert.deepEqual(resolveSafeLoginCommand('codex', 'local'), ['codex', 'login']);
  assert.deepEqual(resolveSafeLoginCommand('codex', 'node-a'), ['codex', 'login', '--device-auth']);
  assert.deepEqual(resolveSafeLoginCommand('grok', 'node-a'), ['grok', 'login', '--device-auth']);
  assert.equal(resolveSafeLoginCommand('bash', 'local', ['bash', '-c', 'id']), null);
  assert.equal(resolveSafeLoginCommand('codex', 'local', ['codex', 'login', '--evil']), null);
  assert.equal(resolveSafeLoginCommand('codex', 'local', ['agy', 'login']), null);

  // Partial fleet preserved on non-zero exit
  const view = {};
  let notified = 0;
  await loadHarnessesStatus(view, { notify: () => { notified += 1; } }, {
    exec: async () => ({
      code: 1,
      stdout: JSON.stringify({ ok: false, schemaVersion: 1, machines: [{ machine: 'local', harnesses: { agy: { installed: true, version: 'v1.0.0' } } }] }),
      stderr: 'remote host timeout',
    }),
  }, true);
  assert.equal(view.harnessesLoading, false);
  assert.equal(view.harnessesData.ok, true);
  assert.equal(view.harnessesData.partial, true);
  assert.equal(view.harnessesData.machines.length, 1);
  assert.equal(view.harnessesData.machines[0].harnesses.agy.version, '1.0.0');
  assert.ok(notified >= 1);

  // Login & action execution (auto-extracts authUrl + deviceCode, copies code, opens browser)
  const toasts = [];
  const calls = [];
  const openedUrls = [];
  const copiedCodes = [];
  const loginRes = await launchHarnessLogin('codex', 'node-b', {}, {
    hc: async (args) => {
      calls.push(args);
      if (args[0] === 'read') {
        return { code: 0, stdout: 'Open \x1b[36mhttps://auth.openai.com/codex/device\x1b[0m and enter code ABCD-1234\n' };
      }
      return { code: 0, stdout: '{"address":"node-b/t9a"}' };
    },
    openUrl: async (u) => { openedUrls.push(u); return true; },
    copyText: async (c) => { copiedCodes.push(c); },
    notify: (msg, level) => toasts.push([level, msg]),
    probeIntervalMs: 0,
  });
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.address, 'node-b/t9a');
  assert.equal(loginRes.authUrl, 'https://auth.openai.com/codex/device');
  assert.equal(loginRes.deviceCode, 'ABCD-1234');
  assert.equal(loginRes.browserOpened, true);
  assert.deepEqual(openedUrls, ['https://auth.openai.com/codex/device']);
  assert.deepEqual(copiedCodes, ['ABCD-1234']);
  assert.deepEqual(calls[0].slice(0, 7), ['run', '--bg', '--name', 'login-codex', '--json', '--on', 'node-b']);
  assert.deepEqual(calls[0].slice(-3), ['codex', 'login', '--device-auth']);
  assert.equal(toasts[0][0], 'info');

  const badLogin = await launchHarnessLogin('sh', 'local', {}, { notify: (msg, lvl) => toasts.push([lvl, msg]) });
  assert.equal(badLogin.ok, false);

  const actCalls = [];
  const actRes = await runHarnessAction('update', 'agy', 'node-b', {
    exec: async (bin, args) => { actCalls.push([bin, args]); return { code: 0, stdout: '{"ok":true}' }; },
    notify: (msg, lvl) => toasts.push([lvl, msg]),
  });
  assert.equal(actRes.ok, true);
  assert.deepEqual(actCalls[0], ['gild', ['harnesses', 'update', 'agy', '--on', 'node-b', '--json']]);
});

test('agent-radar classifies 4 buckets, sorts by idle time, formats idle labels, and fails closed on contextless handoff', async () => {
  assert.deepEqual([...ALLOWED_HANDOFF_PROVIDERS], ['agy', 'codex', 'omo', 'grok']);
  assert.equal(formatRadarIdle(0), '방금');
  assert.equal(formatRadarIdle(12), '12분 무응답');
  assert.equal(formatRadarIdle(60), '1시간 무응답');
  assert.equal(formatRadarIdle(72), '1시간 12분 무응답');

  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const m = (min) => nowMs - min * 60_000;
  const radar = classifyDesktopAgentRadar([
    { address: 't-done-old', status: 'done', updatedMs: m(30) },
    { address: 't-done-new', status: 'idle', updatedMs: m(2) },
    { address: 't-work', status: 'working', updatedMs: m(3) },
    { address: 't-quiet-short', status: 'working', updatedMs: m(6) },
    { address: 't-quiet-long', status: 'working' },
    { address: 't-needs-short', status: 'blocked', updatedMs: m(1) },
    { address: 't-needs-long', status: 'working', waiting: true, updatedMs: m(15) },
    { address: 't-exited', status: 'exited', updatedMs: m(1) },
  ], { 't-quiet-long': { at: m(22) } }, { nowMs, quietThresholdMin: 5 });

  assert.deepEqual(radar.counts, { needs: 2, quiet: 2, work: 1, done: 2 });
  assert.equal(radar.total, 7);
  assert.deepEqual(radar.buckets.needs.map((x) => x.address), ['t-needs-long', 't-needs-short']);
  assert.deepEqual(radar.buckets.quiet.map((x) => x.address), ['t-quiet-long', 't-quiet-short']);
  assert.deepEqual(radar.buckets.work.map((x) => x.address), ['t-work']);
  assert.deepEqual(radar.buckets.done.map((x) => x.address), ['t-done-new', 't-done-old']);
  assert.deepEqual(radar.attentionItems.map((x) => x.address), ['t-needs-long', 't-needs-short', 't-quiet-long', 't-quiet-short']);

  assert.equal(extractScreenSummary('\x1b[32mhello\x1b[0m\n\nline2'), 'hello\nline2');
  const cleanPrompt = buildHandoffPrompt({ fromAddress: 't1\x1b[31m', workspace: 'demo', summary: 'step \x1b[33mok\x1b[0m' });
  assert.ok(!cleanPrompt.includes('\x1b'));
  assert.ok(cleanPrompt.includes('step ok'));

  // Contextless handoff must fail closed
  const failToasts = [];
  let spawned = false;
  const ctxless = await handoffDesktopSession({ address: 't-empty', name: 'OnlyName' }, 'codex', {
    hc: async (args) => {
      if (args[0] === 'read') return { code: 0, stdout: '   \n\x1b[0m  ' };
      spawned = true;
      return { code: 0, stdout: '{"address":"t-new"}' };
    },
    notify: (msg, lvl) => failToasts.push([lvl, msg]),
  });
  assert.equal(ctxless.ok, false);
  assert.equal(spawned, false);
  assert.equal(failToasts[0][0], 'error');

  // Partial prompt delivery failure reports warn toast while returning toAddress
  const partialToasts = [];
  const partialRes = await handoffDesktopSession({ address: 't-src', workspace: 'demo', cwd: '/repo/demo' }, 'agy', {
    hc: async (args) => {
      if (args[0] === 'read') return { code: 0, stdout: 'working on \x1b[32mtests\x1b[0m' };
      if (args[0] === 'run') return { code: 0, stdout: '{"address":"t-dest"}' };
      if (args[0] === 'send') {
        assert.equal(args[1], '--force');
        assert.ok(!args[3].includes('\x1b'));
        return { code: 1, stderr: 'busy terminal' };
      }
      return { code: 1 };
    },
    notify: (msg, lvl) => partialToasts.push([lvl, msg]),
  });
  assert.equal(partialRes.ok, true);
  assert.equal(partialRes.toAddress, 't-dest');
  assert.equal(partialRes.promptSent, false);
  assert.equal(partialToasts[0][0], 'warn');
  assert.match(partialToasts[0][1], /프롬프트 전달 실패/);

  // Full success toast
  const okToasts = [];
  const okRes = await handoffDesktopSession({ address: 't-src', workspace: 'demo' }, 'grok', {
    hc: async (args) => {
      if (args[0] === 'read') return { code: 0, stdout: 'recent progress' };
      if (args[0] === 'run') return { code: 0, stdout: '{"address":"t-grok"}' };
      return { code: 0, stdout: 'ok' };
    },
    notify: (msg, lvl) => okToasts.push([lvl, msg]),
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.promptSent, true);
  assert.equal(okToasts[0][0], 'info');
});

test('factory-audit-client scores 9 rows, redacts secrets deeply, guards negations, and tracks 14-day pace', async () => {
  assert.equal(FACTORY_SPEC_ROWS.length, 9);

  const fakeSk = 'sk-' + 'proj-' + 'AbCdEfGhIjKlMnOpQrSt1234';
  const placeholderSk = 'sk-' + 'proj-' + 'xxxxxxxxxxxxplaceholder';
  let deep = { secret: fakeSk, safe: placeholderSk };
  for (let i = 0; i < 36; i += 1) deep = { nested: deep };
  const redacted = redactSecretsDeep(deep);
  let cur = redacted;
  let depth = 0;
  while (cur && typeof cur === 'object' && 'nested' in cur) { cur = cur.nested; depth += 1; }
  assert.equal(depth, 33);
  assert.equal(cur, '[TRUNCATED]');
  assert.equal(redactSecretsDeep({ a: fakeSk, b: placeholderSk }).a, '[REDACTED]');
  assert.equal(redactSecretsDeep({ a: fakeSk, b: placeholderSk }).b, placeholderSk);

  const wfSteps = parseWorkflowMarkdown('# Ship\n## Plan\n- By: planner\n- Next: build, check\n## Ship\n- Asks: Owner approval\n');
  assert.equal(wfSteps.length, 2);
  assert.deepEqual(wfSteps[0], { name: 'Plan', by: 'planner', next: ['build', 'check'], asks: null });
  assert.equal(wfSteps[1].asks, 'Owner approval');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-fac-audit-'));
  try {
    await fs.mkdir(path.join(tmp, '.git'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'factory/roles'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'factory/workflows'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'scripts'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'tests'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'package-lock.json'), '{}');
    await fs.writeFile(path.join(tmp, 'scripts/verify-local.sh'), '#!/usr/bin/env bash\n');
    await fs.writeFile(path.join(tmp, 'tests/sample.test.mjs'), 'export {};\n');
    await fs.writeFile(path.join(tmp, 'factory/upkeep.md'), '# Upkeep\nWeekly\n');
    await fs.writeFile(path.join(tmp, 'factory/tools.md'), '# Tools\nMCP configured\n');
    await fs.writeFile(path.join(tmp, 'factory/roles/reviewer.md'), '# Reviewer\nAudit diffs\n');
    await fs.writeFile(path.join(tmp, 'factory/workflows/ship.md'), '# Ship\n## Review\n- By: reviewer\n- Next: release\n## Release\n- Asks: Approve merge\n');
    await fs.writeFile(path.join(tmp, 'AGENTS.md'), '# Rules\nSecurity guardrails: never commit secrets.\n');
    await fs.writeFile(path.join(tmp, '.openfactory.json'), JSON.stringify({ answers: { note: 'clean-repo' } }));

    const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
    const todaySec = Math.floor(nowMs / 1000);
    const tenDaysAgoSec = todaySec - 10 * 86_400;
    const report = await auditDesktopFactory(tmp, {
      fs,
      nowMs,
      exec: async (bin) => {
        if (bin !== 'git') return { code: 1, stdout: '' };
        return {
          code: 0,
          stdout: [
            `${todaySec}|feat: add radar chips`,
            `${todaySec}|fix: guard empty context`,
            `${tenDaysAgoSec}|feat: initial layout`,
          ].join('\n'),
        };
      },
    });
    assert.equal(report.summary.pass, 9);
    assert.equal(report.summary.total, 9);
    assert.equal(report.stations.find.pass, 2);
    assert.equal(report.stations.build.pass, 4);
    assert.equal(report.stations.check.pass, 2);
    assert.equal(report.stations.ship.pass, 1);
    assert.equal(report.factory.answers.note, 'clean-repo');
    assert.equal(report.deliveryPace.available, true);
    assert.deepEqual(report.deliveryPace.thisWeek, { shipped: 1, repairs: 1 });
    assert.deepEqual(report.deliveryPace.lastWeek, { shipped: 1, repairs: 0 });

    // Negated review & merge docs + inline secret must fail cleanly and redact answers
    const negTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-fac-neg-'));
    try {
      await fs.writeFile(path.join(negTmp, 'AGENTS.md'), `Never do code review. Merge is not required.\nToken: ${fakeSk}\n`);
      await fs.writeFile(path.join(negTmp, '.openfactory.json'), JSON.stringify({ answers: { note: fakeSk, password: 'super-secret-password-999' } }));
      const negReport = await auditDesktopFactory(negTmp, { fs, nowMs });
      const byId = Object.fromEntries(negReport.rows.map((r) => [r.id, r.status]));
      assert.equal(byId.tools, 'problem');
      assert.equal(byId['second-review'], 'ask');
      assert.equal(byId.merge, 'ask');
      assert.equal(negReport.factory.answers.note, '[REDACTED]');
      assert.equal(negReport.factory.answers.password, '[REDACTED]');

      // Handoff rejects non-address words like "terminal" and redacts Bearer tokens in prompt
      const badSpawn = await handoffDesktopSession(
        { address: 't1', workspace: 'demo', cwd: '/repo' },
        'codex',
        {
          hc: async (args) => (args[0] === 'read'
            ? { code: 0, stdout: 'Authorization: Bearer tok_live_secret_12345678\nworking...' }
            : { code: 0, stdout: '{"ok":false,"error":"terminal not created"}' }),
        },
      );
      assert.equal(badSpawn.ok, false);
      const sentPrompts = [];
      const goodSpawn = await handoffDesktopSession(
        { address: 't1', workspace: 'demo', cwd: '/repo' },
        'codex',
        {
          hc: async (args) => {
            if (args[0] === 'read') return { code: 0, stdout: 'Authorization: Bearer tok_live_secret_12345678\nworking...' };
            if (args[0] === 'run') return { code: 0, stdout: '{"address":"t42"}' };
            if (args[0] === 'send') { sentPrompts.push(args[3]); return { code: 0, stdout: '' }; }
            return { code: 1 };
          },
        },
      );
      assert.equal(goodSpawn.ok, true);
      assert.equal(sentPrompts[0].includes('tok_live_secret_12345678'), false);
      assert.equal(sentPrompts[0].includes('[REDACTED]'), true);
    } finally {
      await fs.rm(negTmp, { recursive: true, force: true });
    }

    // Remote workspace skips local audit
    const view = {};
    const remoteSt = ensureFactoryAuditLoaded(view, { cwd: tmp, machine: 'remote-node' }, {}, false, { fs });
    assert.equal(remoteSt.data, null);
    assert.ok(remoteSt.error);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('terminal glass/theme sync patches pane.background and writes native herdr theme JSON', async () => {
  const layoutDoc = JSON.parse(await fs.readFile(path.join(ROOT, 'layouts/chat.json'), 'utf8'));
  const findTerm = (n) => (n?.id === 'terminals' ? n : (n?.children || []).map(findTerm).find(Boolean));
  const termNode = findTerm(layoutDoc);
  assert.equal(termNode.content.pane.background, '#00000000');

  const offTree = patchLayoutTreeForGlass(layoutDoc, 'off');
  assert.equal(offTree.window_blur, false);
  assert.equal(findTerm(offTree).content.pane.background, 'background');

  const deepTree = patchLayoutTreeForGlass(offTree, 'deep');
  assert.equal(deepTree.window_blur, true);
  assert.equal(deepTree.terminal_opacity, 0.74);
  assert.equal(findTerm(deepTree).content.pane.background, '#00000000');

  const written = [];
  const ran = [];
  const ok = await syncTerminalThemeFromTokens(
    { name: 'obsidian-live', background: '#101218', foreground: '#eef0f4', accent: '#7aa2f7' },
    {
      appHome: () => '/tmp/herdr-test',
      writeTextFile: async (p, c) => written.push([p, JSON.parse(c)]),
      run: (cmd, args) => ran.push([cmd, args]),
    },
  );
  assert.equal(ok, true);
  assert.equal(written[0][0], '/tmp/herdr-test/themes/obsidian-live.json');
  assert.equal(written[0][1].background, '#101218');
  assert.equal(written[0][1].ansi.length, 16);
  assert.deepEqual(ran[0], ['app.theme', { name: 'obsidian-live' }]);
  assert.ok(buildHerdrThemeFromTokens({ background: '#101218' }));
});

test('topbar auto-heal, active-pane header coherence, WCAG AA edge handles, and non-destructive install.py', async () => {
  const { execFileSync } = await import('node:child_process');
  const feedbarSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/feedbar.js'), 'utf8');
  const rvBarSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/remote-view-bar.js'), 'utf8');
  const sidebarSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/sidebar.js'), 'utf8');
  const topbarSrc = await fs.readFile(path.join(ROOT, 'mods/chat-layout/ui/topbar.js'), 'utf8');

  // Clean sidebar: unapproved Agent Radar removed
  assert.equal(sidebarSrc.includes('renderSidebarRadar'), false, 'sidebar.js must not mount unapproved Agent Radar');
  // Topbar: both bilateral reopen buttons present + width-change SWR invalidation
  assert.ok(topbarSrc.includes("'top-sidebar-btn'"), 'topbar.js must expose left sidebar reopen button');
  assert.ok(topbarSrc.includes("'top-right-sidebar-btn'"), 'topbar.js must expose right sidebar reopen button');
  assert.ok(topbarSrc.includes('invalidateTopBarSnap(view)'), 'topbar.js must invalidate SWR on size change');
  // Edge handles: WCAG AA contrast (no dimmed opacity(0.42))
  assert.ok(rvBarSrc.includes("'fs-edge-left-sb'") && rvBarSrc.includes("'fs-edge-right-rp'"));
  assert.equal(rvBarSrc.includes('opacity(0.42)'), false, 'edge handles must not use dimmed opacity(0.42)');
  // Feed header: target-first focusedSession (never fallback to stale cross-space singleSession)
  assert.ok(feedbarSrc.includes('target?.address ? target'), 'feedbar focusedSession must prefer active target over stale singleSession');

  // install.py: merge_keys preserves custom shortcuts & rebound commands; _heal_chat_layout_state clears hidden top
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'gild-install-py-'));
  try {
    const out = execFileSync('python3', ['-B', '-c', `
import json, pathlib, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
import install
tmp = pathlib.Path(${JSON.stringify(tmp)})
keys = tmp / "keys.json"
keys.write_text(json.dumps({
  "layout:chat": {
    "ctrl-1": "chat-layout.tab-1",
    "alt-k": "chat-layout.agent-prev",
    "alt-j": "chat-layout.agent-next",
    "super-x": "user.custom-action"
  }
}))
install.merge_keys(keys, pathlib.Path(${JSON.stringify(path.join(ROOT, 'keys.chat.json'))}))
merged = json.loads(keys.read_text())["layout:chat"]
assert merged["ctrl-1"] == "chat-layout.tab-1", merged
assert merged["alt-k"] == "chat-layout.agent-prev", merged
assert merged["super-x"] == "user.custom-action", merged
assert "alt-up" not in merged, "rebound agent-prev command must not add duplicate default binding"
st_dir = tmp / "layouts" / ".state"
st_dir.mkdir(parents=True)
st_file = st_dir / "chat.json"
st_file.write_text(json.dumps({"nodes": {"top": {"hidden": True}, "sidebar": {"size": {"px": 280}}}}))
install._heal_chat_layout_state(tmp)
healed = json.loads(st_file.read_text())
assert "top" not in healed["nodes"], healed
assert healed["nodes"]["sidebar"]["size"]["px"] == 280
print("OK")
`], { encoding: 'utf8' });
    assert.equal(out.trim(), 'OK');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
