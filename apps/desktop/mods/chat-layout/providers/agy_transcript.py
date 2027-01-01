import json
import os
import re

from agy_subagents import bind_subagent_cid, mark_subagent_messaged, parse_system_subagent_message, register_subagent_call

IMG_EXTS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg")
RASTER_MIMES = {"image/png", "image/jpeg", "image/gif", "image/webp"}
STEP_META_RE = re.compile(r"^\s*(?:Created At|Completed At|Duration):")
ART_SETTLED_RE = re.compile(r"Plan mode is off|Proceeded with|(?:Plan|User|artifact|review)s?\s+(?:approved|rejected|submitted|completed)|Rejected", re.I)


def read_tail_lines(p, max_bytes=1048576):
    try:
        sz = os.path.getsize(p)
        with open(p, "rb") as f:
            if sz > max_bytes: f.seek(sz - max_bytes); f.readline()
            return f.read().splitlines()
    except OSError: return []


def parse_steps(raw):
    if isinstance(raw, str):
        try: raw = json.loads(raw.strip())
        except ValueError: return None
    if not isinstance(raw, list): return None
    return [{"title": str(x.get("title")).strip()[:160], "status": str(x.get("status") or "pending").strip().lower()}
            for x in raw if isinstance(x, dict) and str(x.get("title") or "").strip()] or None


def unwrap_user(text):
    if not isinstance(text, str): return ""
    if text.startswith("<USER_REQUEST>"):
        end = text.rfind("</USER_REQUEST>")
        if end >= 0: return text[len("<USER_REQUEST>"):end].strip("\n").strip()
    m = re.search(r"<USER_REQUEST>\s*([\s\S]*?)\s*</USER_REQUEST>", text)
    if m: return m.group(1).strip()
    return re.sub(r"<(?:ADDITIONAL_METADATA|CONTEXT_SUMMARY)>[\s\S]*?</(?:ADDITIONAL_METADATA|CONTEXT_SUMMARY)>", "", text).strip()


def tool_summary(args):
    if not isinstance(args, dict): return ""
    for k in ("Path", "AbsolutePath", "TargetFile", "CommandLine", "toolSummary", "Query", "Role", "Url"):
        val = args.get(k)
        if isinstance(val, str) and val.strip():
            s = val.strip().strip('"')
            return os.path.basename(s) if k in ("Path", "AbsolutePath", "TargetFile") else s[:72]
    return ""


def extract_media(obj):
    out = []
    for item in (obj.get("media") if isinstance(obj.get("media"), list) else []):
        if isinstance(item, dict):
            mime, uri = str(item.get("mime_type") or "").lower(), str(item.get("uri") or item.get("path") or "").strip()
            if (mime in RASTER_MIMES or uri.lower().endswith(IMG_EXTS)) and uri: out.append({"uri": uri, "mime": mime})
    return out


def parse_artifact_meta(raw):
    if isinstance(raw, str):
        try: raw = json.loads(raw)
        except ValueError: return None
    return raw if isinstance(raw, dict) else None


def parse_questions(raw):
    if isinstance(raw, str):
        try: raw = json.loads(raw)
        except ValueError: return []
    if not isinstance(raw, list): return []
    out = []
    for item in raw:
        if not isinstance(item, dict): continue
        q, opts = str(item.get("question") or "").strip(), [str(o).strip() for o in (item.get("options") or []) if str(o).strip()]
        if q or opts: out.append({"question": q, "options": opts[:8], "multi": bool(item.get("is_multi_select"))})
    return out


def format_ask_questions(qs):
    if not qs: return ""
    lines = ["**질문**"]
    if len(qs) == 1:
        q = qs[0]
        if q.get("question"): lines.append(q["question"])
        lines.extend(f"- {o}" for o in (q.get("options") or []))
    else:
        for i, q in enumerate(qs, 1):
            lines.append(f"{i}. {q.get('question') or ''}".rstrip())
            lines.extend(f"   - {o}" for o in (q.get("options") or []))
    return "\n".join(lines).strip()


def strip_step_meta(content):
    if not isinstance(content, str) or not content.strip(): return ""
    lines, idx = content.splitlines(), 0
    while idx < len(lines) and STEP_META_RE.match(lines[idx]): idx += 1
    return "\n".join(lines[idx:]).strip()


def extract_ask_answer(content):
    body = strip_step_meta(content)
    return body if re.match(r"^A\d+:", body) else ""


