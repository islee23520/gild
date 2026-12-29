import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROBES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../probes');
export const DEFAULT_DORI_LABEL = 'Direct Bot';

export const DETECT_DORI_PY = [
  'import glob, json, os, re, sys',
  'dori = os.path.expanduser("~/.dori")',
  'st, ib = os.path.join(dori, "state"), os.path.join(dori, "inbox")',
  'st_in, ib_in = os.path.join(st, "gemini-mcp-inbound.jsonl"), os.path.join(ib, "gemini-mcp-inbound.jsonl")',
  'if not (os.path.isdir(st) and (bool(glob.glob(os.path.join(dori, "bin", "*-mcp-inbound.*"))) or os.path.isfile(st_in) or os.path.isfile(ib_in))): sys.stdout.write("null"); sys.exit(0)',
  'in_f = ""',
  'for mp in sorted(glob.glob(os.path.join(dori, "bin", "*-mcp-inbound.*"))):',
  ' try:',
  '  with open(mp, encoding="utf-8", errors="replace") as fh: s = fh.read()',
  '  if "state" in s and "gemini-mcp-inbound.jsonl" in s: in_f = st_in; break',
  '  if "inbox" in s and "gemini-mcp-inbound.jsonl" in s: in_f = ib_in; break',
  ' except Exception: pass',
  'if not in_f: in_f = st_in if (os.path.isfile(st_in) or not os.path.isfile(ib_in)) else ib_in',
  'label = (os.environ.get("DORI_BOT_NAME") or "").strip() or (os.environ.get("BOT_NAME") or "").strip()',
  'ep = os.path.join(dori, "env")',
  'if not label and os.path.isfile(ep):',
  ' try:',
  '  ev = {}',
  '  with open(ep, encoding="utf-8", errors="replace") as fh:',
  '   for ln in fh:',
  '    m = re.match(r"^(?:export\\s+)?(DORI_BOT_NAME|BOT_NAME)\\s*=\\s*(.*)$", ln.strip())',
  '    if m:',
  '     v = m.group(2).strip()',
  '     if len(v) >= 2 and v[0] == v[-1] and v[0] in (chr(39), chr(34)): v = v[1:-1].strip()',
  '     if v: ev[m.group(1)] = v',
  '  label = ev.get("DORI_BOT_NAME") or ev.get("BOT_NAME") or ""',
  ' except Exception: pass',
  'cp = os.path.join(dori, "config.json")',
  'if not label and os.path.isfile(cp):',
  ' try:',
  '  with open(cp, encoding="utf-8", errors="replace") as fh: cfg = json.load(fh)',
  '  if isinstance(cfg, dict):',
  '   for k in ("botName", "displayName", "name", "label"):',
  '    v = cfg.get(k)',
  '    if isinstance(v, str) and v.strip(): label = v.strip(); break',
  ' except Exception: pass',
  'if not label:',
  ' for mp in sorted(glob.glob(os.path.join(dori, "*manifest*.json"))):',
  '  try:',
  '   with open(mp, encoding="utf-8", errors="replace") as fh: mf = json.load(fh)',
  '   if not isinstance(mf, dict): continue',
  '   ft = mf.get("features") if isinstance(mf.get("features"), dict) else {}',
  '   bu = ft.get("bot_user") if isinstance(ft.get("bot_user"), dict) else {}',
  '   di = mf.get("display_information") if isinstance(mf.get("display_information"), dict) else {}',
  '   cand = str(bu.get("display_name") or di.get("name") or "").strip()',
  '   if cand: label = cand; break',
  '  except Exception: pass',
  'out_f = os.path.join(st, "gemini-mcp-outbox.jsonl")',
  'roles, roles_mt, lane_ids, lane_keys = {}, 0, [], []',
  'rp = os.path.join(dori, "roles.json")',
  'if os.path.isfile(rp):',
  ' try:',
  '  roles_mt = int(os.path.getmtime(rp) * 1000)',
  '  with open(rp, encoding="utf-8", errors="replace") as fh: rd = json.load(fh)',
  '  if isinstance(rd, dict):',
  '   for rk, rv in rd.items():',
  '    raw_v = (rv.get("ref") or rv.get("id") or rv.get("address") or "") if isinstance(rv, dict) else rv',
  '    s = str(raw_v or "").strip()',
  '    roles[str(rk).strip()] = s.split(":", 1)[1].strip() if ":" in s else s',
  ' except Exception: pass',
  'ld = os.path.join(st, "lanes")',
  'if os.path.isdir(ld):',
  ' for lp in sorted(glob.glob(os.path.join(ld, "*.json"))):',
  '  try:',
  '   with open(lp, encoding="utf-8", errors="replace") as fh: lx = json.load(fh)',
  '   if not isinstance(lx, dict) or str(lx.get("status") or "").lower() in ("closed", "done"): continue',
  '   lk = str(lx.get("key") or os.path.basename(lp)[:-5]).strip()',
  '   if lk: lane_keys.append(lk)',
  '   sr = lx.get("sessionRef") if isinstance(lx.get("sessionRef"), dict) else {}',
  '   rid = str(sr.get("id") or lx.get("pane") or lx.get("paneId") or "").strip()',
  '   if ":" in rid: rid = rid.split(":", 1)[1].strip()',
  '   if rid: lane_ids.append(rid)',
  '  except Exception: pass',
  'sys.stdout.write(json.dumps({"detected": True, "label": label or "Direct Bot", "inbox": in_f, "outbox": out_f, "roles": roles, "rolesMtimeMs": roles_mt, "laneIds": lane_ids, "laneKeys": lane_keys}, ensure_ascii=False))',
].join('\n');

