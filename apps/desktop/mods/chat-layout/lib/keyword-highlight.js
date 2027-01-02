export const RAINBOW_DARK = ['#ff6b81', '#ff9f43', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7', '#b197fc'];
export const RAINBOW_LIGHT = ['#d6336c', '#d9480f', '#b07b00', '#2b8a3e', '#0b7285', '#1971c2', '#6741d9'];

const hexLum = (hex) => {
  const s = String(hex || '').trim().replace(/^#/, '');
  if (s.length !== 6 && s.length !== 8) return 0;
  const r = parseInt(s.slice(0, 2), 16), g = parseInt(s.slice(2, 4), 16), b = parseInt(s.slice(4, 6), 16);
  return Number.isNaN(r + g + b) ? 0 : 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const MAGIC_KEYWORDS = new Map([
  ['ulw', 'ULTRAWORK'],
  ['ultrawork', 'ULTRAWORK'],
  ['mass-ulw-loop', 'MASS ULW LOOP'],
  ['ulw-mass-loop', 'MASS ULW LOOP'],
  ['mulw-loop', 'MASS ULW LOOP'],
  ['ulw-loop', 'GOAL LOOP'],
  ['ulw-plan', 'ULW PLAN'],
  ['ulw-execute', 'ULW EXEC'],
  ['ulw-exec', 'ULW EXEC'],
  ['ulw-research', 'RESEARCH'],
  ['ulw-cheat', 'ULW CHEAT'],
  ['ulwcheat', 'ULW CHEAT'],
  ['마법프롬프트', 'ULW CHEAT'],
  ['마법프롬트', 'ULW CHEAT'],
  ['hyperplan', 'HYPERPLAN'],
  ['hyper-plan', 'HYPERPLAN'],
  ['teammode', 'TEAM MODE'],
  ['team-mode', 'TEAM MODE'],
  ['teamproject', 'TEAM MODE'],
  ['team-project', 'TEAM MODE'],
  ['team-create', 'TEAM MODE'],
  ['팀모드', 'TEAM MODE'],
  ['팀프로젝트', 'TEAM MODE'],
  ['팀워크', 'TEAM MODE'],
  ['mass-ulw', 'MASS ULW'],
  ['ulw-mass', 'MASS ULW'],
  ['mulw', 'MASS ULW'],
  ['ultrabrain', 'ULTRABRAIN'],
  ['agy-dag', 'AGY DAG'],
]);

const SPECIAL_SLASH = new Map([
  ['ulw', 'ULTRAWORK'],
  ['ultrawork', 'ULTRAWORK'],
  ['mass-ulw', 'MASS ULW'],
  ['mass-ulw-loop', 'MASS ULW LOOP'],
  ['ulw-loop', 'GOAL LOOP'],
  ['ulw-plan', 'ULW PLAN'],
  ['ulw-execute', 'ULW EXEC'],
  ['ulw-research', 'RESEARCH'],
  ['ulw-cheat', 'ULW CHEAT'],
  ['hyperplan', 'HYPERPLAN'],
  ['teammode', 'TEAM MODE'],
  ['teamproject', 'TEAM MODE'],
  ['team', 'TEAM MODE'],
  ['teamwork', 'TEAMWORK'],
  ['swarm', 'SWARM'],
  ['boost', 'BOOST'],
  ['goal', 'GOAL'],
  ['plan', 'PLAN'],
  ['grill-me', 'GRILL ME'],
  ['run-workflow', 'WORKFLOW'],
  ['dag', 'AGY DAG'],
  ['review-work', 'REVIEW'],
  ['visual-qa', 'VISUAL QA'],
  ['frontend', 'SKILL'],
  ['debugging', 'SKILL'],
  ['refactor', 'SKILL'],
  ['programming', 'SKILL'],
  ['git', 'SKILL'],
  ['github', 'SKILL'],
  ['browser', 'BROWSER'],
  ['palace', 'PALACE'],
  ['memory', 'MEMORY'],
  ['memfs', 'MEMFS'],
  ['facts', 'FACTS'],
  ['kibitzer', 'KIBITZ'],
  ['agreements', 'RULES'],
  ['people', 'PEOPLE'],
  ['sleeptime', 'SLEEP'],
  ['dream', 'DREAM'],
  ['reflect', 'REFLECT'],
  ['orch', 'ORCH'],
  ['orchestrator', 'ORCH'],
  ['init-deep', 'INIT DEEP'],
  ['doriterm', 'SKILL'],
  ['fap', 'FAP'],
]);

const MAX_INLINE_CHARS = 1200;
const MAX_INLINE_LINES = 16;
const MAX_MAGIC_BADGES = 8;
const CACHE_CAP = 128;
const QUICK_HINT_RE = /[$/]|ulw|ultra|hyper|team|mulw|agy-dag|팀|마법/i;
const MAGIC_KW_CACHE = new Map();
const RAINBOW_LINES_CACHE = new Map();
const EMPTY_KW = Object.freeze([]);

const cacheGet = (map, k) => {
  if (!map.has(k)) return undefined;
  const v = map.get(k);
  map.delete(k);
  map.set(k, v);
  return v;
};

const cacheSet = (map, k, v) => {
  if (map.size >= CACHE_CAP) map.delete(map.keys().next().value);
  map.set(k, v);
  return v;
};

const TOKEN_RE = /(?:^|(?<=[\s(\[{,;:!?]))(?:\$([a-z][a-z0-9_-]{1,39})|\/([a-z][a-z0-9_-]{1,39})|((?:mass[\s_-]+ulw|ulw[\s_-]+mass|mulw)[\s_-]+loop|mass[\s_-]+ulw|ulw[\s_-]+mass|ulw[\s_-]+(?:loop|plan|exec(?:ute)?|research|cheat)|hyper[\s_-]+plan|team[\s_-]+(?:mode|project|create)|팀\s*(?:모드|프로젝트|워크)|마법\s*프롬(?:프)?트|ulw-loop|ulw-plan|ulw-execute|ulw-research|ulw-cheat|ulwcheat|ultrawork|mass-ulw|mulw|ultrabrain|hyperplan|teammode|teamproject|team_create|agy-dag|ulw))(?=$|[\s)\]},.;:!?]|(?:으로|로|을|를|은|는|이|가|와|과|도|만)(?:$|[\s)\]},.;:!?]))/gi;

