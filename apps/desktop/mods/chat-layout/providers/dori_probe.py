import glob
import json
import os
import re
import sys

INBOUND_RE = re.compile(r"^([A-Za-z0-9_-]+):\s+INBOUND\s+(dm|mention|thread)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$")
HEREDOC_RE = re.compile(r"<<-?\s*['\"]?([A-Za-z_][A-Za-z0-9_]*)['\"]?[^\n]*\n(.*?)\n\1(?:\s|$)", re.S)
WRAPPER_HINT_RE = re.compile(r"(?:^|\n)\s*(?:set\s+-[a-z]+|IFS=\s*read\b|dori\s+send\b|bash\s+-s)", re.M)
DORI_SEND_RE = re.compile(r"dori\s+send\b")
HELPER_SEND_RE = re.compile(r"(?:cvDm|sendSlack|replySlack|slackSend)\s*\(\s*(['\"`])((?:\\.|(?!\1)[\s\S])*?)\1", re.S)


def tail_lines(path, max_lines):
    fp = os.path.expanduser(path)
    if not os.path.isfile(fp):
        return []
    try:
        with open(fp, "r", encoding="utf-8", errors="replace") as f:
            return [line.rstrip("\r\n") for line in f.readlines()[-max_lines:]]
    except OSError:
        return []


def read_tail_bytes(path, max_bytes):
    try:
        sz = os.path.getsize(path)
        with open(path, "rb") as f:
            if sz > max_bytes:
                f.seek(sz - max_bytes)
                f.readline()
            return f.read().splitlines()
    except OSError:
        return []


def find_lead_transcript():
    found = [(os.path.getmtime(p), "omo", p, "") for p in glob.glob(os.path.expanduser("~/.dori/state/omo-sessions/*lead*.jsonl")) if os.path.isfile(p)]
    for cfg in glob.glob(os.path.expanduser("~/.dori/state/*lead-agy*.json")):
        try:
            with open(cfg, "r", encoding="utf-8", errors="replace") as f:
                conv_id = str(json.load(f).get("conversationId") or "").strip()
            logs = os.path.expanduser(f"~/.gemini/antigravity-cli/brain/{conv_id}/.system_generated/logs") if conv_id else ""
            tp = os.path.join(logs, "transcript.jsonl") if logs else ""
            if tp and os.path.isfile(tp):
                found.append((os.path.getmtime(tp), "agy", tp, os.path.join(logs, "transcript_full.jsonl")))
        except (OSError, ValueError):
            continue
    if not found:
        return "", "", ""
    found.sort(key=lambda x: x[0], reverse=True)
    return found[0][1], found[0][2], found[0][3]


def unquote_text(raw):
    s = str(raw or "").strip()
    if s.startswith('"'):
        try:
            val = json.loads(s)
            if isinstance(val, str):
                return val.strip()
        except ValueError:
            pass
    return s[1:-1].replace("'\\''", "'").strip() if len(s) >= 2 and s[0] == "'" and s[-1] == "'" else s


def decode_cmd_arg(raw):
    if not isinstance(raw, str):
        return ""
    s = raw.strip()
    if s.startswith('"') and s.endswith('"'):
        try:
            val = json.loads(s)
            if isinstance(val, str):
                return val
        except ValueError:
            pass
    return s


def extract_dori_send_body(raw_cmd):
    cmd = decode_cmd_arg(raw_cmd)
    if not cmd or "mcp-reply" in cmd:
        return ""
    if "dori send " not in cmd:
        mh = HELPER_SEND_RE.search(cmd)
        return mh.group(2).replace("\\n", "\n").replace('\\"', '"').replace("\\'", "'").strip() if mh else ""
    heredocs = []
    for m in HEREDOC_RE.finditer(cmd):
        body = m.group(2).strip()
        if not body:
            continue
        if DORI_SEND_RE.search(body) and HEREDOC_RE.search(body):
            heredocs.extend(im.group(2).strip() for im in HEREDOC_RE.finditer(body) if im.group(2).strip())
        elif not WRAPPER_HINT_RE.search(body) or len(body) > 40:
            heredocs.append(body)
    if heredocs:
        non_wrap = [h for h in heredocs if not re.match(r"^(?:set\s+-|if\s+\[|for\s+)", h)]
        return (non_wrap[-1] if non_wrap else heredocs[-1]).strip()
    for pat, rep in ((r"--text(?:=|\s+)'((?:[^']|'\\''|'')*)'", ("'\\''", "'")), (r'--text(?:=|\s+)"((?:\\.|[^"\\])*)"', ('\\"', '"'))):
        m = re.search(pat, cmd, re.S)
        if m:
            val = m.group(1).replace(rep[0], rep[1]).replace("\\n", "\n").strip()
            if val and not val.startswith("$"):
                return val
    return ""


