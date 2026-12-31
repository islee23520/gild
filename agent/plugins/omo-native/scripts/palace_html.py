#!/usr/bin/env python3
"""Zero-JS, hash-CSP, 5-tab editorial ledger HTML renderer for `/palace`."""
from __future__ import annotations

import base64, hashlib, html, os, sys  # noqa: E401
from typing import Final, List, Tuple

SCRIPT_DIR: Final[str] = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from palace_data import AgentPalaceData, FileEntry, HistoryEntry, PalacePayload, ReflectionInfo  # noqa: E402

MAX_HTML_BYTES: Final[int] = 512 * 1024

PALACE_CSS: Final[str] = (
    ":root{color-scheme:light dark;--bg:#f6f3ed;--surface:#fffdf9;--surface-muted:#efeae0;--fg:#1d1a16;--muted:#5a5248;--border:#d9d0c1;--accent:#8c4a27;--accent-soft:#f2e4da;--ok:#255d3b;--warn:#7c5206;--bad:#8a231c;--fs-xs:12px;--fs-sm:14px;--fs-md:16px;--fs-lg:24px;}"
    "@media(prefers-color-scheme:dark){:root{--bg:#141210;--surface:#1d1a17;--surface-muted:#26221e;--fg:#ede7dd;--muted:#ada396;--border:#3a342d;--accent:#df9668;--accent-soft:#33251d;--ok:#7cc99a;--warn:#e5b963;--bad:#ef8f86;}}"
    "@supports(color:light-dark(black,white)){:root{--bg:light-dark(#f6f3ed,#141210);--surface:light-dark(#fffdf9,#1d1a17);--surface-muted:light-dark(#efeae0,#26221e);--fg:light-dark(#1d1a16,#ede7dd);--muted:light-dark(#5a5248,#ada396);--border:light-dark(#d9d0c1,#3a342d);--accent:light-dark(#8c4a27,#df9668);--accent-soft:light-dark(#f2e4da,#33251d);--ok:light-dark(#255d3b,#7cc99a);--warn:light-dark(#7c5206,#e5b963);--bad:light-dark(#8a231c,#ef8f86);}}"
    "*,*::before,*::after{box-sizing:border-box;}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;font-size:var(--fs-sm);line-height:1.55;word-break:keep-all;overflow-wrap:break-word;}"
    ".page{max-width:1080px;margin:0 auto;padding:24px 16px 48px;}.mast{border-bottom:1px solid var(--border);padding-bottom:16px;margin-bottom:20px;}"
    ".eyebrow{margin:0 0 4px;font-size:var(--fs-xs);letter-spacing:0.08em;text-transform:uppercase;color:var(--accent);font-weight:600;}"
    "h1{margin:0;font-family:ui-serif,Georgia,serif;font-size:var(--fs-lg);font-weight:700;line-height:1.25;letter-spacing:-0.01em;}h2{margin:0 0 12px;font-size:var(--fs-md);font-weight:600;line-height:1.3;}h3{margin:0 0 8px;font-size:var(--fs-sm);font-weight:600;line-height:1.35;}"
    ".meta-row{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:8px;color:var(--muted);font-size:var(--fs-xs);font-variant-numeric:tabular-nums;}.meta-row code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}"
    ".budget-bar{margin-top:16px;padding:12px 16px;background:var(--surface);border:1px solid var(--border);border-radius:4px;}.budget-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:8px;font-size:var(--fs-xs);color:var(--muted);font-variant-numeric:tabular-nums;}.budget-head strong{color:var(--fg);font-size:var(--fs-sm);}"
    "meter{display:block;width:100%;height:10px;border:0;border-radius:2px;background:var(--surface-muted);}meter.file-meter{width:96px;height:8px;flex:0 0 96px;}meter::-webkit-meter-bar{background:var(--surface-muted);border-radius:2px;border:1px solid var(--border);}meter::-webkit-meter-optimum-value{background:var(--ok);border-radius:1px;}meter::-webkit-meter-suboptimum-value{background:var(--warn);border-radius:1px;}meter::-webkit-meter-even-less-good-value{background:var(--bad);border-radius:1px;}meter::-moz-meter-bar{background:var(--ok);border-radius:1px;}"
    ".sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0;}"
    ".tabs{border:0;margin:0;padding:0;display:flex;flex-wrap:wrap;align-items:flex-end;}.tab-label{order:1;display:inline-flex;align-items:center;gap:6px;padding:8px 16px;margin-right:4px;font-size:var(--fs-sm);font-weight:600;color:var(--muted);border:1px solid transparent;border-bottom:2px solid transparent;border-radius:4px 4px 0 0;cursor:pointer;user-select:none;}"
    ".tab-label:hover{color:var(--fg);background:var(--surface-muted);}.tab-input:focus-visible+.tab-label{outline:2px solid var(--accent);outline-offset:2px;color:var(--fg);}.tab-input:checked+.tab-label{color:var(--accent);border-color:var(--border);border-bottom-color:var(--accent);background:var(--surface);}.tab-panels{order:2;flex:1 0 100%;border-top:1px solid var(--border);padding-top:20px;}.panel{display:none;}"
    "#tab-core:checked~.tab-panels .panel-core,#tab-external:checked~.tab-panels .panel-external,#tab-history:checked~.tab-panels .panel-history,#tab-reflection:checked~.tab-panels .panel-reflection,#tab-people:checked~.tab-panels .panel-people{display:block;}"
    ".agent-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px;margin:20px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--border);}.agent-head:first-child{margin-top:0;}"
    ".pill{display:inline-block;padding:2px 8px;border:1px solid var(--border);border-radius:2px;font-size:var(--fs-xs);font-variant-numeric:tabular-nums;color:var(--muted);background:var(--surface-muted);}.pill-ok{color:var(--ok);border-color:var(--ok);background:var(--surface);}.pill-warn{color:var(--warn);border-color:var(--warn);background:var(--surface);}"
    ".card{background:var(--surface);border:1px solid var(--border);border-radius:4px;margin-bottom:12px;}.card-sum{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;padding:12px 16px;cursor:pointer;list-style:none;}.card-sum::-webkit-details-marker{display:none;}.card-sum:hover{background:var(--surface-muted);}.card-sum:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:4px;}"
    ".card-title{display:inline-flex;align-items:center;gap:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fs-sm);font-weight:600;color:var(--fg);}.card-title::before{content:'+';display:inline-block;width:12px;color:var(--accent);font-weight:700;}details[open]>.card-sum .card-title::before{content:'\\2212';}"
    ".card-stats{display:flex;align-items:center;gap:12px;font-size:var(--fs-xs);color:var(--muted);font-variant-numeric:tabular-nums;}.card-body{border-top:1px solid var(--border);padding:12px 16px;background:var(--surface-muted);}pre[data-user-content]{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:var(--fs-xs);line-height:1.5;color:var(--fg);}"
    ".trunc-note{margin:8px 0 0;font-size:var(--fs-xs);color:var(--warn);}.empty-state{background:var(--surface);border:1px solid var(--border);border-radius:4px;padding:24px 20px;margin-bottom:12px;}.empty-state p{margin:0 0 8px;}.empty-state p:last-child{margin-bottom:0;}.muted{color:var(--muted);}"
    ".table-wrap{overflow-x:auto;background:var(--surface);border:1px solid var(--border);border-radius:4px;margin-bottom:16px;}table{width:100%;border-collapse:collapse;font-size:var(--fs-sm);font-variant-numeric:tabular-nums;}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--border);white-space:nowrap;}th{font-size:var(--fs-xs);text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);background:var(--surface-muted);}tbody tr:last-child td{border-bottom:0;}.num-add{color:var(--ok);font-weight:600;}.num-del{color:var(--bad);font-weight:600;}"
    ".metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:0 0 16px;}.metric{background:var(--surface);border:1px solid var(--border);border-radius:4px;padding:12px 16px;}.metric dt{font-size:var(--fs-xs);text-transform:uppercase;letter-spacing:0.05em;color:var(--muted);margin-bottom:4px;}.metric dd{margin:0;font-size:var(--fs-lg);font-weight:700;font-variant-numeric:tabular-nums;color:var(--fg);}.metric dd.ts-val{font-size:var(--fs-xs);font-weight:500;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--muted);margin-top:4px;}"
    ".foot{margin-top:32px;padding-top:12px;border-top:1px solid var(--border);font-size:var(--fs-xs);color:var(--muted);}"
    "@media(max-width:640px){.page{padding:16px 12px 32px;}.tab-label{padding:8px 10px;font-size:var(--fs-xs);}.card-sum{padding:10px 12px;}.card-body{padding:10px 12px;}meter.file-meter{display:none;}}"
    "@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto;}}"
)