export const isLightTheme = (t) => hexLum(t?.background) > 140;

export const rainbowPalette = (t) => (isLightTheme(t) ? RAINBOW_LIGHT : RAINBOW_DARK);

const classifyMatch = (m) => {
  if (m[1]) {
    if (/^[A-Z_]{2,}$/.test(m[1])) return null;
    const lower = m[1].toLowerCase();
    return { token: `$${m[1]}`, kind: 'skill', label: MAGIC_KEYWORDS.get(lower) || SPECIAL_SLASH.get(lower) || 'SKILL' };
  }
  if (m[2]) {
    const lower = m[2].toLowerCase();
    const label = SPECIAL_SLASH.get(lower);
    if (!label) return null;
    return { token: `/${m[2]}`, kind: 'slash', label };
  }
  if (m[3]) {
    const rawTok = m[3].trim();
    const normKey = rawTok.toLowerCase().replace(/[\s_]+/g, '-').replace(/^(팀|마법)-/, '$1');
    const label = MAGIC_KEYWORDS.get(normKey) || MAGIC_KEYWORDS.get(rawTok.toLowerCase().replace(/\s+/g, ''));
    if (!label) return null;
    return { token: rawTok, kind: 'keyword', label };
  }
  return null;
};

export const extractMagicKeywords = (text) => {
  const raw = String(text || '');
  if (!raw || raw.length > 8000 || !QUICK_HINT_RE.test(raw)) return EMPTY_KW;
  const hit = cacheGet(MAGIC_KW_CACHE, raw);
  if (hit !== undefined) return hit;
  const seen = new Set();
  const out = [];
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(raw)) !== null && out.length < MAX_MAGIC_BADGES) {
    const info = classifyMatch(m);
    if (!info) continue;
    const key = info.token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(info);
  }
  return cacheSet(MAGIC_KW_CACHE, raw, out.length ? out : EMPTY_KW);
};

export const tokenizeRainbowLines = (text) => {
  const raw = String(text || '');
  if (!raw || raw.length > MAX_INLINE_CHARS || !QUICK_HINT_RE.test(raw)) return null;
  const hit = cacheGet(RAINBOW_LINES_CACHE, raw);
  if (hit !== undefined) return hit;
  if (raw.includes('```') || /^\s*\|.*\|\s*$/m.test(raw)) return cacheSet(RAINBOW_LINES_CACHE, raw, null);
  const lines = raw.split('\n');
  if (lines.length > MAX_INLINE_LINES) return cacheSet(RAINBOW_LINES_CACHE, raw, null);
  let found = 0;
  const out = lines.map((line) => {
    const segs = [];
    TOKEN_RE.lastIndex = 0;
    let last = 0;
    let m;
    while ((m = TOKEN_RE.exec(line)) !== null) {
      const info = classifyMatch(m);
      if (!info) continue;
      if (m.index > last) segs.push({ type: 'plain', text: line.slice(last, m.index) });
      segs.push({ type: 'magic', text: info.token, kind: info.kind, label: info.label });
      last = m.index + m[0].length;
      found += 1;
    }
    if (last < line.length) segs.push({ type: 'plain', text: line.slice(last) });
    return segs;
  });
  return cacheSet(RAINBOW_LINES_CACHE, raw, found > 0 ? out : null);
};

