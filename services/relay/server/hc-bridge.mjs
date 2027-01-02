import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { closeHerdrSession } from './artifact-review.mjs';
import { createDesktopSync } from './desktop-sync.mjs';
import { createDoriAvatarHelper } from './dori-avatar.mjs';
import { createDoriHelper } from './dori-bridge.mjs';
import { createFileIoHelper } from './file-io.mjs';
import { createMachinesStatusHelper } from './machines-status.mjs';
import { createProbeCache } from './probe-cache.mjs';
import { createRemoteViewHelper } from './remote-view.mjs';
import { createSessionHistoryHelper, extractResumeIdFromArgv, extractScreenHint, extractSessionDirFromArgv, parseLaunchedAddress } from './session-history.mjs';
import { foldTerminalsAndWorkspaces, isInternalInfraTerminal } from './terminal-rules.mjs';

export { foldTerminalsAndWorkspaces };

export const normalizeMaxTurns = (raw) => {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '0' || s === 'all') return '0';
  if (/^[1-9]\d*$/.test(s)) return String(Math.min(5000, Number(s)));
  return '';
};

const PROBES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../probes');
const HC_BIN = process.env.HERDR_HC_BIN || 'hc';
const NON_AGENT_KEYS = new Set(['mole', 'mo', 'bash', 'zsh', 'fish', 'sh', 'pwsh', 'powershell', 'cmd', 'nvim', 'vim', 'tmux', 'htop', 'btop', 'lazygit', 'yazi', 'ranger', 'fzf', 'watch', 'top', 'less', 'man', 'ssh']);
const LOCAL_HOST_ALIASES = new Set([
  os.hostname().toLowerCase(),
  os.hostname().replace(/\.local$/i, '').toLowerCase(),
  String(process.env.HERDR_HOST_LABEL || '').trim().toLowerCase(),
].filter(Boolean));
export const isLocalMachineName = (m) => {
  const clean = String(m || '').trim().toLowerCase();
  if (!clean) return true;
  if (LOCAL_HOST_ALIASES.has(clean)) return true;
  const envLabel = String(process.env.HERDR_HOST_LABEL || '').trim().toLowerCase();
  return Boolean(envLabel && clean === envLabel);
};

export const defaultExec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { timeout: opts.timeout || 18000, maxBuffer: 14 * 1024 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
      (err, stdout, stderr) => {
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
    if (opts.input && child.stdin) child.stdin.end(opts.input);
  });

export const splitAddress = (addr) => {
  const s = String(addr || '').trim();
  if (s.startsWith('dori://')) return { machine: s.slice(7) === 'local' ? null : s.slice(7), bare: s, isDori: true };
  const idx = s.indexOf('/');
  return idx >= 0 ? { machine: s.slice(0, idx), bare: s.slice(idx + 1), isDori: false } : { machine: null, bare: s, isDori: false };
};

export const detectProvider = (tm) => {
  const fg = String(tm?.foreground?.name || tm?.program?.key || '').toLowerCase();
  const app = String(tm?.status?.app || tm?.report?.app || tm?.app || '').toLowerCase();
  const where = String(tm?.where || tm?.labels?.where || '').toLowerCase();
  const argv = Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv.join(' ').toLowerCase() : '';
  const hay = `${fg} ${app} ${where} ${argv} ${String(tm?.title || '').toLowerCase()} ${String(tm?.agent || tm?.template || '').toLowerCase()}`;
  if (app === 'antigravity' || app === 'agy' || /\bagy\b|antigravity/.test(hay)) return 'agy';
  if (app === 'codex' || /\bcodex\b/.test(hay)) return 'codex';
  if (app === 'omo' || app === 'omp' || app === 'senpi' || /\b(?:omo|omp|senpi)\b|omo-ai/.test(hay)) return 'omo';
  if (app === 'claude' || app === 'claude-code' || /\bclaude\b/.test(hay)) return 'claude';
  return 'generic';
};

