import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { extractBearer, stripRelayBasePath } from './auth-routes.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { defaultExec } from './hc-bridge.mjs';
import { startHostAgyLiveSession } from './voice-host-audio.mjs';
import {
  buildTargetSwitchNotice, buildVoiceLangLockLines, formatCanvasSelectionLines,
  isCommandOk, normalizeCanvasSelectionContext, normalizeVoiceLang, resolveDoriInfo,
} from './voice-protocol.mjs';
import { computeWsAccept, createWsFrameParser, encodeWsFrame } from './ws-codec.mjs';

const DEFAULT_GEMINI_LIVE_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025';
const GEMINI_LIVE_WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const resolveVoiceLiveCapabilities = (env = process.env) => {
  const hasGeminiKey = Boolean(String(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '').trim());
  return {
    geminiLive: hasGeminiKey,
    hostAgyStream: true,
    defaultMode: hasGeminiKey ? 'gemini' : 'host_agy',
    model: String(env.GILD_GEMINI_LIVE_MODEL || DEFAULT_GEMINI_LIVE_MODEL).trim(),
  };
};

const makeVoiceSessionId = (raw = '') => {
  const clean = String(raw || '').trim();
  return clean || `voice-${crypto.randomBytes(6).toString('hex')}`;
};

export const GEMINI_LIVE_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'read_session_status',
        description: '현재 연결된 에이전트 세션의 최신 상태와 최근 출력 요약을 읽습니다.',
      },
      {
        name: 'send_to_session',
        description: '현재 연결된 코딩 에이전트 또는 다이렉트 봇 세션에 사용자 지시 문장을 전송합니다.',
        parameters: {
          type: 'OBJECT',
          properties: {
            message: { type: 'STRING', description: '세션에 전달할 지시 또는 메시지' },
          },
          required: ['message'],
        },
      },
      {
        name: 'send_keys_to_session',
        description: '실행 중단(escape), 승인(enter) 등 터미널 제어 키를 현재 세션에 보냅니다.',
        parameters: {
          type: 'OBJECT',
          properties: {
            key: { type: 'STRING', description: 'escape, enter, ctrl-c, shift-tab 중 하나' },
          },
          required: ['key'],
        },
      },
      {
        name: 'list_sessions',
        description: '전환 가능한 현재 활성 길드 세션 및 다이렉트 봇 목록을 조회합니다.',
      },
      {
        name: 'switch_session',
        description: '사용자가 말한 이름(예: 큐라 플랫폼, 길드, 도리)과 일치하는 세션으로 통화 대상과 앱 화면을 즉시 전환합니다.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: '이동할 세션·워크스페이스·머신 이름' },
          },
          required: ['query'],
        },
      },
      {
        name: 'stage_canvas_patch',
        description: '활성 캔버스에 RFC 6902 패치를 프리뷰 diff로 스테이징합니다. 음성 편집은 서버가 항상 stageOnly=true로 강제합니다.',
        parameters: {
          type: 'OBJECT',
          properties: {
            canvasId: { type: 'STRING', description: '대상 캔버스 ID (생략 시 현재 선택된 캔버스 사용)' },
            baseRev: { type: 'INTEGER', description: '현재 캔버스 리비전 번호 (0 이상의 정수)' },
            ops: {
              type: 'ARRAY',
              description: 'RFC 6902 패치 연산 목록',
              items: { type: 'OBJECT' },
            },
            summary: { type: 'STRING', description: '패치 변경 요약' },
            stageOnly: { type: 'BOOLEAN', description: '서버가 항상 true로 덮어씁니다 (프리뷰 스테이징 전용)' },
          },
          required: ['baseRev', 'ops'],
        },
      },
    ],
  },
];

const KO_EN_HINTS = [
  ['큐라', 'cura'], ['플랫폼', 'platform'], ['길드', 'gild'], ['도리', 'dori'],
  ['모바일', 'mobile'], ['데스크탑', 'desktop'], ['릴레이', 'relay'],
  ['오마키', 'omarchy'], ['판교', 'pangyo'], ['윈도우', 'windows'], ['맥미니', 'mac-mini'],
];

const normalizeSessionQuery = (raw) => {
  let s = String(raw || '').toLowerCase()
    .replace(/(?:세션|워크스페이스|프로젝트|탭|화면)(?:으로|로|에)?/g, ' ')
    .replace(/(?:이동해|전환해|바꿔|옮겨|변경해|가줘|이동|전환|변경|해줘|해주세요|줘|주세요|으로|로)/g, ' ')
    .replace(/\b(?:switch|move|go|to|session|workspace|please)\b/g, ' ')
    .replace(/[^a-z0-9가-힣]+/g, ' ').trim();
  for (const [ko, en] of KO_EN_HINTS) {
    if (s.includes(ko)) s = `${s} ${en}`;
  }
  return s.replace(/\s+/g, ' ').trim();
};

