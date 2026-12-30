import { bareAddr, shortPath } from './format.js';

export const SESSION_DUTIES_KEY = 'chat-layout.session-duties';
export const SESSION_DUTIES_REV_KEY = 'chat-layout.session-duties-rev';

const GENERIC_NAMES_RE = /^(?:antigravity|agy|codex|claude|claude-code|omo|omp|senpi|terminal|agent|sub-agent|session|shell|zsh|bash|fish|sh|pwsh|powershell|nu|cmd|(?:agent|session|tab)[-_#\s]*\d+|\d+)$/i;
const SHORT_ADDR_RE = /^(?:[a-z0-9._-]+\/)?t[0-9a-z]{1,6}$/i;
const SHELL_PROMPT_TITLE_RE = /^[a-z0-9._-]+@[a-z0-9._-]+:[^\s]*$/i;
const SHELL_PATH_RE = /^(?:[A-Za-z]:\\|\/(?:bin|usr|sbin|opt|System)\/|(?:pwsh|powershell|cmd|bash|zsh|fish|sh|nu|wsl)(?:\.exe)?$|^sub\s+of\b)/i;
const EMOJI_GLYPH_RE = /(?:[0-9#*]\uFE0F?\u20E3|[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0E\uFE0F\u20E3\u200D])/g;
const UUID_TITLE_RE = /(?:resume\s+conversation|conversation)\s+[0-9a-f-]{8,}/i;
const TITLE_PREFIX_RE = /^(?:antigravity(?:\s+cli)?|claude(?:\s+code)?|codex(?:\s+cli)?|omo|opencode)\s*[·•:\-|]\s*/i;
const HC_WRAP_RE = /<hc\b[^>]*>([\s\S]*?)<\/hc>/gi;
const SYSTEM_MSG_RE = /^\s*(?:\[(?:omo-native|참고|system)[^\]]*\]|\[hc\]|you are |task:|<context_summary>)/i;
const TRIVIAL_PROMPT_RE = /^(?:응+|어+|네+|예+|ok|okay|yes|no|y|n|확인|계속|계속해|진행|진행해|고고|좋아|ㅇㅇ|ㄱㄱ|해줘|감사|고마워)[.!?~\s]*$/i;
const LEAD_CMD_RE = /^(?:\/(?:goal|teamproject|teamwork|boost|plan|ulw|ulw-plan|ulw-execute|ulw-loop|grill-me|swarm|compact)\s+|(?:ulwcheat|ulw-cheat|mass\s+ulw(?:\s+loop)?|ulw-loop|ulw|ultrawork)\s+)+/i;
const LEAD_OWN_RE = /^(?:you\s+own|your\s+task\s+is(?:\s+to)?|A\d+:(?:\s*\(Recommended\))?|사용자\s+추가\s+피드백\s+전달(?:\s*\([^)]*\))?\s*:)\s+/i;
const LEAD_FILLER_RE = /^(?:(?:그리고|그래서|근데|그런데|하지만|나는|내가|혹시|지금|현재|우선|먼저|일단|자|저기|아니|좀|그냥|우리|여기|여기서|이거|이걸)\s+)+/;
const INLINE_ABS_PATH_RE = /(?:\s+(?:inside|in|under|at))?\s*['"`]?(?:\/(?:Users|home|tmp|var|opt|etc)\/[^\s'"`),;:]+|[A-Za-z]:\\[^\s'"`),;:]+)['"`]?/gi;
const TRAIL_CMD_RE = /(?:\s+(?:\/(?:boost|goal|plan)|ulwcheat|ulw-cheat|mass\s+ulw(?:\s+loop)?|ulw-loop|ultrawork|ulw))+\s*$/i;
const TRAIL_FILLER_RE = /\s*(?:해\s*줄\s*수\s*있어\??|해\s*주었으면\s*해|만들어\s*주었으면\s*해|만들어\s*줘|해\s*줘|해줘|진행해\s*줘|진행해줘|부탁해|알려줘|확인해줘|완성시켜봐|해봐|싶어)[.!?~\s]*$/;
const DEFAULT_BRANCH_RE = /^(?:main|master|head|detached)$/i;

export const inferJobTitle = () => '';

const clipAtBoundary = (text, maxChars) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxChars) return s;
  const cut = s.slice(0, maxChars - 1);
  const sp = cut.lastIndexOf(' ');
  const out = (sp >= Math.floor(maxChars * 0.55) ? cut.slice(0, sp) : cut).replace(/[,·•:\-/]+$/, '').trim();
  return `${out || cut.trim()}…`;
};

