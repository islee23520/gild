import { extractBearer } from './auth-routes.mjs';
import { createGithubAuth } from './github-auth.mjs';
import { defaultExec } from './hc-bridge.mjs';
import { startHostAgyLiveSession } from './voice-host-audio.mjs';
import { computeWsAccept, createWsFrameParser, encodeWsFrame } from './ws-codec.mjs';

const DEFAULT_GEMINI_LIVE_MODEL = 'models/gemini-2.5-flash-native-audio-preview-12-2025';
const GEMINI_LIVE_WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.BidiGenerateContent';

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
        parameters: { type: 'OBJECT', properties: {} },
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
    ],
  },
];

const buildGeminiSetupPayload = ({ model, voiceName, address, lang }) => ({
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
            `당신은 Gild 실시간 음성 비서입니다. 기본 응답 언어는 ${lang || 'ko-KR'}입니다.`,
            `현재 연결된 작업 세션 주소: ${address || '미지정'}.`,
            '음성 통화이므로 답변은 자연스럽고 간결하게(2~3문장 이내) 말하세요.',
            '사용자가 현재 작업 상태 확인, 코드 작업 지시, 중단(escape) 등을 요청하면 반드시 제공된 도구(read_session_status, send_to_session, send_keys_to_session)를 호출해 실제 세션과 연동한 뒤 결과를 짧게 말해 주세요.',
          ].join('\n'),
        },
      ],
    },
    tools: GEMINI_LIVE_TOOLS,
  },
});

const executeLiveToolCall = async (fnCall, { address, bridge }) => {
  const name = String(fnCall?.name || '').trim();
  const args = fnCall?.args && typeof fnCall.args === 'object' ? fnCall.args : {};
  if (!bridge) return { ok: false, error: 'bridge unavailable' };
  if (name === 'read_session_status') {
    if (!address) return { ok: false, error: 'no active session' };
    if (address.startsWith('dori://') && bridge.fetchDoriFeed) {
      const feed = await bridge.fetchDoriFeed().catch(() => null);
      const recent = (feed?.turns || []).slice(-3).map((t) => `${t.role}: ${String(t.text || '').slice(0, 180)}`);
      return { ok: true, address, recent };
    }
    const screen = bridge.readScreen ? await bridge.readScreen(address).catch(() => '') : '';
    const tail = String(screen || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r?\n/).filter((l) => l.trim()).slice(-12).join('\n');
    return { ok: true, address, tail: tail.slice(-1200) };
  }
  if (name === 'send_to_session') {
    const msg = String(args.message || '').trim();
    if (!msg || !address) return { ok: false, error: 'message and address required' };
    if (address.startsWith('dori://') && bridge.sendDori) {
      await bridge.sendDori({ text: msg });
      return { ok: true, sent: msg, address };
    }
    if (bridge.sendText) {
      await bridge.sendText(address, msg);
      return { ok: true, sent: msg, address };
    }
    return { ok: false, error: 'sendText unsupported' };
  }
  if (name === 'send_keys_to_session') {
    const key = String(args.key || '').trim().toLowerCase();
    const allowed = new Set(['escape', 'esc', 'enter', 'ctrl-c', 'shift-tab']);
    if (!allowed.has(key) || !address || address.startsWith('dori://')) {
      return { ok: false, error: 'unsupported key or target' };
    }
    if (bridge.sendKeys) {
      await bridge.sendKeys(address, [key === 'esc' ? 'escape' : key]);
      return { ok: true, key, address };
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
        const result = await executeLiveToolCall(fc, { address: targetAddress, bridge }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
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
        targetAddress = msg.address.trim();
        if (setupComplete && targetAddress) {
          sendUpstream({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: `[시스템 알림] 활성 작업 세션이 ${targetAddress} 로 변경되었습니다. 이후 도구 호출은 이 세션 기준으로 진행하세요.` }] }],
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
    if (prefix && (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) {
      url.pathname = url.pathname.slice(prefix.length) || '/';
    }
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
    const lang = String(url.searchParams.get('lang') || 'ko-KR').trim();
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
