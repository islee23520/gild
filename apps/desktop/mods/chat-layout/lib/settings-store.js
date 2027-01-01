import * as fs from 'fs/promises';
import { appHome, checking, exec, layout, machines, notify, readTextFile, run, setShared, shared, writeTextFile } from 'herdr';
import { APPEARANCE_KEY, COMPOSER_EXPANDED_KEY, NOTIFICATIONS_KEY, SOUNDS_KEY, VERBOSE_KEY, VIEW_MODE_KEY, resolveVerboseMode, resolveViewMode } from './channels.js';
import { GLASS_MODE_KEY, normalizeGlassMode, patchLayoutTreeForGlass } from './glass-mode.js';
import { LOCALE_KEY, normalizeLocale, tr } from './i18n.js';
import { isWindowsTarget } from './py-transport.js';

const prefsFilePath = () => `${appHome().replace(/[\\/]+$/, '')}/data/chat-layout/prefs.json`;

const readPrefsObject = async () => {
  try {
    const raw = await readTextFile(prefsFilePath());
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const savePrefsPatch = (patch, cx) => {
  if (checking() || !cx?.spawn) return;
  cx.spawn(async () => {
    try {
      const cur = await readPrefsObject();
      const next = { ...cur, ...patch };
      const dir = `${appHome().replace(/[\\/]+$/, '')}/data/chat-layout`;
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(prefsFilePath(), JSON.stringify(next, null, 2) + '\n', 'utf8');
    } catch {
      return;
    }
  });
};

const _prefCache = {};
const cachedPref = (k, ttl, readFn) => {
  if (typeof checking === 'function' && checking()) return readFn();
  const now = Date.now(), hit = _prefCache[k];
  if (hit && (now - hit.at) < ttl) return hit.val;
  const val = readFn();
  _prefCache[k] = { at: now, val };
  return val;
};
const setPrefCache = (k, val) => { _prefCache[k] = { at: Date.now(), val }; };

export const isVerboseOn = () => cachedPref('verbose', 1500, () => resolveVerboseMode(shared(VERBOSE_KEY)));
export const isComposerExpanded = () => cachedPref('composerExpanded', 1500, () => shared(COMPOSER_EXPANDED_KEY) === true);
export const setComposerExpanded = (on, cx) => { const next = Boolean(on); setPrefCache('composerExpanded', next); setShared(COMPOSER_EXPANDED_KEY, next); cx?.notify?.(); savePrefsPatch({ composerExpanded: next }, cx); return next; };
export const isNotificationsOn = () => cachedPref('notif', 1500, () => shared(NOTIFICATIONS_KEY) !== false);
export const isSoundsOn = () => cachedPref('sounds', 1500, () => shared(SOUNDS_KEY) !== false);
export const getGlassMode = () => normalizeGlassMode(shared(GLASS_MODE_KEY), layout?.()?.window_blur ? 'medium' : 'off');
export const getLocalePref = () => cachedPref('locale', 1500, () => normalizeLocale(shared(LOCALE_KEY)));
export const tStr = (key, vars = null) => tr(key, vars, getLocalePref());
export const setLocalePref = (loc, cx) => {
  const next = normalizeLocale(loc);
  setPrefCache('locale', next);
  setShared(LOCALE_KEY, next);
  cx?.notify?.();
  savePrefsPatch({ locale: next }, cx);
  return next;
};

export const setGlassMode = (mode, cx) => {
  const next = normalizeGlassMode(mode, 'off');
  setShared(GLASS_MODE_KEY, next);
  const curTree = typeof layout === 'function' ? layout() : null;
  const patched = patchLayoutTreeForGlass(curTree, next);
  if (patched && typeof run === 'function') run('layout.set', { layout: patched });
  cx?.notify?.();
  savePrefsPatch({ glassMode: next }, cx);
  return next;
};

export const getGlobalViewMode = () => cachedPref('viewMode', 800, () => resolveViewMode(shared(VIEW_MODE_KEY)));

export const setGlobalViewMode = (mode, cx) => {
  const next = resolveViewMode(mode);
  setPrefCache('viewMode', next);
  setShared(VIEW_MODE_KEY, next);
  cx?.notify?.();
  savePrefsPatch({ viewMode: next }, cx);
  return next;
};

export const hydrateChatPrefs = async () => {
  if (checking()) return;
  const parsed = await readPrefsObject();
  if (typeof parsed.verbose === 'boolean' && typeof shared(VERBOSE_KEY) !== 'boolean') {
    setShared(VERBOSE_KEY, parsed.verbose);
  }
  if (typeof parsed.composerExpanded === 'boolean' && typeof shared(COMPOSER_EXPANDED_KEY) !== 'boolean') {
    setPrefCache('composerExpanded', parsed.composerExpanded);
    setShared(COMPOSER_EXPANDED_KEY, parsed.composerExpanded);
  }
  if (typeof parsed.notificationsEnabled === 'boolean' && typeof shared(NOTIFICATIONS_KEY) !== 'boolean') {
    setPrefCache('notif', parsed.notificationsEnabled);
    setShared(NOTIFICATIONS_KEY, parsed.notificationsEnabled);
  }
  if ((parsed.viewMode === 'chat' || parsed.viewMode === 'split' || parsed.viewMode === 'terminal') && typeof shared(VIEW_MODE_KEY) !== 'string') {
    setShared(VIEW_MODE_KEY, parsed.viewMode);
  }
  if (typeof shared(GLASS_MODE_KEY) !== 'string') {
    const defGlass = (typeof layout === 'function' && layout()?.window_blur) ? 'medium' : 'off';
    const nextGlass = normalizeGlassMode(parsed.glassMode, defGlass);
    setShared(GLASS_MODE_KEY, nextGlass);
    if (typeof layout === 'function' && typeof run === 'function') {
      const curTree = layout();
      const patched = patchLayoutTreeForGlass(curTree, nextGlass);
      if (curTree && patched && JSON.stringify(patched) !== JSON.stringify(curTree)) {
        run('layout.set', { layout: patched });
      }
    }
  }
  if (typeof parsed.locale === 'string' && typeof shared(LOCALE_KEY) !== 'string') {
    setShared(LOCALE_KEY, normalizeLocale(parsed.locale));
  }
  const st = await readSettingsState().catch(() => null);
  if (st && !st.broken) { const sOn = st.person?.sounds?.enabled !== false; setPrefCache('sounds', sOn); setShared(SOUNDS_KEY, sOn); }
};

export const hydrateVerboseMode = hydrateChatPrefs;

export const toggleVerboseMode = (cx) => {
  const next = !isVerboseOn();
  setPrefCache('verbose', next);
  setShared(VERBOSE_KEY, next);
  cx?.notify?.();
  savePrefsPatch({ verbose: next }, cx);
  return next;
};

const syncPrefsFlagToFleet = async (key, targetOn) => {
  const list = (typeof machines === 'function' ? machines() : []) || [];
  const valPy = targetOn ? 'True' : 'False';
  const valPs = targetOn ? '$true' : '$false';
  const pyCode = `import json,pathlib;p=pathlib.Path.home()/".config/herdr-app/data/chat-layout/prefs.json";p.parent.mkdir(parents=True,exist_ok=True);d=json.loads(p.read_text()) if p.is_file() else {};d["${key}"]=${valPy};p.write_text(json.dumps(d,indent=2)+"\\n")`;
  const psCode = `$p="$env:USERPROFILE\\.config\\herdr-app\\data\\chat-layout\\prefs.json";$dir=Split-Path $p;if(-not (Test-Path $dir)){New-Item -ItemType Directory -Force -Path $dir|Out-Null};$j=if(Test-Path $p){Get-Content $p -Raw|ConvertFrom-Json}else{[pscustomobject]@{}};if($j.PSObject.Properties["${key}"]){$j.${key}=${valPs}}else{$j|Add-Member -NotePropertyName ${key} -NotePropertyValue ${valPs}};[System.IO.File]::WriteAllText($p,($j|ConvertTo-Json -Depth 10)+"\`n",(New-Object System.Text.UTF8Encoding $false))`;
  for (const m of list) {
    if (!m?.name || m.local || m.state !== 'connected') continue;
    const isWin = isWindowsTarget(m.name) || String(m.os || m.platform || '').toLowerCase().includes('win');
    const argv = isWin
      ? ['exec', '--on', m.name, '--', 'powershell', '-NoProfile', '-Command', psCode]
      : ['exec', '--on', m.name, '--', 'python3', '-B', '-c', pyCode];
    try { await exec('hc', argv); } catch {}
  }
};

export const setNotificationsMode = (targetOn, cx) => {
  const next = Boolean(targetOn);
  setPrefCache('notif', next);
  setShared(NOTIFICATIONS_KEY, next);
  cx?.notify?.();
  savePrefsPatch({ notificationsEnabled: next }, cx);
  syncPrefsFlagToFleet('notificationsEnabled', next).catch(() => {});
  return next;
};

export const toggleNotificationsMode = (cx) => setNotificationsMode(!isNotificationsOn(), cx);

const syncSoundsToFleet = async (targetOn) => {
  const list = (typeof machines === 'function' ? machines() : []) || [];
  const valPy = targetOn ? 'True' : 'False';
  const valPs = targetOn ? '$true' : '$false';
  const pyCode = `import json,pathlib;p=pathlib.Path.home()/".config/herdr-app/settings.json";p.is_file() and (lambda d:p.write_text(json.dumps({**d,"sounds":{**(d.get("sounds") if isinstance(d.get("sounds"),dict) else {}),"enabled":${valPy}}},indent=2)+"\\n"))(json.loads(p.read_text()))`;
  const psCode = `$p="$env:USERPROFILE\\.config\\herdr-app\\settings.json";if(Test-Path $p){$j=Get-Content $p -Raw|ConvertFrom-Json;if(-not $j.sounds){$j|Add-Member -NotePropertyName sounds -NotePropertyValue ([pscustomobject]@{enabled=${valPs}})}else{$j.sounds.enabled=${valPs}};[System.IO.File]::WriteAllText($p,($j|ConvertTo-Json -Depth 10)+"\`n",(New-Object System.Text.UTF8Encoding $false))}`;
  for (const m of list) {
    if (!m?.name || m.local || m.state !== 'connected') continue;
    const isWin = isWindowsTarget(m.name) || String(m.os || m.platform || '').toLowerCase().includes('win');
    const argv = isWin
      ? ['exec', '--on', m.name, '--', 'powershell', '-NoProfile', '-Command', psCode]
      : ['exec', '--on', m.name, '--', 'python3', '-B', '-c', pyCode];
    try { await exec('hc', argv); } catch {}
  }
};

export const setSoundsCAS = (targetOn, cx) => {
  if (checking()) return;
  const nextVal = Boolean(targetOn);
  setPrefCache('sounds', nextVal);
  setShared(SOUNDS_KEY, nextVal);
  cx?.notify?.();
  cx?.spawn?.(async (nextCx) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const snap = await readSettingsState().catch(() => null);
      if (!snap || snap.broken) return;
      const next = JSON.parse(JSON.stringify(snap.person));
      next.sounds = { ...(next.sounds && typeof next.sounds === 'object' ? next.sounds : {}), enabled: nextVal };
      try {
        await writeTextFile(settingsFilePath(), JSON.stringify(next, null, 2) + '\n', snap.raw);
        setShared(SOUNDS_KEY, nextVal);
        syncSoundsToFleet(nextVal).catch(() => {});
        nextCx?.notify?.();
        return;
      } catch {
        // retry CAS
      }
    }
  });
};