_STYLE_HASH_B64: Final[str] = base64.b64encode(hashlib.sha256(PALACE_CSS.encode("utf-8")).digest()).decode("ascii")
CSP_CONTENT: Final[str] = f"default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'sha256-{_STYLE_HASH_B64}';"


def _esc(text: str) -> str: return html.escape(text, quote=True)  # noqa: E704
def _pct(value: int, cap: int) -> int: return 0 if (cap <= 0 or value <= 0) else min(100, max(1, round((value * 100) / cap)))  # noqa: E704


def _meter(value: int, cap: int, label: str, cls: str = "") -> str:
    pct = _pct(value, cap)
    cls_attr = f' class="{cls}"' if cls else ""
    return f'<meter{cls_attr} min="0" max="100" value="{pct}" low="70" high="90" optimum="30" aria-label="{_esc(label)}">{pct}%</meter>'


def _render_file_cards(files: List[FileEntry], cap: int, budget: List[int], open_first: int = 2) -> str:
    if not files:
        return '<div class="empty-state"><p class="muted">No markdown or text files recorded in this section.</p></div>'
    parts: List[str] = []
    for idx, item in enumerate(files):
        trunc_html = '<p class="trunc-note">Preview truncated at 8192 bytes.</p>' if item["truncated"] else ""
        card = (
            f'<details class="card"{" open" if idx < open_first else ""}>'
            f'<summary class="card-sum"><span class="card-title">{_esc(item["rel"])}</span>'
            f'<span class="card-stats"><span>{item["tokens_est"]} tok</span><span>{item["size_bytes"]} B</span>'
            f'{_meter(item["tokens_est"], cap, item["rel"] + " token share", "file-meter")}</span></summary>'
            f'<div class="card-body"><pre data-user-content="1">{_esc(item["preview"])}</pre>{trunc_html}</div></details>'
        )
        size = len(card.encode("utf-8"))
        if budget[0] - size < 2048:
            parts.append('<div class="empty-state"><p class="trunc-note">Output capped at 512 KiB; remaining entries omitted.</p></div>')
            break
        budget[0] -= size
        parts.append(card)
    return "".join(parts)


