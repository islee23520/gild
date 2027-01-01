import fs from 'node:fs/promises';
import path from 'node:path';
import { handleAgentSummon, handleAgentSummonPoll } from './agent-summon.mjs';
import { handleBrowserRoute } from './browser-routes.mjs';
import { createCanvasEventBus, createCanvasRouteHandler } from './canvas-routes.mjs';
import { createFactoryAuditHandler } from './factory-audit.mjs';
import { createHarnessRouteHandler } from './harness-routes.mjs';
import { handleRemoteViewViewerRoute } from './rv-viewer-route.mjs';
import { createSessionHandoffHandler } from './session-handoff.mjs';
import { handleWorkspaceGuestsGet, handleWorkspaceGuestsPost } from './workspace-guests.mjs';
import { handleChatAnswer } from './answer-dispatch.mjs';
import { handleArtifactReview, handleDoriSummon, handleSessionClose, handleSessionPin, handleSidebarArchive } from './artifact-review.mjs';
import { buildCorsHeaders, extractBearer, handleAuthAndSetupRoutes, readBodyJson, sendJson, sendJsonWithEtag, stripRelayBasePath } from './auth-routes.mjs';
import { createDeviceControlHub } from './device-control.mjs';
import { E2EE_V2_VERSION } from './e2ee.mjs';
import { isE2eeControlPlanePath } from './saas-guard.mjs';
import { createHostTrustStore, createLocalSecretManager, createTicketStore } from './security-tickets.mjs';
import { cleanNativeSessionTitle, mergeDesktopSnapshots } from './desktop-sync.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { normalizeMaxTurns } from './hc-bridge.mjs';
import { detectPendingPrompt } from './prompt-detect.mjs';
import { spawnLocalPty } from './pty-ws.mjs';
import { extractScreenHint } from './session-history.mjs';
import { createResolvedStatusStore, inspectScreenStatus, reconcileSessionStatus, screenOutpacesNativeTurns } from './session-status.mjs';
import { APP_VERSION, handleSiteRequest, resolveApkInfo, resolveDesktopInfo } from './site-routes.mjs';
import { createLocalSseRegistry, handleSseEvents } from './sse-events.mjs';
import { handleMediaAndStudioRoutes, handlePublicStudioAssets } from './studio-routes.mjs';
import { maybeRouteViaTenantHub } from './tenant-proxy.mjs';
import { foldTerminalsAndWorkspaces } from './terminal-rules.mjs';
import { groupTurnParts, normalizeChatTurns, parseScreenTranscript, summarizeWorkBlock } from './transcript.mjs';
import { extractTurnAttachments } from './turn-artifacts.mjs';
import { createUserAvatarStore } from './user-avatar.mjs';
import { resolveVoiceLiveCapabilities } from './voice-live-ws.mjs';

const enrichTurns = (turns, defaultMachine = null) =>
  normalizeChatTurns(
    (Array.isArray(turns) ? turns : []).map((tn) => {
      const { work, text } = groupTurnParts(tn);
      const { media, artifacts } = extractTurnAttachments({ ...tn, text }, defaultMachine);
      return { ...tn, role: tn.role, text, at: tn.at || '', model: tn.model || '', media, artifacts, work, workSummary: summarizeWorkBlock(work) };
    }),
  );

const turnStableId = (t) => String(t?.id ?? t?.stepIndex ?? t?.uuid ?? t?.invocationId ?? '').trim();

const turnAnchorKey = (t) => {
  const sid = turnStableId(t);
  const role = String(t?.role || '').trim();
  const at = String(t?.at || '').trim();
  const text = String(t?.text || '').trim();
  const ws = String(t?.workSummary || summarizeWorkBlock(t?.work) || '').trim();
  const wl = Array.isArray(t?.work) ? t.work.length : 0;
  return `${sid}\x1f${role}\x1f${at}\x1f${text}\x1f${ws}\x1f${wl}`;
};

const sameTurnIdentity = (a, b, anchored = false) => {
  if (String(a?.role || '').trim() !== 'agent' || String(b?.role || '').trim() !== 'agent') return false;
  const sidA = turnStableId(a);
  const sidB = turnStableId(b);
  if (sidA && sidB) return sidA === sidB;
  const atA = String(a?.at || '').trim();
  const atB = String(b?.at || '').trim();
  if (atA && atB && atA !== atB) return Boolean(anchored);
  return true;
};

const isStreamingGrowth = (prevTurn, nextTurn, anchored = false) => {
  if (!sameTurnIdentity(prevTurn, nextTurn, anchored)) return false;
  const prevText = String(prevTurn?.text || '').trim();
  const nextText = String(nextTurn?.text || '').trim();
  const prevWorkLen = Array.isArray(prevTurn?.work) ? prevTurn.work.length : 0;
  const nextWorkLen = Array.isArray(nextTurn?.work) ? nextTurn.work.length : 0;
  return (nextText.length > prevText.length && (!prevText || nextText.startsWith(prevText)))
    || (nextText === prevText && nextWorkLen > prevWorkLen);
};

const isStreamingRegression = (prevTurn, nextTurn, anchored = false) => {
  if (!sameTurnIdentity(prevTurn, nextTurn, anchored)) return false;
  const prevText = String(prevTurn?.text || '').trim();
  const nextText = String(nextTurn?.text || '').trim();
  const prevWorkLen = Array.isArray(prevTurn?.work) ? prevTurn.work.length : 0;
  const nextWorkLen = Array.isArray(nextTurn?.work) ? nextTurn.work.length : 0;
  return (prevText.length > nextText.length && (!nextText || prevText.startsWith(nextText)))
    || (nextText === prevText && prevWorkLen > nextWorkLen);
};

const isWorkCapUpdate = (prevTurn, nextTurn, anchored = false) => {
  if (!sameTurnIdentity(prevTurn, nextTurn, anchored)) return false;
  const prevText = String(prevTurn?.text || '').trim();
  const nextText = String(nextTurn?.text || '').trim();
  const prevWorkLen = Array.isArray(prevTurn?.work) ? prevTurn.work.length : 0;
  const nextWorkLen = Array.isArray(nextTurn?.work) ? nextTurn.work.length : 0;
  return prevText === nextText && prevWorkLen > 0 && prevWorkLen === nextWorkLen;
};

