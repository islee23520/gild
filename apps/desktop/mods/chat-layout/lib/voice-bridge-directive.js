export const DEFAULT_VOICE_LOCALE = 'ko-KR';
const DEFAULT_DORI_INBOX = '~/.dori/state/gemini-mcp-inbound.jsonl';
const DEFAULT_DORI_OUTBOX = '~/.dori/state/gemini-mcp-outbox.jsonl';

export const normalizeVoiceLocale = (raw, fallback = DEFAULT_VOICE_LOCALE) => {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'ko' || s.startsWith('ko-') || s.startsWith('ko_')) return 'ko-KR';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en-US';
  if (s === 'ja' || s.startsWith('ja-') || s.startsWith('ja_')) return 'ja-JP';
  return fallback;
};

export const resolveVoiceLocale = (pref = '', systemHint = '') => {
  const normPref = String(pref || '').trim().toLowerCase();
  if (normPref && normPref !== 'auto') return normalizeVoiceLocale(normPref, DEFAULT_VOICE_LOCALE);
  const hint = String(systemHint || '').trim();
  if (!hint) return DEFAULT_VOICE_LOCALE;
  return normalizeVoiceLocale(hint, DEFAULT_VOICE_LOCALE);
};

export const buildVoiceLangLockLines = (locale = DEFAULT_VOICE_LOCALE) => {
  const lang = normalizeVoiceLocale(locale, DEFAULT_VOICE_LOCALE);
  if (lang === 'en-US') {
    return [
      'LANGUAGE LOCK (en-US): Respond ONLY in concise, natural English (1-2 spoken sentences) for every voice turn.',
      'Do NOT switch languages even if logs, code, or paths contain other languages, unless the user explicitly asks.',
    ];
  }
  if (lang === 'ja-JP') {
    return [
      'LANGUAGE LOCK (ja-JP): すべての音声応答は必ず自然な日本語で1〜2文以内に簡潔に話してください。',
      'ツール出力・ログ・コード・パスが英語でも、ユーザーが明示的に別言語を求めない限り英語へ切り替えないでください。',
    ];
  }
  return [
    'LANGUAGE LOCK (ko-KR): 모든 음성 답변은 반드시 자연스러운 한국어로 1~2문장 이내로 간결하게 말하세요.',
    '도구 출력·로그·코드·파일 경로·헤더가 영어여도, 사용자가 명시적으로 다른 언어를 요청하지 않는 한 절대 영어로 응답하지 마세요.',
  ];
};

const cleanSingleLine = (raw, maxLen = 120) =>
  String(raw || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);

const cleanSelectionIds = (rawList) => {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    const tok = cleanSingleLine(item, 64);
    if (!tok || seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
    if (out.length >= 16) break;
  }
  return out;
};

export const normalizeCanvasSelectionContext = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const rawId = typeof raw.canvasId === 'string' ? raw.canvasId.trim() : '';
  if (!rawId || /[\/\\]|\.\.|[\x00-\x1f\x7f]/.test(rawId)) return null;
  return {
    canvasId: rawId.slice(0, 64),
    selectedNodeIds: cleanSelectionIds(raw.selectedNodeIds),
    selectedEdgeIds: cleanSelectionIds(raw.selectedEdgeIds),
    cwd: typeof raw.cwd === 'string' ? cleanSingleLine(raw.cwd, 260) : '',
  };
};

export const formatCanvasSelectionLines = (canvasSelection, locale = DEFAULT_VOICE_LOCALE) => {
  const sel = normalizeCanvasSelectionContext(canvasSelection);
  if (!sel) return [];
  const lang = normalizeVoiceLocale(locale, DEFAULT_VOICE_LOCALE);
  const lines = [
    '[Canvas Selection Context]',
    `Canvas: ${sel.canvasId}`,
    `Selected Nodes: ${sel.selectedNodeIds.length ? sel.selectedNodeIds.join(', ') : 'none'}`,
    `Selected Edges: ${sel.selectedEdgeIds.length ? sel.selectedEdgeIds.join(', ') : 'none'}`,
  ];
  if (lang === 'en-US') {
    lines.push('Voice canvas edits MUST be staged as preview diffs via stage_canvas_patch before user confirmation; never commit directly.');
  } else if (lang === 'ja-JP') {
    lines.push('音声によるキャンバス編集は必ず stage_canvas_patch でプレビュー差分としてステージングし、ユーザー確認前に直接コミットしないでください。');
  } else {
    lines.push('음성 캔버스 편집은 반드시 stage_canvas_patch로 프리뷰 diff를 스테이징해야 하며, 사용자 확인 전에는 직접 커밋하지 마세요.');
  }
  return lines;
};

export const resolveDoriTargetHost = (target, doriInfo = null) => {
  const addr = String(target?.address || '').trim();
  if (addr.startsWith('dori://')) {
    const rawHost = addr.slice(7).trim();
    if (!rawHost || rawHost.toLowerCase() === 'local') return 'local';
    return rawHost;
  }
  const explicit = String(target?.machine || '').trim();
  if (explicit) return explicit;
  return String(doriInfo?.machine || 'local').trim() || 'local';
};

