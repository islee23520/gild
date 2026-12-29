export const DEFAULT_VOICE_LANG = 'ko-KR';

export const normalizeVoiceLang = (raw, fallback = DEFAULT_VOICE_LANG) => {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'ko' || s.startsWith('ko-') || s.startsWith('ko_')) return 'ko-KR';
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en-US';
  if (s === 'ja' || s.startsWith('ja-') || s.startsWith('ja_')) return 'ja-JP';
  return fallback;
};

export const buildVoiceLangLockLines = (lang = DEFAULT_VOICE_LANG) => {
  const norm = normalizeVoiceLang(lang, DEFAULT_VOICE_LANG);
  if (norm === 'en-US') {
    return [
      'LANGUAGE LOCK (en-US): Respond ONLY in concise, natural English (1-2 spoken sentences) for every voice turn.',
      'Do NOT switch languages even if tool outputs, logs, code, or paths contain other languages, unless the user explicitly asks.',
    ];
  }
  if (norm === 'ja-JP') {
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

export const buildVoiceBridgeDirective = (address, { lang = DEFAULT_VOICE_LANG, isSwitch = false } = {}) => {
  const norm = normalizeVoiceLang(lang, DEFAULT_VOICE_LANG);
  const addr = String(address || '').trim();
  const lines = [
    isSwitch ? '[Gild Voice Call Target Switched]' : '[Gild Voice Call Bridge Active]',
    ...buildVoiceLangLockLines(norm),
    `Target: ${addr}`,
  ];
  if (norm === 'en-US') {
    lines.push(`Relay spoken requests to "${addr}" via hc send / hc read and speak concise status updates aloud.`);
    lines.push('Ask brief confirmation before destructive or external-send actions.');
  } else if (norm === 'ja-JP') {
    lines.push(`音声依頼を "${addr}" へ hc send / hc read で伝え、状況を日本語で簡潔に案内してください。`);
    lines.push('破壊的操作や外部送信の前には必ず日本語で確認してください。');
  } else {
    lines.push(`음성 요청을 "${addr}" 세션에 hc send / hc read로 전달하고 진행 상황을 한국어로 짧게 안내하세요.`);
    lines.push('파괴적 작업이나 외부 전송 전에는 반드시 한국어로 짧게 확인을 받으세요.');
  }
  return lines.join('\n');
};

export const buildTargetSwitchNotice = (address, lang = DEFAULT_VOICE_LANG) => {
  const norm = normalizeVoiceLang(lang, DEFAULT_VOICE_LANG);
  const addr = String(address || '').trim();
  const kind = addr.startsWith('dori://') ? 'Direct Bot' : 'terminal session';
  if (norm === 'en-US') {
    return `[System Notice] Active target switched to ${addr} (${kind}). Use this target for all subsequent tool calls and keep responding in English.`;
  }
  if (norm === 'ja-JP') {
    return `[システム通知] アクティブな対象セッションが ${addr} (${kind}) に切り替わりました。以降のツール呼び出しはこの対象を基準にし、日本語で簡潔に応答してください。`;
  }
  return `[시스템 알림] 활성 작업 세션이 ${addr} (${kind})로 변경되었습니다. 이후 도구 호출은 이 세션 기준으로 진행하고, 계속 한국어로 간결하게 응답하세요.`;
};

export const isCommandOk = (res) =>
  Boolean(res != null && res.ok !== false && (typeof res.code !== 'number' || res.code === 0));

export const parseDoriAddressHost = (address) => {
  const s = String(address || '').trim();
  if (!s.startsWith('dori://')) return { isDori: false, host: null };
  const raw = s.slice(7).trim();
  return { isDori: true, host: (!raw || raw.toLowerCase() === 'local') ? null : raw };
};

export const resolveDoriInfo = async (bridge, address) => {
  if (!bridge) return { ok: false, error: 'bridge unavailable' };
  const { isDori, host: requestedHost } = parseDoriAddressHost(address);
  if (!isDori) return { ok: false, error: 'not a direct bot address' };
  if (typeof bridge.getDori !== 'function') {
    return { ok: false, error: 'direct bot lookup unavailable' };
  }
  const machines = typeof bridge.listMachines === 'function'
    ? await bridge.listMachines().catch(() => [])
    : [];
  const doriInfo = await bridge.getDori(machines).catch(() => null);
  if (!doriInfo || !doriInfo.detected) {
    return { ok: false, error: 'direct bot not detected' };
  }
  const detectedHost = String(doriInfo.machine || '').trim() || null;
  if (requestedHost && detectedHost && requestedHost !== detectedHost) {
    return { ok: false, error: `direct bot host mismatch (${requestedHost} != ${detectedHost})` };
  }
  if (requestedHost && !detectedHost) {
    return { ok: false, error: `direct bot host mismatch (${requestedHost} != local)` };
  }
  if (!requestedHost && String(address || '').trim() === 'dori://local' && detectedHost) {
    return { ok: false, error: `direct bot host mismatch (local != ${detectedHost})` };
  }
  return { ok: true, doriInfo };
};
