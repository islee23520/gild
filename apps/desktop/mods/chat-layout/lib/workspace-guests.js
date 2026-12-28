import { bareAddr } from './format.js';
import { buildCrossAgentCandidates } from './agent-summon.js';

export const WORKSPACE_GUESTS_KEY = 'chat-layout.workspace-guests';
export const GUESTS_FILE_REL = 'workspace-guests.json';
const MAX_GUESTS_PER_SESSION = 6;

const norm = (s) => String(s || '').trim().toLowerCase().replace(/^[@#]+/, '');

export const normalizeGuestEntry = (raw) => {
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

export const readGuestStore = (raw) => {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [addr, list] of Object.entries(raw)) {
    if (!addr || !Array.isArray(list)) continue;
    const clean = list.map(normalizeGuestEntry).filter(Boolean).slice(0, MAX_GUESTS_PER_SESSION);
    if (clean.length) out[addr] = clean;
  }
  return out;
};

export const getSessionGuests = (store, sessionAddr) => {
  const addr = String(sessionAddr || '').trim();
  if (!addr || !store || typeof store !== 'object') return [];
  const raw = store[addr];
  return Array.isArray(raw) ? raw.map(normalizeGuestEntry).filter(Boolean) : [];
};

export const inviteGuestToStore = (store, sessionAddr, rawGuest, currentTurnCount = 0) => {
  const addr = String(sessionAddr || '').trim();
  const entry = normalizeGuestEntry(rawGuest);
  if (!addr || !entry || entry.id === addr) return readGuestStore(store);
  const next = readGuestStore(store);
  const list = [...(next[addr] || [])];
  const idx = list.findIndex((g) => g.id === entry.id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], label: entry.label, workspace: entry.workspace || list[idx].workspace, machine: entry.machine || list[idx].machine };
  } else {
    list.push({ ...entry, lastSeenTurnCount: Math.max(0, Number(currentTurnCount) || 0) });
  }
  next[addr] = list.slice(0, MAX_GUESTS_PER_SESSION);
  return next;
};

export const kickGuestFromStore = (store, sessionAddr, guestId) => {
  const addr = String(sessionAddr || '').trim();
  const gid = String(guestId || '').trim();
  const next = readGuestStore(store);
  if (!addr || !gid || !next[addr]) return next;
  const filtered = next[addr].filter((g) => g.id !== gid);
  if (filtered.length) next[addr] = filtered;
  else delete next[addr];
  return next;
};

export const updateGuestInStore = (store, sessionAddr, guestId, patch = {}) => {
  const addr = String(sessionAddr || '').trim();
  const gid = String(guestId || '').trim();
  const next = readGuestStore(store);
  if (!addr || !gid || !next[addr]) return next;
  next[addr] = next[addr].map((g) => (g.id === gid ? normalizeGuestEntry({ ...g, ...patch }) : g)).filter(Boolean);
  return next;
};

export const persistGuestStore = (store, { appHome, fs, setShared } = {}) => {
  const clean = readGuestStore(store);
  setShared?.(WORKSPACE_GUESTS_KEY, clean);
  if (appHome && fs?.writeFile) {
    const dir = typeof appHome === 'function' ? appHome() : String(appHome);
    if (dir) fs.writeFile(`${dir}/${GUESTS_FILE_REL}`, JSON.stringify(clean, null, 2)).catch?.(() => {});
  }
  return clean;
};

export const hydrateGuestStore = async ({ appHome, readTextFile, setShared, shared } = {}) => {
  const cur = readGuestStore(shared?.(WORKSPACE_GUESTS_KEY));
  if (Object.keys(cur).length > 0) return cur;
  if (!appHome || !readTextFile) return cur;
  try {
    const dir = typeof appHome === 'function' ? appHome() : String(appHome);
    const raw = await readTextFile(`${dir}/${GUESTS_FILE_REL}`);
    if (!raw) return cur;
    const parsed = readGuestStore(JSON.parse(raw));
    setShared?.(WORKSPACE_GUESTS_KEY, parsed);
    return parsed;
  } catch {
    return cur;
  }
};