export const buildDoriBridgeContract = (target, doriInfo = null, locale = DEFAULT_VOICE_LOCALE) => {
  const lang = normalizeVoiceLocale(locale, DEFAULT_VOICE_LOCALE);
  const label = cleanSingleLine(target?.name || target?.spaceName || doriInfo?.label || 'Direct Bot', 64) || 'Direct Bot';
  const host = resolveDoriTargetHost(target, doriInfo);
  const inbox = String(doriInfo?.inbox || DEFAULT_DORI_INBOX).trim() || DEFAULT_DORI_INBOX;
  const outbox = String(doriInfo?.outbox || DEFAULT_DORI_OUTBOX).trim() || DEFAULT_DORI_OUTBOX;
  const transport = host === 'local'
    ? 'local (python3 -B -X utf8 -c ... / Windows: python -B -X utf8 -c ...)'
    : `remote via \`hc exec --on ${host} -- python3 -B -X utf8 -c ...\``;

  const lines = [
    `Target: Direct Bot (${label}) on ${host}`,
    'Contract: dori-jsonl-v1',
    `Transport: ${transport}`,
    `Channel: inbox=${inbox}, outbox=${outbox}`,
    'InboundSchema: {"id":"voice_<ms>_<hex6>","at":"<UTC ISO-8601 Z>","source":"gemini-mcp","user":"owner","text":"<request>"}',
    'OutboxMatch: tail outbox JSONL and match `replyTo == id` to summarize the reply concisely aloud.',
    'Safety: pass spoken text via Python sys.argv and json.dumps(..., ensure_ascii=False) — never shell-interpolate transcripts.',
  ];
  if (lang === 'ko-KR') {
    lines.push('사용자의 음성 요청을 위 dori-jsonl-v1 형식으로 inbox에 안전하게 기록하고, outbox의 replyTo 응답을 한국어로 짧게 요약해 들려주세요.');
  } else if (lang === 'ja-JP') {
    lines.push('ユーザーの音声依頼を上記の dori-jsonl-v1 形式で inbox に記録し、outbox の replyTo 応答を日本語で簡潔に読み上げてください。');
  } else {
    lines.push('Append user spoken requests to inbox using dori-jsonl-v1 above and concisely summarize matching outbox replyTo replies aloud.');
  }
  return lines;
};

export const buildVoiceBridgeDirective = (target, { doriInfo = null, recentTurns = [], isSwitch = false, locale = DEFAULT_VOICE_LOCALE, canvasSelection = null } = {}) => {
  const lang = normalizeVoiceLocale(locale, DEFAULT_VOICE_LOCALE);
  const label = cleanSingleLine(target?.name || target?.spaceName || target?.address || 'session', 64) || 'session';
  const lines = [
    isSwitch
      ? '[Gild Voice Call Target Switched]'
      : '[Gild Voice Call Bridge Active]',
    ...buildVoiceLangLockLines(lang),
  ];

  if (target?.isDori || String(target?.address || '').startsWith('dori://')) {
    lines.push(...buildDoriBridgeContract(target, doriInfo, lang));
  } else if (target?.isRoom) {
    lines.push(`Target: Project Room (${label})`);
    lines.push(lang === 'ko-KR'
      ? '사용자의 음성 요청을 이 프로젝트 룸의 적절한 세션에 `hc send` / `hc read`로 전달하고 결과를 한국어로 짧게 요약해 말하세요.'
      : (lang === 'ja-JP'
        ? 'ユーザーの音声依頼をこのルームの適切なセッションへ `hc send` / `hc read` で伝え、結果を日本語で簡潔に伝えてください。'
        : 'Relay user spoken requests to the appropriate session in this room via `hc send` / `hc read` and summarize results concisely aloud.'));
  } else {
    const addr = String(target?.address || '').trim();
    const spaceSuffix = target?.spaceName ? `, space: #${cleanSingleLine(target.spaceName, 48)}` : '';
    lines.push(`Target: ${label} (hc address: ${addr}${spaceSuffix})`);
    lines.push(lang === 'ko-KR'
      ? `음성 요청을 "${addr}" 세션에 \`hc send\` / \`hc read\`로 전달하고 진행 상황을 한국어로 짧게 안내하세요.`
      : (lang === 'ja-JP'
        ? `音声依頼を "${addr}" セッションへ \`hc send\` / \`hc read\` で伝え、状況を日本語で簡潔に案内してください。`
        : `Relay spoken requests to "${addr}" via \`hc send\` / \`hc read\` and speak concise status updates aloud.`));
  }

  lines.push(lang === 'ko-KR'
    ? '파괴적 작업이나 외부 전송 전에는 반드시 한국어로 짧게 사용자 확인을 받으세요.'
    : (lang === 'ja-JP'
      ? '破壊的操作や外部送信の前には必ず日本語で簡潔にユーザー確認を取ってください。'
      : 'Keep replies brief for live voice and ask confirmation before destructive or external-send actions.'));

  const canvasLines = formatCanvasSelectionLines(canvasSelection, lang);
  if (canvasLines.length) lines.push(...canvasLines);

  const snippet = (Array.isArray(recentTurns) ? recentTurns : [])
    .slice(-2)
    .map((tn) => {
      const role = cleanSingleLine(tn?.role === 'user' ? 'User' : (tn?.model || label), 40);
      const txt = cleanSingleLine(tn?.text || '', 120);
      return txt ? `- ${role}: ${txt}` : '';
    })
    .filter(Boolean);
  if (snippet.length) {
    lines.push(lang === 'ko-KR' ? '최근 맥락:' : (lang === 'ja-JP' ? '最近の文脈:' : 'Recent context:'));
    lines.push(...snippet);
  }
  return lines.join('\n');
};