def _render_agent_header(agent: AgentPalaceData, show_header: bool) -> str:
    if not show_header:
        return ""
    return f'<div class="agent-head"><h2>{_esc(agent["agent_id"])}</h2><span class="pill mono">HEAD {_esc(agent["head_sha"][:10] if agent["head_sha"] else "none")}</span></div>'


def _render_history_table(history: List[HistoryEntry]) -> str:
    if not history:
        return '<div class="empty-state"><p class="muted">No commit history available at HEAD.</p></div>'
    rows = [
        f'<tr><td class="mono">{_esc(r["sha"])}</td><td class="mono">{_esc(r["date_iso"] or "-")}</td>'
        f'<td>{_esc(r["writer"] or "unspecified")}</td><td>{r["files"]}</td>'
        f'<td class="num-add">+{r["insertions"]}</td><td class="num-del">-{r["deletions"]}</td></tr>'
        for r in history
    ]
    return '<div class="table-wrap"><table><thead><tr><th scope="col">SHA</th><th scope="col">Date</th><th scope="col">Writer</th><th scope="col">Files</th><th scope="col">Added</th><th scope="col">Removed</th></tr></thead>' + f'<tbody>{"".join(rows)}</tbody></table></div>'


def _render_reflection_block(info: ReflectionInfo) -> str:
    known = bool(info["steps_known"])
    steps_disp = str(info["steps_since_reflection"]) if known else "Unknown"
    ref_txt = info["reflection_status"]
    ref_cls = "" if not known else (" pill-warn" if info["reflection_due"] else " pill-ok")
    drm_cls, drm_txt = ("pill-warn", "Overdue") if info["dream_overdue"] else ("pill-ok", "Current")
    return (
        '<dl class="metrics">'
        f'<div class="metric"><dt>Steps Since Reflection</dt><dd>{steps_disp}</dd><dd class="ts-val"><span class="pill{ref_cls}">{_esc(ref_txt)}</span></dd></div>'
        f'<div class="metric"><dt>Dream Status</dt><dd>{drm_txt}</dd><dd class="ts-val"><span class="pill {drm_cls}">{_esc(info["last_dream_at"] or "never")}</span></dd></div>'
        f'<div class="metric"><dt>Facts Recorded</dt><dd>{info["facts_count"]}</dd><dd class="ts-val">{_esc(info["last_facts_at"] or "no timestamp")}</dd></div>'
        f'<div class="metric"><dt>Agreements</dt><dd>{info["agreements_count"]}</dd><dd class="ts-val">last ref: {_esc(info["last_reflection_at"] or "never")}</dd></div>'
        f'<div class="metric"><dt>Kibitz Surfaced</dt><dd>{info["kibitz_surfaced_count"]}</dd><dd class="ts-val">session ledgers</dd></div></dl>'
    )