const PROBE_PARITY_MAIN = [
  'if __name__ == "__main__":',
  '    inbox = sys.argv[1] if len(sys.argv) > 1 else "~/.dori/state/gemini-mcp-inbound.jsonl"',
  '    outbox = sys.argv[2] if len(sys.argv) > 2 else "~/.dori/state/gemini-mcp-outbox.jsonl"',
  '    bot_label = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3].strip() else "Direct Bot"',
  '    kind, tp, tp_full = find_lead_transcript()',
  '    external = parse_external_turns(tp, tp_full, bot_label, kind)',
  '    if "enrich_external_turns" in globals():',
  '        external = globals()["enrich_external_turns"](external)',
  '    agent_room = globals()["load_agent_room_state"]() if "load_agent_room_state" in globals() else {"hasConfig": False, "paused": False, "maxHops": 4, "agents": [], "rooms": [], "messages": []}',
  '    hc_state = globals()["load_dori_hc_state"]() if "load_dori_hc_state" in globals() else {"roles": [], "lanes": [], "counts": {"totalLanes": 0, "openLanes": 0, "closedLanes": 0}}',
  '    sys.stdout.write(json.dumps({"inbound": tail_lines(inbox, 60), "outbox": tail_lines(outbox, 80), "external": external, "agentRoom": agent_room, "hc": hc_state}, ensure_ascii=False))',
].join('\n');

const EMPTY_AGENT_ROOM = { hasConfig: false, paused: false, maxHops: 4, cooldownSec: 15, agents: [], rooms: [], messages: [] };
const EMPTY_DORI_HC = { roles: [], rolesMtimeMs: 0, lanes: [], counts: { totalLanes: 0, openLanes: 0, closedLanes: 0 } };

export const parseDoriDetectOutput = (stdout) => {
  const s = String(stdout || '').trim();
  if (!s || s === 'null' || s === 'NO') return null;
  try {
    const info = JSON.parse(s);
    if (!info || typeof info !== 'object' || !(info.detected || info.ok)) return null;
    return {
      ...info,
      detected: true,
      label: String(info.label || DEFAULT_DORI_LABEL).trim() || DEFAULT_DORI_LABEL,
    };
  } catch {
    return null;
  }
};

const SEND_DORI_PY = [
  'import json, os, sys, time, uuid',
  'inbox, text, raw_ctx = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "")',
  'fp = os.path.expanduser(inbox)',
  'os.makedirs(os.path.dirname(fp), exist_ok=True)',
  'rec = {"id": f"mob-{int(time.time()*1000)}-{uuid.uuid4().hex[:6]}", "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "source": "gemini-mcp", "user": "owner", "text": text}',
  'if raw_ctx:',
  ' try: rec["replyContext"] = json.loads(raw_ctx)',
  ' except Exception: pass',
  'with open(fp, "a", encoding="utf-8") as f: f.write(json.dumps(rec, ensure_ascii=False) + "\\n")',
  'sys.stdout.write(json.dumps({"ok": True, "id": rec["id"]}))',
].join('\n');

export const doriThreadKey = (t) =>
  (t?.source && t.source !== 'direct' && t.channel && t.thread ? `${t.source}|${t.channel}|${t.thread}` : '');

