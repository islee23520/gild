#!/usr/bin/env python3
import argparse
import json
import os
import subprocess
import sys

PROBE_PY = r"""
import json, os, subprocess
home = os.path.expanduser("~")
base = os.path.join(home, ".config", "herdr-app")
out = {"version": "", "statusErrors": [], "sharedErrors": [], "fileErrors": []}
try:
    mod_p = os.path.join(base, "mods", "chat-layout", "mod.json")
    if os.path.exists(mod_p):
        out["version"] = str(json.load(open(mod_p, encoding="utf-8")).get("version", ""))
except Exception:
    pass
try:
    sh_p = os.path.join(base, "shared.json")
    if os.path.exists(sh_p):
        err_obj = json.load(open(sh_p, encoding="utf-8")).get("chat-layout:errors")
        if isinstance(err_obj, dict) and isinstance(err_obj.get("entries"), list):
            out["sharedErrors"] = err_obj["entries"][-30:]
except Exception:
    pass
try:
    fp = os.path.join(base, "data", "chat-layout", "errors.jsonl")
    if os.path.exists(fp):
        lines = [l.strip() for l in open(fp, encoding="utf-8", errors="ignore") if l.strip()]
        for ln in lines[-30:]:
            try:
                out["fileErrors"].append(json.loads(ln))
            except Exception:
                pass
except Exception:
    pass
try:
    cp = subprocess.run(["herdr-app", "status"], capture_output=True, text=True, timeout=4)
    if cp.returncode == 0 and cp.stdout.strip().startswith("{"):
        st = json.loads(cp.stdout)
        if isinstance(st.get("errors"), list):
            out["statusErrors"] = st["errors"]
except Exception:
    pass
print(json.dumps(out, ensure_ascii=False))
"""


def run_local():
    cp = subprocess.run([sys.executable, "-B", "-c", PROBE_PY], capture_output=True, text=True, timeout=10)
    return json.loads(cp.stdout) if cp.returncode == 0 and cp.stdout.strip() else {"error": cp.stderr.strip()}


def list_machines():
    try:
        cp = subprocess.run(["hc", "ls", "--json"], capture_output=True, text=True, timeout=8)
        data = json.loads(cp.stdout) if cp.returncode == 0 else {}
        return [m["name"] for m in data.get("machines", []) if m.get("state") == "connected" and m.get("name")]
    except Exception:
        return []


def run_remote(machine):
    for cmd in (["python3", "-B", "-c", PROBE_PY], ["python", "-B", "-c", PROBE_PY]):
        try:
            cp = subprocess.run(["hc", "exec", "--on", machine, "--", *cmd], capture_output=True, text=True, timeout=12)
            if cp.returncode == 0 and cp.stdout.strip().startswith("{"):
                return json.loads(cp.stdout)
        except Exception:
            continue
    return {"error": "unreachable"}


def aggregate(results):
    buckets = {}
    for host, data in results.items():
        if not isinstance(data, dict):
            continue
        for src in ("statusErrors", "sharedErrors", "fileErrors"):
            for item in data.get(src) or []:
                msg = item if isinstance(item, str) else str(item.get("message", ""))
                role = "" if isinstance(item, str) else str(item.get("role", ""))
                stack = "" if isinstance(item, str) else str(item.get("stack", ""))
                top = next((s.strip() for s in stack.splitlines() if s.strip()), "")
                sig = f"{role}|{msg}|{top}"
                b = buckets.setdefault(sig, {"role": role, "message": msg, "topFrame": top, "count": 0, "hosts": [], "lastTs": ""})
                b["count"] += int(item.get("repeat", 1)) if isinstance(item, dict) else 1
                if host not in b["hosts"]:
                    b["hosts"].append(host)
                ts = str(item.get("ts", "")) if isinstance(item, dict) else ""
                if ts > b["lastTs"]:
                    b["lastTs"] = ts
    return sorted(buckets.values(), key=lambda x: (x["lastTs"], x["count"]), reverse=True)


def main():
    ap = argparse.ArgumentParser(description="Collect chat-layout errors across local and hc fleet.")
    ap.add_argument("--json", action="store_true", help="Output JSON")
    ap.add_argument("--local-only", action="store_true", help="Only inspect local host")
    args = ap.parse_args()

    results = {"local": run_local()}
    if not args.local_only:
        for m in list_machines():
            results[m] = run_remote(m)

    summary = aggregate(results)
    payload = {"ok": True, "hosts": {h: {"version": r.get("version", ""), "statusErrors": len(r.get("statusErrors") or []), "sharedErrors": len(r.get("sharedErrors") or []), "fileErrors": len(r.get("fileErrors") or []), "error": r.get("error", "")} for h, r in results.items()}, "deduped": summary}
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        for h, info in payload["hosts"].items():
            print(f"[{h}] v{info['version'] or '?'} status={info['statusErrors']} shared={info['sharedErrors']} file={info['fileErrors']} {info['error']}".strip())
        if not summary:
            print("No errors collected.")
        for item in summary[:20]:
            print(f"- ({item['lastTs'] or 'live'}) [{','.join(item['hosts'])}] {item['role'] or 'app'} x{item['count']}: {item['message']}")
            if item["topFrame"]:
                print(f"    {item['topFrame']}")


if __name__ == "__main__":
    main()
