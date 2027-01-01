export const RESOLVED_STATUS_KEY = 'chat-layout.resolved-status';
export const RESOLVED_STATUS_REV_KEY = 'chat-layout.resolved-status-rev';

const ANSI_STRIP_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const BLOCKED_BADGE_RE = /^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*BLOCKED\b/i;
const NEEDS_YOU_RE = /⚑\s*\d+\s*needs you/i;
const QUESTION_RE = /^Question\s+\d+\/\d+:/i;
const WORKING_BADGE_RE = /^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s*(?:WORKING|TOOL|THINKING)\b/i;
const CODEX_WORK_RE = /^[•●⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*Working\b/i;
const GENERIC_BULLET_WORK_RE = /^[•●⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*Working(?:\s*\(|\s*\.{2,}|\s*…|\s*[│|]|\s*$)/i;
const ESC_CANCEL_RE = /\besc\s+to\s+(?:cancel|interrupt)\b/i;
const REVIEW_CHROME_RE = /\/artifact\s+to\s+review|Approve\/reject|Action\s+required\s*\(\d+\s+left\)|^Question\s+\d+\/\d+:|↑\/↓\s*Navigate/i;
const READY_BADGE_RE = /^[●○]\s*(?:READY|IDLE)\b/i;
const CODEX_WORKED_RE = /^(?:[•·─━\-*]\s*)*Worked\s+for\s+\d+/i;
const CODEX_IDLE_PROMPT_RE = /^[›>❯]\s*Ask\s+Codex\s+to\s+do\s+anything(?:\.\.\.|…)?\s*$/i;
const USER_PROMPT_INPUT_RE = /^[›>❯]\s+\S/;
const BOTTOM_PROMPT_BARE_RE = /^(?:[│┃]\s*)?[>❯›]\s*(?:[│┃]\s*)?$/;
const PROMPT_PLACEHOLDER_RE = /^(?:[│┃]\s*)?(?:[›>❯]\s*)?(?:Type\s+a\s+message(?:\.\.\.|…)?|Ask\s+Codex\s+to\s+do\s+anything)\s*(?:[│┃]\s*)?$/i;
const READY_TAIL_CHROME_RE = /^(?:[─━═│┃┌┐└┘├┤┬┴┼╭╮╰╯┄┈\-_=~|\s]+|\[hc\]\s|\?\s*for\s+shortcuts|accept-edits|plan[- ]mode|bypass-permissions|ctrl\+|alt\+|shift\+|mem:|ctx\s+\d|G[57][hd]\s|3P[57][hd]\s|gpt-|codex\b|claude\s+(?:5h|7d|\d)|\d+%\s+(?:context\s+)?left|todo\s+\d|goal\s+G\d|dag\s+\d)/i;
const PROMPT_HINT_RE = /\?\s*for\s+shortcuts/i;
const SETTLED_AGENT_STATES = new Set(['READY', 'IDLE', 'DONE', 'COMPLETED']);
const ACTIVE_AGENT_STATES = new Set(['WORKING', 'RUNNING', 'THINKING', 'TOOL', 'STREAMING']);
const ACTIVE_SUB_STATUSES = new Set(['working', 'running', 'active', 'busy']);
const LIVE_SUB_LINE_RE = /^[●○◉▸*•]\s*(?:Agent|Swarm)\s*\([^)]+\)/;
const LIVE_SUB_COUNT_RE = /\b[1-9]\d*\s+(?:background\s+)?(?:subagents?|agents?|tasks?|workers?)\s+running\b/i;
const SUB_DONE_TAIL_RE = /\b(?:done|idle|completed|failed|exited|stopped)\b\s*$/i;

const BOX_ONLY_RE = /^[─━═│┃┌┐└┘├┤┬┴┼▀▄█░▒▓\s•·*+\-=~|⚠⎿⚡▸▶◌●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏↓↑?↳]+$/;
const PROMPT_LINE_RE = /^[>❯›](?:\s|$)/;
const FOOTER_OR_BORDER_RE = /^(?:[─━═│┃┌┐└┘├┤┬┴┼\s]+|[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*(?:READY|WORKING|BLOCKED|IDLE)\b|\?\s*for\s+shortcuts|accept-edits|plan-mode|bypass-permissions|esc\s+to\s|ctrl\+|alt\+|shift\+|mem:|ctx\s+\d|G5h\s|G7d\s|3P\d|codex\s+\d|claude\s+\d|todo\s+\d|goal\s+G\d|dag\s+\d|[>❯›]\s*(?:$|Type\s|Ask\s|Try\s|Use\s|Press\s|Write\s|Send\s))/i;
const CHROME_LEAD_RE = /^[⚠⎿⚡▸▶●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷↓↑↳⚑]/;
const CHROME_PFX_RE = /^(?:Agent\s*\(|Swarm\s*\(|ExitPlanMode\b|Thought\s+for\b|Ran(?:\s+|\()|Called\s+(?:\d+\s+MCP\b|\S)|Used\s+|Spawned\s+|\[hc\]|Statusline|Full logs at|command failed:|exit status\s+\d|todo\s+\d|goal\s+G\d|dag\s+\d|mem:|ctx\s+\d|accept-edits|\?\s*for\s+shortcuts|esc\s+to\s|ctrl\+|alt\+|shift\+|Tip:|Antigravity|Gemini\s|Claude\s|Codex\b|GPT-)/i;
const CHROME_SUB_RE = /(?:\?\s*for\s+shortcuts|[●○]\s*(?:READY|WORKING|BLOCKED|IDLE)\b|ctx\s+\d+%|mem:|accept-edits|ctrl\+o\s+to\s+expand|kibitz:|esc\s+to\s+(?:cancel|interrupt)|Statusline|exit status \d)/i;
const MD_LINK_RE = /\[([^\]]+)\]\([^)]+\)/g;
const MD_MARK_RE = /[`*_~]+/g;
const WORD_CHAR_RE = /[a-z0-9\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]{4}/i;

const cleanScreenLines = (raw) => String(raw || '').replace(ANSI_STRIP_RE, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);

const normLineText = (s) => String(s || '').replace(MD_LINK_RE, '$1').replace(/^[│┃\s]+/, '').replace(/^(?:[-*•·+]\s+|\d+[.)]\s+|#{1,6}\s+)/, '').replace(MD_MARK_RE, '').replace(/\s+/g, ' ').trim().toLowerCase();

const normMultiText = (s) => String(s || '').replace(/\r\n?/g, '\n').split('\n').map(normLineText).filter(Boolean).join(' ');

const lastIdx = (arr, fn) => { for (let i = arr.length - 1; i >= 0; i -= 1) if (fn(arr[i])) return i; return -1; };

const isFooterOrBorderLine = (line) => {
  const t = String(line || '').trim();
  if (!t) return true;
  if (WORKING_BADGE_RE.test(t) || BLOCKED_BADGE_RE.test(t) || ESC_CANCEL_RE.test(t)) return false;
  return READY_TAIL_CHROME_RE.test(t) || CHROME_SUB_RE.test(t);
};

const isUserPromptInput = (line) => {
  const t = String(line || '').trim();
  return USER_PROMPT_INPUT_RE.test(t) && !PROMPT_PLACEHOLDER_RE.test(t) && !CODEX_IDLE_PROMPT_RE.test(t);
};

const isLaterActivityLine = (line) => {
  const t = String(line || '').trim();
  if (!t) return false;
  if (CODEX_IDLE_PROMPT_RE.test(t) || PROMPT_PLACEHOLDER_RE.test(t) || BOTTOM_PROMPT_BARE_RE.test(t)) return false;
  if (USER_PROMPT_INPUT_RE.test(t)) return true;
  if (PROMPT_HINT_RE.test(t) || isFooterOrBorderLine(t) || READY_BADGE_RE.test(t)) return false;
  return true;
};

const hasLiveReadyBadge = (bottom) => {
  const idx = lastIdx(bottom, (l) => !isUserPromptInput(l) && READY_BADGE_RE.test(l));
  return idx >= 0 && !bottom.slice(idx + 1).some(isLaterActivityLine);
};

export const hasExplicitReadyBadge = (rawScreen) =>
  hasLiveReadyBadge(cleanScreenLines(rawScreen).slice(-16));

export const inspectScreenStatus = (rawScreen, provider = '') => {
  const bottom = cleanScreenLines(rawScreen).slice(-16);
  if (!bottom.length) return '';
  if (bottom.some((l) => QUESTION_RE.test(l) || BLOCKED_BADGE_RE.test(l) || NEEDS_YOU_RE.test(l))) return 'blocked';
  const reviewing = bottom.some((l) => REVIEW_CHROME_RE.test(l));
  const prov = String(provider || '').trim().toLowerCase();
  const workRe = prov === 'codex' ? CODEX_WORK_RE : GENERIC_BULLET_WORK_RE;
  if (bottom.some((l) => WORKING_BADGE_RE.test(l) || workRe.test(l) || (!reviewing && ESC_CANCEL_RE.test(l)))) return 'working';
  if (hasLiveReadyBadge(bottom)) return 'ready';
  if (!reviewing) {
    if (prov === 'codex' || !prov) {
      const lastIdleIdx = lastIdx(bottom, (l) => !isUserPromptInput(l) && CODEX_IDLE_PROMPT_RE.test(l));
      const hasLiveCodexIdle = lastIdleIdx >= 0 && !bottom.slice(lastIdleIdx + 1).some(isLaterActivityLine);
      if (hasLiveCodexIdle) return 'ready';
      const lastWorkedIdx = lastIdx(bottom, (l) => !isUserPromptInput(l) && CODEX_WORKED_RE.test(l));
      const hasLiveCodexWorked = lastWorkedIdx >= 0
        && (lastIdleIdx > lastWorkedIdx ? hasLiveCodexIdle : !bottom.slice(lastWorkedIdx + 1).some(isLaterActivityLine));
      if (hasLiveCodexWorked) return 'ready';
    }
    if (prov !== 'codex') {
      const lastPlaceholderIdx = lastIdx(bottom, (l) => !isUserPromptInput(l) && PROMPT_PLACEHOLDER_RE.test(l));
      const lastBareIdx = lastIdx(bottom, (l) => !isUserPromptInput(l) && BOTTOM_PROMPT_BARE_RE.test(l));
      const lastIdlePromptIdx = Math.max(lastPlaceholderIdx, lastBareIdx);
      const lastHintIdx = lastIdx(bottom, (l) => !isUserPromptInput(l) && PROMPT_HINT_RE.test(l));
      const hasLivePlaceholder = lastPlaceholderIdx >= 0 && !bottom.slice(lastPlaceholderIdx + 1).some(isLaterActivityLine);
      const hasLivePromptAndHint = lastIdlePromptIdx >= 0 && lastHintIdx >= 0
        && !bottom.slice(Math.min(lastIdlePromptIdx, lastHintIdx) + 1).some(isLaterActivityLine);
      if (hasLivePlaceholder || hasLivePromptAndHint) return 'ready';
    }
  }
  return '';
};

const hasActiveSubItem = (list) => Array.isArray(list) && list.some((x) => ACTIVE_SUB_STATUSES.has(String(x?.status || x?.state || '').trim().toLowerCase()));

export const hasActiveSubagents = (nativeState = null, rawScreen = '') => {
  if (nativeState?.hasActiveSubagents === true) return true;
  if (hasActiveSubItem(nativeState?.liveSubagents) || hasActiveSubItem(nativeState?.hcLanes) || hasActiveSubItem(nativeState?.recentSubagents)) return true;
  if (Number(nativeState?.swarm?.counts?.working || 0) > 0 || hasActiveSubItem(nativeState?.swarm?.members)) return true;
  if (Array.isArray(nativeState?.dags) && nativeState.dags.some((d) => Number(d?.running || 0) > 0)) return true;
  const tail = cleanScreenLines(rawScreen).slice(-20);
  return tail.some((l) => (LIVE_SUB_LINE_RE.test(l) && !SUB_DONE_TAIL_RE.test(l)) || LIVE_SUB_COUNT_RE.test(l));
};

export const reconcileSessionStatus = ({ rawStatus, provider = '', rawScreen = '', nativeState = null, pendingPrompt = null } = {}) => {
  const raw = String(rawStatus || '').trim().toLowerCase();
  const prov = String(provider || '').trim().toLowerCase();
  const scr = inspectScreenStatus(rawScreen, prov);
  const dbStatus = String(nativeState?.dbStatus || '');
  const dbRunning = dbStatus === 'CASCADE_RUN_STATUS_RUNNING';
  const nativeAgentState = String(nativeState?.agentState || '').trim().toUpperCase();
  if (pendingPrompt || scr === 'blocked' || nativeAgentState === 'BLOCKED') return 'blocked';
  if (scr === 'working') return 'working';
  if (prov === 'agy' && dbRunning) return 'working';
  if (hasActiveSubagents(nativeState, rawScreen)) return 'working';
  if (ACTIVE_AGENT_STATES.has(nativeAgentState) && nativeState?.turnSettled === false) {
    return hasExplicitReadyBadge(rawScreen) ? 'done' : 'working';
  }
  if (raw === 'working') {
    if (nativeState?.turnSettled === false) {
      return hasExplicitReadyBadge(rawScreen) ? 'done' : 'working';
    }
    if (scr === 'ready') return 'done';
    if (!dbRunning) {
      if (nativeState?.turnSettled === true) return 'done';
      if (SETTLED_AGENT_STATES.has(nativeAgentState) && nativeState?.turnSettled !== false) return 'done';
    }
  }
  if (raw === 'blocked' && !pendingPrompt && scr === 'ready') return 'done';
  return raw || (scr === 'ready' ? 'done' : 'idle');
};

export const screenOutpacesNativeTurns = (rawScreen, nativeTurns) => {
  if (!rawScreen || !Array.isArray(nativeTurns) || !nativeTurns.length) return false;
  const lines = cleanScreenLines(rawScreen);
  if (!lines.length) return false;
  let cut = lines.length;
  const minScan = Math.max(0, lines.length - 18);
  for (let i = lines.length - 1; i >= minScan; i -= 1) {
    if (PROMPT_LINE_RE.test(lines[i]) && (i >= lines.length - 6 || lines.slice(i + 1).every((l) => FOOTER_OR_BORDER_RE.test(l) || l.length <= 2))) {
      cut = i;
      break;
    }
  }
  while (cut > 0 && FOOTER_OR_BORDER_RE.test(lines[cut - 1])) cut -= 1;
  const body = [];
  for (const raw of lines.slice(0, cut)) {
    const stripped = raw.replace(/^[•·*\-]\s+/, '').trim();
    if (!stripped || BOX_ONLY_RE.test(raw) || CHROME_LEAD_RE.test(raw) || CHROME_PFX_RE.test(stripped) || CHROME_SUB_RE.test(raw)) continue;
    const norm = normLineText(raw).replace(/(?:\.{3}|…)$/, '').trim();
    if (norm.length >= 16 && WORD_CHAR_RE.test(norm)) body.push(norm);
  }
  const newest = body[body.length - 1];
  if (!newest) return false;
  const hay = nativeTurns.slice(-2).map((t) => {
    const work = Array.isArray(t?.work) ? t.work.map((w) => `${w?.name || ''} ${w?.summary || ''}`).join(' ') : '';
    return normMultiText(`${t?.text || ''}\n${work}`);
  }).join(' ');
  return !hay.includes(newest);
};

const readRawStatus = (item) => (typeof item?.status === 'string' ? item.status : (item?.status?.state || ''));
const setItemStatus = (item, status, raw) => ({ ...item, status: item.status && typeof item.status === 'object' ? { ...item.status, state: status } : status, _rawStatus: raw });

export const recordResolvedStatus = (addr, { status, rawStatus, seq = 0 } = {}, { shared, setShared } = {}) => {
  if (!addr || typeof shared !== 'function' || typeof setShared !== 'function') return false;
  const cur = shared(RESOLVED_STATUS_KEY), map = cur && typeof cur === 'object' ? cur : {};
  const nextStatus = String(status || '').trim().toLowerCase(), nextRaw = String(rawStatus || '').trim().toLowerCase(), nextSeq = Number(seq || 0);
  const prev = map[addr];
  if (prev && prev.status === nextStatus && prev.rawStatus === nextRaw && prev.seq === nextSeq) return false;
  const nextMap = { ...map };
  delete nextMap[addr];
  nextMap[addr] = { status: nextStatus, rawStatus: nextRaw, seq: nextSeq, at: Date.now() };
  const keys = Object.keys(nextMap);
  while (keys.length > 64) delete nextMap[keys.shift()];
  setShared(RESOLVED_STATUS_KEY, nextMap);
  setShared(RESOLVED_STATUS_REV_KEY, (Number(shared(RESOLVED_STATUS_REV_KEY)) || 0) + 1);
  return true;
};

export const applyResolvedStatusToItem = (item, map) => {
  if (!item || !map || typeof map !== 'object') return item;
  const addr = String(item.address || item.terminal || '').trim();
  const entry = addr ? map[addr] : null;
  const raw = readRawStatus(item);
  const seq = Number(item.seq || item.status_ms || 0);
  if (!entry || !entry.status || entry.status === raw || entry.rawStatus !== String(raw || '') || entry.seq !== seq) return item;
  return setItemStatus(item, entry.status, raw);
};

export const applyResolvedStatusToSnap = (snap, map) => {
  if (!snap || !map || typeof map !== 'object' || !Object.keys(map).length) return snap;
  const agentAddrs = new Set();
  const freshOverrides = new Map();
  const allAgents = (snap.allAgents || []).map((a) => {
    const addr = String(a?.address || '').trim();
    if (addr) agentAddrs.add(addr);
    const next = applyResolvedStatusToItem(a, map);
    if (next !== a && addr) freshOverrides.set(addr, map[addr]);
    return next;
  });
  const applyPeer = (item, addr) => {
    if (!addr) return item;
    if (agentAddrs.has(addr)) {
      const ov = freshOverrides.get(addr);
      const raw = readRawStatus(item);
      return (ov && ov.status && ov.status !== raw && ov.rawStatus === String(raw || '')) ? setItemStatus(item, ov.status, raw) : item;
    }
    return applyResolvedStatusToItem(item, map);
  };
  const liveTerminals = (snap.liveTerminals || []).map((tm) => applyPeer(tm, String(tm?.address || '').trim()));
  const allPanes = (snap.allPanes || []).map((p) => applyPeer(p, String(p?.terminal || '').trim()));
  return { ...snap, allAgents, allPanes, liveTerminals };
};

export const syncReconciledStatus = (target, { provider = '', rawScreen = '', nativeState = null, pendingPrompt, shared, setShared } = {}) => {
  if (!target?.address || target.isDori || target.isRoom || typeof shared !== 'function' || typeof setShared !== 'function') return false;
  const rawStatus = String(target._rawStatus ?? readRawStatus(target) ?? '').trim().toLowerCase();
  const seq = Number(target.seq || target.status_ms || 0);
  const freshNative = nativeState && !nativeState.probeFailed && (nativeState._statusSeq == null || (Number(nativeState._statusSeq) === seq && String(nativeState._rawStatus || '').trim().toLowerCase() === rawStatus)) ? nativeState : null;
  const pp = pendingPrompt !== undefined ? pendingPrompt : (freshNative?.pendingPrompt || null);
  const status = reconcileSessionStatus({ rawStatus, provider: provider || nativeState?.provider || '', rawScreen, nativeState: freshNative, pendingPrompt: pp });
  const existing = shared(RESOLVED_STATUS_KEY)?.[target.address];
  if (status === rawStatus && !existing) return false;
  return recordResolvedStatus(target.address, { status, rawStatus, seq }, { shared, setShared });
};

const outpaceKey = (raw, turns) => {
  const s = String(raw || ''), last = Array.isArray(turns) && turns.length ? turns[turns.length - 1] : null;
  return `${s.length}:${s.slice(-320)}|${Array.isArray(turns) ? turns.length : 0}:${String(last?.text || '').length}:${String(last?.text || '').slice(-120)}:${Array.isArray(last?.work) ? last.work.length : 0}`;
};

export const shouldRetryOutpacedNative = (view, address, raw, nativeState, now = Date.now()) => {
  if (!view || !address || !nativeState?.turns?.length) return false;
  const map = view._outpaceRetryAt instanceof Map ? view._outpaceRetryAt : (view._outpaceRetryAt = new Map());
  const prev = map.get(address);
  if (prev && (now - prev.at) < 3000) return false;
  if (!screenOutpacesNativeTurns(raw, nativeState.turns)) { map.delete(address); return false; }
  const key = outpaceKey(raw, nativeState.turns);
  const count = prev?.key === key ? prev.count : 0;
  if (count >= 2) return false;
  map.delete(address);
  map.set(address, { at: now, key, count: count + 1 });
  if (map.size > 64) map.delete(map.keys().next().value);
  return true;
};