def _render_tabs(payload: PalacePayload, overhead_bytes: int) -> Tuple[str, str]:
    cap, agents, multi = payload["system_token_cap"], payload["agents"], len(payload["agents"]) > 1
    if not payload["bound"]:
        empty_card = f'<div class="empty-state"><p>{_esc(payload["notice"] or "No bound memfs repository found for this workspace.")}</p><p class="muted">Bind a workspace memfs repository or run with <code>--all-agents</code> to inspect available repositories.</p></div>'
        core_html = ext_html = hist_html = refl_html = empty_card
        people_html = '<div class="empty-state"><p>People cards are excluded by default.</p><p class="muted">Run with <code>--include-people</code> to inspect people cards.</p></div>' if not payload["include_people"] else f'<div class="empty-state"><p>{_esc(payload["notice"] or "No bound memfs repository found.")}</p></div>'
    else:
        hist_html = "".join(_render_agent_header(a, multi) + (f'<div class="empty-state"><p>{_esc(a["error"])}</p></div>' if a["error"] else _render_history_table(a["history"])) for a in agents)
        refl_html = "".join(_render_agent_header(a, multi) + (f'<div class="empty-state"><p>{_esc(a["error"])}</p></div>' if a["error"] else _render_reflection_block(a["reflection"])) for a in agents)
        people_stub = '<div class="empty-state"><p>People cards are excluded by default.</p><p class="muted">Run with <code>--include-people</code> to inspect people cards.</p></div>'
        fixed = overhead_bytes + len(hist_html.encode("utf-8")) + len(refl_html.encode("utf-8")) + (len(people_stub.encode("utf-8")) if not payload["include_people"] else 0) + 4096
        budget = [max(0, MAX_HTML_BYTES - fixed)]
        core_parts, ext_parts, ppl_parts = [], [], []
        for a in agents:
            hdr = _render_agent_header(a, multi)
            if a["error"]:
                err = f'<div class="empty-state"><p>{_esc(a["error"])}</p></div>'
                core_parts.append(hdr + err); ext_parts.append(hdr + err); ppl_parts.append(hdr + err)  # noqa: E702
                continue
            tnote = '<p class="trunc-note">Repository exceeded 128 regular blobs; list capped.</p>' if a["truncated_blobs"] else ""
            core_parts.append(hdr + tnote + _render_file_cards(a["core_files"], cap, budget))
            ext_parts.append(hdr + _render_file_cards(a["external_files"], cap, budget, open_first=1))
            if payload["include_people"]:
                ppl_parts.append(hdr + _render_file_cards(a["people_files"], cap, budget, open_first=1))
        core_html, ext_html = "".join(core_parts), "".join(ext_parts)
        people_html = "".join(ppl_parts) if payload["include_people"] else people_stub
    tabs_nav = (
        '<input type="radio" name="palace-tab" id="tab-core" class="tab-input sr-only" checked><label for="tab-core" id="tab-core-lbl" class="tab-label">Core</label>'
        '<input type="radio" name="palace-tab" id="tab-external" class="tab-input sr-only"><label for="tab-external" id="tab-external-lbl" class="tab-label">External</label>'
        '<input type="radio" name="palace-tab" id="tab-history" class="tab-input sr-only"><label for="tab-history" id="tab-history-lbl" class="tab-label">History</label>'
        '<input type="radio" name="palace-tab" id="tab-reflection" class="tab-input sr-only"><label for="tab-reflection" id="tab-reflection-lbl" class="tab-label">Reflection</label>'
        '<input type="radio" name="palace-tab" id="tab-people" class="tab-input sr-only"><label for="tab-people" id="tab-people-lbl" class="tab-label">People</label>'
    )
    panels = (
        '<div class="tab-panels">'
        f'<section class="panel panel-core" aria-labelledby="tab-core-lbl">{core_html}</section>'
        f'<section class="panel panel-external" aria-labelledby="tab-external-lbl">{ext_html}</section>'
        f'<section class="panel panel-history" aria-labelledby="tab-history-lbl">{hist_html}</section>'
        f'<section class="panel panel-reflection" aria-labelledby="tab-reflection-lbl">{refl_html}</section>'
        f'<section class="panel panel-people" aria-labelledby="tab-people-lbl">{people_html}</section></div>'
    )
    return tabs_nav, panels