def parse_inbound_events(content, at):
    if not isinstance(content, str) or "Events:" not in content:
        return []
    block = content.split("Events:", 1)[1].split("</USER_REQUEST>", 1)[0]
    merged, index_by_key = [], {}
    for line in block.splitlines():
        m = INBOUND_RE.match(line.strip())
        if not m:
            continue
        source, kind, channel, thread_ts, msg_ts, sender, raw_text = m.groups()
        text = unquote_text(raw_text) if source != "gemini-mcp" else ""
        if not text:
            continue
        thread = msg_ts if thread_ts == "-" else thread_ts
        key = (source, channel, thread)
        if key in index_by_key:
            merged[index_by_key[key]]["text"] += f"\n{text}"
        else:
            index_by_key[key] = len(merged)
            merged.append({"role": "user", "source": source, "sourceKind": kind, "channel": channel, "thread": thread, "sender": sender, "text": text, "at": at, "external": True})
    return merged


def _make_agent_turn(ref, body, at, bot_label):
    return {"role": "agent", "source": ref["source"], "sourceKind": ref["sourceKind"], "channel": ref["channel"], "thread": ref["thread"], "sender": bot_label, "text": body, "at": at, "external": True}


def _load_json_line(raw):
    s = raw.strip()
    if not s.startswith(b"{"):
        return None
    try:
        obj = json.loads(s.decode("utf-8", "replace"))
        return obj if isinstance(obj, dict) else None
    except (ValueError, UnicodeDecodeError):
        return None