export const parseLaneThreadKey = (raw) => {
  const s = String(raw || '').trim();
  const m = /^([A-Za-z0-9_-]+):([^/\s]+)\/([^\s]+)$/.exec(s);
  if (!m) return null;
  const source = m[1].trim();
  const channel = m[2].trim();
  const thread = m[3].trim();
  if (!source || source === 'direct' || !channel || !thread) return null;
  return { source, channel, thread, key: `${source}|${channel}|${thread}` };
};

export const buildDoriReplyPayload = (text, rt) => {
  const body = String(text || '').trim();
  if (!rt || !rt.source || rt.source === 'direct') return body;
  const loc = [rt.source, rt.channelName || rt.channel, rt.thread].filter(Boolean).join(' · ');
  if (rt.mode === 'external') {
    return `[외부메신저 회신요청 | ${loc}]\n${body}\n\n(위 내용을 ${rt.source} ${rt.channel || ''} 스레드 ${rt.thread || ''}에 회신하고 결과를 다이렉트에도 알려줘)`;
  }
  if (rt.mode === 'fork') {
    const chRef = `${rt.source}:${rt.channel || ''}${rt.thread ? `/${rt.thread}` : ''}`;
    return `[외부메신저 전용세션 분기 | ${loc}]\n${body}\n\n(위 작업을 ${chRef} 스레드 맥락을 연결한 독립 hc 워커 레인으로 분기해 병렬 진행하고, 레인 주소와 결과를 다이렉트에 보고해줘)`;
  }
  return `[외부메신저 참고 | ${loc}]\n${body}`;
};

const cleanTopic = (raw) =>
  String(raw || '').replace(/<@[UW][A-Z0-9]+(?:\|([^>]+))?>/g, '@$1').replace(/\s+/g, ' ').trim().slice(0, 96);