def render_palace_html(payload: PalacePayload) -> str:
    """Render a self-contained, zero-JS, hash-CSP 5-tab Memory Palace HTML document."""
    agents, cap = payload["agents"], payload["system_token_cap"]
    total_sys_tok, total_blobs = sum(a["system_tokens_est"] for a in agents), sum(a["total_blobs"] for a in agents)
    primary_id = agents[0]["agent_id"] if len(agents) == 1 else (f"{len(agents)} agents" if agents else "unbound")
    head_txt = agents[0]["head_sha"][:10] if len(agents) == 1 and agents[0]["head_sha"] else ("multi" if len(agents) > 1 else "none")
    budget_html = f'<div class="budget-bar"><div class="budget-head"><strong>System Token Budget</strong><span>{total_sys_tok} / {cap} est. tokens</span></div>{_meter(total_sys_tok, cap, "System token budget usage")}</div>' if payload["bound"] else ""
    head_html = (
        '<!doctype html>\n<html lang="en" data-zero-js="1">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
        f'<meta http-equiv="Content-Security-Policy" content="{CSP_CONTENT}">\n<title>OmO Memory Palace</title>\n'
        f'<style>{PALACE_CSS}</style>\n</head>\n<body>\n<div class="page">\n<header class="mast">'
        '<p class="eyebrow">Local Memory Ledger</p><h1>OmO Memory Palace</h1>'
        f'<div class="meta-row"><span>Identity: <code>{_esc(primary_id)}</code></span><span>HEAD: <code>{_esc(head_txt)}</code></span><span>Blobs: {total_blobs}</span><span>Mode: Offline Zero-JS</span></div>'
        f'{budget_html}</header>\n<main id="main"><fieldset class="tabs"><legend class="sr-only">Memory Palace Sections</legend>'
    )
    tail_html = '</fieldset></main>\n<footer class="foot">Anchored to committed git HEAD; people cards require explicit opt-in; no network or script execution.</footer>\n</div>\n</body>\n</html>\n'
    tabs_nav, panels = _render_tabs(payload, len(head_html.encode("utf-8")) + len(tail_html.encode("utf-8")))
    return head_html + tabs_nav + panels + tail_html