export const mergeTurnsMonotonic = (prevTurns, nextTurns) => {
  const prev = Array.isArray(prevTurns) ? prevTurns : [];
  const next = Array.isArray(nextTurns) ? nextTurns : [];
  if (!prev.length) return next;
  if (!next.length) return prev;
  const prevKeys = prev.map(turnAnchorKey);
  const nextKeys = next.map(turnAnchorKey);
  const prevLen = prevKeys.length;
  const nextLen = nextKeys.length;

  let bestOffset = null;
  let bestExact = -1;
  let bestOverlap = -1;
  let bestStream = Infinity;
  let bestRelaxed = Infinity;

  for (let offset = -(nextLen - 1); offset <= prevLen - 1; offset += 1) {
    const startJ = Math.max(0, -offset);
    const endJ = Math.min(nextLen, prevLen - offset);
    const overlapLen = endJ - startJ;
    let exactCount = 0;
    let streamCount = 0;
    let relaxedStreamCount = 0;
    let valid = true;
    for (let j = startJ; j < endJ; j += 1) {
      const i = offset + j;
      if (prevKeys[i] === nextKeys[j]) {
        exactCount += 1;
      } else if (isStreamingGrowth(prev[i], next[j], false) || isStreamingRegression(prev[i], next[j], false) || isWorkCapUpdate(prev[i], next[j], false)) {
        streamCount += 1;
      } else if (isStreamingGrowth(prev[i], next[j], true) || isStreamingRegression(prev[i], next[j], true) || isWorkCapUpdate(prev[i], next[j], true)) {
        streamCount += 1;
        relaxedStreamCount += 1;
      } else {
        valid = false;
        break;
      }
    }
    if (relaxedStreamCount > 0 && exactCount === 0) valid = false;
    if (!valid) continue;
    // Prefer more exact matches, longer overlap, fewer streaming mutations, fewer relaxed matches, then rightmost alignment.
    const isBetter = bestOffset === null
      || exactCount > bestExact
      || (exactCount === bestExact && overlapLen > bestOverlap)
      || (exactCount === bestExact && overlapLen === bestOverlap && streamCount < bestStream)
      || (exactCount === bestExact && overlapLen === bestOverlap && streamCount === bestStream && relaxedStreamCount < bestRelaxed)
      || (exactCount === bestExact && overlapLen === bestOverlap && streamCount === bestStream && relaxedStreamCount === bestRelaxed && offset > bestOffset);
    if (isBetter) {
      bestOffset = offset;
      bestExact = exactCount;
      bestOverlap = overlapLen;
      bestStream = streamCount;
      bestRelaxed = relaxedStreamCount;
    }
  }

  if (bestOffset === null) return next;

  const startJ = Math.max(0, -bestOffset);
  const endJ = Math.min(nextLen, prevLen - bestOffset);
  const prefix = bestOffset > 0
    ? prev.slice(0, bestOffset)
    : (bestOffset < 0 ? next.slice(0, -bestOffset) : []);
  const overlap = [];
  for (let j = startJ; j < endJ; j += 1) {
    const i = bestOffset + j;
    overlap.push(isStreamingRegression(prev[i], next[j], bestExact > 0) ? prev[i] : next[j]);
  }
  const suffix = (bestOffset + nextLen < prevLen)
    ? prev.slice(bestOffset + nextLen)
    : ((bestOffset + nextLen > prevLen) ? next.slice(prevLen - bestOffset) : []);
  return [...prefix, ...overlap, ...suffix];
};

const normStartedAt = (v) => (v === null || v === undefined || v === '' || v === 0 || v === '0') ? '' : String(v).trim();
const normFgPid = (tm) => {
  const s = String(tm?.fgPid || tm?.foreground?.pid || '').trim();
  return s === '0' ? '' : s;
};
const extractNativeIdentity = (tm, native = null) => ({
  fgPid: normFgPid(tm),
  provider: String(native?.provider || tm?.provider || '').trim().toLowerCase(),
  convId: String(native?.convId || '').trim(),
  resumeId: String(native?.resumeId || tm?.resumeId || '').trim(),
  startedAt: normStartedAt(native?.startedAt ?? tm?.startedAt ?? tm?.createdMs),
});
const retainedSessionKey = (address, tm, id) =>
  `${address}|${id.fgPid || tm?.fgPid || 0}|${id.provider}|${id.resumeId}|${id.startedAt}|${id.convId}`;
const isIdentityCompatible = (prev, nextId, { isFallback = false, nextHasTurns = false } = {}) => {
  if (!prev) return false;
  if (prev.fgPid && (!nextId.fgPid || prev.fgPid !== nextId.fgPid)) return false;
  if (prev.provider && nextId.provider && prev.provider !== nextId.provider) return false;
  if (prev.convId && nextId.convId && prev.convId !== nextId.convId) return false;
  if (prev.resumeId && nextId.resumeId && prev.resumeId !== nextId.resumeId) return false;
  if (prev.startedAt && (!nextId.startedAt || prev.startedAt !== nextId.startedAt)) return false;
  if (prev.convId && !nextId.convId && !isFallback && nextHasTurns) return false;
  return true;
};
const projectTurns = (turns, reqMaxTurns) => (reqMaxTurns > 0 ? turns.slice(-reqMaxTurns) : turns);

const DEFAULT_PREFS = { theme: 'system', defaultAgent: null, verbose: true, mainAgentIcon: 'default', userAvatarPreset: 'neutral' };
const VALID_MAIN_ICONS = new Set(['default', 'agy', 'codex', 'claude', 'omo']);
const VALID_USER_AVATAR_PRESETS = new Set(['neutral', 'haeun', 'juno', 'mina', 'leo', 'sora', 'taemin', 'yuna', 'sion']);
const buildPrefsPatch = (b) => {
  const patch = {}, icon = typeof b?.mainAgentIcon === 'string' ? b.mainAgentIcon.trim().toLowerCase() : '';
  const preset = typeof b?.userAvatarPreset === 'string' ? b.userAvatarPreset.trim().toLowerCase() : '';
  if (['system', 'dark', 'light'].includes(b?.theme)) patch.theme = b.theme;
  if (b && 'defaultAgent' in b) patch.defaultAgent = b.defaultAgent;
  if (typeof b?.verbose === 'boolean') patch.verbose = b.verbose;
  if (VALID_MAIN_ICONS.has(icon)) patch.mainAgentIcon = icon;
  if (VALID_USER_AVATAR_PRESETS.has(preset)) patch.userAvatarPreset = preset;
  if (Array.isArray(b?.pins)) patch.pins = b.pins.slice(0, 30);
  return patch;
};