export const rainbowCharPairs = (token, palette, seedOffset = 0) => {
  const pal = Array.isArray(palette) && palette.length ? palette : RAINBOW_DARK;
  const chars = Array.from(String(token || ''));
  return chars.map((ch, i) => ({ ch, color: pal[(i + seedOffset) % pal.length] }));
};

export const formatActiveModeBadge = (st) => {
  if (!st) return '';
  const cm = String(st.compoundMode || st.capabilitiesMemory?.modes?.compoundMode || '').trim().toLowerCase();
  const kws = new Set((Array.isArray(st.keywords) ? st.keywords : []).map((k) => String(k || '').trim().toUpperCase()));
  if (cm === 'mass-ulw-loop' || (kws.has('MASS-ULW') && kws.has('ULW-LOOP'))) return 'MASS ULW LOOP';
  if (kws.has('MASS-ULW')) return 'MASS ULW';
  if (kws.has('ULW-LOOP')) return 'ULW LOOP';
  if (kws.has('TEAMMODE')) return 'TEAMMODE';
  if (kws.has('ULW-CHEAT')) return 'ULW CHEAT';
  if (st.ulwArmed || [...kws].some((k) => k.includes('ULW'))) return 'ULW';
  return '';
};

export const formatTrustAlertBadge = (st) => {
  const gr = st?.capabilitiesMemory?.guardrails || st?.guardrails || null;
  if (!gr || typeof gr !== 'object') return '';
  const cnt = Math.max(0, Number(gr.alertCount || 0) || 0);
  const claim = Boolean(gr.claimUnverified);
  const doomMax = Math.max(0, Number(gr.doomLoopMaxStreak || 0) || 0);
  const doom = Boolean(gr.doomLoopActive) || doomMax >= 3;
  const stale = Boolean(gr.staleGuardActive);
  if (cnt <= 0 && !claim && !doom && !stale) return '';
  const active = (claim ? 1 : 0) + (doom ? 1 : 0) + (stale ? 1 : 0);
  if (cnt >= 2 || active >= 2) return `!${Math.max(cnt, active)} trust`;
  if (claim) return '!claim';
  if (doom) return `!doom:${doomMax || 3}`;
  if (stale) return '!stale';
  return `!${cnt} trust`;
};

export const formatTrustAlertTip = (st) => {
  const gr = st?.capabilitiesMemory?.guardrails || st?.guardrails || null;
  if (!gr || typeof gr !== 'object') return '';
  const parts = [];
  if (gr.claimUnverified) parts.push(`claim${gr.claimFlaggedCount > 0 ? `:${gr.claimFlaggedCount}` : ''}`);
  if (gr.editVerifyPending) parts.push('edit:pending');
  if (gr.doomLoopActive || Number(gr.doomLoopMaxStreak || 0) >= 3) parts.push(`doom:${gr.doomLoopMaxStreak || 3}`);
  if (gr.staleGuardActive) parts.push('stale');
  if (Number(gr.nestedPending || 0) > 0) parts.push(`nested:${gr.nestedPending}`);
  if (Number(gr.compactionEpoch || 0) > 0) parts.push(`epoch:${gr.compactionEpoch}`);
  return parts.join(' · ');
};

export const formatCockpitTelemetryBadges = (st) => {
  const ct = st?.cockpitTelemetry;
  if (!ct || typeof ct !== 'object') return [];
  const out = [];
  const fe = ct.failedTurnEvidence || {};
  const failCnt = Math.max(0, Number(fe.count || 0) || 0);
  if (failCnt > 0) {
    const r = String(fe.latestReason || '').trim().replace(/^provider_/, '');
    out.push({ id: 'fail-ev', label: r ? `!fail:${r}` : `!fail:${failCnt}`, tone: 'blocked', tab: 'config', tip: `Failed turns: ${failCnt}${r ? ` (${r})` : ''}` });
  }
  const hotl = Math.max(0, Number(ct.laneGovernorSummary?.pendingApprovals || 0) || 0);
  if (hotl > 0) out.push({ id: 'hotl', label: `HotL ${hotl}`, tone: 'working', tab: 'dag', tip: `Pending HotL approvals: ${hotl}` });
  const big = Math.max(0, Number(ct.memoryOversizedCount || st?.capabilitiesMemory?.memfs?.oversizedCount || 0) || 0);
  if (big > 0) out.push({ id: 'mem-big', label: `debloat:${big}`, tone: 'working', tab: 'config', tip: `Oversized memfs notes: ${big} (gild memory debloat)` });
  const monPend = Math.max(0, Number(ct.monitorContractState?.pendingCount || 0) || 0);
  if (monPend > 0) out.push({ id: 'mon', label: `mon:${monPend}`, tone: 'accent', tab: 'config', tip: `Pending monitor changes: ${monPend}` });
  return out.slice(0, 3);
};
