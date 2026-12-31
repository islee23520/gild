export const ANSWER_MODES = Object.freeze({
  EXPANDED: 'expanded',
  PEEK: 'peek',
  COMPOSER: 'composer',
});

const clamp = (lo, v, hi) => Math.max(lo, Math.min(hi, v));

export const computeAnswerCardCaps = (feedHeight = 0) => {
  const fh = Number(feedHeight) || 0;
  if (fh <= 0) {
    return { cardMaxH: 280, optionsMaxH: 180, artListMaxH: 148 };
  }
  const cardMaxH = Math.round(clamp(160, fh * 0.38, 320));
  const optionsMaxH = Math.round(clamp(84, cardMaxH - 116, 208));
  const artListMaxH = Math.round(clamp(76, cardMaxH - 124, 180));
  return { cardMaxH, optionsMaxH, artListMaxH };
};

export const ensureAnswerLayoutSlot = (draft, view = null, sig = '') => {
  if (draft && typeof draft === 'object') {
    if (!draft.cardMode) draft.cardMode = ANSWER_MODES.EXPANDED;
    if (typeof draft.autoPeek !== 'boolean') draft.autoPeek = false;
    return draft;
  }
  if (!view) return { cardMode: ANSWER_MODES.EXPANDED, autoPeek: false };
  const key = String(sig || '');
  if (!view._ansFallbackLayout || view._ansFallbackLayout.sig !== key) {
    view._ansFallbackLayout = { sig: key, cardMode: ANSWER_MODES.EXPANDED, autoPeek: false };
  }
  return view._ansFallbackLayout;
};

export const resolveAnswerCardMode = (draft, view = null, sig = '') => {
  const slot = ensureAnswerLayoutSlot(draft, view, sig);
  const mode = slot.cardMode;
  if (mode === ANSWER_MODES.PEEK || mode === ANSWER_MODES.COMPOSER) return mode;
  return ANSWER_MODES.EXPANDED;
};

export const setAnswerCardMode = (draft, mode, { auto = false, view = null, sig = '' } = {}) => {
  const slot = ensureAnswerLayoutSlot(draft, view, sig);
  const next = mode === ANSWER_MODES.PEEK || mode === ANSWER_MODES.COMPOSER
    ? mode
    : ANSWER_MODES.EXPANDED;
  const changed = slot.cardMode !== next || slot.autoPeek !== Boolean(auto);
  slot.cardMode = next;
  slot.autoPeek = next === ANSWER_MODES.PEEK ? Boolean(auto) : false;
  return changed;
};

export const syncAnswerCardOnScroll = (draft, { stickToBottom, inputFocused = false, view = null, sig = '' } = {}) => {
  if (!draft && !view?._ansFallbackLayout) return false;
  const slot = ensureAnswerLayoutSlot(draft, view, sig);
  const cur = resolveAnswerCardMode(slot);
  if (!stickToBottom) {
    if (cur === ANSWER_MODES.EXPANDED && !inputFocused) {
      slot.cardMode = ANSWER_MODES.PEEK;
      slot.autoPeek = true;
      return true;
    }
    return false;
  }
  if (cur === ANSWER_MODES.PEEK && slot.autoPeek) {
    slot.cardMode = ANSWER_MODES.EXPANDED;
    slot.autoPeek = false;
    return true;
  }
  return false;
};

export const shouldRenderComposer = (pendingPrompt, draft, view = null) => {
  if (!pendingPrompt) return true;
  const sig = draft?.sig || String(pendingPrompt.title || '');
  return resolveAnswerCardMode(draft, view, sig) === ANSWER_MODES.COMPOSER;
};

export const formatAnswerPeekSummary = ({ pendingPrompt, step = 0, qCount = 0, answered = 0, total = 0 } = {}) => {
  if (!pendingPrompt) return '';
  if (pendingPrompt.kind === 'artifact-approval') {
    const cnt = Number(pendingPrompt.pendingCount) || (Array.isArray(pendingPrompt.artifacts) ? pendingPrompt.artifacts.length : 1) || 1;
    const name = pendingPrompt.artifact?.name || pendingPrompt.title || '아티팩트 검토';
    return cnt > 1 ? `${name} 외 ${cnt - 1}건 승인 대기` : `${name} 승인 대기`;
  }
  const title = (pendingPrompt.kind === 'questions' && Array.isArray(pendingPrompt.questions) && pendingPrompt.questions[step]?.question)
    ? pendingPrompt.questions[step].question
    : (pendingPrompt.title || '응답 대기');
  const progPart = qCount > 1 ? `Q${step + 1}/${qCount}${answered > 0 ? ` (${answered}/${total} 선택)` : ''} · ` : '';
  return `${progPart}${title}`;
};
