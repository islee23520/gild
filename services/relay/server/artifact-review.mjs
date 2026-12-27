const MAX_ARCHIVED = 200;
const KINDS = new Set(['space', 'workspace', 'item']);

export const normalizeSidebarState = (raw) => {
  const byKey = new Map();
  for (const item of Array.isArray(raw?.archived) ? raw.archived : []) {
    if (!item || !KINDS.has(item.kind) || !item.key) continue;
    const key = String(item.key);
    if (byKey.has(key)) continue;
    byKey.set(key, {
      key,
      kind: item.kind,
      id: String(item.id || ''),
      label: String(item.label || item.id || key),
      projectKey: String(item.projectKey || ''),
      branch: String(item.branch || ''),
      folder: String(item.folder || ''),
      archivedAt: Number(item.archivedAt) || 0,
    });
  }
  return {
    viewMode: raw?.viewMode === 'machines' ? 'machines' : 'projects',
    archived: [...byKey.values()].slice(-MAX_ARCHIVED),
  };
};

export const applySidebarArchiveAction = (prevState, body = {}) => {
  const cur = normalizeSidebarState(prevState);
  const action = String(body.action || '').trim();
  if (action === 'setViewMode') {
    return normalizeSidebarState({ ...cur, viewMode: body.viewMode === 'machines' ? 'machines' : 'projects' });
  }
  if (action === 'unarchive') {
    const key = String(body.key || '').trim();
    return { ...cur, archived: cur.archived.filter((e) => e.key !== key) };
  }
  if (action === 'unarchiveBatch') {
    const keys = new Set((Array.isArray(body.keys) ? body.keys : []).map((k) => String(k || '').trim()).filter(Boolean));
    if (!keys.size) return cur;
    return { ...cur, archived: cur.archived.filter((e) => !keys.has(e.key)) };
  }
  if (action === 'archiveBatch') {
    const entries = Array.isArray(body.entries) ? body.entries : [];
    const added = entries
      .filter((e) => e && typeof e === 'object' && e.key)
      .map((e) => ({ ...e, kind: KINDS.has(e.kind) ? e.kind : 'item', archivedAt: e.archivedAt || Date.now() }));
    return normalizeSidebarState({ ...cur, archived: [...cur.archived, ...added] });
  }
  if (action === 'archiveCompleted') {
    const entries = Array.isArray(body.entries) ? body.entries : [];
    const added = entries
      .filter((e) => e?.key && (e.status === 'idle' || e.status === 'done' || !e.status))
      .map((e) => ({ ...e, archivedAt: e.archivedAt || Date.now() }));
    return normalizeSidebarState({ ...cur, archived: [...cur.archived, ...added] });
  }
  const entry = body.entry && typeof body.entry === 'object' ? body.entry : null;
  if (!entry?.key) return cur;
  const exists = cur.archived.some((e) => e.key === entry.key);
  if (exists) return { ...cur, archived: cur.archived.filter((e) => e.key !== entry.key) };
  return normalizeSidebarState({ ...cur, archived: [...cur.archived, { ...entry, archivedAt: Date.now() }] });
};

const ART_MENU_RE = /(?:review|approve|proceed|reject|changes\s+requested)[\s\S]{0,240}(?:1\.\s*approve|enter\s+to\s+(?:confirm|select|submit)|proceed)/i;

export const hasArtifactApprovalMenu = (rawScreen) => ART_MENU_RE.test(String(rawScreen || '').slice(-1400));

export const buildArtifactReviewText = ({ action = 'approve', artifactName = '', artifactPath = '', comment = '' }) => {
  const target = artifactName || (artifactPath ? artifactPath.split(/[\\/]/).pop() : 'artifact');
  const note = String(comment || '').trim();
  if (action === 'approve') return note ? `Approved ${target}: ${note}` : `Approved ${target}. Please proceed.`;
  if (action === 'reject') return note ? `Rejected ${target}: ${note}` : `Changes requested on ${target}. Please revise before proceeding.`;
  return note ? `Review feedback on ${target}: ${note}` : `Please review ${target}.`;
};

export const handleArtifactReview = async ({ body, bridge }) => {
  const addr = String(body?.address || '').trim();
  if (!addr || addr.startsWith('dori://')) return { status: 400, payload: { error: 'valid agent address required' } };
  const action = ['approve', 'reject', 'comment'].includes(body?.action) ? body.action : 'comment';
  const comment = String(body?.comment || '').trim();
  if (action === 'approve' && !comment && bridge.readScreen && bridge.sendKeys) {
    const scr = await bridge.readScreen(addr, 40).catch(() => '');
    if (hasArtifactApprovalMenu(scr)) {
      const k = await bridge.sendKeys(addr, ['1', 'enter']);
      return { status: k.code === 0 ? 200 : 502, payload: { ok: k.code === 0, via: 'tui-menu', stdout: k.stdout, stderr: k.stderr } };
    }
  }
  const text = buildArtifactReviewText({ action, artifactName: String(body?.artifactName || ''), artifactPath: String(body?.artifactPath || ''), comment });
  const out = await bridge.sendText(addr, text, true);
  return { status: out.code === 0 ? 200 : 502, payload: { ok: out.code === 0, via: 'chat', text, stdout: out.stdout, stderr: out.stderr } };
};