def is_ask_settlement(content):
    body = strip_step_meta(content)
    return bool(body and re.match(r"^(?:Answers?:|User (?:answered|cancelled|canceled|declined|dismissed)|Question (?:cancelled|canceled)|The user (?:cancelled|canceled|declined))", body, re.I | re.M))


def _load_records(tp):
    recs = []
    for raw in read_tail_lines(tp, 1048576):
        s = raw.strip()
        if not s.startswith(b"{"): continue
        try: o = json.loads(s.decode("utf-8", "replace"))
        except (ValueError, UnicodeDecodeError): continue
        if not isinstance(o, dict): continue
        si = o.get("step_index")
        if isinstance(si, int) and recs and isinstance(recs[-1].get("step_index"), int) and si <= recs[-1]["step_index"]:
            while recs and isinstance(recs[-1].get("step_index"), int) and recs[-1]["step_index"] >= si:
                if recs[-1].get("step_index") == si and recs[-1] == o: o = None; break
                recs.pop()
            if o is None: continue
        recs.append(o)
    return recs


def _load_full(logs, need):
    fm, ft, fp = {}, {}, os.path.join(logs, "transcript_full.jsonl")
    if need and os.path.isfile(fp):
        for raw in read_tail_lines(fp, 4194304):
            try: fo = json.loads(raw.decode("utf-8", "replace"))
            except (ValueError, UnicodeDecodeError): continue
            fsi = fo.get("step_index") if isinstance(fo, dict) else None
            if fsi in need:
                if isinstance(fo.get("content"), str): fm[fsi] = fo["content"]
                if isinstance(fo.get("tool_calls"), list): ft[fsi] = fo["tool_calls"]
    return fm, ft


def is_transcript_settled(brain_dir, pending=None):
    if pending is not None or not brain_dir: return False
    logs = os.path.join(brain_dir, ".system_generated", "logs")
    tp = os.path.join(logs, "transcript.jsonl")
    if not os.path.isfile(tp): return False
    last = next((r for r in reversed(_load_records(tp)) if r.get("type") != "SYSTEM_MESSAGE"), None)
    if not last or last.get("type") != "PLANNER_RESPONSE": return False
    c, tcs, si, tf = last.get("content"), last.get("tool_calls"), last.get("step_index"), (last.get("truncated_fields") or [])
    if isinstance(si, int) and ("content" in tf or "tool_calls" in tf):
        fm, ft = _load_full(logs, {si})
        c, tcs = (fm.get(si, c) if "content" in tf else c), (ft.get(si, tcs) if "tool_calls" in tf else tcs)
    return bool((not tcs) and str(c or "").strip())


