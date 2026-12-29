import { doriTurnThreadKey } from './dori-threads.js';

export const DORI_POLICY_KEY = 'chat-layout.dori-policy';
export const DORI_INBOX_STATE_KEY = 'chat-layout.dori-inbox-state';
export const DORI_REPLY_POLICIES = Object.freeze(['read-only', 'draft-approve', 'bot-only-auto']);
export const DEFAULT_DORI_REPLY_POLICY = 'draft-approve';

export const DORI_POLICY_LABELS = Object.freeze({
  'read-only': '읽기 전용',
  'draft-approve': '초안 승인',
  'bot-only-auto': '봇 단독 자동응답',
});

const AMBIGUOUS_CUE_RE = /(\?|확인|승인|결정|맞나요|알려|부탁|검토|할까요|괜찮을까요|어떻게)/i;
const BOT_ASK_OWNER_RE = /(\?|확인해\s*주|승인해\s*주|결정해\s*주|어떻게\s*할까요|알려\s*주|보낼까요|진행할까요|될까요|괜찮을까요|맞나요)/i;
const SLACK_MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|([^>]+))?>/g;
const PLAIN_AT_RE = /(?<![A-Za-z0-9._%+-])@([a-zA-Z0-9._-]{2,32})/g;

export const normalizeDoriReplyPolicy = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'read-only' || s === 'readonly') return 'read-only';
  if (s === 'bot-only-auto' || s === 'bot_only_auto') return 'bot-only-auto';
  return DEFAULT_DORI_REPLY_POLICY;
};

export const computeDoriThreadSig = (thread) =>
  `${thread?.lastAt || ''}|${Number(thread?.count || 0)}|${Number(thread?.externalCount || 0)}|${Number(thread?.followupCount || 0)}`;

const isBotToken = (tok, botLabel) => {
  const t = String(tok || '').trim().toLowerCase();
  const lbl = String(botLabel || 'Direct Bot').trim().toLowerCase();
  if (!t) return false;
  if (lbl) {
    const lblSlug = lbl.replace(/\s+/g, '-');
    const lblCompact = lbl.replace(/\s+/g, '');
    const lblUnder = lbl.replace(/\s+/g, '_');
    if (t === lbl || t === lblSlug || t === lblCompact || t === lblUnder) return true;
  }
  return /\bbot\b|_bot$|-bot$|^direct-bot$|^dori$/i.test(t);
};

export const detectThreadTagSignal = (thread, threadTurns = [], { botLabel = 'Direct Bot' } = {}) => {
  const list = Array.isArray(threadTurns) ? threadTurns : [];
  const texts = [
    String(thread?.topic || ''),
    String(thread?.lastPreview || ''),
    ...list.filter((t) => t?.external && t?.role !== 'agent').map((t) => String(t?.text || '')),
  ].filter(Boolean);
  const combined = texts.join('\n');

  const mentions = new Set();
  for (const m of combined.matchAll(SLACK_MENTION_RE)) {
    mentions.add((m[2] || m[1] || '').trim());
  }
  for (const m of combined.matchAll(PLAIN_AT_RE)) {
    mentions.add((m[1] || '').trim());
  }

  let hasBotMention = false;
  let hasUserMention = false;
  for (const tok of mentions) {
    if (isBotToken(tok, botLabel)) hasBotMention = true;
    else hasUserMention = true;
  }

  const dualTag = hasBotMention && hasUserMention;
  const botOnlyTag = hasBotMention && !hasUserMention;
  const ambiguous = AMBIGUOUS_CUE_RE.test(combined);
  return { dualTag, botOnlyTag, ambiguous };
};

export const buildSuggestedReplyDraft = (thread, threadTurns = []) => {
  const list = Array.isArray(threadTurns) ? threadTurns : [];
  const lastExt = [...list].reverse().find((t) => t?.external && t?.role !== 'agent' && String(t?.text || '').trim());
  const rawRef = String(lastExt?.text || thread?.topic || thread?.channelDisplay || thread?.channel || '요청').replace(/\s+/g, ' ').trim();
  const shortRef = rawRef.length > 48 ? `${rawRef.slice(0, 47).trimEnd()}…` : rawRef;
  return `확인했습니다. "${shortRef}" 건 검토 후 바로 공유드리겠습니다.`;
};

