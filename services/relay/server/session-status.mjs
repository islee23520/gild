const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const HC_META_RE = /^\[hc\]\s/i;
const RULE_BORDER_RE = /^[─━═│┃┌┐└┘├┤┬┴┼╭╮╰╯┄┈\-_=~|\s]+$/;
const BOTTOM_PROMPT_BARE_RE = /^\s*[>❯]\s*$/;
const BOTTOM_PROMPT_LINE_RE = /^\s*[>❯]\s+/;
const USER_PROMPT_INPUT_RE = /^[›>❯]\s+\S/;

const BLOCKED_BADGE_RE = /^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*BLOCKED\b/i;
const NEEDS_YOU_RE = /⚑\s*\d+\s*needs you/i;
const QUESTION_HDR_RE = /^Question\s+\d+\/\d+:/i;
const REVIEWING_RE = /(?:\/artifact\s+to\s+review|Action\s+required\s*\(\d+\s+left\)|y\/n\s+Approve\/reject|^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*REVIEW(?:ING)?\b)/i;

const WORKING_BADGE_RE = /^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s*(?:WORKING|TOOL|THINKING)\b/i;
const ESC_CANCEL_RE = /\besc\s+to\s+(?:cancel|interrupt)\b/i;
const CODEX_WORKING_RE = /^[•●⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*Working\b/i;
const CODEX_WORKED_RE = /^(?:[•·─━\-*]\s*)*Worked\s+for\s+\d+/i;
const CODEX_IDLE_PROMPT_RE = /^[›>❯]\s*Ask\s+Codex\s+to\s+do\s+anything(?:\.\.\.|…)?\s*$/i;
const PROMPT_PLACEHOLDER_RE = /^(?:[›>❯]\s*)?(?:Type\s+a\s+message(?:\.\.\.|…)?|Ask\s+Codex\s+to\s+do\s+anything)\s*$/i;
const PROMPT_HINT_RE = /\?\s*for\s+shortcuts/i;
const READY_BADGE_RE = /^[●○]\s*(?:READY|IDLE)\b/i;
const SETTLED_AGENT_STATES = new Set(['READY', 'IDLE', 'DONE', 'COMPLETED']);
const ACTIVE_AGENT_STATES = new Set(['WORKING', 'RUNNING', 'THINKING', 'TOOL', 'STREAMING']);
const ACTIVE_SUB_STATUSES = new Set(['working', 'running', 'active', 'busy']);
const LIVE_SUB_LINE_RE = /^[●○◉▸*•]\s*(?:Agent|Swarm)\s*\([^)]+\)/;
const LIVE_SUB_COUNT_RE = /\b[1-9]\d*\s+(?:background\s+)?(?:subagents?|agents?|tasks?|workers?)\s+running\b/i;
const SUB_DONE_TAIL_RE = /\b(?:done|idle|completed|failed|exited|stopped)\b\s*$/i;

