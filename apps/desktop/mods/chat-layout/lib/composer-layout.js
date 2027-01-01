export const SLIM_DRAFT_MAX_LEN = 60;

const clamp = (lo, v, hi) => Math.max(lo, Math.min(hi, v));

export const isSlimComposerMode = ({
  draft = '',
  attachmentsCount = 0,
  composerExpanded = false,
  anyMenu = false,
} = {}) => {
  if (composerExpanded || anyMenu || attachmentsCount > 0) return false;
  const s = String(draft || '');
  return !s.includes('\n') && s.length < SLIM_DRAFT_MAX_LEN;
};

export const composerNeedsLayoutNotify = (prev = '', next = '') => {
  const p = String(prev || ''), n = String(next || '');
  if (Boolean(p.trim()) !== Boolean(n.trim())) return true;
  const pSlim = !p.includes('\n') && p.length < SLIM_DRAFT_MAX_LEN;
  const nSlim = !n.includes('\n') && n.length < SLIM_DRAFT_MAX_LEN;
  return pSlim !== nSlim;
};

export const resolveComposerAutoGrow = ({ feedHeight = 0, composerExpanded = false } = {}) => {
  const fh = Number(feedHeight) || 0;
  if (composerExpanded) {
    const maxRows = fh > 0 ? clamp(6, Math.floor((fh * 0.34) / 20), 10) : 9;
    return { minRows: 3, maxRows };
  }
  const maxRows = fh > 0 && fh < 620 ? 3 : 4;
  return { minRows: 1, maxRows };
};

export const syncComposerAutoGrow = (view, { feedHeight = view?.feedHeight || 0, composerExpanded } = {}) => {
  if (!view?.ta?.set_auto_grow) return false;
  const expanded = typeof composerExpanded === 'boolean' ? composerExpanded : Boolean(view.composerExpanded);
  const { minRows, maxRows } = resolveComposerAutoGrow({
    feedHeight,
    composerExpanded: expanded,
  });
  const sig = `${minRows}:${maxRows}`;
  if (view._composerGrowSig === sig) return false;
  view._composerGrowSig = sig;
  view.ta.set_auto_grow(minRows, maxRows);
  return true;
};

export const toggleComposerExpanded = (view, cx = null, persistFn = null) => {
  if (!view) return false;
  view.composerExpanded = !Boolean(view.composerExpanded);
  syncComposerAutoGrow(view);
  persistFn?.(view.composerExpanded, cx);
  view.ta?.focus?.();
  cx?.notify?.();
  return view.composerExpanded;
};