def reduce_transcript(brain_dir, model_fallback):
    logs = os.path.join(brain_dir, ".system_generated", "logs") if brain_dir else ""
    tp = os.path.join(logs, "transcript.jsonl")
    if not (tp and os.path.isfile(tp)): return [], None, [], [], None
    recs = _load_records(tp)
    need = {o["step_index"] for o in recs if isinstance(o.get("step_index"), int) and any(k in (o.get("truncated_fields") or []) for k in ("content", "tool_calls"))}
    fm, ft = _load_full(logs, need)
    turns, todos, subs, arts, cur, p_art, p_ask, wait_ask, cids, rep = [], None, [], [], None, [], None, False, {}, set()

    def flush():
        nonlocal cur
        if cur and (cur["text"] or cur["work"] or cur["media"]):
            cur["work"] = cur["work"][-32:]
            turns.append(cur)
        cur = None

    for o in recs:
        t, si, media = o.get("type"), o.get("step_index"), extract_media(o)
        if t == "USER_INPUT" and o.get("source") == "USER_EXPLICIT":
            flush()
            p_art, p_ask, wait_ask = [], None, False
            txt = unwrap_user(o.get("content") or "")
            if txt or media: turns.append({"role": "user", "text": txt, "at": str(o.get("created_at") or ""), "work": [], "media": media})
        elif t == "SYSTEM_MESSAGE":
            rc = fm.get(si) if (isinstance(si, int) and si in fm) else o.get("content")
            st = parse_system_subagent_message(rc, o.get("created_at") or "", subs, cids, rep)
            if st: flush(); turns.append(st)
        elif t == "GENERIC":
            if media and cur is not None: cur["media"].extend(media)
            rc = fm.get(si) if (isinstance(si, int) and si in fm) else o.get("content")
            bind_subagent_cid(subs, cids, rc)
            ans = extract_ask_answer(rc)
            if ans and (wait_ask or ans.startswith("A1:")):
                flush()
                turns.append({"role": "user", "text": ans, "at": str(o.get("created_at") or ""), "work": [], "media": []})
                p_ask, wait_ask, p_art = None, False, []
            elif wait_ask and is_ask_settlement(rc): p_ask, wait_ask = None, False
            if p_art and isinstance(rc, str) and ART_SETTLED_RE.search(rc): p_art = []
        elif t == "PLANNER_RESPONSE":
            p_ask = None
            c = fm.get(si) if (isinstance(si, int) and si in fm) else o.get("content")
            if isinstance(c, str) and c.strip() and cur is not None and cur["text"]: flush()
            if cur is None: cur = {"role": "agent", "text": "", "model": str(o.get("model") or model_fallback), "at": str(o.get("created_at") or ""), "work": [], "media": [], "artifacts": []}
            for tc in (ft.get(si) if (isinstance(si, int) and si in ft) else (o.get("tool_calls") or [])):
                if not isinstance(tc, dict): continue
                nm, args = str(tc.get("name") or ""), (tc.get("args") if isinstance(tc.get("args"), dict) else {})
                if nm: cur["work"].append({"name": nm, "summary": tool_summary(args), "status": "done"})
                if nm == "update_steps": todos = parse_steps(args.get("steps")) or todos
                elif nm == "exit_plan_mode": p_art = []
                elif nm == "ask_question":
                    qs = parse_questions(args.get("questions"))
                    if qs:
                        qm = format_ask_questions(qs)
                        if qm: cur["text"], cur["at"] = (f"{cur['text']}\n\n{qm}".strip() if cur["text"] else qm), str(o.get("created_at") or cur["at"])
                        p_ask, wait_ask = qs, True
                elif nm == "invoke_subagent": register_subagent_call(subs, args, o.get("created_at") or "")
                elif nm == "send_message": mark_subagent_messaged(cids, rep, args)
                elif nm in ("write_file", "edit_file") and args.get("ArtifactMetadata"):
                    ap = str(args.get("Path") or "").strip('"')
                    if ap: arts.append(ap)
                    meta = parse_artifact_meta(args.get("ArtifactMetadata"))
                    rfb = bool(meta and (meta.get("RequestFeedback") is True or meta.get("request_feedback") is True or str(meta.get("RequestFeedback") or "").lower() == "true"))
                    ae = {"path": ap, "name": os.path.basename(ap), "summary": str((meta or {}).get("Summary") or "").strip()[:240], "requestFeedback": rfb}
                    if ap and not any(x.get("path") == ap for x in cur["artifacts"]): cur["artifacts"].append(ae)
                    if rfb and ap: p_art = [x for x in p_art if x["path"] != ap] + [ae]
                elif nm == "notify_user":
                    paths = args.get("PathsToReview") if isinstance(args.get("PathsToReview"), list) else []
                    bu = args.get("BlockedOnUser") is True or str(args.get("BlockedOnUser") or "").lower() == "true"
                    msg = str(args.get("Message") or "").strip()[:240]
                    for rp in paths[:4]:
                        ap = str(rp or "").strip('"')
                        if not ap: continue
                        arts.append(ap)
                        ent = {"path": ap, "name": os.path.basename(ap), "summary": msg, "requestFeedback": bu}
                        if not any(x.get("path") == ap for x in cur["artifacts"]): cur["artifacts"].append(ent)
                        if bu: p_art = [x for x in p_art if x["path"] != ap] + [ent]
            if isinstance(c, str) and c.strip():
                cur["text"] = f"{cur['text']}\n\n{c.strip()}".strip() if cur["text"] else c.strip()
                cur["model"], cur["at"] = str(o.get("model") or cur["model"]), str(o.get("created_at") or cur["at"])
            if media: cur["media"].extend(media)
    flush()
    pending = {"kind": "questions", "source": "agy_transcript", "questions": p_ask} if p_ask else ({"kind": "artifact-approval", "source": "agy_transcript", "artifact": p_art[-1], "artifacts": p_art[-8:]} if p_art else None)
    return turns[-32:], todos, subs[-16:], arts, pending