const FOOTER_START_RE = /(?:\?\s*for\s+shortcuts|\baccept-edits\b|\bplan\s+mode\b|^\s*mem:|ctx\s+\d+%|^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s*(?:READY|IDLE|WORKING|BLOCKED|TOOL|THINKING)\b|\besc\s+to\s+(?:cancel|interrupt)\b|\bG[57][hd]\s+\d+%|\b3P[57][hd]\s+\d+%|\bcodex\s+7d\b|\bclaude\s+7d\b)/i;
const CHROME_LEAD_RE = /^[●○⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷⚠⎿↳⚡⚑▸▶↓↑?│┃┌┐└┘├┤┬┴┼╭╮╰╯]/;
const CHROME_PFX_RE = /^(?:Agent\s*\(|Swarm\s*\(|ExitPlanMode\b|Thought\s+for\b|Ran(?:\s+|\()|Called\s+(?:\d+\s+MCP\b|\S)|Used\s+|Edited\s+|Explored\s+|Spawned\s+|Running\s+|mem:|todo\s+\d+\/\d+|goal\s+G\d|dag\s+\d|\[hc\]|Question\s+\d+\/\d+:|Action\s+required|\/artifact\s+to\s+review)/i;
const CHROME_SUB_RE = /(?:\?\s*for\s+shortcuts|\bctx\s+\d+%|\bmem:|\baccept-edits\b|\besc\s+to\s+(?:cancel|interrupt)\b|↑\/↓\s*Navigate|enter\s+Select|ctrl\+o\s+to\s+expand|\bG[57][hd]\s+\d+%|\b3P[57][hd]\s+\d+%|\bcodex\s+7d\b|\bclaude\s+7d\b|ultraworking|kibitz:)/i;

const stripAnsi = (raw) => String(raw || '').replace(ANSI_RE, '');

const normalizeMatchText = (raw) =>
  String(raw || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const isFooterOrBorderLine = (line) => {
  const t = line.trim();
  return !t || RULE_BORDER_RE.test(t) || FOOTER_START_RE.test(t) || CHROME_SUB_RE.test(t) || HC_META_RE.test(t);
};

const getBottomLines = (rawScreen) => {
  const cleaned = stripAnsi(rawScreen);
  if (!cleaned.trim()) return [];
  return cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !HC_META_RE.test(line))
    .slice(-16);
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
  let lastReadyIdx = -1;
  for (let i = 0; i < bottom.length; i += 1) {
    if (!isUserPromptInput(bottom[i]) && READY_BADGE_RE.test(bottom[i])) lastReadyIdx = i;
  }
  if (lastReadyIdx < 0) return false;
  return !bottom.slice(lastReadyIdx + 1).some(isLaterActivityLine);
};

export const hasExplicitReadyBadge = (rawScreen) => hasLiveReadyBadge(getBottomLines(rawScreen));

export const inspectScreenStatus = (rawScreen, provider = '') => {
  const bottom = getBottomLines(rawScreen);
  if (!bottom.length) return '';

  const hasBlockedBadge = bottom.some((line) => BLOCKED_BADGE_RE.test(line) || NEEDS_YOU_RE.test(line));
  const hasQuestionPrompt = bottom.some((line) => QUESTION_HDR_RE.test(line));
  if (hasBlockedBadge || hasQuestionPrompt) return 'blocked';

  const prov = String(provider || '').trim().toLowerCase();
  const hasReadyBadge = hasLiveReadyBadge(bottom);
  const isReviewing = bottom.some((line) => REVIEWING_RE.test(line));

  const hasEscCancel = bottom.some((line) => ESC_CANCEL_RE.test(line));
  const hasCodexWorking = bottom.some((line) => CODEX_WORKING_RE.test(line));

  if (bottom.some((line) => WORKING_BADGE_RE.test(line))) return 'working';
  if (!isReviewing && hasEscCancel) return 'working';
  if ((prov === 'codex' || (!prov && !hasReadyBadge)) && hasCodexWorking) {
    return 'working';
  }
  if (hasReadyBadge) return 'ready';
  if (!isReviewing && !hasEscCancel) {
    if ((prov === 'codex' || !prov) && !hasCodexWorking) {
      let lastIdleIdx = -1;
      let lastWorkedIdx = -1;
      for (let i = 0; i < bottom.length; i += 1) {
        if (isUserPromptInput(bottom[i])) continue;
        if (CODEX_IDLE_PROMPT_RE.test(bottom[i])) lastIdleIdx = i;
        if (CODEX_WORKED_RE.test(bottom[i])) lastWorkedIdx = i;
      }
      const hasLiveCodexIdle = lastIdleIdx >= 0 && !bottom.slice(lastIdleIdx + 1).some(isLaterActivityLine);
      const hasLiveCodexWorked = lastWorkedIdx >= 0
        && (lastIdleIdx > lastWorkedIdx
          ? hasLiveCodexIdle
          : !bottom.slice(lastWorkedIdx + 1).some(isLaterActivityLine));
      if (hasLiveCodexIdle || hasLiveCodexWorked) {
        return 'ready';
      }
    }
    if (prov !== 'codex') {
      let lastIdlePromptIdx = -1;
      let lastPlaceholderIdx = -1;
      let lastHintIdx = -1;
      for (let i = 0; i < bottom.length; i += 1) {
        const line = bottom[i];
        if (isUserPromptInput(line)) continue;
        if (PROMPT_PLACEHOLDER_RE.test(line)) {
          lastPlaceholderIdx = i;
          lastIdlePromptIdx = i;
        } else if (BOTTOM_PROMPT_BARE_RE.test(line)) {
          lastIdlePromptIdx = i;
        }
        if (PROMPT_HINT_RE.test(line)) lastHintIdx = i;
      }
      const hasLivePlaceholder = lastPlaceholderIdx >= 0
        && !bottom.slice(lastPlaceholderIdx + 1).some(isLaterActivityLine);
      const hasLivePromptAndHint = lastIdlePromptIdx >= 0 && lastHintIdx >= 0
        && !bottom.slice(Math.min(lastIdlePromptIdx, lastHintIdx) + 1).some(isLaterActivityLine);
      if (hasLivePlaceholder || hasLivePromptAndHint) {
        return 'ready';
      }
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
  const tail = stripAnsi(rawScreen).split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && !HC_META_RE.test(l)).slice(-20);
  return tail.some((l) => (LIVE_SUB_LINE_RE.test(l) && !SUB_DONE_TAIL_RE.test(l)) || LIVE_SUB_COUNT_RE.test(l));
};

export const reconcileSessionStatus = ({ rawStatus, provider = '', rawScreen = '', nativeState = null, pendingPrompt = null } = {}) => {
  const raw = String(rawStatus || '').trim().toLowerCase();
  const prov = String(provider || '').trim().toLowerCase();
  const scr = inspectScreenStatus(rawScreen, prov);
  const nativeAgentState = String(nativeState?.agentState || '').trim().toUpperCase();
  const dbRunning = nativeState?.dbStatus === 'CASCADE_RUN_STATUS_RUNNING';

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
  if (!Array.isArray(nativeTurns) || nativeTurns.length === 0) return false;
  const cleaned = stripAnsi(rawScreen);
  if (!cleaned.trim()) return false;

  const lines = cleaned.split(/\r?\n/).map((line) => line.replace(/\s+$/, ''));
  let end = lines.length;
  while (end > 0 && (!lines[end - 1].trim() || HC_META_RE.test(lines[end - 1].trim()))) {
    end -= 1;
  }
  if (end === 0) return false;

  const scanStart = Math.max(0, end - 20);
  let cut = end;

  // Locate the bottom prompt divider (`>` / `❯`) or footer chrome boundary.
  for (let i = end - 1; i >= scanStart; i -= 1) {
    const line = lines[i];
    if (BOTTOM_PROMPT_BARE_RE.test(line)) {
      cut = Math.min(cut, i);
      break;
    }
    if (BOTTOM_PROMPT_LINE_RE.test(line)) {
      const after = lines.slice(i + 1, end);
      if (after.length > 0 && after.every(isFooterOrBorderLine)) {
        cut = Math.min(cut, i);
        break;
      }
    }
  }
  while (cut > 0 && isFooterOrBorderLine(lines[cut - 1])) {
    cut -= 1;
  }

  const needles = [];
  for (let i = cut - 1; i >= 0 && needles.length < 3; i -= 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (RULE_BORDER_RE.test(trimmed) || HC_META_RE.test(trimmed)) continue;
    if (BOTTOM_PROMPT_BARE_RE.test(trimmed) || BOTTOM_PROMPT_LINE_RE.test(trimmed)) continue;
    if (CHROME_LEAD_RE.test(trimmed) || CHROME_SUB_RE.test(trimmed)) continue;
    const strippedBullet = trimmed.replace(/^[•·*\-]\s+/, '').trim();
    if (!strippedBullet || CHROME_PFX_RE.test(strippedBullet)) continue;
    const norm = normalizeMatchText(strippedBullet).replace(/(?:\.{3}|…)$/, '').trim();
    if (norm.length < 16) continue;
    if (!needles.includes(norm)) needles.push(norm);
  }

  if (!needles.length) return false;

  const recentParts = [];
  for (const turn of nativeTurns.slice(-2)) {
    if (!turn || typeof turn !== 'object') continue;
    if (turn.text) recentParts.push(String(turn.text));
    if (turn.workSummary) recentParts.push(String(turn.workSummary));
    if (Array.isArray(turn.work)) {
      for (const item of turn.work) {
        if (item?.name) recentParts.push(String(item.name));
        if (item?.summary) recentParts.push(String(item.summary));
      }
    }
  }
  const haystack = normalizeMatchText(recentParts.join(' '));
  return !haystack.includes(needles[0]);
};

export const createResolvedStatusStore = (maxEntries = 128) => {
  const limit = Math.max(1, Number(maxEntries) || 128);
  const store = new Map();

  const record = (address, { status, rawStatus, statusMs, seq = 0 } = {}) => {
    const addr = String(address || '').trim();
    const st = String(status || '').trim().toLowerCase();
    if (!addr || !st) return;
    const boundMs = Number(statusMs ?? seq ?? 0);
    if (store.has(addr)) store.delete(addr);
    store.set(addr, {
      status: st,
      rawStatus: String(rawStatus || '').trim().toLowerCase(),
      statusMs: boundMs,
      seq: boundMs,
      at: Date.now(),
    });
    while (store.size > limit) {
      store.delete(store.keys().next().value);
    }
  };

  const getFresh = (tm) => {
    if (!tm || typeof tm !== 'object') return null;
    const addr = String(tm.address || '').trim();
    const entry = addr ? store.get(addr) : null;
    if (!entry) return null;
    const tmRaw = String(tm.status || '').trim().toLowerCase();
    const tmSeq = Number(tm.statusMs ?? tm.seq ?? 0);
    return (entry.rawStatus === tmRaw && entry.seq === tmSeq) ? entry : null;
  };

  const getRaw = (address) => {
    const addr = String(address || '').trim();
    return addr ? (store.get(addr) || null) : null;
  };

  const apply = (tm) => {
    const entry = getFresh(tm);
    if (!entry) return tm;
    return entry.status === tm.status ? tm : { ...tm, status: entry.status };
  };

  return { record, apply, getFresh, getRaw };
};