export const createRouter = ({ bridge, dataDir, authToken = '', githubAuth = null, relayHub = null, deviceControl = null, ticketStore = null, hostTrustStore = null, saasGuard = null, saasStore = null, basePath = process.env.HERDR_BASE_PATH || '', harnessExecFn = null, factoryRepoRoot = process.cwd(), canvasStore = null, canvasEvents = null, canvasAllowedRoots = null }) => {
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const prefix = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';
  const prefsPath = path.join(dataDir, 'prefs.json');
  const nativeTitleCache = new Map();
  const retainedNativeMap = new Map();
  const activeRetainedKeyByAddr = new Map();
  const chatReqSeqMap = new Map();
  const chatBlankSeqMap = new Map();
  const chatWriteSeqMap = new Map();
  const chatStatusWriteSeqMap = new Map();
  const outpacedRetryMap = new Map();
  const resolvedStatusStore = createResolvedStatusStore();
  const dropRetainedForAddress = (address) => {
    const prevKey = activeRetainedKeyByAddr.get(address);
    if (prevKey) {
      retainedNativeMap.delete(prevKey);
      activeRetainedKeyByAddr.delete(address);
    }
    const addrPrefix = `${address}|`;
    for (const k of retainedNativeMap.keys()) {
      if (k.startsWith(addrPrefix)) retainedNativeMap.delete(k);
    }
  };
  const outpacedRetryKey = (address, rawScreen, turns) => {
    const s = String(rawScreen || '');
    const list = Array.isArray(turns) ? turns : [];
    const last = list.length ? list[list.length - 1] : null;
    return `${address}|${s.length}:${s.slice(-320)}|${list.length}:${String(last?.text || '').length}:${String(last?.text || '').slice(-120)}:${Array.isArray(last?.work) ? last.work.length : 0}`;
  };
  let lastSyncedPersonas = {};
  const titleSessionKey = (tm) => `${tm?.address || ''}|${tm?.fgPid || 0}|${tm?.createdMs || 0}|${tm?.resumeId || ''}`;
  const rememberNativeTitle = (tm, raw) => {
    const clean = cleanNativeSessionTitle(raw);
    const key = titleSessionKey(tm);
    if (!tm?.address || !clean) return '';
    nativeTitleCache.set(key, clean);
    if (nativeTitleCache.size > 160) nativeTitleCache.delete(nativeTitleCache.keys().next().value);
    return clean;
  };
  const ghAuth = githubAuth || createGithubAuth({ dataDir, saasStore, saasRelayOnly: Boolean(saasGuard?.saasRelayOnly) });
  const dcHub = deviceControl || createDeviceControlHub();
  const tickets = ticketStore || createTicketStore(60_000);
  const localSseRegistry = createLocalSseRegistry();
  const localSec = createLocalSecretManager(dataDir);
  localSec.ensure().catch(() => {});
  const userAvatars = createUserAvatarStore(dataDir);
  const handleHarnessRoute = createHarnessRouteHandler({
    bridge,
    ...(harnessExecFn ? { execFn: harnessExecFn } : {}),
  });
  const handleSessionHandoff = createSessionHandoffHandler({ bridge });
  const handleFactoryAudit = createFactoryAuditHandler({ defaultRepoRoot: factoryRepoRoot, bridge });
  const canvasEventBus = canvasEvents || canvasStore?.events || createCanvasEventBus();
  const handleCanvasRoutes = createCanvasRouteHandler({ store: canvasStore, events: canvasEventBus, allowedRoots: canvasAllowedRoots });
  const trustStore = hostTrustStore || createHostTrustStore(dataDir, { saasStore });
  if (relayHub?.attachRevokedStore && dataDir) {
    relayHub.attachRevokedStore(path.join(dataDir, 'revoked-hosts.json'));
  }
  const loadPrefs = async () => {
    try { const parsed = JSON.parse(await fs.readFile(prefsPath, 'utf8')); return { ...DEFAULT_PREFS, ...(parsed && typeof parsed === 'object' ? parsed : {}) }; }
    catch (err) { if (err && (err.code === 'ENOENT' || err instanceof SyntaxError)) return { ...DEFAULT_PREFS }; throw err; }
  };

  const savePrefs = async (patch) => {
    const next = { ...(await loadPrefs()), ...patch, updatedAt: Date.now() };
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(prefsPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  };

  const TICKET_PATHS = new Set(['/api/image', '/api/media', '/api/studio', '/api/dori-avatar', '/api/user-avatar', '/api/events']);
  const isTicketPath = (pn) => TICKET_PATHS.has(pn) || pn.startsWith('/api/studio/') || pn.startsWith('/api/html-asset/') || pn === '/api/remote-view/viewer' || pn.startsWith('/api/remote-view/viewer/');
  const resolveAuthUser = async (req, url) => {
    if (await localSec.verifyLoopbackRequest(req)) {
      const ghOn = await ghAuth.isConfigured();
      const owners = ghOn && ghAuth.getLocalOwners ? await ghAuth.getLocalOwners() : [];
      return { login: owners[0] || '__local__', id: 'local-mcp', kind: 'local-mcp', isLocalOwner: true };
    }
    if (isTicketPath(url.pathname)) {
      const qTkt = url.searchParams.get('ticket') || '';
      const cMatch = url.pathname.startsWith('/api/html-asset/') ? /(?:^|;\s*)gild_asset_tkt=([^;]+)/.exec(String(req.headers.cookie || '')) : null;
      let cTkt = '';
      if (cMatch) { try { cTkt = decodeURIComponent(cMatch[1]); } catch { cTkt = ''; } }
      const tUser = tickets.verify(qTkt || cTkt);
      if (tUser) return tUser;
    }
    const tok = extractBearer(req, url, { allowQueryToken: isTicketPath(url.pathname) && process.env.HERDR_ALLOW_QUERY_TOKEN === '1', allowCookie: true });
    if (authToken && tok === authToken) return { login: '__local__', id: 'static', kind: 'client', isLocalOwner: true };
    const ghEnabled = await ghAuth.isConfigured();
    if (ghEnabled && tok) {
      const dev = await ghAuth.verifyDeviceToken(tok);
      if (!dev) return null;
      const isLocalOwner = ghAuth.isLocalOwner ? await ghAuth.isLocalOwner(dev.login) : true;
      return { ...dev, isLocalOwner };
    }
    if (!authToken && !ghEnabled) return { login: '__local__', id: 'open', kind: 'client', isLocalOwner: true };
    return null;
  };
  const checkAuth = async (req, url) => Boolean(await resolveAuthUser(req, url));

  const resolveTerminal = async (address) => {
    const list = await bridge.listTerminals();
    return list.find((x) => x.address === address) || { address, provider: 'generic', status: null, statusMs: 0, cwd: '', fgPid: 0, createdMs: 0, workspace: '' };
  };

  return async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, buildCorsHeaders(req));
      return res.end();
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    url.pathname = stripRelayBasePath(url.pathname, prefix);
    const p = url.pathname;

    if (p === '/api/health' && req.method === 'GET') {
      const ghEnabled = await ghAuth.isConfigured();
      const user = await resolveAuthUser(req, url);
      const info = await ghAuth.getInfo();
      const apk = await resolveApkInfo(dataDir);
      const desktop = await resolveDesktopInfo(dataDir);
      const isAdmin = Boolean(user && (ghAuth.isAdmin ? await ghAuth.isAdmin(user.login) : user.isLocalOwner));
      return sendJson(res, 200, {
        ok: true, version: APP_VERSION,
        authRequired: Boolean(authToken) || ghEnabled,
        authorized: Boolean(user),
        isAdmin,
        githubAuthEnabled: ghEnabled,
        multiTenant: ghAuth.isMultiTenant ? ghAuth.isMultiTenant() : false,
        saasRelayOnly: Boolean(saasGuard?.saasRelayOnly || info.saasRelayOnly),
        inviteGated: Boolean(info.inviteGated),
        e2eeSupported: true,
        e2eeVersion: E2EE_V2_VERSION,
        requireE2ee: Boolean(saasGuard?.requireE2ee),
        apkAvailable: apk.available,
        apkVersion: apk.version,
        apkSha256: apk.sha256 || '',
        apkSize: apk.size || 0,
        iosTestflightUrl: String(process.env.HERDR_IOS_TESTFLIGHT_URL || '').trim(),
        iosVersion: String(process.env.HERDR_IOS_VERSION || `v${APP_VERSION}`).trim(),
        desktopVersion: desktop.version,
        desktopAvailable: desktop.available,
        desktopSha256: desktop.sha256 || '',
        voiceLive: resolveVoiceLiveCapabilities(process.env),
        accountLogin: user?.login && user.login !== '__local__' ? user.login : '',
      });
    }

    try {
      if (await handleAuthAndSetupRoutes({ req, res, url, githubAuth: ghAuth, isAuthorized: checkAuth, resolveAuthUser, sendJson, readBodyJson, ticketStore: tickets, saasGuard, relayHub, saasStore, hostTrustStore: trustStore, localSseRegistry })) {
        return undefined;
      }
    } catch (err) {
      return sendJson(res, 400, { error: String(err?.message || err) });
    }

    if (!p.startsWith('/api/')) {
      if (await handleSiteRequest(req, res, p, { dataDir, basePath: prefix })) return undefined;
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (await handlePublicStudioAssets({ req, res, pathname: p, dataDir })) {
      return undefined;
    }
    const authUser = await resolveAuthUser(req, url);
    if (!authUser) return sendJson(res, 401, { error: 'Unauthorized' });
    if (authUser.kind === 'host') return sendJson(res, 403, { error: '호스트 토큰으로는 모바일 제어 API를 호출할 수 없습니다.' });
    if (saasGuard) {
      const rl = saasGuard.checkApiRate(authUser.login || saasGuard.getClientIp(req));
      if (!rl.ok) {
        res.writeHead(429, { ...buildCorsHeaders(req), 'content-type': 'application/json; charset=utf-8', 'retry-after': String(rl.retryAfterSec) });
        return res.end(JSON.stringify({ ok: false, code: 'rate_limited', error: 'API 요청 한도를 초과했습니다.', retryAfterSec: rl.retryAfterSec }));
      }
    }

    try {
      if (saasGuard?.requireE2ee && !isE2eeControlPlanePath(p)) {
        const hint = String(req.headers['x-gild-e2ee'] || '').trim().toLowerCase();
        if (hint === 'v1') {
          return sendJson(res, 426, { ok: false, code: 'upgrade_required', error: 'gild-e2ee-v2 required' }, req);
        }
        return sendJson(res, 403, { ok: false, code: 'e2ee_required', error: 'E2EE v2 envelope required' }, req);
      }
      const multiTenant = ghAuth.isMultiTenant ? ghAuth.isMultiTenant() : false;
      const reqDeviceId = String(authUser.id || req.headers['x-gild-device-id'] || req.headers['x-gonow-device-id'] || '').trim();
      if ((relayHub || !authUser.isLocalOwner) && await maybeRouteViaTenantHub({ req, res, url, pathName: p, authUser, relayHub, multiTenant, saasGuard, deviceId: reqDeviceId })) {
        return undefined;
      }
      if (p.startsWith('/api/e2ee/')) {
        return sendJson(res, 503, { ok: false, code: 'host_offline', error: 'No connected host tunnel' }, req);
      }
      if (await handleCanvasRoutes({ req, res, url, pathname: p, readBodyJson, sendJson, authUser })) return undefined;
      if (p === '/api/state' && req.method === 'GET') {
        const forceSync = url.searchParams.get('forceSync') === '1';
        const machines = await bridge.listMachines(forceSync);
        const [rawTerminals, localPrefs] = await Promise.all([bridge.listTerminals(forceSync, { machines }), loadPrefs()]);
        const [dori, desktopSnaps, nativeMeta] = await Promise.all([
          bridge.getDori(machines, forceSync),
          bridge.collectDesktopSnapshots ? bridge.collectDesktopSnapshots(machines, forceSync) : Promise.resolve([]),
          bridge.collectNativeMeta
            ? bridge.collectNativeMeta(rawTerminals, forceSync)
            : (bridge.collectNativeTitles
                ? bridge.collectNativeTitles(rawTerminals, forceSync).then((titles) => ({ titles: titles || {}, statuses: {} }))
                : Promise.resolve({ titles: {}, statuses: {} })),
        ]);
        const probedTitles = nativeMeta?.titles || {};
        const probedStatuses = nativeMeta?.statuses || {};
        const cachedTitles = {};
        if (!forceSync) {
          for (const tm of rawTerminals) {
            const hit = nativeTitleCache.get(titleSessionKey(tm));
            if (hit) cachedTitles[tm.address] = hit;
          }
        }
        const nativeTitles = { ...cachedTitles, ...(probedTitles || {}) };
        const syncedSettings = mergeDesktopSnapshots(desktopSnaps, localPrefs);
        lastSyncedPersonas = syncedSettings.personas || {};
        const reconciledTerminals = rawTerminals.map((tm) => {
          const freshResolved = resolvedStatusStore.getFresh(tm);
          const applied = freshResolved
            ? (freshResolved.status === tm.status ? tm : { ...tm, status: freshResolved.status })
            : tm;
          if (freshResolved?.status === 'working') return applied;
          const dbMeta = probedStatuses[tm.address];
          if (applied.status === 'working' && dbMeta && dbMeta.dbStatus === 'CASCADE_RUN_STATUS_IDLE' && dbMeta.turnSettled === true) {
            const tmMs = Number(tm.statusMs ?? tm.seq ?? 0);
            const dbUpdatedMs = Number(dbMeta.updatedMs || 0);
            const prior = resolvedStatusStore.getRaw(tm.address);
            const generationAdvanced = Boolean(prior && tmMs > 0 && tmMs !== prior.seq);
            if (tmMs > 0 && dbUpdatedMs > 0 && dbUpdatedMs < tmMs) return applied;
            if (generationAdvanced && !(dbUpdatedMs >= tmMs)) return applied;
            const nextStatus = reconcileSessionStatus({ rawStatus: applied.status, provider: applied.provider, nativeState: dbMeta });
            return nextStatus !== applied.status ? { ...applied, status: nextStatus } : applied;
          }
          return applied;
        });
        const allFolded = foldTerminalsAndWorkspaces(reconciledTerminals, { doriInfo: dori, personas: syncedSettings.personas, pins: syncedSettings.pins, nativeTitles, machines });
        const doriHcSessions = allFolded.filter((t) => t.isDoriInternal);
        const terminals = allFolded.filter((t) => !t.isDoriInternal);
        const agents = terminals.filter((t) => t.isAgent);
        const rootAgents = agents.filter((t) => !t.isSubAgent);
        const blocked = agents.filter((t) => t.status === 'blocked');
        const doriOut = dori ? { ...dori, hcCount: doriHcSessions.length } : null;
        const login = authUser.login && authUser.login !== '__local__' ? authUser.login : '';
        return sendJson(res, 200, {
          version: '0.2.6', machines, terminals, agents, rootAgents, blocked,
          dori: doriOut, doriHcSessions, prefs: syncedSettings, syncedSettings,
          sidebarState: syncedSettings.sidebarState,
          accountLogin: login, multiTenant, hostConnected: true, hosts: login && relayHub ? relayHub.listHosts(login) : [], ts: Date.now(),
        });
      }

      if (p === '/api/chat' && req.method === 'GET') {
        const address = String(url.searchParams.get('address') || '').trim();
        if (!address) return sendJson(res, 400, { error: 'address required' });
        if (address.startsWith('dori://')) {
          const dori = await bridge.getDori(await bridge.listMachines());
          const feed = await bridge.fetchDoriFeed(dori);
          return sendJson(res, 200, {
            terminal: { address, name: dori?.label || 'Direct Bot', isDori: true, isAgent: true, status: feed.waiting ? 'working' : 'idle', machine: dori?.machine || null },
            dori,
            turns: enrichTurns(feed.turns, dori?.machine || null),
            threads: feed.threads,
            waiting: feed.waiting,
            usingNative: true,
            rawScreen: '',
            pendingPrompt: null,
            ts: Date.now(),
          });
        }
        const chatReqSeq = (chatReqSeqMap.get(address) || 0) + 1;
        chatReqSeqMap.set(address, chatReqSeq);
        const tm = await resolveTerminal(address);
        const forceProbe = url.searchParams.get('force') === '1';
        const maxTurns = normalizeMaxTurns(url.searchParams.get('maxTurns'));
        const reqMaxTurns = maxTurns === '0' ? 0 : (maxTurns ? Number(maxTurns) : 0);
        const isFullRead = maxTurns === '0';
        const rawScreen = await bridge.readScreen(address, 140);
        const blankScreen = extractScreenHint(rawScreen) === '__BLANK__';
        if (blankScreen) {
          if (chatReqSeq > (chatBlankSeqMap.get(address) || 0)) chatBlankSeqMap.set(address, chatReqSeq);
          if (chatReqSeq >= (chatWriteSeqMap.get(address) || 0)) dropRetainedForAddress(address);
        }
        const preSuperseded = (chatBlankSeqMap.get(address) || 0) > chatReqSeq || (chatWriteSeqMap.get(address) || 0) > chatReqSeq;
        const [nativeRes, localPrefs] = await Promise.all([
          preSuperseded ? Promise.resolve(null) : bridge.probeNative(tm, forceProbe || blankScreen, rawScreen, { maxTurns }),
          loadPrefs(),
        ]);
        let native = nativeRes;
        if (!blankScreen && !preSuperseded && !forceProbe && native?.turns?.length && screenOutpacesNativeTurns(rawScreen, native.turns)) {
          const retryKey = outpacedRetryKey(address, rawScreen, native.turns);
          const nowMs = Date.now();
          const prevAt = outpacedRetryMap.get(retryKey) || 0;
          if (!prevAt || (nowMs - prevAt) >= 4_000) {
            outpacedRetryMap.delete(retryKey);
            outpacedRetryMap.set(retryKey, nowMs);
            if (outpacedRetryMap.size > 64) outpacedRetryMap.delete(outpacedRetryMap.keys().next().value);
            const freshNative = await bridge.probeNative(tm, true, rawScreen, { maxTurns });
            if (freshNative?.turns?.length) {
              const curId = extractNativeIdentity(tm, native);
              const freshId = extractNativeIdentity(tm, freshNative);
              const compat = isIdentityCompatible(curId, freshId, { isFallback: false, nextHasTurns: true });
              native = compat
                ? {
                    ...freshNative,
                    turns: mergeTurnsMonotonic(native.turns, freshNative.turns),
                    totalTurns: Math.max(Number(freshNative.totalTurns) || 0, Number(native.totalTurns) || 0),
                  }
                : freshNative;
            }
          }
        }
        let staleFallback = false;
        let fallbackStatusFresh = true;
        const rawNorm = String(tm.status || '').trim().toLowerCase();
        const tmStatusMs = Number(tm.statusMs || 0);
        const latestBlankSeq = chatBlankSeqMap.get(address) || 0;
        const supersededByBlank = latestBlankSeq > chatReqSeq;
        const supersededByNewer = (chatWriteSeqMap.get(address) || 0) > chatReqSeq || (chatStatusWriteSeqMap.get(address) || 0) > chatReqSeq;
        if (!blankScreen && !supersededByBlank && !supersededByNewer) {
          const activeKey = activeRetainedKeyByAddr.get(address);
          const prevGood = activeKey ? retainedNativeMap.get(activeKey) : null;
          const nextId = extractNativeIdentity(tm, native);
          if (native?.turns?.length) {
            const compat = Boolean(prevGood && prevGood.seq > latestBlankSeq && isIdentityCompatible(prevGood, nextId, { isFallback: false, nextHasTurns: true }));
            if (prevGood && !compat) dropRetainedForAddress(address);
            const basePrev = compat ? prevGood : null;
            const mergedTurns = basePrev ? mergeTurnsMonotonic(basePrev.turns, native.turns) : native.turns;
            const projected = projectTurns(mergedTurns, reqMaxTurns);
            const totalTurns = Math.max(Number(native.totalTurns) || 0, Number(basePrev?.totalTurns) || 0, mergedTurns.length);
            const prevPrefixPreserved = Boolean(
              basePrev?.turns?.length
              && mergedTurns.length >= basePrev.turns.length
              && turnAnchorKey(mergedTurns[0]) === turnAnchorKey(basePrev.turns[0]),
            );
            const prevAllKnown = Boolean(basePrev?.hasMoreOlder === false && prevPrefixPreserved && mergedTurns.length >= totalTurns);
            const baseHasMore = (native.hasMoreOlder === false || prevAllKnown)
              ? (totalTurns > mergedTurns.length)
              : (isFullRead
                  ? Boolean(native.hasMoreOlder || totalTurns > mergedTurns.length)
                  : Boolean(native.hasMoreOlder || basePrev?.hasMoreOlder || totalTurns > mergedTurns.length));
            const hasMoreOlder = baseHasMore || (mergedTurns.length > projected.length);
            const { turns: _t, totalTurns: _tt, hasMoreOlder: _hm, ...meta } = native;
            const nextKey = retainedSessionKey(address, tm, nextId);
            if (activeKey && activeKey !== nextKey) dropRetainedForAddress(address);
            retainedNativeMap.delete(nextKey);
            chatWriteSeqMap.set(address, chatReqSeq);
            retainedNativeMap.set(nextKey, {
              ...nextId,
              turns: mergedTurns,
              totalTurns,
              hasMoreOlder: baseHasMore,
              meta,
              updatedAt: Date.now(),
              seq: chatReqSeq,
              statusMs: tmStatusMs,
              rawStatus: rawNorm,
            });
            activeRetainedKeyByAddr.set(address, nextKey);
            while (retainedNativeMap.size > 64) {
              const oldestKey = retainedNativeMap.keys().next().value;
              retainedNativeMap.delete(oldestKey);
              for (const [a, k] of activeRetainedKeyByAddr.entries()) {
                if (k === oldestKey) activeRetainedKeyByAddr.delete(a);
              }
            }
            native = { ...meta, turns: projected, totalTurns, hasMoreOlder };
          } else {
            const compat = Boolean(prevGood && isIdentityCompatible(prevGood, nextId, { isFallback: true, nextHasTurns: false }));
            if (prevGood && !compat) {
              dropRetainedForAddress(address);
            } else if (prevGood && prevGood.seq > latestBlankSeq && (Date.now() - prevGood.updatedAt) < 15_000) {
              const projected = projectTurns(prevGood.turns, reqMaxTurns);
              const totalTurns = Math.max(Number(prevGood.totalTurns) || 0, prevGood.turns.length);
              const hasMoreOlder = Boolean(prevGood.hasMoreOlder) || (prevGood.turns.length > projected.length);
              native = { ...prevGood.meta, turns: projected, totalTurns, hasMoreOlder };
              staleFallback = true;
              fallbackStatusFresh = prevGood.statusMs === tmStatusMs && prevGood.rawStatus === rawNorm;
            }
          }
        }
        const convTitle = (!blankScreen && !supersededByBlank && !supersededByNewer) ? rememberNativeTitle(tm, native?.convTitle) : '';
        const bare = address.includes('/') ? address.slice(address.indexOf('/') + 1) : address;
        const pickNewerOv = (a, b) => (!a ? b : (!b ? a : (Number(b.updatedAt || 0) >= Number(a.updatedAt || 0) ? b : a)));
        const ov = pickNewerOv(
          lastSyncedPersonas[address] || (bare ? lastSyncedPersonas[bare] : null),
          localPrefs?.personas?.[address] || (bare ? localPrefs?.personas?.[bare] : null),
        );
        const customTitle = String(ov?.sessionTitle || ov?.bio || '').trim().slice(0, 84);
        const { fgArgv: _dropArgv, ...safeTm } = tm;
        const nativeOut = native && typeof native === 'object' && Array.isArray(native.artifacts)
          ? { ...native, artifacts: native.artifacts.map((a) => (a && typeof a === 'object' ? { ...a, machine: a.machine || tm.machine || null } : a)) }
          : native;
        const usingNative = Boolean(nativeOut?.turns?.length);
        const turns = enrichTurns(usingNative ? nativeOut.turns : parseScreenTranscript(rawScreen), tm.machine || null);
        const screenStatus = inspectScreenStatus(rawScreen, tm.provider);
        const statusNative = (!staleFallback || fallbackStatusFresh) ? nativeOut : null;
        const rawPendingPrompt = detectPendingPrompt({ status: tm.status, nativePrompt: statusNative?.pendingPrompt, rawScreen });
        const pendingPrompt = (rawPendingPrompt?.source === 'status' && screenStatus === 'ready') ? null : rawPendingPrompt;
        const reconciledStatus = reconcileSessionStatus({ rawStatus: tm.status, provider: tm.provider, rawScreen, nativeState: statusNative, pendingPrompt });
        if (!supersededByBlank && !supersededByNewer) {
          chatStatusWriteSeqMap.set(address, chatReqSeq);
          if (reconciledStatus !== rawNorm || screenStatus || statusNative?.dbStatus || pendingPrompt || resolvedStatusStore.getFresh(tm)) {
            resolvedStatusStore.record(address, { status: reconciledStatus, rawStatus: tm.status, statusMs: tmStatusMs });
          }
        }
        const baseTermOut = customTitle
          ? { ...safeTm, sessionTitle: customTitle, isCustomTitle: true }
          : (convTitle ? { ...safeTm, sessionTitle: convTitle, isCustomTitle: false } : safeTm);
        const termOut = { ...baseTermOut, status: reconciledStatus };
        const totalTurns = usingNative && Number.isFinite(Number(nativeOut?.totalTurns)) && Number(nativeOut.totalTurns) > 0
          ? Math.max(Number(nativeOut.totalTurns), turns.length)
          : turns.length;
        const hasMoreOlder = usingNative ? Boolean(nativeOut?.hasMoreOlder) : false;
        const payload = { terminal: termOut, native: nativeOut, convTitle, turns, totalTurns, hasMoreOlder, usingNative, staleFallback, rawScreen, pendingPrompt, ts: Date.now() };
        const etagView = { terminal: termOut, native: nativeOut, convTitle, turns, totalTurns, hasMoreOlder, usingNative, rawScreen, pendingPrompt };
        return sendJsonWithEtag(req, res, 200, payload, etagView);
      }

      if (p === '/api/git' && req.method === 'GET') {
        const tm = await resolveTerminal(String(url.searchParams.get('address') || '').trim());
        const subRepo = String(url.searchParams.get('subRepo') || '').trim();
        return sendJson(res, 200, await bridge.probeGit(tm, { scope: url.searchParams.get('scope') === 'current' ? 'current' : 'all', remotes: url.searchParams.get('remotes') === '0' ? '0' : '1', ...(subRepo ? { subRepo } : {}) }));
      }
      if (p === '/api/git/commit' && req.method === 'GET') {
        const sha = String(url.searchParams.get('sha') || '').trim();
        if (!sha) return sendJson(res, 400, { error: 'sha required' });
        const subRepo = String(url.searchParams.get('subRepo') || '').trim();
        return sendJson(res, 200, await bridge.probeGitCommit(await resolveTerminal(String(url.searchParams.get('address') || '').trim()), sha, ...(subRepo ? [subRepo] : [])));
      }
      if (p === '/api/dags' && req.method === 'GET') return sendJson(res, 200, await bridge.probeDags(await resolveTerminal(String(url.searchParams.get('address') || '').trim())));
      if (p === '/api/dags/invalidate' && req.method === 'POST') {
        const b = await readBodyJson(req);
        if (!b.key) return sendJson(res, 400, { error: 'key required' });
        const out = await bridge.invalidateDag(await resolveTerminal(String(b.address || '')), String(b.key), String(b.target || 'failed'));
        return sendJson(res, out?.ok === false ? 502 : 200, out);
      }
      if (p === '/api/diff' && req.method === 'GET') return sendJson(res, 200, await bridge.probeDiff(await resolveTerminal(String(url.searchParams.get('address') || '').trim())));
      if (p === '/api/files' && req.method === 'GET') {
        const q = String(url.searchParams.get('q') || '').trim().toLowerCase(), all = await bridge.probeFiles(await resolveTerminal(String(url.searchParams.get('address') || '').trim()));
        return sendJson(res, 200, { files: (q ? all.filter((f) => String(f).toLowerCase().includes(q)) : all).slice(0, 60) });
      }
      if (p === '/api/slash' && req.method === 'GET') return sendJson(res, 200, { commands: await bridge.probeSlash(await resolveTerminal(String(url.searchParams.get('address') || '').trim())) });
      if (p === '/api/config') {
        if (req.method === 'GET') return sendJson(res, 200, await bridge.readConfig(await resolveTerminal(String(url.searchParams.get('address') || '').trim())));
        if (req.method === 'POST') {
          const b = await readBodyJson(req);
          if (!b.address || !b.key) return sendJson(res, 400, { error: 'address and key required' });
          const out = await bridge.writeConfig(await resolveTerminal(String(b.address)), b.key, b.value, b.scope || 'user');
          return sendJson(res, out?.ok === false ? 502 : 200, out);
        }
      }
      if (p === '/api/send' && req.method === 'POST') {
        const b = await readBodyJson(req), addr = String(b.address || '');
        if (!addr || typeof b.text !== 'string') return sendJson(res, 400, { error: 'address and text required' });
        if (addr.startsWith('dori://')) { const out = await bridge.sendDori(await bridge.getDori(await bridge.listMachines()), b.text, b.replyTarget || null); return sendJson(res, out.ok ? 200 : 502, out); }
        const out = await bridge.sendText(addr, b.text, b.force === undefined ? true : Boolean(b.force));
        return sendJson(res, out.code === 0 ? 200 : 502, { ok: out.code === 0, stdout: out.stdout, stderr: out.stderr });
      }
      if (p === '/api/keys' && req.method === 'POST') {
        const b = await readBodyJson(req);
        if (!b.address || !Array.isArray(b.keys) || !b.keys.length) return sendJson(res, 400, { error: 'address and keys required' });
        const out = await bridge.sendKeys(String(b.address), b.keys.map(String));
        return sendJson(res, out.code === 0 ? 200 : 502, { ok: out.code === 0, stdout: out.stdout, stderr: out.stderr });
      }
      if (p === '/api/chat/answer' && req.method === 'POST') {
        const r = await handleChatAnswer({ body: await readBodyJson(req), bridge, spawnPty: spawnLocalPty });
        return sendJson(res, r.status, r.payload);
      }
      if (p === '/api/upload' && req.method === 'POST') {
        const b = await readBodyJson(req);
        if (!b.address || !b.name || !b.dataBase64) return sendJson(res, 400, { error: 'address, name, dataBase64 required' });
        const out = await bridge.putFile(String(b.address), String(b.name), String(b.dataBase64));
        return sendJson(res, out.ok ? 200 : 502, out);
      }
      if (p === '/api/artifact' && req.method === 'GET') { const out = await bridge.readArtifact(String(url.searchParams.get('path') || ''), url.searchParams.get('machine') || null); return sendJson(res, out.ok ? 200 : 404, out); }
      if (p === '/api/artifact/review' && req.method === 'POST') { const r = await handleArtifactReview({ body: await readBodyJson(req), bridge }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/sidebar/archive' && req.method === 'POST') { const r = await handleSidebarArchive({ body: await readBodyJson(req), bridge, loadPrefs, savePrefs }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/session/pin' && req.method === 'POST') { const r = await handleSessionPin({ body: await readBodyJson(req), bridge, loadPrefs, savePrefs }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/dori/summon' && req.method === 'POST') { const r = await handleDoriSummon({ body: await readBodyJson(req), bridge }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/agent/summon' && req.method === 'POST') { const r = await handleAgentSummon({ body: await readBodyJson(req), bridge }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/agent/summon/poll' && req.method === 'GET') { const r = await handleAgentSummonPoll({ url, bridge }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/workspace/guests' && req.method === 'GET') { const r = await handleWorkspaceGuestsGet({ url, loadPrefs }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/workspace/guests' && req.method === 'POST') { const r = await handleWorkspaceGuestsPost({ body: await readBodyJson(req), loadPrefs, savePrefs }); return sendJson(res, r.status, r.payload); }
      if (p === '/api/session/close' && req.method === 'POST') { const r = await handleSessionClose({ body: await readBodyJson(req), bridge }); return sendJson(res, r.status, r.payload); }

      if (p === '/api/machines/status' && req.method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const out = bridge.probeMachinesStatus ? await bridge.probeMachinesStatus(force) : { ok: true, machines: [], devices: [], revoked: [], summary: { total: 0, connected: 0, issues: 0, activeAgents: 0 } };
        return sendJson(res, 200, out);
      }
      if (p.startsWith('/api/browser/') && await handleBrowserRoute({ p, method: req.method, url, readBodyJson: () => readBodyJson(req), sendJson: (st, body) => sendJson(res, st, body) })) return;
      if (handleRemoteViewViewerRoute({ p, method: req.method, url, req, res, prefix, buildCorsHeaders })) return;
      if (p === '/api/remote-view/info' && req.method === 'GET') {
        const out = bridge.probeRemoteViewInfo
          ? await bridge.probeRemoteViewInfo({ machine: url.searchParams.get('machine') || null, force: url.searchParams.get('force') === '1' })
          : { ok: false, error: 'remote view not supported' };
        return sendJson(res, out?.ok ? 200 : 502, out);
      }
      if (p === '/api/remote-view/frame' && req.method === 'GET') {
        const out = bridge.captureRemoteViewFrame
          ? await bridge.captureRemoteViewFrame({
              machine: url.searchParams.get('machine') || null,
              displayId: url.searchParams.get('displayId') || '',
              maxWidth: url.searchParams.get('maxWidth') || 1280,
              quality: url.searchParams.get('quality') || 70,
              sinceHash: url.searchParams.get('sinceHash') || '',
            })
          : { ok: false, status: 501, error: 'remote view not supported' };
        return sendJson(res, out?.status || (out?.ok ? 200 : 502), out);
      }
      if (p === '/api/remote-view/input' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const out = bridge.sendRemoteViewInput
          ? await bridge.sendRemoteViewInput(b)
          : { ok: false, status: 501, error: 'remote view not supported' };
        return sendJson(res, out?.status || (out?.ok ? 200 : 502), out);
      }
      if (p === '/api/remote-view/pause' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const out = bridge.pauseRemoteView
          ? await bridge.pauseRemoteView(b)
          : { ok: false, status: 501, error: 'remote view pause not supported' };
        return sendJson(res, out?.status || (out?.ok ? 200 : 502), out);
      }
      if (p === '/api/remote-view/setup' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const out = bridge.setupRemoteView
          ? await bridge.setupRemoteView(b)
          : { ok: false, status: 501, error: 'remote view setup not supported' };
        return sendJson(res, out?.status || (out?.ok ? 200 : 502), out);
      }
      if (p === '/api/remote-view/signal' && req.method === 'POST') {
        return sendJson(res, 501, {
          ok: false,
          code: 'webrtc_not_enabled',
          transport: 'e2ee-frame-v1',
          supportedTransports: ['e2ee-frame-v1'],
          error: 'Phase 2 WebRTC signaling is not enabled yet; use e2ee-frame-v1.',
        });
      }
      if (p === '/api/dori-avatar/meta' && req.method === 'GET') {
        const out = bridge.fetchDoriAvatarMeta ? await bridge.fetchDoriAvatarMeta(await bridge.getDori(await bridge.listMachines())) : { ok: true, hasCustom: false, version: 0 };
        return sendJson(res, 200, out);
      }
      if (p === '/api/dori-avatar' && req.method === 'GET') {
        const out = bridge.fetchDoriAvatar ? await bridge.fetchDoriAvatar(await bridge.getDori(await bridge.listMachines())) : { ok: false, error: 'not supported' };
        if (!out?.ok) return sendJson(res, 404, { error: out?.error || 'avatar not found' });
        res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': out.mime || 'image/png', 'cache-control': 'private, max-age=60' });
        return res.end(out.data);
      }
      if (p === '/api/dori-avatar' && req.method === 'POST') {
        const b = await readBodyJson(req, 3 * 1024 * 1024);
        const dori = await bridge.getDori(await bridge.listMachines());
        const out = b?.action === 'reset'
          ? (bridge.deleteDoriAvatar ? await bridge.deleteDoriAvatar(dori) : { ok: false, error: 'not supported' })
          : (bridge.uploadDoriAvatar ? await bridge.uploadDoriAvatar(dori, b?.base64 || b?.dataUrl || '') : { ok: false, error: 'not supported' });
        return sendJson(res, out?.ok ? 200 : 400, out);
      }
      if (p === '/api/dori-avatar' && req.method === 'DELETE') {
        const out = bridge.deleteDoriAvatar ? await bridge.deleteDoriAvatar(await bridge.getDori(await bridge.listMachines())) : { ok: false, error: 'not supported' };
        return sendJson(res, out?.ok ? 200 : 400, out);
      }
      if (p === '/api/user-avatar/meta' && req.method === 'GET') {
        const userKey = authUser.login || '__local__';
        return sendJson(res, 200, await userAvatars.fetchUserAvatarMeta(userKey));
      }
      if (p === '/api/user-avatar' && req.method === 'GET') {
        const userKey = authUser.login || '__local__';
        const out = await userAvatars.fetchUserAvatar(userKey);
        if (!out?.ok) return sendJson(res, 404, { ok: false, error: out?.error || 'user avatar not set' });
        res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': out.mime || 'image/png', 'cache-control': 'private, max-age=300' });
        return res.end(out.data);
      }
      if (p === '/api/user-avatar' && req.method === 'POST') {
        const userKey = authUser.login || '__local__';
        let b;
        try {
          b = await readBodyJson(req, 3.5 * 1024 * 1024);
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: String(err?.message || err) });
        }
        const out = b?.action === 'reset'
          ? await userAvatars.deleteUserAvatar(userKey)
          : await userAvatars.uploadUserAvatar(userKey, b?.dataBase64 || b?.imageBase64 || b?.base64 || b?.dataUrl || '');
        return sendJson(res, out?.ok ? 200 : 400, out);
      }
      if (p === '/api/user-avatar' && req.method === 'DELETE') {
        const userKey = authUser.login || '__local__';
        const out = await userAvatars.deleteUserAvatar(userKey);
        return sendJson(res, out?.ok ? 200 : 400, out);
      }
      if (p === '/api/image' && req.method === 'GET') {
        const out = await bridge.readImage(String(url.searchParams.get('path') || ''), url.searchParams.get('machine') || null);
        if (!out.ok) return sendJson(res, 404, { error: out.error });
        res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': out.mime, 'cache-control': 'private, max-age=120' });
        return res.end(out.data);
      }
      if (await handleMediaAndStudioRoutes({ req, res, url, pathname: p, bridge, dataDir, prefix })) {
        return undefined;
      }
      if (p === '/api/sessions/history' && req.method === 'GET') {
        const out = bridge.probeSessionHistory
          ? await bridge.probeSessionHistory({ machine: url.searchParams.get('machine') || null, cwd: url.searchParams.get('cwd') || '', provider: url.searchParams.get('provider') || 'all' })
          : { ok: true, items: [] };
        return sendJson(res, 200, out);
      }
      if (p === '/api/sessions/resume' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const out = bridge.resumeSession
          ? await bridge.resumeSession({ provider: b.provider, id: b.id, machine: b.machine || null, cwd: b.cwd || '', sessionFile: b.sessionFile || '' })
          : { ok: false, status: 501, error: 'resume not supported' };
        return sendJson(res, out.status || (out.ok ? 200 : 502), out);
      }
      if (p === '/api/launch' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const out = await bridge.launchAgent({ machine: b.machine || null, cwd: b.cwd || '', argv: b.argv || null });
        return sendJson(res, out.code === 0 ? 200 : 502, { ok: out.code === 0, address: out.address || '', stdout: out.stdout, stderr: out.stderr });
      }
      if (p === '/api/session/title' && req.method === 'POST') {
        const b = await readBodyJson(req), addr = String(b?.address || '').trim();
        if (!addr) return sendJson(res, 400, { error: 'address required' });
        const title = String(b?.title ?? '').trim().slice(0, 84), now = Date.now(), cur = await loadPrefs();
        const personas = { ...(cur.personas || {}), [addr]: { ...(cur.personas?.[addr] || {}), sessionTitle: title, bio: title, updatedAt: now } };
        await savePrefs({ personas });
        if (bridge.pushPrefsToDesktop) bridge.pushPrefsToDesktop(await bridge.listMachines(), { personaTitle: { address: addr, title, updatedAt: now } }).catch(() => {});
        return sendJson(res, 200, { ok: true, address: addr, sessionTitle: title, isCustomTitle: Boolean(title) });
      }
      if (p === '/api/prefs') {
        if (req.method === 'GET') return sendJson(res, 200, await loadPrefs());
        if (req.method === 'POST') {
          const patch = buildPrefsPatch(await readBodyJson(req)), saved = await savePrefs(patch);
          const { theme: _deviceOnlyTheme, ...syncPatch } = patch;
          if (bridge.pushPrefsToDesktop && Object.keys(syncPatch).length > 0) bridge.pushPrefsToDesktop(await bridge.listMachines(), syncPatch).catch(() => {});
          return sendJson(res, 200, saved);
        }
      }

      if (p === '/api/device/presence' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const rec = dcHub.reportPresence({ ...b, login: authUser.login });
        if (!rec) return sendJson(res, 400, { error: 'deviceId required' });
        const pending = dcHub.drainPendingCommands(authUser.login, rec.deviceId);
        return sendJson(res, 200, { ok: true, presence: rec, commands: pending });
      }
      if (p === '/api/device/presence' && req.method === 'GET') {
        const devId = String(url.searchParams.get('deviceId') || '').trim();
        const poll = url.searchParams.get('poll') === '1';
        const devices = dcHub.listPresence(authUser.login);
        const commands = poll && devId ? dcHub.drainPendingCommands(authUser.login, devId) : [];
        return sendJson(res, 200, { ok: true, accountLogin: authUser.login, devices, commands });
      }
      if (p === '/api/device/control' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const q = dcHub.queueCommand({ ...b, login: authUser.login });
        if (!q.ok) return sendJson(res, q.code === 'no_online_device' ? 404 : 400, q);
        const waitMs = Number.isFinite(Number(b?.waitAckMs)) ? Math.max(0, Math.min(5000, Number(b.waitAckMs))) : 1800;
        const ack = waitMs > 0 ? await dcHub.waitForAck(q.command.cmdId, waitMs) : null;
        return sendJson(res, 200, { ...q, ack });
      }
      if (p === '/api/device/control/ack' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const ack = dcHub.ackCommand({ ...b, login: authUser.login });
        return sendJson(res, ack ? 200 : 400, ack ? { ok: true, ack } : { error: 'cmdId required' });
      }
      if (p === '/api/hosts/pairing-code' && req.method === 'POST') {
        return sendJson(res, 200, { ok: true, ...trustStore.issuePairingCode(authUser.login) });
      }
      if (p === '/api/hosts/trusted' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, hosts: await trustStore.listTrustedHosts(authUser.login), requireHcHost: trustStore.requireHcHost, requireDoriHost: trustStore.requireDoriHost });
      }
      if (p === '/api/hosts/approve' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const out = await trustStore.approveHost(authUser.login, b?.hostCoreId || b?.hostId || '');
        if (out.ok && relayHub?.unrevokeHost) {
          relayHub.unrevokeHost(authUser.login, [out.host?.hostId, out.host?.hostCoreId, b?.hostId, b?.hostCoreId]);
        }
        return sendJson(res, out.ok ? 200 : 404, out);
      }
      if (p === '/api/hosts/revoke' && req.method === 'POST') {
        const b = await readBodyJson(req);
        const target = String(b?.hostCoreId || b?.hostId || '').trim();
        if (!target) return sendJson(res, 400, { ok: false, error: 'hostId or hostCoreId required' });
        const trusted = trustStore?.listTrustedHosts ? await trustStore.listTrustedHosts(authUser.login) : [];
        const extraIds = [];
        for (const h of trusted) {
          if (h.hostId === target || (h.hostCoreId && h.hostCoreId === target)) {
            if (h.hostId) extraIds.push(h.hostId);
            if (h.hostCoreId) extraIds.push(h.hostCoreId);
          }
        }
        const out = relayHub?.revokeHost ? relayHub.revokeHost(authUser.login, target, extraIds) : { disconnectedHosts: 0, disconnectedClients: 0, revoked: true };
        if (trustStore?.revokeHost) {
          await trustStore.revokeHost(authUser.login, [target, ...extraIds]);
        }
        return sendJson(res, 200, { ok: true, ...out });
      }
      if (p.startsWith('/api/harnesses/')) {
        if (await handleHarnessRoute({ req, res, url, readBodyJson, sendJson })) return undefined;
      }
      if (p === '/api/sessions/radar' || p === '/api/sessions/handoff') {
        if (await handleSessionHandoff({ req, res, url, readBodyJson, sendJson })) return undefined;
      }
      if (p === '/api/factory/audit') {
        if (await handleFactoryAudit({ req, res, url, sendJson })) return undefined;
      }
      if (p === '/api/events' && req.method === 'GET') {
        const controlDeviceId = String(url.searchParams.get('deviceId') || req.headers['x-gild-device-id'] || req.headers['x-gonow-device-id'] || '').trim();
        const authDeviceId = String(authUser.id || '').trim();
        return handleSseEvents(req, res, bridge, { deviceControl: dcHub, authUser, deviceId: controlDeviceId, authDeviceId, relayHub, localSseRegistry, canvasEvents: canvasEventBus });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  };
};