export const toggleSoundsCAS = (cx) => setSoundsCAS(!isSoundsOn(), cx);

export const setAllAlertsCAS = (targetOn, cx) => {
  setNotificationsMode(targetOn, cx);
  setSoundsCAS(targetOn, cx);
};

export const settingsFilePath = () => `${appHome().replace(/[\\/]+$/, '')}/settings.json`;

export const readSettingsState = async () => {
  const raw = await readTextFile(settingsFilePath());
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    const broken = !parsed || typeof parsed !== 'object' || Array.isArray(parsed);
    return { raw, person: broken ? {} : parsed, broken };
  } catch (err) {
    if (err instanceof SyntaxError) return { raw, person: {}, broken: true };
    throw err;
  }
};

export const syncAppearanceShared = (person) => {
  const mode = person?.appearance ?? null;
  setShared(APPEARANCE_KEY, mode === 'light' || mode === 'dark' ? mode : 'system');
  const sOn = person?.sounds?.enabled !== false;
  setPrefCache('sounds', sOn);
  setShared(SOUNDS_KEY, sOn);
};

export const saveAppearanceCAS = async (mode) => {
  if (checking()) return null;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let snap;
    let next;
    try {
      snap = await readSettingsState();
      if (snap.broken) {
        notify({ title: 'settings.json 오류', body: '파일을 먼저 수정하세요.', level: 'error' });
        return null;
      }
      next = JSON.parse(JSON.stringify(snap.person));
      if (mode === null) delete next.appearance;
      else next.appearance = mode;
    } catch (err) {
      notify({ title: 'settings.json 읽기 실패', body: String(err?.message || err), level: 'error' });
      return null;
    }
    try {
      await writeTextFile(settingsFilePath(), JSON.stringify(next, null, 2) + '\n', snap.raw);
      syncAppearanceShared(next);
      return next;
    } catch (err) {
      lastErr = err;
    }
  }
  notify({ title: 'Appearance 저장 실패', body: String(lastErr?.message || lastErr || 'write failed'), level: 'error' });
  return null;
};