const matchRelaySessionQuery = (sessions, query) => {
  const normQ = normalizeSessionQuery(query);
  if (!normQ) return null;
  const tokens = [...new Set(normQ.split(/\s+/).filter((t) => t.length >= 2))];
  if (!tokens.length) return null;
  let best = null;
  let bestScore = 0;
  for (const s of sessions) {
    const hay = normalizeSessionQuery([s.name, s.workspace, s.machine, s.provider, s.address].filter(Boolean).join(' '));
    const compactQ = normQ.replace(/\s+/g, '');
    const compactH = hay.replace(/\s+/g, '');
    let score = 0;
    if (compactH === compactQ) score = 100;
    else if (compactH.includes(compactQ)) score = 90;
    else {
      let hits = 0;
      for (const tok of tokens) {
        if (hay.includes(tok) || compactH.includes(tok)) hits += 1;
      }
      if (hits > 0) {
        const denom = hits >= 2 && tokens.length >= 4 ? Math.ceil(tokens.length / 2) : tokens.length;
        score = Math.round(Math.min(1, hits / denom) * 80);
      }
    }
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return bestScore >= 35 ? best : null;
};

const stripAnsi = (raw) => String(raw || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

const buildInitialRelaySessionContext = async ({ address, bridge }) => {
  const addr = String(address || '').trim();
  if (!addr || !bridge || addr.startsWith('room://')) return '';
  const lines = [`Address: ${addr}`];
  try {
    if (addr.startsWith('dori://')) {
      if (typeof bridge.fetchDoriFeed === 'function') {
        const resolved = await resolveDoriInfo(bridge, addr);
        if (resolved.ok) {
          if (resolved.doriInfo?.label) lines.push(`Session: ${resolved.doriInfo.label}`);
          const feed = await bridge.fetchDoriFeed(resolved.doriInfo).catch(() => null);
          if (feed?.turns?.length) {
            lines.push('Recent Session Turns:');
            for (const t of feed.turns.slice(-6)) {
              const txt = stripAnsi(t.text || '').replace(/\s+/g, ' ').trim();
              if (txt) lines.push(`- [${t.role || 'agent'}] ${txt.slice(0, 320)}`);
            }
          }
        }
      }
    } else {
      const terms = typeof bridge.listTerminals === 'function' ? await bridge.listTerminals().catch(() => []) : [];
      const meta = (Array.isArray(terms) ? terms : []).find((t) => String(t?.address || '') === addr);
      if (meta) {
        if (meta.name) lines.push(`Session: ${meta.name}`);
        if (meta.spaceName || meta.workspace) lines.push(`Workspace: ${meta.spaceName || meta.workspace}`);
        if (meta.machine) lines.push(`Machine: ${meta.machine}`);
        if (meta.provider || meta.agent) lines.push(`Provider: ${meta.provider || meta.agent}`);
        if (meta.cwd) lines.push(`CWD: ${meta.cwd}`);
      }
      if (typeof bridge.readScreen === 'function') {
        const scr = await bridge.readScreen(addr).catch(() => '');
        const tailLines = stripAnsi(scr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-14);
        if (tailLines.length) {
          lines.push('Recent Terminal Output:');
          lines.push(tailLines.join('\n').slice(-1400));
        }
      }
    }
  } catch {}
  return lines.join('\n').slice(0, 2400);
};

const buildGeminiSetupPayload = ({ model, voiceName, address, lang, sessionContext = '', canvasSelection = null }) => {
  const normLang = normalizeVoiceLang(lang, 'ko-KR');
  const langLines = buildVoiceLangLockLines(normLang);
  const canvasLines = formatCanvasSelectionLines(canvasSelection, normLang);
  const roleLine = normLang === 'en-US'
    ? `You are the Gild connected voice bridge for the live host session (${address || 'unspecified'}). You are NOT an independent chatbot.`
    : (normLang === 'ja-JP'
      ? `あなたはライブホストセッション(${address || '未指定'})に接続された Gild 音声ブリッジです。独立したチャットボットではありません。`
      : `당신은 라이브 호스트 작업 세션(${address || '미지정'})에 직접 연결된 Gild 음성 브리지입니다. 독립적인 일반 챗봇이 아닙니다.`);
  const groundingLine = normLang === 'en-US'
    ? 'SESSION GROUNDING (CRITICAL): Always stay grounded in the live session context below and subsequent [Session Update] messages. NEVER act on your own, invent actions, or claim to have run code directly. Use read_session_status / send_to_session / send_keys_to_session to bridge with the host session.'
    : (normLang === 'ja-JP'
      ? 'SESSION GROUNDING (必須): 必ず下記のライブセッション文脈と後続の [Session Update] に基づいて応答してください。勝手に別行動せず、状況確認や作業指示は read_session_status / send_to_session / send_keys_to_session を通じてホストセッションと連動させてください。'
      : 'SESSION GROUNDING (필수): 반드시 아래 [현재 세션 컨텍스트]와 이후 [세션 업데이트]에 근거해 대화하세요. 세션 맥락을 무시하고 독단적으로 행동하거나 직접 작업을 실행한 것처럼 말하지 마세요. 상태 확인·작업 지시·중단은 반드시 read_session_status / send_to_session / send_keys_to_session 도구로 호스트 세션에 전달하세요.');
  const continuousQaLine = normLang === 'en-US'
    ? 'CONTINUOUS Q&A RESPONSE (CRITICAL): Even in voice mode, continuously react to every user answer to a question and follow-up turn. Forward answers immediately via send_to_session / send_keys_to_session, confirm briefly, and keep reacting without stopping after a single reply.'
    : (normLang === 'ja-JP'
      ? 'CONTINUOUS Q&A RESPONSE (必須): 音声モードでも、質問に対するユーザーの回答や後続のやり取りに継続的に反応してください。回答は即座に send_to_session 等でホストへ伝え、1回で反応を止めないでください。'
      : 'CONTINUOUS Q&A RESPONSE (필수): 보이스 모드에서도 질문에 대한 사용자의 답변과 후속 대화에 지속적으로 반응해야 합니다. 답변을 받으면 즉시 send_to_session / send_keys_to_session으로 세션에 반영하고 짧게 확인한 뒤 다음 질문·답변에도 끊김 없이 계속 반응하세요.');
  const toolLine = normLang === 'en-US'
    ? 'Whenever the user asks for status, coding instructions, Direct Bot messages, or interruption (escape), always invoke the provided tools (read_session_status, send_to_session, send_keys_to_session) and summarize the result briefly.'
    : (normLang === 'ja-JP'
      ? '作業状況確認・指示送信・中断(escape)などを求められたら、必ず提供されたツール(read_session_status, send_to_session, send_keys_to_session)を実行し結果を短く伝えてください。'
      : '사용자가 현재 작업 상태 확인, 코드 작업 지시, 다이렉트 봇 메시지, 중단(escape) 등을 요청하면 반드시 제공된 도구(read_session_status, send_to_session, send_keys_to_session)를 호출해 실제 세션과 연동한 뒤 결과를 짧게 말해 주세요.');
  const cleanCtx = String(sessionContext || '').trim();
  const contextBlock = !cleanCtx
    ? ''
    : (normLang === 'en-US'
      ? `[Current Live Session Context]\n${cleanCtx}`
      : (normLang === 'ja-JP' ? `[現在のライブセッション文脈]\n${cleanCtx}` : `[현재 세션 컨텍스트]\n${cleanCtx}`));
  return {
    setup: {
      model,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voiceName || 'Aoede' },
          },
        },
      },
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
          silenceDurationMs: 600,
        },
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [
          {
            text: [
              roleLine,
              groundingLine,
              continuousQaLine,
              ...langLines,
              toolLine,
              ...canvasLines,
              ...(contextBlock ? [contextBlock] : []),
            ].join('\n'),
          },
        ],
      },
      tools: GEMINI_LIVE_TOOLS,
    },
  };
};