export const mergeDoriFeed = (payload, botLabel = 'Direct Bot') => {
  const turns = [];
  const inboundIds = new Map();
  for (const raw of (payload?.inbound || [])) {
    try {
      const m = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const hasAtt = Boolean(m?.artifacts?.length || m?.media?.length || m?.attachments?.length);
      if (!m?.text && !hasAtt) continue;
      const tn = {
        id: m.id || '',
        role: 'user',
        source: 'direct',
        sender: 'You',
        text: String(m.text || ''),
        at: String(m.at || ''),
        replyContext: m.replyContext || null,
        ...(Array.isArray(m.artifacts) ? { artifacts: m.artifacts } : {}),
        ...(Array.isArray(m.media) ? { media: m.media } : {}),
        ...(Array.isArray(m.attachments) ? { attachments: m.attachments } : {}),
      };
      if (m.id) inboundIds.set(m.id, tn);
      turns.push(tn);
    } catch {}
  }
  const repliedIds = new Set();
  for (const raw of (payload?.outbox || [])) {
    try {
      const m = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const hasAtt = Boolean(m?.artifacts?.length || m?.media?.length || m?.attachments?.length);
      if (!m?.text && !hasAtt) continue;
      if (m.replyTo) repliedIds.add(m.replyTo);
      const req = m.replyTo ? inboundIds.get(m.replyTo) : null;
      turns.push({
        role: 'agent',
        source: 'direct',
        sender: botLabel,
        text: String(m.text || ''),
        at: String(m.at || ''),
        replyTo: m.replyTo || '',
        replyContext: req?.replyContext || null,
        ...(Array.isArray(m.artifacts) ? { artifacts: m.artifacts } : {}),
        ...(Array.isArray(m.media) ? { media: m.media } : {}),
        ...(Array.isArray(m.attachments) ? { attachments: m.attachments } : {}),
      });
    } catch {}
  }
  for (const ext of (payload?.external || [])) {
    if (!ext?.text) continue;
    turns.push({
      role: ext.role === 'agent' ? 'agent' : 'user',
      source: String(ext.source || 'slack'),
      sourceKind: String(ext.sourceKind || ''),
      channel: String(ext.channel || ''),
      channelName: String(ext.channelName || ext.channel || ''),
      thread: String(ext.thread || ''),
      threadTime: String(ext.threadTime || ''),
      threadRootText: String(ext.threadRootText || ''),
      threadRootAuthor: String(ext.threadRootAuthor || ''),
      sender: String(ext.senderName || ext.sender || (ext.role === 'agent' ? botLabel : 'User')),
      rawSender: String(ext.sender || ''),
      text: String(ext.text),
      at: String(ext.at || ''),
      external: true,
    });
  }
  turns.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));

  const threadMap = new Map();
  for (const tn of turns) {
    const key = tn.external ? doriThreadKey(tn) : doriThreadKey(tn.replyContext);
    if (!key) continue;
    tn.threadKey = key;
    if (!threadMap.has(key)) {
      threadMap.set(key, {
        key,
        source: tn.external ? tn.source : tn.replyContext.source,
        sourceKind: tn.external ? tn.sourceKind : (tn.replyContext.sourceKind || ''),
        channel: tn.external ? tn.channel : tn.replyContext.channel,
        channelName: tn.channelName || tn.replyContext?.channelName || tn.channel || tn.replyContext?.channel || '',
        thread: tn.external ? tn.thread : tn.replyContext.thread,
        threadTime: tn.threadTime || '',
        topic: '',
        rootAuthor: tn.threadRootAuthor || '',
        participants: new Set(),
        externalCount: 0,
        followupCount: 0,
        lastAt: tn.at || '',
        lastPreview: '',
      });
    }
    const g = threadMap.get(key);
    if (tn.channelName && (!g.channelName || g.channelName === g.channel)) g.channelName = tn.channelName;
    if (tn.threadTime && !g.threadTime) g.threadTime = tn.threadTime;
    if (tn.threadRootText && !g.topic) g.topic = cleanTopic(tn.threadRootText);
    if (tn.threadRootAuthor && !g.rootAuthor) g.rootAuthor = tn.threadRootAuthor;
    if (!g.topic && tn.external) g.topic = cleanTopic(tn.text);
    if (tn.sender) g.participants.add(tn.sender);
    if (tn.external) g.externalCount += 1;
    else g.followupCount += 1;
    if (String(tn.at || '') >= g.lastAt) {
      g.lastAt = tn.at || g.lastAt;
      g.lastPreview = cleanTopic(tn.text);
    }
  }
  const hcLanes = Array.isArray(payload?.hc?.lanes) ? payload.hc.lanes : [];
  const doriMach = String(payload?.doriMachine || '').trim();
  const qualifyAddr = (rawId) => {
    const id = String(rawId || '').trim().replace(/^hc:/i, '').trim();
    if (!id) return '';
    return id.includes('/') ? id : (doriMach ? `${doriMach}/${id}` : id);
  };
  for (const ln of hcLanes) {
    if (!ln || typeof ln !== 'object') continue;
    const st = String(ln.status || '').toLowerCase();
    if (st === 'closed' || st === 'done') continue;
    const parsed = parseLaneThreadKey(ln.thread);
    if (!parsed) continue;
    const linked = {
      key: String(ln.key || ''),
      title: String(ln.title || ln.key || ''),
      address: qualifyAddr(ln.rawId),
      status: st || 'open',
    };
    if (!threadMap.has(parsed.key)) {
      threadMap.set(parsed.key, {
        key: parsed.key,
        source: parsed.source,
        sourceKind: '',
        channel: parsed.channel,
        channelName: parsed.channel,
        thread: parsed.thread,
        threadTime: '',
        topic: cleanTopic(ln.title || ln.key || parsed.channel),
        rootAuthor: '',
        participants: new Set(),
        externalCount: 0,
        followupCount: 0,
        lastAt: String(ln.updatedAt || ln.openedAt || ''),
        lastPreview: cleanTopic(ln.done || ln.title || ''),
        linkedLane: linked,
      });
    } else {
      const g = threadMap.get(parsed.key);
      if (!g.linkedLane) g.linkedLane = linked;
      const laneAt = String(ln.updatedAt || ln.openedAt || '');
      if (laneAt && (!g.lastAt || laneAt > g.lastAt)) g.lastAt = laneAt;
    }
  }
  const threads = [...threadMap.values()]
    .map((g) => ({ ...g, participants: [...g.participants] }))
    .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
  const lastIn = [...inboundIds.keys()].at(-1);
  const waiting = Boolean(lastIn && !repliedIds.has(lastIn));
  return { turns, threads, waiting };
};