export const isAgentTerminal = (tm) => {
  if (isInternalInfraTerminal(tm)) return false;
  if (detectProvider(tm) !== 'generic') return true;
  const argv = Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv : [];
  const base = (s) => String(s || '').trim().split(/[\\/]/).pop().toLowerCase();
  const b0 = base(argv[0]);
  const argvTarget = /^(?:ba|z|fi|da|a|k|tc|c)?sh$|^env$/i.test(b0) && argv[1] && !String(argv[1]).startsWith('-') ? base(argv[1]) : b0;
  const keys = [
    tm?.program?.key, tm?.program?.name, tm?.status?.app, tm?.report?.app, tm?.app,
    tm?.foreground?.name, tm?.agent, tm?.name, argvTarget,
  ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
  if (keys.some((k) => NON_AGENT_KEYS.has(k))) return false;
  if (tm?.program && typeof tm.program.agent === 'boolean') return tm.program.agent;
  return false;
};

const PROBE_BUNDLES = {
  agy_probe: ['agy_discover.py', 'cockpit_telemetry.py', 'agy_subagents.py', 'agy_transcript.py', 'agy_swarm.py', 'agy_probe.py'],
  codex_probe: ['probe_common.py', 'codex_transcript.py', 'codex_probe.py'],
  omo_probe: ['probe_common.py', 'omo_transcript.py', 'omo_probe.py'],
  config_probe: ['config_helpers.py', 'omo_graph_helper.py', 'config_probe.py'],
  remote_view_probe: ['remote_view_consent.py', 'remote_view_displays.py', 'remote_view_input.py', 'remote_view_probe.py'],
};

const stripLocalImports = (code) =>
  code
    .replace(/^sys\.path\.insert\(.*$/gm, '')
    .replace(/^from (?:probe_common|cockpit_telemetry|agy_discover|agy_subagents|agy_transcript|agy_swarm|codex_transcript|omo_transcript|config_helpers|omo_graph_helper|git_manygit|remote_view_consent|remote_view_displays|remote_view_input) import (?:\([\s\S]*?\)|[^\n]+)$/gm, '');

export const createHcBridge = (execFn = defaultExec) => {
  const scriptCache = new Map(), zipCache = new Map(), pyBinCache = new Map(), pinnedConvMap = new Map(), pinEpochMap = new Map(), addrBlankEpochMap = new Map();
  const cache = createProbeCache({ maxEntries: 96 });
  let cachedDori = { ts: 0, info: null };
  const HIGH_CONF_CONV_SOURCES = new Set(['resume_arg', 'pid', 'db_title', 'db_screen', 'screen_match', 'omo_session', 'codex_rollout']);
  const cleanTitleHint = (raw) => {
    const s = String(raw || '').trim().replace(/^(?:Antigravity CLI|Antigravity|Codex|Claude Code|OmO)\s*[·•-]\s*/i, '').trim();
    return (!s || /^(?:cmd\.exe|pwsh\.exe|powershell\.exe|zsh|bash|sh|fish|antigravity(?:\s+cli)?|codex|claude(?:\s+code)?|omo)$/i.test(s)) ? '' : s;
  };
  const pinKeyFor = (tm) => `${tm?.address || ''}|${tm?.provider || ''}|${tm?.fgPid || 0}|${tm?.createdMs || 0}|${cleanTitleHint(tm?.statusTitle || tm?.title || '').toLowerCase()}`;
  const readValidPin = (pinKey, addrKey) => {
    const ent = pinnedConvMap.get(pinKey);
    if (!ent) return '';
    if (addrKey && ent.addrEpoch !== (addrBlankEpochMap.get(addrKey) || 0)) return '';
    return ent.convId || '';
  };
  const hasPinnedConv = (tm) => Boolean(tm?.resumeId || readValidPin(pinKeyFor(tm), String(tm?.address || '').trim()));

  const loadProbe = async (name) => {
    if (scriptCache.has(name)) return scriptCache.get(name);
    const files = PROBE_BUNDLES[name] || [`${name}.py`];
    const parts = [];
    for (let i = 0; i < files.length; i += 1) {
      const raw = await fs.readFile(path.join(PROBES_DIR, files[i]), 'utf8');
      parts.push(files.length > 1 ? stripLocalImports(raw) : raw);
      if (files[i] === 'agy_discover.py') parts.push('real = real_path');
    }
    const combined = parts.join('\n\n');
    scriptCache.set(name, combined);
    return combined;
  };

  const runPy = async (machine, src, pyArgs = [], timeout = 15000) => {
    const effMachine = isLocalMachineName(machine) ? null : machine;
    const key = effMachine || '__local__';
    const isWin = effMachine ? /(?:^|[-_.])win(?:dows|\d*|$)/i.test(effMachine) : process.platform === 'win32';
    const baseBins = isWin ? ['python', 'python3'] : ['python3', 'python'];
    const order = pyBinCache.has(key) ? [pyBinCache.get(key), ...baseBins] : baseBins;
    let payload = src;
    if (isWin) {
      payload = zipCache.get(src);
      if (!payload) {
        payload = `import base64,zlib;exec(compile(zlib.decompress(base64.b64decode('${zlib.deflateSync(Buffer.from(src, 'utf8')).toString('base64')}')).decode('utf-8'),'<probe>','exec'))`;
        zipCache.set(src, payload);
      }
    }
    for (const py of [...new Set(order)]) {
      const args = effMachine
        ? ['exec', '--on', effMachine, '--', py, '-B', '-X', 'utf8', '-c', payload, ...pyArgs]
        : ['-B', '-X', 'utf8', '-c', payload, ...pyArgs];
      const res = await execFn(effMachine ? HC_BIN : py, args, { timeout });
      if (res.code === 0) {
        pyBinCache.set(key, py);
        return res.stdout.trim();
      }
    }
    return '';
  };

  const dori = createDoriHelper(runPy);
  const doriAvatar = createDoriAvatarHelper(runPy);
  const desktopSync = createDesktopSync(runPy);
  const fileIo = createFileIoHelper({ execFn, runPy, splitAddress });
  let lastMachines = [];

  const listMachines = (force = false) =>
    cache.getOrLoad('machines', 5000, async () => {
      const res = await execFn(HC_BIN, ['machine', 'ls', '--json']);
      const hostName = (process.env.HERDR_HOST_LABEL || os.hostname() || '').trim().replace(/\.local$/i, '') || null;
      const list = [{ id: null, name: null, hostName, label: hostName ? `${hostName} (local)` : 'This machine (local)', status: 'ready' }];
      if (res.code === 0 && res.stdout.trim()) {
        try {
          const parsed = JSON.parse(res.stdout);
          for (const m of (Array.isArray(parsed) ? parsed : (parsed.machines || []))) {
            const nm = String(m.name || m.id || '').trim();
            const id = String(m.id || m.machine_id || '').trim() || null;
            if (nm) list.push({ id, name: nm, label: nm, status: String(m.state || m.status || 'ready') });
          }
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
        }
      }
      lastMachines = list;
      return list;
    }, { force });

  const listTerminals = async (force = false, opts = null) => {
    const enrichedList = await cache.getOrLoad('terminals', 1500, async () => {
      const res = await execFn(HC_BIN, ['ls', '--json']);
      if (res.code !== 0 || !res.stdout.trim()) return [];
      try {
        const parsed = JSON.parse(res.stdout);
        const raw = Array.isArray(parsed) ? parsed : (parsed.terminals || []);
        const baseList = raw.filter((tm) => tm?.address && tm.finished_ms == null).map((tm) => {
          const provider = detectProvider(tm);
          const statusTitle = typeof tm.status === 'object' && tm.status?.title ? String(tm.status.title).trim() : '';
          return {
            address: tm.address, machine: splitAddress(tm.address).machine,
            name: tm.name || tm.foreground?.name || provider || tm.address, title: String(tm.title || '').trim(),
            statusTitle,
            where: String(tm.where || '').trim(),
            paneId: tm.paneId || tm.pane_id || null,
            pane: tm.pane || null,
            ...(tm.isPrimaryAgent === true ? { isPrimaryAgent: true } : {}),
            doriRole: String(tm.labels?.['dori.role'] || '').trim(),
            doriLane: String(tm.labels?.['dori.lane'] || '').trim(),
            labels: tm.labels && typeof tm.labels === 'object' ? tm.labels : null,
            template: String(tm.template || '').trim(),
            cwd: tm.foreground?.cwd || tm.cwd || '', fgPid: tm.foreground?.pid || 0, createdMs: tm.created_ms || 0,
            statusMs: Number(tm.status_ms || 0),
            resumeId: extractResumeIdFromArgv(Array.isArray(tm.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm.argv) ? tm.argv : null)),
            sessionDir: extractSessionDirFromArgv(Array.isArray(tm.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm.argv) ? tm.argv : null)),
            parent: tm.parent || null, provider, status: typeof tm.status === 'string' ? tm.status : (tm.status?.state || null),
            isAgent: isAgentTerminal(tm),
          };
        });
        return Promise.all(baseList.map((tm) =>
          (tm.isAgent && !tm.fgPid) ? enrichTerminal(tm, force) : tm,
        ));
      } catch (err) {
        if (err instanceof SyntaxError) return [];
        throw err;
      }
    }, { force });
    return foldTerminalsAndWorkspaces(enrichedList, { machines: Array.isArray(opts?.machines) ? opts.machines : lastMachines });
  };

  const getDori = async (machines, force = false) => {
    if (!force && Date.now() - cachedDori.ts < 30000) return cachedDori.info;
    cachedDori = { ts: Date.now(), info: await dori.detectDori(machines) };
    return cachedDori.info;
  };

  const readScreen = async (address, lines = 140) => {
    const res = await execFn(HC_BIN, ['read', '--lines', String(lines), address]);
    return res.code === 0 ? res.stdout : '';
  };

  const sendText = (address, text, force = true) => execFn(HC_BIN, force ? ['send', '--force', address, text] : ['send', address, text]);
  const sendKeys = (address, keys) => execFn(HC_BIN, ['keys', address, ...keys]);
  const closeSession = async ({ address, mode = 'tab' }) => {
    cache.invalidatePrefix('terminals');
    return closeHerdrSession({ address, mode, execFn, hcBin: HC_BIN, splitAddress });
  };

  const launchAgent = async ({ machine, cwd, argv }) => {
    const cmd = Array.isArray(argv) && argv.length > 0 ? argv : [process.platform === 'win32' ? 'pwsh' : 'bash'];
    const args = ['run', '--json', '--bg', '--keep', '--no-parent', ...(machine ? ['--on', machine] : []), ...(cwd ? ['--cwd', cwd] : []), '--', ...cmd];
    cache.invalidatePrefix('terminals');
    const res = await execFn(HC_BIN, args);
    return { ...res, address: parseLaunchedAddress(res.stdout) };
  };

  const getTerminalMeta = (address, force = false) => {
    if (!address || String(address).startsWith('dori://')) return Promise.resolve(null);
    return cache.getOrLoad(`tmeta:${address}`, 10000, async () => {
      const res = await execFn(HC_BIN, ['get', '--json', address], { timeout: 4000 });
      return res.code === 0 ? parseJsonSafe(res.stdout, null) : null;
    }, { force });
  };

  const enrichTerminal = async (tm, force = false) => {
    if (!tm?.address || tm.address.startsWith('dori://') || (!force && tm.fgPid > 0 && tm.createdMs > 0)) return tm;
    const meta = await getTerminalMeta(tm.address, force);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return tm;
    const fgArgv = Array.isArray(meta.foreground?.argv) ? meta.foreground.argv : (Array.isArray(meta.argv) ? meta.argv : null);
    const statusTitle = typeof meta.status === 'object' && meta.status?.title ? String(meta.status.title).trim() : (tm.statusTitle || '');
    return {
      ...tm,
      cwd: meta.foreground?.cwd || meta.cwd || tm.cwd || '',
      fgPid: Number(meta.foreground?.pid || tm.fgPid || 0),
      createdMs: Number(meta.created_ms || tm.createdMs || 0),
      statusMs: Number(meta.status_ms || tm.statusMs || 0),
      statusTitle,
      resumeId: tm.resumeId || extractResumeIdFromArgv(fgArgv),
      sessionDir: tm.sessionDir || extractSessionDirFromArgv(fgArgv),
      provider: tm.provider && tm.provider !== 'generic' ? tm.provider : detectProvider({ ...tm, ...meta }),
    };
  };

  const parseJsonSafe = (out, fb = null) => {
    if (!out || out === 'null') return fb;
    try { return JSON.parse(out); } catch { return fb; }
  };

  const probeNative = async (tm, force = false, rawScreen = '', opts = {}) => {
    const addrKey = String(tm?.address || '').trim();
    const screenHint = extractScreenHint(rawScreen);
    const isBlank = screenHint === '__BLANK__';
    if (isBlank && addrKey) addrBlankEpochMap.set(addrKey, (addrBlankEpochMap.get(addrKey) || 0) + 1);
    const reqAddrEpoch = addrKey ? (addrBlankEpochMap.get(addrKey) || 0) : 0;
    const full = await enrichTerminal(tm, force);
    if (!full || !['agy', 'codex', 'omo'].includes(full.provider)) return null;
    const { machine, bare } = splitAddress(full.address);
    const pinKey = pinKeyFor(full);
    if (isBlank) {
      pinEpochMap.set(pinKey, (pinEpochMap.get(pinKey) || 0) + 1);
      pinnedConvMap.delete(pinKey);
    }
    const reqPinEpoch = pinEpochMap.get(pinKey) || 0;
    const cliResumeId = full.resumeId || extractResumeIdFromArgv(full.fgArgv);
    const softPin = (!cliResumeId && !isBlank) ? readValidPin(pinKey, addrKey) : '';
    const resumeArg = cliResumeId || (softPin ? (full.provider === 'agy' ? `pin:${softPin}` : softPin) : '');
    const sessionDir = full.sessionDir || extractSessionDirFromArgv(full.fgArgv);
    const statusTitle = cleanTitleHint(full.statusTitle || full.title || '');
    const maxTurns = normalizeMaxTurns(opts?.maxTurns);
    const screenKey = isBlank ? '__BLANK__' : (screenHint ? screenHint.slice(0, 48) : '');
    const out = await cache.getOrLoad(
      `native:${full.address}|${full.provider}|${full.fgPid || 0}|${full.createdMs || 0}|${resumeArg}|${sessionDir}|${full.cwd || ''}|${statusTitle}|${screenKey}|${maxTurns}|${reqAddrEpoch}:${reqPinEpoch}`, 1800,
      async () => parseJsonSafe(await runPy(machine, await loadProbe(`${full.provider}_probe`), [full.cwd || '', bare, String(full.fgPid || ''), String(full.createdMs || ''), full.workspace || '', screenHint, resumeArg, statusTitle, sessionDir, maxTurns]), null),
      { force: force || isBlank },
    );
    if (!isBlank && (!addrKey || (addrBlankEpochMap.get(addrKey) || 0) === reqAddrEpoch) && (pinEpochMap.get(pinKey) || 0) === reqPinEpoch) {
      if (out?.convId && HIGH_CONF_CONV_SOURCES.has(out.convSource)) {
        pinnedConvMap.set(pinKey, { convId: String(out.convId), addrEpoch: reqAddrEpoch });
        if (pinnedConvMap.size > 96) pinnedConvMap.delete(pinnedConvMap.keys().next().value);
      } else if (softPin && (!out?.convId || (out.convId !== softPin && out.convSource !== 'pin'))) {
        pinnedConvMap.delete(pinKey);
      }
    }
    return out;
  };

  const resolveContext = async (tm) => {
    if (!tm) return { cwd: '', convId: '' };
    if (['agy', 'omo', 'codex'].includes(tm.provider)) {
      const nat = await probeNative(tm);
      return { cwd: nat?.resolvedCwd || tm.cwd || '', convId: String(nat?.convId || '') };
    }
    return { cwd: tm.cwd || '', convId: '' };
  };

  const resolveEffectiveCwd = async (tm) => (await resolveContext(tm)).cwd;

  const probeSlash = (tm) => (!tm || tm.provider === 'generic')
    ? Promise.resolve([])
    : cache.getOrLoad(`slash:${tm.address}|${tm.provider}`, 30000, async () => {
        const parsed = parseJsonSafe(await runPy(splitAddress(tm.address).machine, await loadProbe('slash_probe'), [tm.provider, await resolveEffectiveCwd(tm)]), {});
        return Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.commands) ? parsed.commands : []);
      });

  const normalizeSubRepo = (subRepoRaw = '') => {
    const clean = String(subRepoRaw || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean || clean.includes('\0') || /^[A-Za-z]:/.test(clean)) return '';
    const segs = clean.split('/').filter(Boolean);
    return (!segs.length || segs.some((s) => s === '.' || s === '..')) ? '' : segs.join('/');
  };
  const probeGit = (tm, opts = {}) => {
    const scope = opts.scope === 'current' ? 'current' : 'all';
    const remotes = String(opts.remotes ?? '1') === '0' || opts.remotes === false ? '0' : '1';
    const subRepo = normalizeSubRepo(opts.subRepo);
    const extra = subRepo ? ['--sub-repo', subRepo] : [];
    return cache.getOrLoad(`git:${tm?.address || ''}|${scope}|${remotes}|${subRepo}`, 5000, async () => parseJsonSafe(
      await runPy(splitAddress(tm?.address).machine, await loadProbe('git_probe'), [await resolveEffectiveCwd(tm), 'overview', scope, remotes, ...extra], 20000),
      { isRepo: false, dirtyCount: 0, commits: [], worktrees: [], submodules: [], prs: [], issues: [] },
    ));
  };
  const probeGitCommit = (tm, sha, subRepoRaw = '') => {
    const subRepo = normalizeSubRepo(subRepoRaw);
    const extra = subRepo ? ['--sub-repo', subRepo] : [];
    return cache.getOrLoad(`gitc:${tm?.address || ''}|${subRepo}|${sha}`, 60000, async () =>
      parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('git_probe'), [await resolveEffectiveCwd(tm), 'commit', String(sha || ''), ...extra], 12000), { error: 'commit not found' }));
  };
  const probeDags = (tm) => cache.getOrLoad(`dags:${tm?.address || ''}`, 3000, async () => {
    const { cwd, convId } = await resolveContext(tm);
    return parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('dag_probe'), [cwd, 'list', convId], 15000), { root: '', activeCount: 0, runs: [], library: [] });
  });
  const invalidateDag = async (tm, runKey, target = 'failed') => {
    cache.invalidatePrefix(`dags:${tm?.address || ''}`);
    return parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('dag_probe'), [await resolveEffectiveCwd(tm), 'invalidate', String(runKey || ''), String(target || 'failed')], 12000), { ok: false, error: 'failed to invalidate' });
  };
  const probeDiff = (tm) => cache.getOrLoad(`diff:${tm?.address || ''}`, 4000, async () =>
    parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('diff_probe'), [await resolveEffectiveCwd(tm)], 18000), { isRepo: false, files: [] }));
  const probeFiles = (tm) => cache.getOrLoad(`files:${tm?.address || ''}`, 15000, async () => {
    const parsed = parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('file_probe'), [await resolveEffectiveCwd(tm)], 15000), {});
    return Array.isArray(parsed?.files) ? parsed.files : [];
  });
  const readConfig = (tm) => cache.getOrLoad(`cfg:${tm?.address || ''}|${tm?.provider || 'agy'}`, 10000, async () =>
    parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('config_probe'), ['read', tm?.provider || 'agy'], 12000), { fields: [] }));
  const writeConfig = async (tm, key, value) => {
    cache.invalidatePrefix(`cfg:${tm?.address || ''}`);
    cache.invalidatePrefix(`native:${tm?.address || ''}`);
    return parseJsonSafe(await runPy(splitAddress(tm?.address).machine, await loadProbe('config_probe'), ['set', tm?.provider || 'agy', JSON.stringify({ [String(key)]: value })], 12000), { ok: false });
  };

  const groupNativeProbeItems = (rawList = []) => {
    const byMachine = new Map();
    for (const tm of (Array.isArray(rawList) ? rawList : [])) {
      if (!tm?.address || tm.isDoriInternal || !['agy', 'codex', 'claude', 'omo'].includes(tm.provider)) continue;
      const mKey = tm.machine || '__local__';
      if (!byMachine.has(mKey)) byMachine.set(mKey, { machine: tm.machine || null, items: [] });
      byMachine.get(mKey).items.push({
        address: tm.address, provider: tm.provider, cwd: tm.cwd || '',
        fgPid: tm.fgPid || 0, createdMs: tm.createdMs || 0, resumeId: tm.resumeId || '',
        statusTitle: tm.statusTitle || '',
        status: tm.status || '', statusMs: Number(tm.statusMs || 0),
      });
    }
    return byMachine;
  };

  const collectNativeTitles = async (rawList = [], force = false) => {
    const byMachine = groupNativeProbeItems(rawList);
    const merged = {};
    await Promise.all([...byMachine.entries()].map(async ([mKey, group]) => {
      const payloadItems = group.items.map(({ status: _s, statusMs: _sm, ...it }) => it);
      const sig = payloadItems.map((x) => `${x.address}:${x.provider}:${x.cwd}:${x.fgPid}:${x.createdMs}:${x.resumeId}:${x.statusTitle}`).join('|');
      const map = await cache.getOrLoad(`ntitles:${mKey}|${sig}`, 15000, async () => {
        const out = await runPy(group.machine, await loadProbe('session_titles_probe'), [JSON.stringify(payloadItems)], 8000);
        const parsed = parseJsonSafe(out, {});
        return parsed && typeof parsed === 'object' ? parsed : {};
      }, { force }).catch(() => ({}));
      Object.assign(merged, map);
    }));
    return merged;
  };

  const collectNativeMeta = async (rawList = [], force = false) => {
    const byMachine = groupNativeProbeItems(rawList);
    const titles = {};
    const statuses = {};
    await Promise.all([...byMachine.entries()].map(async ([mKey, group]) => {
      const payloadItems = group.items.map(({ status: _s, statusMs: _sm, ...it }) => it);
      const sig = group.items.map((x) => `${x.address}:${x.provider}:${x.cwd}:${x.fgPid}:${x.createdMs}:${x.resumeId}:${x.statusTitle}:${x.status}:${x.statusMs}`).join('|');
      const meta = await cache.getOrLoad(`nmeta:${mKey}|${sig}`, 2500, async () => {
        const out = await runPy(group.machine, await loadProbe('session_titles_probe'), [JSON.stringify(payloadItems), '--with-status'], 8000);
        const parsed = parseJsonSafe(out, null);
        if (!parsed || typeof parsed !== 'object') return { titles: {}, statuses: {} };
        const tMap = parsed.titles && typeof parsed.titles === 'object' ? parsed.titles : {};
        const sMap = parsed.statuses && typeof parsed.statuses === 'object' ? parsed.statuses : {};
        return { titles: tMap, statuses: sMap };
      }, { force }).catch(() => ({ titles: {}, statuses: {} }));
      Object.assign(titles, meta.titles || {});
      Object.assign(statuses, meta.statuses || {});
    }));
    return { titles, statuses };
  };

  const machinesStatus = createMachinesStatusHelper({ runPy, loadProbe, cache, listMachines, listTerminals });
  const remoteView = createRemoteViewHelper({ runPy, loadProbe, cache });
  const sessionHistory = createSessionHistoryHelper({ runPy, loadProbe, execFn, hcBin: HC_BIN, cache, listMachines, listTerminals });

  return {
    listMachines, listTerminals, getDori, fetchDoriFeed: dori.fetchDoriFeed, sendDori: dori.sendDori,
    fetchDoriAvatar: doriAvatar.fetchDoriAvatar, fetchDoriAvatarMeta: doriAvatar.fetchDoriAvatarMeta,
    uploadDoriAvatar: doriAvatar.uploadDoriAvatar, deleteDoriAvatar: doriAvatar.deleteDoriAvatar,
    probeMachinesStatus: machinesStatus.probeMachinesStatus,
    probeRemoteViewInfo: remoteView.probeRemoteViewInfo,
    captureRemoteViewFrame: remoteView.captureRemoteViewFrame,
    sendRemoteViewInput: remoteView.sendRemoteViewInput,
    pauseRemoteView: remoteView.pauseRemoteView,
    setupRemoteView: remoteView.setupRemoteView,
    probeSessionHistory: sessionHistory.probeHistory,
    resumeSession: sessionHistory.resumeSession,
    enrichTerminal, collectNativeTitles, collectNativeMeta,
    collectDesktopSnapshots: desktopSync.collectDesktopSnapshots, pushPrefsToDesktop: desktopSync.pushPrefsToDesktop,
    readScreen, sendText, sendKeys, closeSession, launchAgent, probeNative, hasPinnedConv, probeSlash,
    probeGit, probeGitCommit, probeDags, invalidateDag, probeDiff, probeFiles, readConfig, writeConfig,
    ...fileIo,
  };
};