export const executeLiveToolCall = async (fnCall, {
  address,
  bridge,
  onSwitchTarget,
  canvasStore = null,
  canvasEvents = null,
  canvasSelection = null,
  voiceSessionId = '',
  defaultCwd = '',
  workspaceUnresolved = false,
} = {}) => {
  const name = String(fnCall?.name || '').trim();
  const args = fnCall?.args && typeof fnCall.args === 'object' ? fnCall.args : {};
  if (name === 'stage_canvas_patch') {
    if (!canvasStore || typeof canvasStore.patch !== 'function') {
      return { ok: false, code: 'CANVAS_UNAVAILABLE', error: 'canvasStore unavailable' };
    }
    const sel = normalizeCanvasSelectionContext(canvasSelection);
    const rawCanvasId = typeof args.canvasId === 'string' && args.canvasId.trim()
      ? args.canvasId.trim()
      : (sel?.canvasId || '');
    const idCheck = normalizeCanvasSelectionContext({ canvasId: rawCanvasId });
    if (!idCheck) {
      return { ok: false, code: 'INVALID_ID', error: 'Valid canvasId is required' };
    }
    const baseRev = args.baseRev;
    if (typeof baseRev !== 'number' || !Number.isSafeInteger(baseRev) || baseRev < 0) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'baseRev must be a non-negative safe integer' };
    }
    if (!Array.isArray(args.ops)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'ops must be an array of RFC 6902 patch operations' };
    }
    const effSessionId = makeVoiceSessionId(voiceSessionId);
    if (workspaceUnresolved) {
      return { ok: false, code: 'WORKSPACE_UNRESOLVED', error: 'Target workspace could not be resolved' };
    }
    const cwd = (typeof args.cwd === 'string' && args.cwd.trim()) ? args.cwd.trim() : (sel?.cwd || String(defaultCwd || '').trim());
    const summary = typeof args.summary === 'string' ? args.summary.trim().slice(0, 200) : '';
    try {
      // Security boundary: voice edits ALWAYS force stageOnly=true, source='voice', and bound sessionId.
      const out = await canvasStore.patch({
        id: idCheck.canvasId,
        baseRev,
        patch: args.ops,
        stageOnly: true,
        source: 'voice',
        sessionId: effSessionId,
        summary,
        cwd,
      });
      const bus = canvasEvents || canvasStore.events || null;
      bus?.emit?.({
        type: 'canvas.staged',
        canvasId: idCheck.canvasId,
        rev: out.canvas?.rev,
        staged: out.staged || null,
        delta: out.delta || null,
        source: 'voice',
        sessionId: effSessionId,
      });
      return {
        ok: true,
        stageOnly: true,
        source: 'voice',
        sessionId: effSessionId,
        staged: out.staged,
        delta: out.delta,
        canvasRev: out.canvas?.rev,
      };
    } catch (err) {
      return {
        ok: false,
        code: String(err?.code || 'CANVAS_PATCH_FAILED'),
        error: String(err?.message || err),
      };
    }
  }
  if (!bridge) return { ok: false, error: 'bridge unavailable' };
  const addr = String(address || '').trim();
  if (name === 'list_sessions' || name === 'switch_session') {
    const rawTerms = typeof bridge.listTerminals === 'function' ? await bridge.listTerminals().catch(() => []) : [];
    const list = (Array.isArray(rawTerms) ? rawTerms : [])
      .filter((t) => t?.address && t.state !== 'exited')
      .map((t) => ({
        address: String(t.address),
        name: String(t.name || t.spaceName || t.address),
        workspace: String(t.spaceName || t.workspace || ''),
        machine: String(t.machine || ''),
        provider: String(t.provider || t.agent || ''),
        active: String(t.address) === addr,
      }));
    if (typeof bridge.getDori === 'function') {
      const machines = typeof bridge.listMachines === 'function' ? await bridge.listMachines().catch(() => []) : [];
      const dori = await bridge.getDori(machines).catch(() => null);
      if (dori?.detected && dori?.address) {
        list.unshift({ address: String(dori.address), name: String(dori.label || 'Direct Bot'), workspace: 'direct', machine: String(dori.machine || ''), provider: 'dori', active: String(dori.address) === addr });
      }
    }
    if (name === 'list_sessions') {
      return { ok: true, count: list.length, sessions: list.slice(0, 20) };
    }
    const q = String(args.query || '').trim();
    const hit = matchRelaySessionQuery(list, q);
    if (!hit) return { ok: false, error: `일치하는 세션을 찾지 못했습니다: ${q}`, candidates: list.slice(0, 8).map((s) => ({ address: s.address, name: s.name })) };
    onSwitchTarget?.(hit.address, hit.name);
    return { ok: true, switched: true, address: hit.address, name: hit.name, workspace: hit.workspace };
  }
  if (addr.startsWith('room://')) {
    return { ok: false, error: 'room target unsupported for voice tool' };
  }
  if (name === 'read_session_status') {
    if (!addr) return { ok: false, error: 'no active session' };
    if (addr.startsWith('dori://')) {
      if (typeof bridge.fetchDoriFeed !== 'function') return { ok: false, error: 'fetchDoriFeed unsupported' };
      const resolved = await resolveDoriInfo(bridge, addr);
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const feed = await bridge.fetchDoriFeed(resolved.doriInfo).catch((e) => ({ __err: String(e?.message || e) }));
      if (!feed || feed.__err) return { ok: false, error: feed?.__err || 'fetchDoriFeed failed' };
      const recent = (feed.turns || []).slice(-6).map((t) => `${t.role}: ${stripAnsi(t.text || '').slice(0, 320)}`);
      return { ok: true, address: addr, name: resolved.doriInfo?.label || 'Direct Bot', waiting: Boolean(feed.waiting), recent };
    }
    const terms = typeof bridge.listTerminals === 'function' ? await bridge.listTerminals().catch(() => []) : [];
    const meta = (Array.isArray(terms) ? terms : []).find((t) => String(t?.address || '') === addr);
    const screen = bridge.readScreen ? await bridge.readScreen(addr).catch(() => '') : '';
    const tail = stripAnsi(screen).split(/\r?\n/).filter((l) => l.trim()).slice(-20).join('\n');
    return {
      ok: true,
      address: addr,
      ...(meta ? { name: meta.name || '', workspace: meta.spaceName || meta.workspace || '', machine: meta.machine || '', provider: meta.provider || meta.agent || '' } : {}),
      tail: tail.slice(-2000),
    };
  }
  if (name === 'send_to_session') {
    const msg = String(args.message || '').trim();
    if (!msg || !addr) return { ok: false, error: 'message and address required' };
    if (addr.startsWith('dori://')) {
      if (typeof bridge.sendDori !== 'function') return { ok: false, error: 'sendDori unsupported' };
      const resolved = await resolveDoriInfo(bridge, addr);
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const out = await bridge.sendDori(resolved.doriInfo, msg, null).catch((e) => ({ ok: false, error: String(e?.message || e) }));
      if (!isCommandOk(out)) return { ok: false, error: String(out?.error || 'sendDori failed') };
      return { ok: true, sent: msg, address: addr, id: out?.id || '' };
    }
    if (bridge.sendText) {
      const out = await bridge.sendText(addr, msg).catch((e) => ({ ok: false, error: String(e?.message || e) }));
      if (!isCommandOk(out)) return { ok: false, error: String(out?.error || out?.stderr || 'sendText failed') };
      return { ok: true, sent: msg, address: addr };
    }
    return { ok: false, error: 'sendText unsupported' };
  }
  if (name === 'send_keys_to_session') {
    const key = String(args.key || '').trim().toLowerCase();
    const allowed = new Set(['escape', 'esc', 'enter', 'ctrl-c', 'shift-tab']);
    if (!allowed.has(key) || !addr || addr.startsWith('dori://')) {
      return { ok: false, error: 'unsupported key or target' };
    }
    if (bridge.sendKeys) {
      const out = await bridge.sendKeys(addr, [key === 'esc' ? 'escape' : key]).catch((e) => ({ ok: false, error: String(e?.message || e) }));
      if (!isCommandOk(out)) return { ok: false, error: String(out?.error || out?.stderr || 'sendKeys failed') };
      return { ok: true, key, address: addr };
    }
    return { ok: false, error: 'sendKeys unsupported' };
  }
  return { ok: false, error: `unknown tool: ${name}` };
};

