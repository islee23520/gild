const MAX_GUESTS_PER_SESSION = 6;

const normalizeGuest = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.address || '').trim();
  if (!id) return null;
  const kind = raw.kind === 'dori' || id.startsWith('dori://') ? 'dori' : 'agent';
  const label = String(raw.label || raw.name || (kind === 'dori' ? 'Direct Bot' : id)).trim();
  return {
    id,
    kind,
    label,
    handle: String(raw.handle || (kind === 'dori' ? label.replace(/\s+/g, '') || 'dori' : id)).trim(),
    workspace: String(raw.workspace || '').trim(),
    machine: String(raw.machine || (id.includes('/') && !id.startsWith('dori://') ? id.split('/')[0] : '')).trim(),
    role: String(raw.role || (kind === 'dori' ? '총괄 · 외부 연동' : '협업 · 리뷰')).trim(),
    invitedAt: Number(raw.invitedAt) > 0 ? Number(raw.invitedAt) : Date.now(),
    lastSeenTurnCount: Math.max(0, Number(raw.lastSeenTurnCount) || 0),
    autoAssist: Boolean(raw.autoAssist),
  };
};

const readStore = (prefs) => {
  const raw = prefs?.workspaceGuests;
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [addr, list] of Object.entries(raw)) {
    if (!addr || !Array.isArray(list)) continue;
    const clean = list.map(normalizeGuest).filter(Boolean).slice(0, MAX_GUESTS_PER_SESSION);
    if (clean.length) out[addr] = clean;
  }
  return out;
};

export const handleWorkspaceGuestsGet = async ({ url, loadPrefs }) => {
  const prefs = typeof loadPrefs === 'function' ? await loadPrefs() : {};
  const store = readStore(prefs);
  const addr = String(url?.searchParams?.get('address') || '').trim();
  return {
    status: 200,
    payload: {
      ok: true,
      guestsBySession: store,
      guests: addr ? (store[addr] || []) : [],
    },
  };
};

export const handleWorkspaceGuestsPost = async ({ body, loadPrefs, savePrefs }) => {
  const action = String(body?.action || '').trim().toLowerCase();
  const sessionAddress = String(body?.sessionAddress || body?.address || '').trim();
  if (!sessionAddress) return { status: 400, payload: { ok: false, error: 'sessionAddress required' } };
  const prefs = typeof loadPrefs === 'function' ? await loadPrefs() : {};
  const store = readStore(prefs);
  const cur = [...(store[sessionAddress] || [])];

  if (action === 'invite') {
    const entry = normalizeGuest(body?.guest);
    if (!entry || entry.id === sessionAddress) {
      return { status: 400, payload: { ok: false, error: 'valid guest required' } };
    }
    const idx = cur.findIndex((g) => g.id === entry.id);
    if (idx >= 0) cur[idx] = { ...cur[idx], label: entry.label, workspace: entry.workspace || cur[idx].workspace, machine: entry.machine || cur[idx].machine };
    else cur.push(entry);
    store[sessionAddress] = cur.slice(0, MAX_GUESTS_PER_SESSION);
  } else if (action === 'kick' || action === 'leave') {
    const gid = String(body?.guestId || body?.id || '').trim();
    if (!gid) return { status: 400, payload: { ok: false, error: 'guestId required' } };
    const next = cur.filter((g) => g.id !== gid);
    if (next.length) store[sessionAddress] = next;
    else delete store[sessionAddress];
  } else if (action === 'toggle-auto' || action === 'update') {
    const gid = String(body?.guestId || body?.id || '').trim();
    if (!gid) return { status: 400, payload: { ok: false, error: 'guestId required' } };
    store[sessionAddress] = cur.map((g) => {
      if (g.id !== gid) return g;
      const patch = {};
      if (typeof body?.autoAssist === 'boolean') patch.autoAssist = body.autoAssist;
      if (Number.isFinite(Number(body?.lastSeenTurnCount))) patch.lastSeenTurnCount = Math.max(0, Number(body.lastSeenTurnCount));
      return normalizeGuest({ ...g, ...patch });
    }).filter(Boolean);
  } else {
    return { status: 400, payload: { ok: false, error: 'action must be invite, kick, or toggle-auto' } };
  }

  if (typeof savePrefs === 'function') await savePrefs({ workspaceGuests: store });
  return {
    status: 200,
    payload: {
      ok: true,
      guests: store[sessionAddress] || [],
      guestsBySession: store,
    },
  };
};
