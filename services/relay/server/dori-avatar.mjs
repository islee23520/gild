const FETCH_CUSTOM_AVATAR_PY = [
  'import base64, json, os, sys',
  'd = os.path.expanduser("~/.dori/assets")',
  'mp = os.path.join(d, "custom-avatar.json")',
  'meta = json.load(open(mp, encoding="utf-8")) if os.path.isfile(mp) else None',
  'ext = (meta or {}).get("ext", "")',
  'ap = os.path.join(d, "custom-avatar" + ext) if ext in (".png", ".jpg", ".webp") else ""',
  'if not ap or not os.path.isfile(ap):',
  ' sys.stdout.write(json.dumps({"ok": False, "error": "custom avatar not set"}))',
  ' sys.exit(0)',
  'raw = open(ap, "rb").read(2 * 1024 * 1024)',
  'mime = (meta or {}).get("mime") or (".png" == ext and "image/png" or (".webp" == ext and "image/webp" or "image/jpeg"))',
  'sys.stdout.write(json.dumps({"ok": True, "version": int((meta or {}).get("version") or 0), "mime": mime, "b64": base64.b64encode(raw).decode("ascii")}))',
].join('\n');

const FETCH_CUSTOM_META_PY = [
  'import json, os, sys',
  'd = os.path.expanduser("~/.dori/assets")',
  'mp = os.path.join(d, "custom-avatar.json")',
  'meta = json.load(open(mp, encoding="utf-8")) if os.path.isfile(mp) else None',
  'ext = (meta or {}).get("ext", "")',
  'ap = os.path.join(d, "custom-avatar" + ext) if ext in (".png", ".jpg", ".webp") else ""',
  'ok = bool(ap and os.path.isfile(ap))',
  'sys.stdout.write(json.dumps({"ok": True, "hasCustom": ok, "version": int((meta or {}).get("version") or 0) if ok else 0}))',
].join('\n');

const WRITE_CUSTOM_AVATAR_PY = [
  'import base64, glob, hashlib, json, os, sys, time',
  'raw = base64.b64decode(sys.argv[1])',
  'if len(raw) < 12 or len(raw) > 2097152: sys.stdout.write(json.dumps({"ok": False, "error": "invalid size"})); sys.exit(0)',
  'if raw[:4] == b"\\x89PNG": ext, mime = ".png", "image/png"',
  'elif raw[:3] == b"\\xff\\xd8\\xff": ext, mime = ".jpg", "image/jpeg"',
  'elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP": ext, mime = ".webp", "image/webp"',
  'else: sys.stdout.write(json.dumps({"ok": False, "error": "unsupported image format"})); sys.exit(0)',
  'd = os.path.expanduser("~/.dori/assets")',
  'os.makedirs(d, exist_ok=True)',
  'for p in glob.glob(os.path.join(d, "custom-avatar.*")):',
  ' if os.path.isfile(p): os.remove(p)',
  'ver = int(time.time() * 1000)',
  'sha = hashlib.sha256(raw).hexdigest()',
  'open(os.path.join(d, "custom-avatar" + ext), "wb").write(raw)',
  'open(os.path.join(d, "custom-avatar.json"), "w", encoding="utf-8").write(json.dumps({"version": ver, "sha256": sha, "ext": ext, "mime": mime}))',
  'sys.stdout.write(json.dumps({"ok": True, "version": ver, "mime": mime, "sha256": sha}))',
].join('\n');

const DELETE_CUSTOM_AVATAR_PY = [
  'import glob, json, os, sys',
  'd = os.path.expanduser("~/.dori/assets")',
  'for p in glob.glob(os.path.join(d, "custom-avatar.*")):',
  ' if os.path.isfile(p): os.remove(p)',
  'sys.stdout.write(json.dumps({"ok": True, "version": 0}))',
].join('\n');

export const createDoriAvatarHelper = (runPy) => {
  let cached = { ts: 0, key: '', value: null };
  const clearCache = () => { cached = { ts: 0, key: '', value: null }; };

  const fetchDoriAvatar = async (doriInfo) => {
    if (!doriInfo?.detected) return { ok: false, error: 'Direct bot unavailable' };
    const key = String(doriInfo.machine || 'local');
    if (cached.value && cached.key === key && Date.now() - cached.ts < 60000) return cached.value;
    const out = await runPy(doriInfo.machine, FETCH_CUSTOM_AVATAR_PY, [], 10000);
    if (!out) return { ok: false, error: 'custom avatar not set' };
    try {
      const parsed = JSON.parse(out);
      if (parsed?.ok && parsed.b64) {
        const value = { ok: true, version: Number(parsed.version || 0), mime: parsed.mime || 'image/png', data: Buffer.from(parsed.b64, 'base64') };
        cached = { ts: Date.now(), key, value };
        return value;
      }
      return { ok: false, error: parsed?.error || 'custom avatar not set' };
    } catch {
      return { ok: false, error: 'invalid avatar payload' };
    }
  };

  const fetchDoriAvatarMeta = async (doriInfo) => {
    if (!doriInfo?.detected) return { ok: true, hasCustom: false, version: 0 };
    const out = await runPy(doriInfo.machine, FETCH_CUSTOM_META_PY, [], 8000);
    try {
      const parsed = JSON.parse(out || '{}');
      return { ok: true, hasCustom: Boolean(parsed?.hasCustom), version: Number(parsed?.version || 0) };
    } catch {
      return { ok: true, hasCustom: false, version: 0 };
    }
  };

  const uploadDoriAvatar = async (doriInfo, rawBase64) => {
    if (!doriInfo?.detected) return { ok: false, error: 'Direct bot unavailable' };
    const clean = String(rawBase64 || '').replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').replace(/\s+/g, '');
    if (!clean || clean.length > 2900000) return { ok: false, error: '2MB 이하 이미지가 필요합니다.' };
    clearCache();
    const out = await runPy(doriInfo.machine, WRITE_CUSTOM_AVATAR_PY, [clean], 15000);
    try {
      const parsed = JSON.parse(out || '{}');
      if (parsed?.ok) return { ok: true, version: Number(parsed.version || Date.now()), mime: parsed.mime || 'image/png' };
      return { ok: false, error: parsed?.error || '업로드 실패' };
    } catch {
      return { ok: false, error: '업로드 응답 오류' };
    }
  };

  const deleteDoriAvatar = async (doriInfo) => {
    if (!doriInfo?.detected) return { ok: false, error: 'Direct bot unavailable' };
    clearCache();
    const out = await runPy(doriInfo.machine, DELETE_CUSTOM_AVATAR_PY, [], 10000);
    try {
      const parsed = JSON.parse(out || '{}');
      return { ok: Boolean(parsed?.ok), version: 0 };
    } catch {
      return { ok: false, error: '초기화 실패' };
    }
  };

  return { fetchDoriAvatar, fetchDoriAvatarMeta, uploadDoriAvatar, deleteDoriAvatar };
};
