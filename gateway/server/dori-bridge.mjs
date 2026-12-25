import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROBES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../probes');

const DETECT_DORI_PY = [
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
  'label = ""',
  'ep = os.path.join(dori, "env")',
  'if os.path.isfile(ep):',
  ' with open(ep, encoding="utf-8", errors="replace") as fh:',
  '  for ln in fh:',
  '   m = re.match(r"^(?:export\\s+)?(?:DORI_BOT_NAME|BOT_NAME)=(.+)$", ln.strip())',
  '   if m: label = m.group(1).strip().strip("\'\\""); break',
  'out_f = os.path.join(st, "gemini-mcp-outbox.jsonl")',
  'roles, roles_mt, lane_ids, lane_keys = {}, 0, [], []',
  'rp = os.path.join(dori, "roles.json")',
  'if os.path.isfile(rp):',
  ' try:',
  '  roles_mt = int(os.path.getmtime(rp) * 1000)',
  '  rd = json.load(open(rp, encoding="utf-8", errors="replace"))',
  '  if isinstance(rd, dict):',
  '   for rk, rv in rd.items():',
  '    s = str(rv or "").strip()',
  '    roles[str(rk).strip()] = s.split(":", 1)[1].strip() if ":" in s else s',
  ' except Exception: pass',
  'ld = os.path.join(st, "lanes")',
  'if os.path.isdir(ld):',
  ' for lp in sorted(glob.glob(os.path.join(ld, "*.json"))):',
  '  try:',
  '   lx = json.load(open(lp, encoding="utf-8", errors="replace"))',
  '   if not isinstance(lx, dict) or str(lx.get("status") or "").lower() in ("closed", "done"): continue',
  '   lk = str(lx.get("key") or os.path.basename(lp)[:-5]).strip()',
  '   if lk: lane_keys.append(lk)',
  '   sr = lx.get("sessionRef") if isinstance(lx.get("sessionRef"), dict) else {}',
  '   rid = str(sr.get("id") or lx.get("pane") or lx.get("paneId") or "").strip()',
  '   if ":" in rid: rid = rid.split(":", 1)[1].strip()',
  '   if rid: lane_ids.append(rid)',
  '  except Exception: pass',
  'sys.stdout.write(json.dumps({"detected": True, "label": label or "Direct Bot", "inbox": in_f, "outbox": out_f, "roles": roles, "rolesMtimeMs": roles_mt, "laneIds": lane_ids, "laneKeys": lane_keys}))',
].join('\n');

const SEND_DORI_PY = [
  'import json, os, sys, time, uuid',
  'inbox, text, raw_ctx = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "")',
  'fp = os.path.expanduser(inbox)',
  'os.makedirs(os.path.dirname(fp), exist_ok=True)',
  'rec = {"id": f"mob-{int(time.time()*1000)}-{uuid.uuid4().hex[:6]}", "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "text": text}',
  'if raw_ctx:',
  ' try: rec["replyContext"] = json.loads(raw_ctx)',
  ' except Exception: pass',
  'with open(fp, "a", encoding="utf-8") as f: f.write(json.dumps(rec, ensure_ascii=False) + "\\n")',
  'sys.stdout.write(json.dumps({"ok": True, "id": rec["id"]}))',
].join('\n');

export const doriThreadKey = (t) =>
  (t?.source && t.source !== 'direct' && t.channel && t.thread ? `${t.source}|${t.channel}|${t.thread}` : '');

export const buildDoriReplyPayload = (text, rt) => {
  const body = String(text || '').trim();
  if (!rt || !rt.source || rt.source === 'direct') return body;
  const loc = [rt.source, rt.channelName || rt.channel, rt.thread].filter(Boolean).join(' · ');
  if (rt.mode === 'external') {
    return `[외부메신저 회신요청 | ${loc}]\n${body}\n\n(위 내용을 ${rt.source} ${rt.channel || ''} 스레드 ${rt.thread || ''}에 회신하고 결과를 다이렉트에도 알려줘)`;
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
  const threads = [...threadMap.values()]
    .map((g) => ({ ...g, participants: [...g.participants] }))
    .sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
  const lastIn = [...inboundIds.keys()].at(-1);
  const waiting = Boolean(lastIn && !repliedIds.has(lastIn));
  return { turns, threads, waiting };
};

export const createDoriHelper = (runPy) => {
  let probeSrc = null;
  const getProbeSrc = async () => {
    if (!probeSrc) {
      const names = await fs.readFile(path.join(PROBES_DIR, 'dori_names.py'), 'utf8');
      const probe = await fs.readFile(path.join(PROBES_DIR, 'dori_probe.py'), 'utf8');
      probeSrc = `${names}\n${probe}`;
    }
    return probeSrc;
  };

  const detectDori = async (machines) => {
    const candidates = [null, ...(machines || []).map((m) => m.name).filter(Boolean)];
    for (const m of candidates) {
      const out = await runPy(m, DETECT_DORI_PY, []);
      if (out && out !== 'null') {
        try {
          const info = JSON.parse(out);
          if (info?.detected) {
            return { ...info, machine: m, address: `dori://${m || 'local'}` };
          }
        } catch {}
      }
    }
    return null;
  };

  const fetchDoriFeed = async (doriInfo) => {
    if (!doriInfo?.detected) return { turns: [], threads: [], waiting: false };
    const src = await getProbeSrc();
    const out = await runPy(doriInfo.machine, src, [doriInfo.inbox, doriInfo.outbox, doriInfo.label || 'Direct Bot']);
    if (!out) return { turns: [], threads: [], waiting: false };
    try {
      return mergeDoriFeed(JSON.parse(out), doriInfo.label || 'Direct Bot');
    } catch {
      return { turns: [], threads: [], waiting: false };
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

  return { detectDori, fetchDoriFeed, sendDori };
};
