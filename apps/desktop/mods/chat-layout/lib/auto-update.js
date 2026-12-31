export const UPDATE_STATE_KEY = 'chat-layout.update-state';
const CHECK_DELAY_MS = 10_000;
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

export const parseSemver = (raw) => {
  const m = String(raw || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

export const isNewerSemver = (remote, current) => {
  const a = parseSemver(remote), b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
};

export const parseLatestTagFromLsRemote = (stdout) => {
  let bestScoped = '', bestLegacy = '';
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    const sm = /refs\/tags\/desktop-v(\d+\.\d+\.\d+)(?:\^\{\})?$/.exec(trimmed);
    if (sm && (!bestScoped || isNewerSemver(sm[1], bestScoped))) bestScoped = sm[1];
    const lm = /refs\/tags\/(v?\d+\.\d+\.\d+)(?:\^\{\})?$/.exec(trimmed);
    if (lm && (!bestLegacy || isNewerSemver(lm[1], bestLegacy))) bestLegacy = lm[1].replace(/^v/i, '');
  }
  return bestScoped || bestLegacy;
};

export const readUpdateConfig = async ({ appHome, readTextFile }) => {
  const base = { currentVersion: '', relayUrl: '', repoDir: '', autoApply: true, disabled: false };
  try {
    const modRaw = await readTextFile(`${appHome()}/mods/chat-layout/mod.json`);
    base.currentVersion = String(JSON.parse(modRaw || '{}')?.version || '').trim();
  } catch {}
  try {
    const cfgRaw = await readTextFile(`${appHome()}/chat-layout-update.json`);
    const cfg = JSON.parse(cfgRaw || '{}');
    if (cfg && typeof cfg === 'object') {
      if (typeof cfg.relayUrl === 'string') base.relayUrl = cfg.relayUrl.trim().replace(/\/+$/, '');
      if (typeof cfg.repoDir === 'string') base.repoDir = cfg.repoDir.trim();
      if (typeof cfg.autoApply === 'boolean') base.autoApply = cfg.autoApply;
      if (typeof cfg.disabled === 'boolean') base.disabled = cfg.disabled;
    }
  } catch {}
  return base;
};

export const checkDesktopUpdate = async (deps) => {
  const { exec, appHome, readTextFile, setShared, shared, run, isWin = false } = deps;
  const cfg = await readUpdateConfig({ appHome, readTextFile });
  if (cfg.disabled || !cfg.currentVersion) return { checked: false, available: false };
  let latest = '', desktopTgz = false, desktopSha = '';
  if (cfg.relayUrl) {
    try {
      const r = await exec('curl', ['-fsSL', '--max-time', '6', `${cfg.relayUrl}/api/health`]);
      const h = JSON.parse(String(r?.stdout || '{}'));
      latest = String(h?.desktopVersion || '').trim().replace(/^v/i, '');
      desktopTgz = Boolean(h?.desktopAvailable);
      desktopSha = String(h?.desktopSha256 || '').trim().toLowerCase();
    } catch {}
  }
  if (!latest && cfg.repoDir) {
    try {
      const r = await exec('git', ['-C', cfg.repoDir, 'ls-remote', '--tags', 'origin']);
      latest = parseLatestTagFromLsRemote(r?.stdout || '');
    } catch {}
  }
  const available = Boolean(latest && isNewerSemver(latest, cfg.currentVersion));
  const next = {
    ...(shared?.(UPDATE_STATE_KEY) || {}),
    currentVersion: cfg.currentVersion,
    latestVersion: latest || cfg.currentVersion,
    available,
    desktopTgz,
    desktopSha,
    relayUrl: cfg.relayUrl,
    repoDir: cfg.repoDir,
    checkedAt: Date.now(),
    updating: false,
  };
  setShared?.(UPDATE_STATE_KEY, next);
  if (available && cfg.autoApply) {
    await applyDesktopUpdate({ ...deps, state: next, isWin });
  }
  return { checked: true, available, currentVersion: cfg.currentVersion, latestVersion: latest };
};

export const applyDesktopUpdate = async ({ exec, appHome, shared, setShared, run, notify, state = null, isWin = false }) => {
  const cur = state || shared?.(UPDATE_STATE_KEY) || {};
  if (cur.updating) return { ok: false, reason: 'busy' };
  setShared?.(UPDATE_STATE_KEY, { ...cur, updating: true, error: '' });
  try {
    let r = null;
    if (cur.relayUrl && cur.desktopTgz && typeof appHome === 'function') {
      const modDir = `${String(appHome()).replace(/[\\/]+$/, '')}/mods/chat-layout`;
      const tgzUrl = `${cur.relayUrl}/download/gild-desktop.tgz?v=${encodeURIComponent(cur.latestVersion || '')}`;
      const sha = /^[0-9a-f]{64}$/i.test(cur.desktopSha || '') ? cur.desktopSha.toLowerCase() : '';
      r = isWin
        ? await exec('powershell', ['-NoProfile', '-Command', `$t=Join-Path $env:TEMP 'gild-desktop.tgz'; $s=Join-Path $env:TEMP ('gild-upd-'+[guid]::NewGuid().ToString('N')); Invoke-WebRequest -UseBasicParsing -Uri '${tgzUrl}' -OutFile $t; ${sha ? `if((Get-FileHash $t -Algorithm SHA256).Hash.ToLower() -ne '${sha}'){Remove-Item $t -Force; exit 9}; ` : ''}New-Item -ItemType Directory -Force -Path $s,'${modDir}'|Out-Null; tar -xzf $t -C $s; $src=if(Test-Path (Join-Path $s 'mods\\chat-layout')){(Join-Path $s 'mods\\chat-layout')}else{$s}; Copy-Item -Path (Join-Path $src '*') -Destination '${modDir}' -Recurse -Force; Remove-Item $t,$s -Recurse -Force -ErrorAction SilentlyContinue; $m=Join-Path '${modDir}' 'main.js'; if(Test-Path $m){(Get-Item $m).LastWriteTime=Get-Date}`])
        : await exec('bash', ['-lc', `set -e; t=$(mktemp); s=$(mktemp -d); trap 'rm -rf "$t" "$s"' EXIT; curl -fsSL '${tgzUrl}' -o "$t"; ${sha ? `got=$(shasum -a 256 "$t" 2>/dev/null | awk '{print $1}' || sha256sum "$t" | awk '{print $1}'); [ "$got" = "${sha}" ]; ` : ''}tar -xzf "$t" -C "$s"; src="$s"; [ -d "$s/mods/chat-layout" ] && src="$s/mods/chat-layout"; mkdir -p '${modDir}' && cp -R "$src"/. '${modDir}/' && touch '${modDir}/main.js'`]);
    } else if (cur.repoDir) {
      await exec('git', ['-C', cur.repoDir, 'pull', '--ff-only']);
      const py = isWin ? 'python' : 'python3';
      const base = cur.repoDir.replace(/[\\/]+$/, '');
      r = await exec(py, ['-B', `${base}/install.py`, '--json']);
      if (!r || (r.code !== 0 && r.status !== 0 && r.ok !== true)) {
        r = await exec(py, ['-B', `${base}/apps/desktop/install.py`, '--json']);
      }
    } else if (cur.relayUrl) {
      r = isWin
        ? await exec('powershell', ['-NoProfile', '-Command', `irm '${cur.relayUrl}/install.ps1' | iex`])
        : await exec('bash', ['-lc', `curl -fsSL '${cur.relayUrl}/install.sh' | bash -s -- --relay '${cur.relayUrl}' --no-login`]);
    } else {
      setShared?.(UPDATE_STATE_KEY, { ...cur, updating: false });
      return { ok: false, reason: 'no-source' };
    }
    const ok = r && (r.code === 0 || r.status === 0 || r.ok === true);
    setShared?.(UPDATE_STATE_KEY, {
      ...cur,
      updating: false,
      available: !ok,
      updated: Boolean(ok),
      currentVersion: ok ? (cur.latestVersion || cur.currentVersion) : cur.currentVersion,
      error: ok ? '' : String(r?.stderr || 'update_failed').slice(0, 120),
    });
    if (ok) {
      notify?.(`Gild 데스크톱 v${cur.latestVersion} 자동 업데이트 완료`);
      run?.('layout.switch', { name: 'terminals' });
      run?.('layout.switch', { name: 'chat' });
    }
    return { ok: Boolean(ok) };
  } catch (err) {
    setShared?.(UPDATE_STATE_KEY, { ...cur, updating: false, error: String(err?.message || err).slice(0, 120) });
    return { ok: false, error: String(err?.message || err) };
  }
};

export const startAutoUpdateLoop = (view, cx, deps) => {
  if (!view || !cx || deps.checking?.() || view._autoUpdateStarted) return;
  view._autoUpdateStarted = true;
  const tick = () => {
    if (deps.visible && !deps.visible()) return;
    cx.spawn(async () => { await checkDesktopUpdate(deps).catch(() => {}); });
  };
  cx.timer?.after?.(CHECK_DELAY_MS, tick);
  cx.timer?.every?.(CHECK_INTERVAL_MS, tick);
};
