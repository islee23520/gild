const READ_DESKTOP_SETTINGS_PY = [
  'import json, os, sys',
  'def app_root():',
  ' if sys.platform == "win32":',
  '  ad = os.environ.get("APPDATA") or os.path.expanduser("~")',
  '  return os.path.join(ad, "herdr-app")',
  ' return os.path.expanduser("~/.config/herdr-app")',
  'def read_j(p):',
  ' if not os.path.isfile(p): return None, 0',
  ' try:',
  '  mt = int(os.path.getmtime(p) * 1000)',
  '  with open(p, encoding="utf-8", errors="replace") as f: return json.load(f), mt',
  ' except Exception: return None, 0',
  'root = app_root()',
  'if not os.path.isdir(root): sys.stdout.write("null"); sys.exit(0)',
  'd = os.path.join(root, "data", "chat-layout")',
  'prefs, prefs_mt = read_j(os.path.join(d, "prefs.json"))',
  'pins, pins_mt = read_j(os.path.join(d, "pinned.json"))',
  'personas, pers_mt = read_j(os.path.join(d, "personas.json"))',
  'sb_st, sb_mt = read_j(os.path.join(d, "sidebar-state.json"))',
  'def_ag, def_mt = read_j(os.path.join(d, "default-agent.json"))',
  'sett, sett_mt = read_j(os.path.join(root, "settings.json"))',
  'ap = sett.get("appearance") if isinstance(sett, dict) else None',
  'out = {"present": True, "prefs": prefs if isinstance(prefs, dict) else {}, "prefsMtime": prefs_mt,',
  ' "pins": pins if isinstance(pins, list) else [], "pinsMtime": pins_mt,',
  ' "personas": personas if isinstance(personas, dict) else {}, "personasMtime": pers_mt,',
  ' "sidebarState": sb_st if isinstance(sb_st, dict) else None, "sidebarMtime": sb_mt,',
  ' "defaultAgent": def_ag if isinstance(def_ag, dict) else None, "defaultAgentMtime": def_mt,',
  ' "appearance": ap if ap in ("dark", "light") else None, "settingsMtime": sett_mt}',
  'sys.stdout.write(json.dumps(out, ensure_ascii=False))',
].join('\n');

const WRITE_DESKTOP_SETTINGS_PY = [
  'import json, os, sys',
  'patch = json.loads(sys.argv[1])',
  'root = os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "herdr-app") if sys.platform == "win32" else os.path.expanduser("~/.config/herdr-app")',
  'if not os.path.isdir(root): sys.stdout.write("skip"); sys.exit(0)',
  'd = os.path.join(root, "data", "chat-layout")',
  'os.makedirs(d, exist_ok=True)',
  'def load_d(p):',
  ' try:',
  '  with open(p, encoding="utf-8") as f: x = json.load(f)',
  '  return x if isinstance(x, dict) else {}',
  ' except Exception: return {}',
  'if "verbose" in patch or "viewMode" in patch:',
  ' pp = os.path.join(d, "prefs.json"); cur = load_d(pp)',
  ' if isinstance(patch.get("verbose"), bool): cur["verbose"] = patch["verbose"]',
  ' if patch.get("viewMode") in ("chat", "terminal"): cur["viewMode"] = patch["viewMode"]',
  ' with open(pp, "w", encoding="utf-8") as f: json.dump(cur, f, ensure_ascii=False, indent=2); f.write("\\n")',
  'if "theme" in patch:',
  ' sp = os.path.join(root, "settings.json"); cur = load_d(sp)',
  ' if patch["theme"] in ("dark", "light"): cur["appearance"] = patch["theme"]',
  ' elif patch["theme"] == "system": cur.pop("appearance", None)',
  ' with open(sp, "w", encoding="utf-8") as f: json.dump(cur, f, ensure_ascii=False, indent=2); f.write("\\n")',
  'if isinstance(patch.get("pins"), list):',
  ' with open(os.path.join(d, "pinned.json"), "w", encoding="utf-8") as f: json.dump(patch["pins"][:30], f, ensure_ascii=False, indent=2); f.write("\\n")',
  'if isinstance(patch.get("sidebarState"), dict):',
  ' with open(os.path.join(d, "sidebar-state.json"), "w", encoding="utf-8") as f: json.dump(patch["sidebarState"], f, ensure_ascii=False, indent=2); f.write("\\n")',
  'if isinstance(patch.get("personaTitle"), dict):',
  ' pt = patch["personaTitle"]; addr = str(pt.get("address") or "").strip()',
  ' if addr:',
  '  pf = os.path.join(d, "personas.json"); cur = load_d(pf); ba = cur.get("byAddress") if isinstance(cur.get("byAddress"), dict) else {}',
  '  ent = ba.get(addr) if isinstance(ba.get(addr), dict) else {}',
  '  t = str(pt.get("title") or "").strip()[:120]',
  '  ent["sessionTitle"] = t; ent["bio"] = t; ent["updatedAt"] = int(pt.get("updatedAt") or 0)',
  '  ba[addr] = ent; cur["version"] = 1; cur["byAddress"] = ba',
  '  with open(pf, "w", encoding="utf-8") as f: json.dump(cur, f, ensure_ascii=False, indent=2); f.write("\\n")',
  'sys.stdout.write("ok")',
].join('\n');