const stripUnsafeGlyphs = (text) => String(text || '').replace(EMOJI_GLYPH_RE, ' ').replace(/\s+/g, ' ').trim();

export const isGenericLabel = (val, addr = '') => {
  const s = String(val || '').trim();
  if (!s || s.length <= 1) return true;
  if (addr && (s === addr || s === bareAddr(addr))) return true;
  return GENERIC_NAMES_RE.test(s) || SHORT_ADDR_RE.test(s) || SHELL_PROMPT_TITLE_RE.test(s) || SHELL_PATH_RE.test(s) || UUID_TITLE_RE.test(s);
};

export const cleanTitleCandidate = (raw, addr = '') => {
  let s = stripUnsafeGlyphs(raw);
  if (!s || isGenericLabel(s, addr)) return '';
  s = s.replace(TITLE_PREFIX_RE, '').trim();
  if (!s || isGenericLabel(s, addr)) return '';
  return s;
};

export const extractPromptIntent = (raw, { allowHc = false } = {}) => {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/<hc\b/i.test(s)) {
    if (!allowHc) return '';
    const inner = [];
    s.replace(HC_WRAP_RE, (_, body) => { inner.push(String(body || '').trim()); return ''; });
    s = inner.join(' ').trim() || s.replace(/<\/?hc\b[^>]*>/gi, '').trim();
  }
  if (!s || SYSTEM_MSG_RE.test(s)) return '';
  s = stripUnsafeGlyphs(s.replace(/```[\s\S]*?```/g, ' '));
  s = s.replace(LEAD_CMD_RE, '').replace(TRAIL_CMD_RE, '').replace(LEAD_OWN_RE, '').replace(LEAD_FILLER_RE, '').trim();
  s = s.replace(INLINE_ABS_PATH_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!s || SYSTEM_MSG_RE.test(s) || TRIVIAL_PROMPT_RE.test(s)) return '';
  const firstClause = s.split(/(?:\?\?|[?!\n]|\.\s+|—\s+)/)[0]?.trim() || s;
  const cleaned = firstClause.replace(TRAIL_FILLER_RE, '').replace(/^[-*•#>\s]+/, '').replace(LEAD_FILLER_RE, '').trim();
  if (!cleaned || TRIVIAL_PROMPT_RE.test(cleaned)) return '';
  return cleaned;
};

const extractHeadingFromAgent = (turns = []) => {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const tn = turns[i];
    if (!tn || tn.role === 'user' || tn.role === 'subagent') continue;
    const h = String(tn.text || '').match(/^#{1,3}\s+(.+)$/m);
    if (h) {
      const clean = h[1].replace(/\s*#+\s*$/, '').replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
      if (clean && clean.length >= 4 && !/^(?:요약|검증|결과|진행|summary|result|notes)$/i.test(clean)) return clean;
    }
  }
  return '';
};

const collectUserIntents = (turns = [], { allowHc = false, max = 5 } = {}) => {
  const list = Array.isArray(turns) ? turns : [];
  const out = [];
  for (let i = list.length - 1; i >= 0 && out.length < max; i -= 1) {
    const tn = list[i];
    if (tn?.role !== 'user') continue;
    const intent = extractPromptIntent(tn.text, { allowHc });
    if (intent && intent.length >= 6) out.push(intent);
  }
  return out;
};

const pickUserIntentFromTurns = (turns = []) => {
  const direct = collectUserIntents(turns, { allowHc: false, max: 1 });
  if (direct.length) return direct[0];
  const relayed = collectUserIntents(turns, { allowHc: true, max: 1 });
  return relayed[0] || '';
};

const pickActiveTodo = (nativeState) => {
  const p = nativeState?.activeTodoPreview;
  const raw = typeof p === 'string' ? p : String(p?.title || p?.step || p?.text || '');
  const s = raw.replace(/\s+/g, ' ').trim();
  if (!s || /^thought for \d+/i.test(s) || s.length < 4) return '';
  return s;
};

export const formatCompactRole = (text, maxChars = 16) => clipAtBoundary(text, maxChars);

export const inferSessionDuty = ({ session = null, nativeState = null, transcript = null } = {}) => {
  const addr = String(session?.address || '');
  const turns = Array.isArray(nativeState?.turns) && nativeState.turns.length > 0
    ? nativeState.turns
    : (Array.isArray(transcript?.turns) ? transcript.turns : []);
  const branchClean = session?.branch && !DEFAULT_BRANCH_RE.test(String(session.branch).trim())
    ? String(session.branch).trim().replace(/^(?:feat|fix|chore|refactor)\//i, '')
    : '';
  const nativeTitle = cleanTitleCandidate(nativeState?.convTitle, addr);
  const candidates = [
    cleanTitleCandidate(session?.hcLaneTitle, addr),
    nativeTitle,
    cleanTitleCandidate(session?.title, addr),
    pickUserIntentFromTurns(turns),
    cleanTitleCandidate(nativeState?.goal?.title, addr),
    cleanTitleCandidate(nativeState?.swarm?.goal?.title || nativeState?.swarm?.title, addr),
    cleanTitleCandidate(nativeState?.plan?.name || nativeState?.plan?.title, addr),
    pickActiveTodo(nativeState),
    !isGenericLabel(session?.name, addr) ? String(session.name).trim() : '',
    !isGenericLabel(session?.tabLabel, addr) ? String(session.tabLabel).trim() : '',
    extractHeadingFromAgent(turns),
    branchClean,
  ].filter(Boolean);

  const primary = candidates[0] || '';
  const secondary = nativeTitle
    ? nativeTitle
    : ((primary.length < 24 && candidates.find((c) => c !== primary && c.length > primary.length)) || primary);
  if (!primary) {
    const folder = shortPath(session?.cwd || '');
    const sp = String(session?.spaceName || '').trim();
    if (folder && folder !== '~' && folder.toLowerCase() !== sp.toLowerCase()) {
      return { role: '', jobTitle: '', sessionTitle: folder, duty: folder };
    }
    return { role: '', jobTitle: '', sessionTitle: '', duty: '' };
  }
  const sessionTitle = clipAtBoundary(secondary || primary, 68);
  return { role: '', jobTitle: '', sessionTitle, duty: sessionTitle };
};

export const mergeDutyIntoMap = (curMap, address, nextDuty) => {
  const addr = String(address || '').trim();
  const base = curMap && typeof curMap === 'object' ? curMap : {};
  const st = nextDuty?.sessionTitle || nextDuty?.duty || '';
  const jt = nextDuty?.jobTitle || nextDuty?.role || '';
  if (!addr) return { next: base, changed: false };
  if (!jt && !st) {
    if (!(addr in base)) return { next: base, changed: false };
    const next = { ...base };
    delete next[addr];
    return { next, changed: true };
  }
  const prev = base[addr];
  if (prev && prev.role === jt && prev.sessionTitle === st && prev.duty === st) return { next: base, changed: false };
  const entries = Object.entries({ ...base, [addr]: { role: jt, jobTitle: jt, sessionTitle: st, duty: st, updatedAt: Date.now() } });
  if (entries.length > 24) {
    entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
    entries.length = 24;
  }
  return { next: Object.fromEntries(entries), changed: true };
};

export const publishSessionDuty = (session, nativeState, transcript, { shared, setShared } = {}) => {
  if (!session?.address || typeof shared !== 'function' || typeof setShared !== 'function') return null;
  const duty = inferSessionDuty({ session, nativeState, transcript });
  const { next, changed } = mergeDutyIntoMap(shared(SESSION_DUTIES_KEY), session.address, duty);
  if (changed) { setShared(SESSION_DUTIES_KEY, next); setShared(SESSION_DUTIES_REV_KEY, Date.now()); }
  return duty;
};