const startGeminiLiveSession = ({
  apiKey,
  model,
  voiceName,
  lang,
  initialAddress,
  bridge,
  canvasStore = null,
  canvasEvents = null,
  initialCanvasSelection = null,
  voiceSessionId = '',
  onTargetChange = null,
  canAcceptCanvasSelection = null,
  getDefaultCwd = null,
  getWorkspaceUnresolved = null,
  awaitTargetReady = null,
  sendJson,
  sendBinary,
  upstreamFactory = (url) => new WebSocket(url),
}) => {
  let targetAddress = String(initialAddress || '').trim();
  let canvasSelection = normalizeCanvasSelectionContext(initialCanvasSelection);
  let targetGen = 0;
  const effVoiceSessionId = makeVoiceSessionId(voiceSessionId);
  let closed = false;
  let muted = false;
  let setupComplete = false;
  const wsUrl = `${GEMINI_LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`;
  let upstream;
  try {
    upstream = upstreamFactory(wsUrl);
  } catch (err) {
    sendJson({ type: 'error', code: 'gemini_connect_failed', message: String(err?.message || err) });
    return { sendAudio() {}, handleControl() {}, close() {} };
  }

  const sendUpstream = (obj) => {
    if (closed || !upstream || upstream.readyState !== 1) return;
    try { upstream.send(JSON.stringify(obj)); } catch {}
  };

  const onOpen = () => {
    if (closed) return;
    let timer = null;
    const timeoutP = new Promise((r) => {
      timer = setTimeout(() => r(''), 1200);
      timer.unref?.();
    });
    Promise.race([
      buildInitialRelaySessionContext({ address: targetAddress, bridge }),
      timeoutP,
    ])
      .catch(() => '')
      .finally(() => { if (timer) clearTimeout(timer); })
      .then((sessionContext) => {
        if (closed) return;
        sendUpstream(buildGeminiSetupPayload({
          model, voiceName, address: targetAddress, lang, sessionContext, canvasSelection,
        }));
      });
  };

  const handleServerPayload = async (raw) => {
    if (closed) return;
    let text = '';
    if (typeof raw === 'string') text = raw;
    else if (raw instanceof ArrayBuffer) text = Buffer.from(raw).toString('utf8');
    else if (ArrayBuffer.isView(raw)) text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
    else if (raw && typeof raw.text === 'function') text = await raw.text();
    if (!text) return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }

    if (msg.setupComplete) {
      setupComplete = true;
      sendJson({
        type: 'ready',
        mode: 'gemini',
        inputRate: 16000,
        outputRate: 24000,
        session: targetAddress,
        model,
        voiceSessionId: effVoiceSessionId,
      });
      return;
    }

    if (msg.usageMetadata && typeof msg.usageMetadata === 'object') {
      sendJson({ type: 'usage', usageMetadata: msg.usageMetadata });
    }

    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) {
        sendJson({ type: 'interrupted' });
      }
      if (sc.inputTranscription?.text) {
        sendJson({ type: 'transcript', role: 'user', text: String(sc.inputTranscription.text), final: Boolean(sc.inputTranscription.finished) });
      }
      if (sc.outputTranscription?.text) {
        sendJson({ type: 'transcript', role: 'agent', text: String(sc.outputTranscription.text), final: Boolean(sc.outputTranscription.finished) });
      }
      const parts = sc.modelTurn?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const b64 = part?.inlineData?.data;
          if (b64 && String(part?.inlineData?.mimeType || '').startsWith('audio/')) {
            sendBinary(Buffer.from(b64, 'base64'));
          }
        }
      }
      if (sc.turnComplete) {
        sendJson({ type: 'turn_complete' });
      }
    }

    const calls = msg.toolCall?.functionCalls;
    if (Array.isArray(calls) && calls.length > 0) {
      const batchGen = targetGen;
      const responses = [];
      for (const fc of calls) {
        if (closed) return;
        sendJson({ type: 'tool_call', name: String(fc.name || ''), summary: `${fc.name}(${targetAddress || 'session'})` });
        if (String(fc?.name || '').trim() === 'stage_canvas_patch') {
          if (typeof awaitTargetReady === 'function') {
            await awaitTargetReady().catch(() => {});
            if (closed) return;
          }
          if (batchGen !== targetGen) {
            responses.push({ id: fc.id, name: fc.name, response: { ok: false, code: 'TARGET_CHANGED', error: 'Target session changed before staging completed' } });
            continue;
          }
        }
        const result = await executeLiveToolCall(fc, {
          address: targetAddress,
          bridge,
          canvasStore,
          canvasEvents,
          canvasSelection,
          voiceSessionId: effVoiceSessionId,
          defaultCwd: typeof getDefaultCwd === 'function' ? getDefaultCwd() : '',
          workspaceUnresolved: typeof getWorkspaceUnresolved === 'function' ? Boolean(getWorkspaceUnresolved()) : false,
          onSwitchTarget: (nextAddr, nextName) => {
            const gen = ++targetGen;
            targetAddress = nextAddr;
            canvasSelection = null;
            Promise.resolve(onTargetChange?.(nextAddr)).then((res) => {
              const nextSel = res && typeof res === 'object' && 'selection' in res ? (res.stale ? null : res.selection) : res;
              if (!closed && gen === targetGen && nextSel) canvasSelection = normalizeCanvasSelectionContext(nextSel);
            }).catch(() => {});
            sendJson({ type: 'switch_session', address: nextAddr, name: nextName });
          },
        }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
        responses.push({ id: fc.id, name: fc.name, response: result });
      }
      sendUpstream({ toolResponse: { functionResponses: responses } });
    }
  };

  if (typeof upstream.addEventListener === 'function') {
    upstream.addEventListener('open', onOpen);
    upstream.addEventListener('message', (ev) => { handleServerPayload(ev?.data).catch(() => {}); });
    upstream.addEventListener('error', () => {
      if (!closed) sendJson({ type: 'error', code: 'gemini_ws_error', message: 'Gemini Live 연결 오류가 발생했습니다.' });
    });
    upstream.addEventListener('close', (ev) => {
      if (!closed) {
        sendJson({ type: 'error', code: 'gemini_closed', message: ev?.reason || `Gemini Live 종료됨 (${ev?.code || 1000})` });
      }
    });
  }

  return {
    sendAudio(pcmBuffer) {
      if (closed || muted || !setupComplete || !pcmBuffer?.length) return;
      sendUpstream({
        realtimeInput: {
          audio: {
            mimeType: 'audio/pcm;rate=16000',
            data: pcmBuffer.toString('base64'),
          },
        },
      });
    },
    handleControl(msg) {
      if (closed || !msg || typeof msg !== 'object') return;
      if (msg.type === 'mute') {
        muted = Boolean(msg.muted);
      } else if (msg.type === 'context_update' && typeof msg.context === 'string' && msg.context.trim()) {
        if (setupComplete) {
          const notify = Boolean(msg.notify);
          const normLang = normalizeVoiceLang(lang, 'ko-KR');
          const prefix = notify
            ? (normLang === 'en-US'
              ? '[Session Reply / Question Arrived] Briefly convey the key point in 1-2 sentences and keep reacting continuously to the user\'s answer.\n'
              : '[세션 응답·질문 도착] 새 답변 또는 질문의 핵심을 1~2문장으로 바로 음성 안내하고 이어지는 사용자 답변에도 지속적으로 반응하세요.\n')
            : (normLang === 'en-US'
              ? '[Session Update — background context only, do not speak unless asked]\n'
              : '[세션 업데이트 — 배경 컨텍스트 동기화 전용, 질문 전 별도 발화 불필요]\n');
          sendUpstream({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: `${prefix}${msg.context.trim().slice(0, 2400)}` }] }],
              turnComplete: notify,
            },
          });
        }
      } else if (msg.type === 'set_target' && typeof msg.address === 'string') {
        const nextAddr = msg.address.trim();
        if (nextAddr && !nextAddr.startsWith('room://')) {
          const gen = ++targetGen;
          targetAddress = nextAddr;
          canvasSelection = null;
          Promise.resolve(onTargetChange?.(nextAddr)).then((res) => {
            const nextSel = res && typeof res === 'object' && 'selection' in res ? (res.stale ? null : res.selection) : res;
            if (!closed && gen === targetGen && nextSel) canvasSelection = normalizeCanvasSelectionContext(nextSel);
          }).catch(() => {});
          if (setupComplete) {
            const extraCtx = typeof msg.context === 'string' && msg.context.trim() ? `\n${msg.context.trim().slice(0, 2400)}` : '';
            sendUpstream({
              clientContent: {
                turns: [{ role: 'user', parts: [{ text: `${buildTargetSwitchNotice(targetAddress, lang)}${extraCtx}` }] }],
                turnComplete: false,
              },
            });
          }
        }
      } else if (msg.type === 'canvas_selection') {
        const nextSel = normalizeCanvasSelectionContext(msg);
        if (nextSel && typeof canAcceptCanvasSelection === 'function' && !canAcceptCanvasSelection(nextSel)) return;
        canvasSelection = nextSel;
        if (setupComplete && canvasSelection) {
          const notice = [
            '[Canvas Selection Updated]',
            ...formatCanvasSelectionLines(canvasSelection, lang),
          ].join('\n');
          sendUpstream({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: notice }] }],
              turnComplete: false,
            },
          });
        }
      } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
        sendUpstream({
          clientContent: {
            turns: [{ role: 'user', parts: [{ text: msg.text.trim() }] }],
            turnComplete: true,
          },
        });
      } else if (msg.type === 'barge_in') {
        sendJson({ type: 'interrupted' });
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try { upstream?.close?.(); } catch {}
    },
  };
};