import path from 'node:path';
import { normalizeSidebarState } from './artifact-review.mjs';

export const hashPersonaSeed = (str) => {
  const s = String(str ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
};

const GENERIC_TITLE_RE = /^(?:antigravity|agy|codex|omo|omp|senpi|claude|claude-code|agent|sub-agent|shell|bash|zsh|fish|sh|nu|wsl|pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd(?:\.exe)?|terminal|session|\d+|(?:agent|session|tab)[-_#\s]*\d+|sub\s+of\b.*|resume conversation [0-9a-f-]+|[A-Za-z]:\\.*|\/(?:bin|usr|sbin|opt|System)\/.*|[a-z0-9._-]+@[a-z0-9._-]+:[^\s]*)$/i;
const SHORT_ADDR_RE = /^(?:[a-z0-9._-]+\/)?t[0-9a-z]{1,6}$/i;
const RESUME_UUID_RE = /(?:resume\s+conversation|conversation)\s+[0-9a-f-]{8,}/i;

export const isGenericDesktopLabel = (raw, addr = '') => {
  const s = String(raw || '').trim().replace(/^#+\s*/, '').trim();
  if (!s || s === '~' || s === '/' || s.length <= 1) return true;
  const bare = addr && addr.includes('/') ? addr.slice(addr.indexOf('/') + 1) : addr;
  if (addr && (s === addr || (bare && s === bare))) return true;
  return GENERIC_TITLE_RE.test(s) || SHORT_ADDR_RE.test(s) || RESUME_UUID_RE.test(s);
};

export const cleanNativeSessionTitle = (raw) => {
  const s = String(raw || '').trim().split(/\r?\n/)[0].trim();
  if (!s || s.startsWith('<hc ') || isGenericDesktopLabel(s)) return '';
  return s.slice(0, 84);
};

export const deriveAutoSessionTitle = (tm) => {
  const statusTitle = cleanNativeSessionTitle(tm?.statusTitle);
  if (statusTitle) return statusTitle;
  const raw = String(tm?.title || '').trim()
    .replace(/^Antigravity CLI\s*[·\-:]\s*/i, '')
    .replace(/^Resume conversation\s+[0-9a-f-]{6,}\s*[·\-:]?\s*/i, '')
    .trim();
  if (raw && !isGenericDesktopLabel(raw, tm?.address)) return raw.slice(0, 84);
  const tab = cleanLabelPart(tm?.tabLabel);
  if (tab && !isGenericDesktopLabel(tab, tm?.address)) return tab.slice(0, 64);
  return '';
};

const cleanLabelPart = (v) => String(v || '').trim().replace(/^#+\s*/, '').trim();
const pickSpecificLabel = (v, addr = '') => {
  const s = cleanLabelPart(v);
  return (s && !isGenericDesktopLabel(s, addr)) ? s : '';
};

const safeSliceTrim = (str, maxLen) => String(str || '').slice(0, maxLen).replace(/[\uD800-\uDBFF]$/, '').trimEnd();

const withSuffixCap = (base, suffix, maxLen = 36) => {
  const suf = String(suffix || '');
  const prefix = safeSliceTrim(base, Math.max(1, maxLen - suf.length));
  return `${prefix}${suf}`;
};

const claimUniqueDisplayName = (base, runtime = 'Session', usedNames = null) => {
  const cleanBase = safeSliceTrim(cleanLabelPart(base || runtime || 'Session'), 32) || 'Session';
  const take = (cand) => {
    if (usedNames instanceof Set) { if (usedNames.has(cand.toLowerCase())) return null; usedNames.add(cand.toLowerCase()); }
    return cand;
  };
  const rt = String(runtime || '').trim();
  return take(cleanBase) || (rt && rt.toLowerCase() !== cleanBase.toLowerCase() ? take(withSuffixCap(cleanBase, ` · ${rt}`)) : null) || (() => {
    for (let k = 2; ; k += 1) { const c = take(withSuffixCap(cleanBase, ` #${k}`)); if (c) return c; }
  })();
};

export const derivePlainProjectName = (tm, runtime = 'Session', usedNames = null) => {
  const addr = String(tm?.address || '').trim();
  const cwdBase = cleanLabelPart(path.basename(String(tm?.cwd || '').replace(/[\\/]+$/, '')));
  const tab = pickSpecificLabel(tm?.tabLabel, addr);
  const ws = pickSpecificLabel(tm?.workspace || tm?.spaceName, addr);
  const base = (tab || ws || pickSpecificLabel(cwdBase, addr) || pickSpecificLabel(tm?.name, addr) || runtime || 'Session').slice(0, 32);
  return claimUniqueDisplayName(base, runtime, usedNames);
};

export const resolveDesktopPersona = (tm, personasByAddress = {}, usedNames = null, nativeTitles = null) => {
  const addr = String(tm?.address || '').trim();
  const bare = addr.includes('/') ? addr.slice(addr.indexOf('/') + 1) : addr;
  const ov = personasByAddress?.[addr] || personasByAddress?.[bare] || null;
  const prov = String(tm?.provider || 'generic').toLowerCase();
  const runtime = prov === 'agy' ? 'AGY' : prov === 'codex' ? 'Codex' : prov === 'claude' ? 'Claude' : prov === 'omo' ? 'OmO' : 'Session';
  const wsLow = cleanLabelPart(tm?.workspace || tm?.spaceName).toLowerCase();
  const tabRaw = pickSpecificLabel(tm?.tabLabel, addr);
  const explicitTabName = tabRaw && tabRaw.toLowerCase() !== wsLow ? tabRaw.slice(0, 36) : '';
  const customName = typeof ov?.displayName === 'string' ? cleanLabelPart(ov.displayName).slice(0, 36) : '';
  const preferredName = explicitTabName || customName;
  const displayName = preferredName
    ? claimUniqueDisplayName(preferredName, runtime, usedNames)
    : derivePlainProjectName(tm, runtime, usedNames);
  const role = (typeof ov?.role === 'string' && ov.role.trim()) ? ov.role.trim().slice(0, 32) : runtime;
  const customTitle = String(ov?.sessionTitle || ov?.bio || '').trim().slice(0, 84);
  const nativeRaw = nativeTitles ? (nativeTitles[addr] || '') : '';
  const nativeTitle = cleanNativeSessionTitle(nativeRaw);
  const sessionTitle = customTitle || nativeTitle || deriveAutoSessionTitle(tm);
  return { displayName, role, runtime, sessionTitle, isCustomTitle: Boolean(customTitle) };
};

export const mergeDesktopSnapshots = (snapshots, localPrefs = {}) => {
  const out = {
    theme: localPrefs.theme || 'system',
    verbose: typeof localPrefs.verbose === 'boolean' ? localPrefs.verbose : true,
    viewMode: localPrefs.viewMode === 'terminal' ? 'terminal' : 'chat',
    defaultAgent: localPrefs.defaultAgent ?? null,
    mainAgentIcon: localPrefs.mainAgentIcon || 'default',
    pins: Array.isArray(localPrefs.pins) ? [...localPrefs.pins] : [],
    personas: localPrefs.personas && typeof localPrefs.personas === 'object' ? { ...localPrefs.personas } : {},
    sidebarState: normalizeSidebarState(localPrefs.sidebarState),
    sources: [],
    syncedAt: Number(localPrefs.updatedAt || 0),
  };
  let bestPrefsMt = Number(localPrefs.updatedAt || 0);
  let bestThemeMt = Number(localPrefs.updatedAt || 0);
  let bestSidebarMt = Number(localPrefs.sidebarUpdatedAt || localPrefs.updatedAt || 0);
  let bestPinsMt = Number(localPrefs.pinsUpdatedAt || 0);
  let bestDefMt = 0;
  const pinMap = new Map();
  for (const p of out.pins) if (p?.key) pinMap.set(p.key, p);

  for (const snap of (snapshots || [])) {
    if (!snap || !snap.present) continue;
    out.sources.push(snap.host || 'local');
    const pMt = Number(snap.prefsMtime || 0);
    if (pMt > bestPrefsMt) {
      bestPrefsMt = pMt;
      if (typeof snap.prefs?.verbose === 'boolean') out.verbose = snap.prefs.verbose;
      if (snap.prefs?.viewMode === 'chat' || snap.prefs?.viewMode === 'terminal') out.viewMode = snap.prefs.viewMode;
    }
    const sMt = Number(snap.settingsMtime || 0);
    if (sMt > bestThemeMt && (snap.appearance === 'dark' || snap.appearance === 'light')) {
      bestThemeMt = sMt;
      out.theme = snap.appearance;
    }
    const dMt = Number(snap.defaultAgentMtime || 0);
    if (snap.defaultAgent && dMt >= bestDefMt) {
      bestDefMt = dMt;
      out.defaultAgent = snap.defaultAgent;
    }
    const pinMt = Number(snap.pinsMtime || 0);
    if (bestPinsMt === 0 || pinMt > bestPinsMt) {
      for (const pin of (Array.isArray(snap.pins) ? snap.pins : [])) {
        const id = String(pin?.id || '').trim();
        const kind = pin?.kind === 'space' ? 'space' : (pin?.kind === 'item' ? 'item' : '');
        const key = pin?.key || (kind && id ? `${kind}:${id}` : '');
        if (!key || id.startsWith('dori://') || id.startsWith('room://')) continue;
        if (!pinMap.has(key)) pinMap.set(key, { key, kind, id, label: String(pin.label || id), machine: pin.machine || null, spaceName: String(pin.spaceName || '') });
      }
    }
    const byAddr = snap.personas?.byAddress && typeof snap.personas.byAddress === 'object' ? snap.personas.byAddress : {};
    for (const [addr, entry] of Object.entries(byAddr)) {
      if (!addr || !entry || typeof entry !== 'object') continue;
      const prev = out.personas[addr];
      if (!prev || Number(entry.updatedAt || 0) >= Number(prev.updatedAt || 0)) out.personas[addr] = entry;
    }
    const sbMt = Number(snap.sidebarMtime || 0);
    if (snap.sidebarState && sbMt > bestSidebarMt) {
      bestSidebarMt = sbMt;
      out.sidebarState = normalizeSidebarState(snap.sidebarState);
    }
    out.syncedAt = Math.max(out.syncedAt, pMt, sMt, sbMt, Number(snap.pinsMtime || 0), Number(snap.personasMtime || 0), dMt);
  }
  out.pins = [...pinMap.values()].slice(0, 30);
  return out;
};

export const isTerminalPinned = (tm, pins = []) => {
  if (!tm || !Array.isArray(pins) || pins.length === 0) return false;
  const addr = String(tm.address || '');
  const bare = addr.includes('/') ? addr.slice(addr.indexOf('/') + 1) : addr;
  const ws = String(tm.workspace || '').toLowerCase();
  return pins.some((p) => {
    if (!p) return false;
    if (p.kind === 'item') return p.id === addr || (bare && p.id === bare);
    if (p.kind === 'space' && ws) return String(p.spaceName || p.label || '').toLowerCase() === ws && (!p.machine || !tm.machine || p.machine === tm.machine);
    return false;
  });
};

export const createDesktopSync = (runPy) => {
  let cache = { ts: 0, snapshots: [] };

  const collectDesktopSnapshots = async (machines, force = false) => {
    if (!force && Date.now() - cache.ts < 15000) return cache.snapshots;
    const targets = [
      { name: null, label: 'local' },
      ...(Array.isArray(machines) ? machines : [])
        .filter((m) => m?.name && m.status !== 'unavailable' && m.status !== 'offline')
        .map((m) => ({ name: m.name, label: m.name })),
    ];
    const results = await Promise.all(targets.map(async (t) => {
      try {
        const raw = await runPy(t.name, READ_DESKTOP_SETTINGS_PY, [], 6000);
        if (!raw || raw === 'null') return null;
        const parsed = JSON.parse(raw);
        return parsed?.present ? { ...parsed, host: t.label } : null;
      } catch {
        return null;
      }
    }));
    cache = { ts: Date.now(), snapshots: results.filter(Boolean) };
    return cache.snapshots;
  };

  const pushPrefsToDesktop = async (machines, patch) => {
    if (!patch || typeof patch !== 'object') return;
    const syncPatch = {};
    if (typeof patch.verbose === 'boolean') syncPatch.verbose = patch.verbose;
    if (patch.viewMode === 'chat' || patch.viewMode === 'terminal') syncPatch.viewMode = patch.viewMode;
    if (['system', 'dark', 'light'].includes(patch.theme)) syncPatch.theme = patch.theme;
    if (Array.isArray(patch.pins)) syncPatch.pins = patch.pins;
    if (patch.sidebarState && typeof patch.sidebarState === 'object') syncPatch.sidebarState = normalizeSidebarState(patch.sidebarState);
    if (patch.personaTitle && typeof patch.personaTitle === 'object') syncPatch.personaTitle = patch.personaTitle;
    if (Object.keys(syncPatch).length === 0) return;
    const payload = JSON.stringify(syncPatch);
    const hosts = new Set([null, ...(cache.snapshots || []).map((s) => (s.host === 'local' ? null : s.host))]);
    for (const m of (Array.isArray(machines) ? machines : [])) {
      if (m?.name && m.status !== 'unavailable' && m.status !== 'offline') hosts.add(m.name);
    }
    await Promise.all([...hosts].map((h) => runPy(h, WRITE_DESKTOP_SETTINGS_PY, [payload], 6000).catch(() => '')));
    cache.ts = 0;
  };

  return { collectDesktopSnapshots, pushPrefsToDesktop };
};