def parse_omo_external_turns(tp, bot_label):
    if not tp or not os.path.isfile(tp):
        return []
    turns, active_ext, send_body, send_at, text_body, text_at = [], [], "", "", "", ""

    def flush():
        nonlocal active_ext, send_body, send_at, text_body, text_at
        if active_ext and (send_body or text_body):
            turns.append(_make_agent_turn(active_ext[0], send_body or text_body, send_at if send_body else text_at, bot_label))
        active_ext, send_body, send_at, text_body, text_at = [], "", "", "", ""

    for raw in read_tail_bytes(tp, 10485760):
        obj = _load_json_line(raw)
        if not obj or obj.get("type") != "message":
            continue
        msg = obj.get("message") if isinstance(obj.get("message"), dict) else {}
        role, content, at = msg.get("role"), msg.get("content") or [], str(obj.get("timestamp") or msg.get("timestamp") or "")
        if role == "user":
            txt = "\n".join(c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text") if isinstance(content, list) else str(content or "")
            if "Events:" in txt:
                flush()
                ext = parse_inbound_events(txt, at)
                if ext:
                    turns.extend(ext)
                    active_ext = ext
        elif role == "assistant" and active_ext and isinstance(content, list):
            for c in content:
                if not isinstance(c, dict):
                    continue
                ct = c.get("type")
                if ct == "text" and isinstance(c.get("text"), str) and c["text"].strip():
                    text_body, text_at = c["text"].strip(), at
                elif ct in ("toolCall", "tool_use"):
                    args = c.get("arguments") or c.get("input") or {}
                    sent = extract_dori_send_body(args.get("code") or args.get("command") or args.get("CommandLine") or "") if isinstance(args, dict) else ""
                    if sent:
                        send_body, send_at = sent, at
    flush()
    return turns[-80:]


def parse_external_turns(tp, tp_full, bot_label, kind="agy"):
    if kind == "omo":
        return parse_omo_external_turns(tp, bot_label)
    if not tp or not os.path.isfile(tp):
        return []
    records, need_full = [], set()
    for raw in read_tail_bytes(tp, 2097152):
        obj = _load_json_line(raw)
        if not obj:
            continue
        si = obj.get("step_index")
        if isinstance(si, int) and records and isinstance(records[-1].get("step_index"), int) and si <= records[-1]["step_index"]:
            while records and isinstance(records[-1].get("step_index"), int) and records[-1]["step_index"] >= si:
                if records[-1].get("step_index") == si and records[-1] == obj:
                    obj = None
                    break
                records.pop()
            if obj is None:
                continue
        records.append(obj)
        tf = obj.get("truncated_fields") or []
        if ("content" in tf or "tool_calls" in tf) and isinstance(si, int):
            need_full.add(si)
    full_map, full_tc_map = {}, {}
    if need_full and tp_full and os.path.isfile(tp_full):
        for raw in read_tail_bytes(tp_full, 4194304):
            fobj = _load_json_line(raw)
            si = fobj.get("step_index") if fobj else None
            if si not in need_full:
                continue
            if isinstance(fobj.get("content"), str):
                full_map[si] = fobj["content"]
            if isinstance(fobj.get("tool_calls"), list):
                full_tc_map[si] = fobj["tool_calls"]
    turns, active_ext, send_body, send_at, plan_txt, plan_at = [], [], "", "", "", ""

    def flush_reply():
        nonlocal active_ext, send_body, send_at, plan_txt, plan_at
        if active_ext and (send_body or plan_txt):
            turns.append(_make_agent_turn(active_ext[0], send_body or plan_txt, send_at if send_body else plan_at, bot_label))
        active_ext, send_body, send_at, plan_txt, plan_at = [], "", "", "", ""

    for obj in records:
        typ, si, at = obj.get("type"), obj.get("step_index"), str(obj.get("created_at") or "")
        if typ == "USER_INPUT":
            flush_reply()
            ext_items = parse_inbound_events(full_map.get(si) if (isinstance(si, int) and si in full_map) else obj.get("content"), at)
            if ext_items:
                turns.extend(ext_items)
                active_ext = ext_items
        elif typ == "PLANNER_RESPONSE" and active_ext:
            raw_c = full_map.get(si) if (isinstance(si, int) and si in full_map) else obj.get("content")
            if isinstance(raw_c, str) and raw_c.strip():
                plan_txt, plan_at = raw_c.strip(), at
            for tc in (full_tc_map.get(si) if (isinstance(si, int) and si in full_tc_map) else (obj.get("tool_calls") or [])):
                if isinstance(tc, dict) and tc.get("name") == "run_command":
                    sent = extract_dori_send_body((tc.get("args") or {}).get("CommandLine") or "")
                    if sent:
                        send_body, send_at = sent, at
    flush_reply()
    return turns[-80:]


def main():
    inbox = sys.argv[1] if len(sys.argv) > 1 else "~/.dori/state/gemini-mcp-inbound.jsonl"
    outbox = sys.argv[2] if len(sys.argv) > 2 else "~/.dori/state/gemini-mcp-outbox.jsonl"
    bot_label = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3].strip() else "Direct Bot"
    kind, tp, tp_full = find_lead_transcript()
    external = parse_external_turns(tp, tp_full, bot_label, kind)
    if "enrich_external_turns" in globals():
        external = globals()["enrich_external_turns"](external)
    agent_room = globals()["load_agent_room_state"]() if "load_agent_room_state" in globals() else {"hasConfig": False, "paused": False, "maxHops": 4, "agents": [], "rooms": [], "messages": []}
    hc_state = globals()["load_dori_hc_state"]() if "load_dori_hc_state" in globals() else {"roles": [], "lanes": [], "counts": {"totalLanes": 0, "openLanes": 0, "closedLanes": 0}}
    sys.stdout.write(json.dumps({"inbound": tail_lines(inbox, 60), "outbox": tail_lines(outbox, 80), "external": external, "agentRoom": agent_room, "hc": hc_state}, ensure_ascii=False))


if __name__ == "__main__":
    main()
