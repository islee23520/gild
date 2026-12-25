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

export const handleSidebarArchive = async ({ body, bridge, loadPrefs, savePrefs }) => {
  const cur = await loadPrefs();
  const nextSidebar = applySidebarArchiveAction(cur.sidebarState, body);
  await savePrefs({ sidebarState: nextSidebar, sidebarUpdatedAt: Date.now() });
  if (bridge.pushPrefsToDesktop) bridge.pushPrefsToDesktop(await bridge.listMachines(), { sidebarState: nextSidebar }).catch(() => {});
  return { status: 200, payload: { ok: true, sidebarState: nextSidebar } };
};