export const applySessionPinAction = (prevPins = [], body = {}) => {
  const addr = String(body?.address || '').trim();
  if (!addr || addr.startsWith('dori://') || addr.startsWith('room://')) return Array.isArray(prevPins) ? [...prevPins] : [];
  const bare = addr.includes('/') ? addr.slice(addr.indexOf('/') + 1) : addr;
  const ws = String(body?.workspace || '').trim().toLowerCase();
  const mach = body?.machine ? String(body.machine).trim() : (addr.includes('/') ? addr.slice(0, addr.indexOf('/')) : null);
  const list = Array.isArray(prevPins) ? prevPins.filter((p) => p && p.id) : [];
  const matches = (p) => {
    if (p.kind === 'item') return p.id === addr || (bare && p.id === bare);
    if (p.kind === 'space' && ws) return String(p.spaceName || p.label || '').toLowerCase() === ws && (!p.machine || !mach || p.machine === mach);
    return false;
  };
  const alreadyPinned = list.some(matches);
  const wantPinned = typeof body?.pinned === 'boolean' ? body.pinned : !alreadyPinned;
  const cleaned = list.filter((p) => !matches(p));
  if (!wantPinned) return cleaned.slice(0, 30);
  const key = `item:${addr}`;
  const entry = {
    key,
    kind: 'item',
    id: addr,
    label: String(body?.label || body?.workspace || addr).trim().slice(0, 64),
    machine: mach || null,
    spaceName: String(body?.workspace || '').trim().slice(0, 64),
  };
  return [entry, ...cleaned].slice(0, 30);
};

export const handleSessionPin = async ({ body, bridge, loadPrefs, savePrefs }) => {
  const addr = String(body?.address || '').trim();
  if (!addr || addr.startsWith('dori://') || addr.startsWith('room://')) {
    return { status: 400, payload: { error: 'valid session address required' } };
  }
  const cur = await loadPrefs();
  const machines = await bridge.listMachines();
  const snaps = bridge.collectDesktopSnapshots ? await bridge.collectDesktopSnapshots(machines).catch(() => []) : [];
  const mergedBase = Array.isArray(cur.pins) ? [...cur.pins] : [];
  const curPinsMt = Number(cur.pinsUpdatedAt || 0);
  if (mergedBase.length === 0 && curPinsMt === 0) {
    const seen = new Set();
    for (const snap of snaps) {
      for (const pin of Array.isArray(snap?.pins) ? snap.pins : []) {
        const key = pin?.key || (pin?.kind && pin?.id ? `${pin.kind}:${pin.id}` : '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        mergedBase.push(pin);
      }
    }
  }
  const nextPins = applySessionPinAction(mergedBase, body);
  const now = Date.now();
  await savePrefs({ pins: nextPins, pinsUpdatedAt: now });
  if (bridge.pushPrefsToDesktop) bridge.pushPrefsToDesktop(machines, { pins: nextPins }).catch(() => {});
  const isPinned = nextPins.some((p) => p.kind === 'item' && p.id === addr);
  return { status: 200, payload: { ok: true, address: addr, isPinned, pins: nextPins } };
};

export const buildDoriSummonBridgeText = ({ sessionAddress = '', workspace = '', sessionTitle = '', machine = '', prompt = '', contextSummary = '' }) => {
  const scope = [workspace || sessionAddress, machine].filter(Boolean).join(' · ');
  const lines = [`[세션 합류 · ${scope || 'session'}]`];
  if (sessionTitle) lines.push(`제목: ${String(sessionTitle).trim().slice(0, 100)}`);
  if (contextSummary) lines.push(`최근 맥락: ${String(contextSummary).trim().slice(0, 420)}`);
  lines.push(`요청: ${String(prompt).trim()}`);
  return lines.join('\n');
};

export const handleDoriSummon = async ({ body, bridge }) => {
  const prompt = String(body?.prompt || '').trim();
  const sessionAddress = String(body?.sessionAddress || '').trim();
  if (!prompt) return { status: 400, payload: { error: 'prompt required' } };
  const machines = bridge.listMachines ? await bridge.listMachines() : [];
  const dori = bridge.getDori ? await bridge.getDori(machines) : null;
  if (!dori) return { status: 404, payload: { error: 'direct bot not detected' } };
  const bridgedText = buildDoriSummonBridgeText({
    sessionAddress,
    workspace: String(body?.workspace || '').trim(),
    sessionTitle: String(body?.sessionTitle || '').trim(),
    machine: String(body?.machine || '').trim(),
    prompt,
    contextSummary: String(body?.contextSummary || '').trim(),
  });
  const sent = await bridge.sendDori(dori, bridgedText, null);
  if (!sent?.ok) return { status: 502, payload: { ok: false, error: sent?.error || 'failed to summon direct bot' } };
  return {
    status: 200,
    payload: {
      ok: true,
      sessionAddress,
      doriAddress: dori.address || 'dori://local',
      doriLabel: dori.label || 'Direct Bot',
      reply: String(sent.reply || '').trim(),
    },
  };
};

export const handleSidebarArchive = async ({ body, bridge, loadPrefs, savePrefs }) => {
  const cur = await loadPrefs();
  const nextSidebar = applySidebarArchiveAction(cur.sidebarState, body);
  await savePrefs({ sidebarState: nextSidebar, sidebarUpdatedAt: Date.now() });
  if (bridge.pushPrefsToDesktop) bridge.pushPrefsToDesktop(await bridge.listMachines(), { sidebarState: nextSidebar }).catch(() => {});
  return { status: 200, payload: { ok: true, sidebarState: nextSidebar } };
};

export const findHerdrTabForAddress = (lsJson, address) => {
  const addr = String(address || '').trim();
  const slash = addr.indexOf('/');
  const mach = slash >= 0 ? addr.slice(0, slash) : null;
  const bare = slash >= 0 ? addr.slice(slash + 1) : addr;
  for (const sp of Array.isArray(lsJson?.spaces) ? lsJson.spaces : []) {
    const spMach = sp?.machine || null;
    for (const tab of Array.isArray(sp?.tabs) ? sp.tabs : []) {
      const terms = Array.isArray(tab?.terminals) ? tab.terminals : [];
      for (const tm of terms) {
        const tAddr = String(tm?.terminal || '').trim();
        if (tAddr === addr || (spMach === mach && (tAddr === bare || tAddr === `${mach}/${bare}`))) {
          return { tabId: tab.id || '', paneId: tm.pane || '', tabPaneCount: terms.length, spaceId: sp.id || '' };
        }
      }
    }
  }
  return null;
};

const parseJson = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } };

export const closeHerdrSession = async ({ address, mode = 'tab', execFn, hcBin = 'hc', splitAddress }) => {
  const addr = String(address || '').trim();
  if (!addr || addr.startsWith('dori://')) return { ok: false, error: 'invalid session address' };
  if (mode === 'tab') {
    const mach = splitAddress ? splitAddress(addr).machine : (addr.includes('/') ? addr.slice(0, addr.indexOf('/')) : null);
    const tryHost = async (host) => {
      const runApp = (args, timeout = 6000) => host
        ? execFn(hcBin, ['exec', '--on', host, '--', 'herdr-app', ...args], { timeout })
        : execFn('herdr-app', args, { timeout });
      const lsRes = await runApp(['ls'], 5000).catch(() => null);
      const hit = lsRes?.code === 0 ? findHerdrTabForAddress(parseJson(lsRes.stdout), addr) : null;
      if (!hit) return null;
      if (hit.tabId && hit.tabPaneCount <= 1) {
        const r = await runApp(['do', 'tab.close', '--id', hit.tabId, '--confirmed', 'true']);
        if (r?.code === 0) return { ok: true, via: 'tab.close', address: addr, tabId: hit.tabId };
      } else if (hit.paneId) {
        const r = await runApp(['do', 'pane.close', '--pane', hit.paneId]);
        if (r?.code === 0) return { ok: true, via: 'pane.close', address: addr, paneId: hit.paneId };
      }
      return null;
    };
    const localHit = await tryHost(null);
    if (localHit) return localHit;
    if (mach) {
      const remoteHit = await tryHost(mach);
      if (remoteHit) return remoteHit;
    }
  }
  const k = await execFn(hcBin, ['kill', addr], { timeout: 8000 });
  return { ok: k.code === 0, via: 'hc-kill', address: addr, stdout: k.stdout, stderr: k.stderr };
};

export const handleSessionClose = async ({ body, bridge }) => {
  const address = String(body?.address || '').trim();
  if (!address || address.startsWith('dori://')) return { status: 400, payload: { error: 'valid session address required' } };
  const mode = body?.mode === 'kill' ? 'kill' : 'tab';
  const out = bridge.closeSession
    ? await bridge.closeSession({ address, mode })
    : { ok: false, error: 'closeSession unavailable' };
  return { status: out?.ok ? 200 : 502, payload: out };
};