export const createDoriHelper = (runPy) => {
  let probeSrc = null;
  let hcProbeSrc = null;
  let roomsProbeSrc = null;

  const getProbeSrc = async () => {
    if (!probeSrc) {
      const [names, rooms, hc, probe] = await Promise.all([
        fs.readFile(path.join(PROBES_DIR, 'dori_names.py'), 'utf8'),
        fs.readFile(path.join(PROBES_DIR, 'dori_rooms.py'), 'utf8').catch(() => ''),
        fs.readFile(path.join(PROBES_DIR, 'dori_hc.py'), 'utf8').catch(() => ''),
        fs.readFile(path.join(PROBES_DIR, 'dori_probe.py'), 'utf8'),
      ]);
      const probeBody = probe.replace(/\nif __name__ == ["']__main__["']:\s*\n\s*main\(\)\s*$/, '\n');
      probeSrc = [names, rooms, hc, probeBody, PROBE_PARITY_MAIN].filter(Boolean).join('\n\n');
    }
    return probeSrc;
  };

  const getDoriHcProbeSrc = async () => {
    if (!hcProbeSrc) {
      const hc = await fs.readFile(path.join(PROBES_DIR, 'dori_hc.py'), 'utf8');
      hcProbeSrc = `${hc}\nimport sys\nsys.stdout.write(json.dumps(load_dori_hc_state(), ensure_ascii=False))\n`;
    }
    return hcProbeSrc;
  };

  const getDoriRoomsProbeSrc = async () => {
    if (!roomsProbeSrc) {
      const rooms = await fs.readFile(path.join(PROBES_DIR, 'dori_rooms.py'), 'utf8');
      roomsProbeSrc = `import json, os, sys\n${rooms}\nsys.stdout.write(json.dumps(load_agent_room_state(), ensure_ascii=False))\n`;
    }
    return roomsProbeSrc;
  };

  const detectDori = async (machines) => {
    const candidates = [null, ...(machines || []).map((m) => m.name).filter(Boolean)];
    for (const m of candidates) {
      const out = await runPy(m, DETECT_DORI_PY, []);
      const info = parseDoriDetectOutput(out);
      if (info?.detected) {
        return { ...info, machine: m, address: `dori://${m || 'local'}` };
      }
    }
    return null;
  };

  const fetchDoriFeed = async (doriInfo) => {
    if (!doriInfo?.detected) return { turns: [], threads: [], waiting: false, agentRoom: null, hc: null };
    const src = await getProbeSrc();
    const out = await runPy(doriInfo.machine, src, [doriInfo.inbox, doriInfo.outbox, doriInfo.label || DEFAULT_DORI_LABEL]);
    if (!out) return { turns: [], threads: [], waiting: false, agentRoom: null, hc: null };
    try {
      const parsed = JSON.parse(out);
      return {
        ...mergeDoriFeed({ ...parsed, doriMachine: doriInfo.machine || '' }, doriInfo.label || DEFAULT_DORI_LABEL),
        agentRoom: parsed.agentRoom || null,
        hc: parsed.hc || null,
      };
    } catch {
      return { turns: [], threads: [], waiting: false, agentRoom: null, hc: null };
    }
  };

  const fetchDoriHc = async (doriInfo) => {
    if (!doriInfo?.detected) return { ...EMPTY_DORI_HC };
    const src = await getDoriHcProbeSrc();
    const out = await runPy(doriInfo.machine, src, []);
    if (!out) return { ...EMPTY_DORI_HC };
    try {
      const parsed = JSON.parse(out);
      return parsed && typeof parsed === 'object' ? parsed : { ...EMPTY_DORI_HC };
    } catch {
      return { ...EMPTY_DORI_HC };
    }
  };

  const fetchDoriRooms = async (doriInfo) => {
    if (!doriInfo?.detected) return { ...EMPTY_AGENT_ROOM };
    const src = await getDoriRoomsProbeSrc();
    const out = await runPy(doriInfo.machine, src, []);
    if (!out) return { ...EMPTY_AGENT_ROOM };
    try {
      const parsed = JSON.parse(out);
      return parsed && typeof parsed === 'object' ? parsed : { ...EMPTY_AGENT_ROOM };
    } catch {
      return { ...EMPTY_AGENT_ROOM };
    }
  };

  const sendDori = async (doriInfo, text, replyTarget = null) => {
    if (!doriInfo?.detected) return { ok: false, error: 'Direct bot unavailable' };
    const formatted = buildDoriReplyPayload(text, replyTarget);
    const ctxJson = replyTarget?.source && replyTarget.source !== 'direct' ? JSON.stringify(replyTarget) : '';
    const out = await runPy(doriInfo.machine, SEND_DORI_PY, [doriInfo.inbox, formatted, ctxJson]);
    try {
      return out ? JSON.parse(out) : { ok: false, error: 'Empty dori response' };
    } catch {
      return { ok: false, error: out || 'Invalid dori response' };
    }
  };

  return { detectDori, fetchDoriFeed, fetchDoriHc, fetchDoriRooms, sendDori, getProbeSrc, getDoriHcProbeSrc, getDoriRoomsProbeSrc };
};
