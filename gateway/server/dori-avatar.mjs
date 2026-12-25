const FETCH_AVATAR_PY = [
  'import base64, glob, json, os, re, sys, urllib.request',
  'dori = os.path.expanduser("~/.dori")',
  'exts = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}',
  'def emit(raw, mime):',
  ' sys.stdout.write(json.dumps({"ok": True, "mime": mime, "b64": base64.b64encode(raw).decode("ascii")}))',
  ' sys.exit(0)',
  'for pat in ("state/**/*avatar*", "avatar.*", "assets/*avatar*"):',
  ' for ap in sorted(glob.glob(os.path.join(dori, pat), recursive=True)):',
  '  ext = os.path.splitext(ap)[1].lower()',
  '  if os.path.isfile(ap) and "node_modules" not in ap and ext in exts:',
  '   try:',
  '    raw = open(ap, "rb").read(2 * 1024 * 1024)',
  '    if len(raw) > 64: emit(raw, exts[ext])',
  '   except Exception: pass',
  'env_p = os.path.join(dori, "env")',
  'tok = ""',
  'if os.path.isfile(env_p):',
  ' for ln in open(env_p, encoding="utf-8", errors="replace"):',
  '  m = re.match(r"^(?:export\\s+)?SLACK_BOT_TOKEN=(.+)$", ln.strip())',
  '  if m: tok = m.group(1).strip().strip("\'\\""); break',
  'if tok:',
  ' try:',
  '  req = urllib.request.Request("https://slack.com/api/auth.test", headers={"Authorization": "Bearer " + tok})',
  '  au = json.loads(urllib.request.urlopen(req, timeout=4).read().decode("utf-8", "replace"))',
  '  uid = au.get("user_id") or ""',
  '  if uid:',
  '   req2 = urllib.request.Request("https://slack.com/api/users.info?user=" + uid, headers={"Authorization": "Bearer " + tok})',
  '   ui = json.loads(urllib.request.urlopen(req2, timeout=4).read().decode("utf-8", "replace"))',
  '   prof = (ui.get("user") or {}).get("profile") or {}',
  '   url = str(prof.get("image_512") or prof.get("image_192") or "").strip()',
  '   if url.startswith("https://"):',
  '    raw = urllib.request.urlopen(url, timeout=6).read(2 * 1024 * 1024)',
  '    mime = "image/png" if raw[:4] == b"\\x89PNG" else ("image/webp" if raw[:4] == b"RIFF" else "image/jpeg")',
  '    if len(raw) > 64: emit(raw, mime)',
  ' except Exception: pass',
  'sys.stdout.write(json.dumps({"ok": False, "error": "avatar not found"}))',
].join('\n');

export const createDoriAvatarHelper = (runPy) => {
  let cached = { ts: 0, key: '', value: null };
  const fetchDoriAvatar = async (doriInfo) => {
    if (!doriInfo?.detected) return { ok: false, error: 'Direct bot unavailable' };
    const key = String(doriInfo.machine || 'local');
    if (cached.value && cached.key === key && Date.now() - cached.ts < 600000) return cached.value;
    const out = await runPy(doriInfo.machine, FETCH_AVATAR_PY, [], 10000);
    if (!out) return { ok: false, error: 'avatar not found' };
    try {
      const parsed = JSON.parse(out);
      if (parsed?.ok && parsed.b64) {
        const value = { ok: true, mime: parsed.mime || 'image/jpeg', data: Buffer.from(parsed.b64, 'base64') };
        cached = { ts: Date.now(), key, value };
        return value;
      }
      return { ok: false, error: parsed?.error || 'avatar not found' };
    } catch {
      return { ok: false, error: 'invalid avatar payload' };
    }
  };
  return { fetchDoriAvatar };
};