export const attachVoiceLiveUpgrade = (server, {
  dataDir,
  authToken = '',
  githubAuth = null,
  ticketStore = null,
  saasGuard = null,
  bridge = null,
  canvasStore = null,
  canvasEvents = null,
  initialCanvasSelection = null,
  voiceSessionId = '',
  basePath = process.env.HERDR_BASE_PATH || '',
  execFn = defaultExec,
  upstreamFactory = null,
  spawnHostAudio = null,
  env = process.env,
} = {}) => {
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const prefix = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';
  const ghAuth = githubAuth || (dataDir ? createGithubAuth({ dataDir }) : null);

  const resolveAuthUser = async (req, url) => {
    if (ticketStore) {
      const tUser = ticketStore.verify(url.searchParams.get('ticket') || '');
      if (tUser) return tUser;
    }
    const tok = extractBearer(req, url, { allowQueryToken: process.env.HERDR_ALLOW_QUERY_TOKEN === '1' });
    if (authToken && tok === authToken) return { login: '__local__', id: 'static', kind: 'client', isLocalOwner: true };
    const ghEnabled = ghAuth ? await ghAuth.isConfigured() : false;
    if (ghEnabled && tok) {
      const dev = await ghAuth.verifyDeviceToken(tok);
      if (!dev) return null;
      const owner = ghAuth.isLocalOwner ? await ghAuth.isLocalOwner(dev.login) : true;
      return { ...dev, isLocalOwner: owner };
    }
    if (!authToken && !ghEnabled) return { login: '__local__', id: 'open', kind: 'client', isLocalOwner: true };
    return null;
  };

  server.on('upgrade', async (req, socket) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    url.pathname = stripRelayBasePath(url.pathname, prefix);
    if (url.pathname !== '/api/voice/ws') return undefined;

    const reject = (code, msg) => {
      try { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); } catch {}
      socket.destroy();
    };

    const authUser = await resolveAuthUser(req, url);
    if (!authUser) return reject(401, 'Unauthorized');
    if (authUser.kind === 'host') return reject(403, 'Client Token Required');
    if (saasGuard?.saasRelayOnly && !authUser.isLocalOwner) return reject(403, 'Forbidden');

    const key = String(req.headers['sec-websocket-key'] || '').trim();
    if (!key) return reject(400, 'Bad Request');

    const mode = String(url.searchParams.get('mode') || 'gemini').trim().toLowerCase();
    const address = String(url.searchParams.get('address') || '').trim();
    const lang = normalizeVoiceLang(url.searchParams.get('lang'), 'ko-KR');
    const voiceName = String(url.searchParams.get('voice') || 'Aoede').trim();

    socket.setNoDelay?.(true);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${computeWsAccept(key)}\r\n\r\n`,
    );

    const sendFrame = (payload, opcode) => {
      if (!socket.destroyed && socket.writable) socket.write(encodeWsFrame(payload, opcode));
    };
    const sendJson = (obj) => sendFrame(JSON.stringify(obj), 0x1);
    const sendBinary = (buf) => sendFrame(buf, 0x2);

    const rawUrlCwd = String(url.searchParams.get('cwd') || '').trim();
    const rawUrlCanvasId = String(url.searchParams.get('canvasId') || '').trim();
    const boundVoiceSessionId = makeVoiceSessionId(voiceSessionId);
    const normScopePath = (p) => {
      const s = String(p || '').trim();
      if (!s) return '';
      try { return fs.realpathSync(path.resolve(s)); } catch { return path.resolve(s); }
    };
    const lookupTerminalCwd = async (addr) => {
      const a = String(addr || '').trim();
      if (!a || a.startsWith('dori://') || a.startsWith('room://') || typeof bridge?.listTerminals !== 'function') return '';
      const terms = await bridge.listTerminals().catch(() => []);
      const meta = (Array.isArray(terms) ? terms : []).find((t) => String(t?.address || '') === a);
      return meta?.cwd ? String(meta.cwd).trim() : '';
    };
    const voiceScope = {
      cwd: normScopePath(rawUrlCwd || initialCanvasSelection?.cwd || (await lookupTerminalCwd(address))),
      canvasId: rawUrlCanvasId || String(initialCanvasSelection?.canvasId || '').trim(),
      sessionId: boundVoiceSessionId,
      switchGen: 0,
      pendingSwitch: false,
      workspaceUnresolved: false,
    };
    let targetReadyPromise = Promise.resolve();
    const onTargetChange = (nextAddr, { commit = true } = {}) => {
      const gen = ++voiceScope.switchGen;
      if (commit) {
        voiceScope.pendingSwitch = true;
        voiceScope.workspaceUnresolved = false;
        voiceScope.cwd = '';
        voiceScope.canvasId = '';
      }
      const p = (async () => {
        let nextCwd = '';
        try { nextCwd = normScopePath(await lookupTerminalCwd(nextAddr)); } catch { nextCwd = ''; }
        if (gen !== voiceScope.switchGen) return { stale: true, cwd: '', selection: null };
        if (commit) {
          voiceScope.cwd = nextCwd;
          voiceScope.workspaceUnresolved = !nextCwd;
          voiceScope.pendingSwitch = false;
        }
        const selection = nextCwd ? (canvasEvents?.getSelection?.({ cwd: nextCwd, sessionId: boundVoiceSessionId }) || null) : null;
        return { stale: false, gen, cwd: nextCwd, selection };
      })();
      if (commit) targetReadyPromise = p.catch(() => {});
      return p;
    };
    const awaitTargetReady = async () => {
      while (voiceScope.pendingSwitch) {
        const cur = targetReadyPromise;
        await cur;
        if (cur === targetReadyPromise) break;
      }
    };
    const canAcceptCanvasSelection = (sel) => {
      if (!sel || voiceScope.pendingSwitch || voiceScope.workspaceUnresolved) return false;
      if (voiceScope.canvasId && sel.canvasId && sel.canvasId !== voiceScope.canvasId) return false;
      const selCwd = normScopePath(sel.cwd);
      if (voiceScope.cwd && selCwd && selCwd !== voiceScope.cwd) return false;
      return true;
    };
    const effInitSelection = initialCanvasSelection
      || ((voiceScope.cwd || voiceScope.canvasId)
        ? (canvasEvents?.getSelection?.({ cwd: voiceScope.cwd, sessionId: boundVoiceSessionId, canvasId: voiceScope.canvasId }) || null)
        : null);
    let session = null;
    if (mode === 'host_agy' || mode === 'agy') {
      session = startHostAgyLiveSession({
        address,
        lang,
        bridge,
        canvasSelection: effInitSelection,
        execFn,
        ...(spawnHostAudio ? { spawnAudio: spawnHostAudio } : {}),
        sendJson,
        sendBinary,
      });
    } else {
      const caps = resolveVoiceLiveCapabilities(env);
      const apiKey = String(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '').trim();
      if (!apiKey) {
        sendJson({
          type: 'error',
          code: 'gemini_key_missing',
          message: '서버에 GEMINI_API_KEY가 설정되지 않았습니다. AGY Live 모드를 사용하거나 릴레이에 GEMINI_API_KEY를 등록하세요.',
        });
      } else {
        session = startGeminiLiveSession({
          apiKey,
          model: caps.model,
          voiceName,
          lang,
          initialAddress: address,
          bridge,
          canvasStore,
          canvasEvents,
          initialCanvasSelection: effInitSelection,
          voiceSessionId: boundVoiceSessionId,
          onTargetChange,
          canAcceptCanvasSelection,
          getDefaultCwd: () => voiceScope.cwd,
          getWorkspaceUnresolved: () => voiceScope.workspaceUnresolved,
          awaitTargetReady,
          sendJson,
          sendBinary,
          ...(upstreamFactory ? { upstreamFactory } : {}),
        });
      }
    }

    const unsubCanvasSel = canvasEvents?.subscribe?.((evt) => {
      if (evt?.type !== 'canvas.selection' || !evt.selection || voiceScope.pendingSwitch || voiceScope.workspaceUnresolved) return;
      const evSid = String(evt.sessionId || evt.selection.sessionId || '').trim();
      const evCwd = normScopePath(evt.cwd || evt.selection.cwd);
      const myCwd = voiceScope.cwd;
      const evCid = String(evt.canvasId || evt.selection.canvasId || '').trim();
      if (evSid && evSid !== boundVoiceSessionId) return;
      if (voiceScope.canvasId && evCid && evCid !== voiceScope.canvasId) return;
      if (myCwd && evCwd && evCwd !== myCwd) return;
      if (myCwd && !evCwd && !evSid) return;
      const matched = evSid
        ? evSid === boundVoiceSessionId
        : (myCwd ? evCwd === myCwd : Boolean(voiceScope.canvasId && evCid && evCid === voiceScope.canvasId && !evCwd));
      if (!matched) return;
      Promise.resolve(session?.handleControl?.({ type: 'canvas_selection', ...evt.selection })).catch(() => {});
    }) || null;

    const pingTimer = setInterval(() => sendFrame(Buffer.alloc(0), 0x9), 20000);
    pingTimer.unref?.();
    let closed = false;
    const teardown = () => {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);
      try { unsubCanvasSel?.(); } catch {}
      Promise.resolve(session?.close?.()).catch(() => {});
    };

    let retargetChain = Promise.resolve();
    const parse = createWsFrameParser((opcode, payload) => {
      if (opcode === 0x8) { teardown(); socket.end(); return; }
      if (opcode === 0x9) { sendFrame(payload, 0xa); return; }
      if (opcode === 0x2) {
        session?.sendAudio?.(payload);
        return;
      }
      if (opcode === 0x1) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg?.type === 'canvas_selection') {
            const norm = normalizeCanvasSelectionContext(msg);
            if (!norm || !canAcceptCanvasSelection(norm)) return;
            const boundMsg = !norm.cwd && voiceScope.cwd ? { ...msg, cwd: voiceScope.cwd } : msg;
            Promise.resolve(session?.handleControl?.(boundMsg)).catch(() => {});
          } else if (msg?.type === 'set_target' && typeof msg.address === 'string' && (mode === 'host_agy' || mode === 'agy')) {
            const targetAddr = msg.address.trim();
            const gen = ++voiceScope.switchGen;
            retargetChain = retargetChain.catch(() => {}).then(async () => {
              if (closed || gen !== voiceScope.switchGen) return;
              const nextCwd = normScopePath(await lookupTerminalCwd(targetAddr));
              if (closed || gen !== voiceScope.switchGen) return;
              const nextSel = nextCwd ? (canvasEvents?.getSelection?.({ cwd: nextCwd, sessionId: boundVoiceSessionId }) || null) : null;
              const ctrlRes = await session?.handleControl?.({ ...msg, canvasSelection: nextSel });
              if (!closed && ctrlRes?.switched === true) {
                voiceScope.cwd = nextCwd;
                voiceScope.canvasId = '';
              }
            });
          } else {
            Promise.resolve(session?.handleControl?.(msg)).catch(() => {});
          }
        } catch {}
      }
    });

    socket.on('data', parse);
    socket.on('end', () => { teardown(); socket.end(); });
    socket.on('close', teardown);
    socket.on('error', teardown);
    return undefined;
  });
};
