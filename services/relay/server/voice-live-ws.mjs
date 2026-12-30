import { extractBearer, stripRelayBasePath } from './auth-routes.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { defaultExec } from './hc-bridge.mjs';
import { startHostAgyLiveSession } from './voice-host-audio.mjs';
import {
  buildTargetSwitchNotice, buildVoiceLangLockLines, isCommandOk, normalizeVoiceLang, resolveDoriInfo,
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

const GEMINI_LIVE_TOOLS = [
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

const buildGeminiSetupPayload = ({ model, voiceName, address, lang }) => {
  const normLang = normalizeVoiceLang(lang, 'ko-KR');
  const langLines = buildVoiceLangLockLines(normLang);
  const roleLine = normLang === 'en-US'
    ? `You are the Gild real-time voice assistant. Active session address: ${address || 'unspecified'}.`
    : (normLang === 'ja-JP'
      ? `あなたは Gild リアルタイム音声アシスタントです。現在の接続セッション: ${address || '未指定'}。`
      : `당신은 Gild 실시간 음성 비서입니다. 현재 연결된 작업 세션 주소: ${address || '미지정'}.`);
  const toolLine = normLang === 'en-US'
    ? 'Whenever the user asks for status, coding instructions, Direct Bot messages, or interruption (escape), always invoke the provided tools (read_session_status, send_to_session, send_keys_to_session) and summarize the result briefly.'
    : (normLang === 'ja-JP'
      ? '作業状況確認・指示送信・中断(escape)などを求められたら、必ず提供されたツール(read_session_status, send_to_session, send_keys_to_session)を実行し結果を短く伝えてください。'
      : '사용자가 현재 작업 상태 확인, 코드 작업 지시, 다이렉트 봇 메시지, 중단(escape) 등을 요청하면 반드시 제공된 도구(read_session_status, send_to_session, send_keys_to_session)를 호출해 실제 세션과 연동한 뒤 결과를 짧게 말해 주세요.');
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
            text: [roleLine, ...langLines, toolLine].join('\n'),
          },
        ],
      },
      tools: GEMINI_LIVE_TOOLS,
    },
  };
};

const executeLiveToolCall = async (fnCall, { address, bridge, onSwitchTarget }) => {
  const name = String(fnCall?.name || '').trim();
  const args = fnCall?.args && typeof fnCall.args === 'object' ? fnCall.args : {};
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
      const recent = (feed.turns || []).slice(-3).map((t) => `${t.role}: ${String(t.text || '').slice(0, 180)}`);
      return { ok: true, address: addr, waiting: Boolean(feed.waiting), recent };
    }
    const screen = bridge.readScreen ? await bridge.readScreen(addr).catch(() => '') : '';
    const tail = String(screen || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r?\n/).filter((l) => l.trim()).slice(-12).join('\n');
    return { ok: true, address: addr, tail: tail.slice(-1200) };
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
  sendJson,
  sendBinary,
  upstreamFactory = (url) => new WebSocket(url),
}) => {
  let targetAddress = String(initialAddress || '').trim();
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
    sendUpstream(buildGeminiSetupPayload({ model, voiceName, address: targetAddress, lang }));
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
      sendJson({ type: 'ready', mode: 'gemini', inputRate: 16000, outputRate: 24000, session: targetAddress, model });
      return;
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
      const responses = [];
      for (const fc of calls) {
        sendJson({ type: 'tool_call', name: String(fc.name || ''), summary: `${fc.name}(${targetAddress || 'session'})` });
        const result = await executeLiveToolCall(fc, {
          address: targetAddress,
          bridge,
          onSwitchTarget: (nextAddr, nextName) => {
            targetAddress = nextAddr;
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
      } else if (msg.type === 'set_target' && typeof msg.address === 'string') {
        const nextAddr = msg.address.trim();
        if (nextAddr && !nextAddr.startsWith('room://')) {
          targetAddress = nextAddr;
          if (setupComplete) {
            sendUpstream({
              clientContent: {
                turns: [{ role: 'user', parts: [{ text: buildTargetSwitchNotice(targetAddress, lang) }] }],
                turnComplete: false,
              },
            });
          }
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

    let session = null;
    if (mode === 'host_agy' || mode === 'agy') {
      session = startHostAgyLiveSession({
        address,
        lang,
        bridge,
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
          sendJson,
          sendBinary,
          ...(upstreamFactory ? { upstreamFactory } : {}),
        });
      }
    }

    const pingTimer = setInterval(() => sendFrame(Buffer.alloc(0), 0x9), 20000);
    pingTimer.unref?.();
    let closed = false;
    const teardown = () => {
      if (closed) return;
      closed = true;
      clearInterval(pingTimer);
      Promise.resolve(session?.close?.()).catch(() => {});
    };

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
          Promise.resolve(session?.handleControl?.(msg)).catch(() => {});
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