export const buildGuestInviteCandidates = ({
  doriInfo = null, liveTerminals = [], allAgents = [], spaceList = [], allPanes = [],
  currentAddress = '', existingGuests = [],
} = {}) => {
  const cur = String(currentAddress || '').trim();
  const joinedIds = new Set((existingGuests || []).map((g) => g?.id).filter(Boolean));
  const out = [];
  if (doriInfo?.detected) {
    const id = doriInfo.machine ? `dori://${doriInfo.machine}` : 'dori://local';
    const label = String(doriInfo.label || doriInfo.name || 'Direct Bot').trim() || 'Direct Bot';
    out.push({
      id,
      kind: 'dori',
      label,
      handle: label.replace(/\s+/g, '') || 'dori',
      workspace: '',
      machine: String(doriInfo.machine || ''),
      status: doriInfo.waiting ? 'working' : 'idle',
      role: '총괄 · 외부 연동',
      joined: joinedIds.has(id),
    });
  }
  const { sessions } = buildCrossAgentCandidates({
    liveTerminals, allAgents, spaceList, allPanes, currentAddress: cur, doriInfo,
  });
  for (const s of sessions) {
    const id = String(s?.primaryAddr || '').trim();
    if (!id || id === cur) continue;
    const ws = String(s.where || s.name || '').replace(/^#+\s*/, '').trim();
    const label = ws && ws !== id ? `#${ws} (${bareAddr(id)})` : id;
    out.push({
      id,
      kind: 'agent',
      label,
      handle: id,
      workspace: ws,
      machine: String(s.machineRaw || (id.includes('/') ? id.split('/')[0] : '')),
      status: String(s.status || 'idle'),
      role: '협업 · 리뷰',
      joined: joinedIds.has(id),
    });
  }
  return out;
};

export const buildGuestDeltaContext = ({
  guest, target, prompt, turns = [], summonTurns = [], guests = [], isFirstCall = false,
}) => {
  const scope = [target?.spaceName || target?.workspace || target?.name || '', target?.address || ''].filter(Boolean).join(' · ');
  const hostName = String(target?.name || target?.spaceName || '메인 에이전트').trim();
  const rosterNames = [hostName, ...(guests || []).map((g) => g.label)].filter(Boolean).join(', ');
  const allTurns = [...(Array.isArray(turns) ? turns : []), ...(Array.isArray(summonTurns) ? summonTurns : [])];
  const seen = Math.max(0, Number(guest?.lastSeenTurnCount) || 0);
  const deltaSlice = isFirstCall || seen === 0
    ? allTurns.slice(-4)
    : allTurns.slice(Math.min(seen, allTurns.length)).slice(-6);
  const summary = deltaSlice
    .map((tn) => {
      const txt = String(tn?.text || '').trim().replace(/\s+/g, ' ');
      if (!txt) return '';
      const who = tn.role === 'user' ? 'User' : (tn.senderLabel || tn.sender || hostName);
      return `${who}: ${txt.slice(0, 140)}`;
    })
    .filter(Boolean)
    .join(' | ');
  const header = isFirstCall
    ? `[워크스페이스 방 합류 · ${scope || 'workspace'} | 역할: ${guest?.role || '협업'} | 참여자: ${rosterNames}]`
    : `[워크스페이스 방 대화 이어가기 · ${scope || 'workspace'} | 참여자: ${rosterNames}]`;
  const lines = [header];
  if (summary) lines.push(`${isFirstCall ? '최근 방 맥락' : '직전 이후 새 대화'}: ${summary.slice(0, 520)}`);
  lines.push(`요청: ${String(prompt || '').trim()}`);
  lines.push('(호스트 코드를 직접 수정하지 않고, 방의 동료 화자로서 핵심 의견·검토·실행 제안을 간결히 답해 주세요.)');
  return {
    text: lines.join('\n'),
    nextSeenTurnCount: allTurns.length,
    deltaCount: deltaSlice.length,
  };
};

export const parseGuestSlashCommand = (rawText, candidates = [], existingGuests = []) => {
  const s = String(rawText || '').trim();
  const m = /^\/(invite|초대|kick|leave|내보내기)(?:\s+(.+))?$/i.exec(s);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  const action = (verb === 'invite' || verb === '초대') ? 'invite' : 'kick';
  const query = norm(m[2] || '');
  if (!query) return { action, openPicker: true, match: null, query: '' };
  const pool = action === 'invite' ? candidates : existingGuests;
  const match = pool.find((c) => {
    const keys = [c.id, bareAddr(c.id), c.handle, c.label, c.workspace, c.kind === 'dori' ? 'dori' : '', c.kind === 'dori' ? '도리' : '']
      .map(norm).filter(Boolean);
    return keys.includes(query) || keys.some((k) => k.includes(query));
  }) || null;
  return { action, openPicker: false, match, query };
};

export const shouldTriggerGuestAutoAssist = ({ guest, hostAddr, hostTurnSig, seenAutoMap }) => {
  if (!guest?.autoAssist || !hostAddr || !hostTurnSig) return false;
  const key = `${hostAddr}::${guest.id}`;
  const prev = seenAutoMap instanceof Map ? seenAutoMap.get(key) : seenAutoMap?.[key];
  if (prev === hostTurnSig) return false;
  if (seenAutoMap instanceof Map) seenAutoMap.set(key, hostTurnSig);
  else if (seenAutoMap && typeof seenAutoMap === 'object') seenAutoMap[key] = hostTurnSig;
  return true;
};