export const classifyDoriThread = (
  thread,
  threadTurns = [],
  inboxState = {},
  { policy = DEFAULT_DORI_REPLY_POLICY, botLabel = 'Direct Bot' } = {},
) => {
  const normPolicy = normalizeDoriReplyPolicy(policy);
  const sig = computeDoriThreadSig(thread);
  const doneEntry = inboxState?.done?.[thread?.key];
  if (doneEntry) {
    const doneAtMs = doneEntry.at ? Date.parse(doneEntry.at) : Number.NaN;
    const lastAtMs = thread?.lastAt ? Date.parse(thread.lastAt) : Number.NaN;
    const coversLatest = doneEntry.sig
      ? doneEntry.sig === sig
      : (Number.isFinite(doneAtMs) && Number.isFinite(lastAtMs) && doneAtMs >= lastAtMs);
    if (coversLatest) {
      return {
        bucket: 'done',
        reason: 'archived',
        signal: { dualTag: false, botOnlyTag: false, ambiguous: false },
        autoEligible: false,
        needsDraft: false,
        draftText: '',
        threadSig: sig,
      };
    }
  }

  const laneStatus = String(thread?.linkedLane?.status || '').toLowerCase();
  if (laneStatus === 'done' || laneStatus === 'closed') {
    return {
      bucket: 'done',
      reason: 'lane-done',
      signal: { dualTag: false, botOnlyTag: false, ambiguous: false },
      autoEligible: false,
      needsDraft: false,
      draftText: '',
      threadSig: sig,
    };
  }

  const list = Array.isArray(threadTurns) ? threadTurns : [];
  const lastTurn = list.length > 0 ? list[list.length - 1] : null;
  const laneActive = laneStatus === 'working' || laneStatus === 'blocked';

  if (lastTurn && !laneActive) {
    if (!lastTurn.external && lastTurn.role === 'user') {
      return {
        bucket: 'done',
        reason: 'user-replied',
        signal: { dualTag: false, botOnlyTag: false, ambiguous: false },
        autoEligible: false,
        needsDraft: false,
        draftText: '',
        threadSig: sig,
      };
    }
    if (lastTurn.role === 'agent' && !BOT_ASK_OWNER_RE.test(String(lastTurn.text || ''))) {
      return {
        bucket: 'done',
        reason: 'bot-resolved',
        signal: { dualTag: false, botOnlyTag: false, ambiguous: false },
        autoEligible: false,
        needsDraft: false,
        draftText: '',
        threadSig: sig,
      };
    }
  }

  const signal = detectThreadTagSignal(thread, list, { botLabel });
  const autoEligible = normPolicy === 'bot-only-auto' && signal.botOnlyTag && !signal.dualTag && !signal.ambiguous;
  const needsDraft = normPolicy !== 'read-only' && !autoEligible;
  const draftText = needsDraft ? buildSuggestedReplyDraft(thread, list) : '';
  const reason = signal.dualTag ? 'dual-tag' : (signal.ambiguous ? 'ambiguous' : 'unanswered');
  return {
    bucket: 'needs_you',
    reason,
    signal,
    autoEligible,
    needsDraft,
    draftText,
    threadSig: sig,
  };
};

export const partitionDoriThreads = (
  threads = [],
  allTurns = [],
  inboxState = {},
  { policy = DEFAULT_DORI_REPLY_POLICY, botLabel = 'Direct Bot' } = {},
) => {
  const turnsByKey = new Map();
  for (const tn of Array.isArray(allTurns) ? allTurns : []) {
    const k = doriTurnThreadKey(tn);
    if (!k) continue;
    if (!turnsByKey.has(k)) turnsByKey.set(k, []);
    turnsByKey.get(k).push(tn);
  }
  const needsYou = [];
  const done = [];
  const byKey = new Map();
  for (const th of Array.isArray(threads) ? threads : []) {
    if (!th?.key) continue;
    const tTurns = turnsByKey.get(th.key) || [];
    const triage = classifyDoriThread(th, tTurns, inboxState, { policy, botLabel });
    const entry = { thread: th, triage };
    byKey.set(th.key, triage);
    if (triage.bucket === 'done') done.push(entry);
    else needsYou.push(entry);
  }
  return { needsYou, done, byKey };
};

export const markThreadDone = (inboxState = {}, thread, nowIso = new Date().toISOString()) => {
  const key = String(thread?.key || '').trim();
  if (!key) return inboxState || {};
  const done = { ...(inboxState?.done || {}) };
  done[key] = { sig: computeDoriThreadSig(thread), at: nowIso };
  const hiddenDone = { ...(inboxState?.hiddenDone || {}) };
  delete hiddenDone[key];
  return { ...(inboxState || {}), done, hiddenDone };
};

export const reopenThread = (inboxState = {}, threadKey) => {
  const key = String(threadKey || '').trim();
  if (!key) return inboxState || {};
  const done = { ...(inboxState?.done || {}) };
  delete done[key];
  const hiddenDone = { ...(inboxState?.hiddenDone || {}) };
  delete hiddenDone[key];
  return { ...(inboxState || {}), done, hiddenDone };
};

export const clearDoneThreads = (inboxState = {}, doneEntries = [], nowIso = new Date().toISOString()) => {
  const hiddenDone = { ...(inboxState?.hiddenDone || {}) };
  for (const item of Array.isArray(doneEntries) ? doneEntries : []) {
    const th = item?.thread || item;
    const key = String(th?.key || '').trim();
    if (!key) continue;
    hiddenDone[key] = { sig: item?.triage?.threadSig || computeDoriThreadSig(th), at: nowIso };
  }
  return { ...(inboxState || {}), hiddenDone };
};

export const filterVisibleDoneThreads = (doneEntries = [], inboxState = {}) => {
  const hidden = inboxState?.hiddenDone || {};
  return (Array.isArray(doneEntries) ? doneEntries : []).filter((item) => {
    const key = item?.thread?.key;
    if (!key) return false;
    const h = hidden[key];
    return !(h && h.sig === (item?.triage?.threadSig || computeDoriThreadSig(item.thread)));
  });
};

export const buildOneClickApprovePayload = (thread, draftText) => {
  const text = String(draftText || '').trim();
  if (!thread?.replyRef || !text) return null;
  return {
    text,
    replyTarget: { ...thread.replyRef, mode: 'external' },
    threadKey: thread.key,
  };
};
