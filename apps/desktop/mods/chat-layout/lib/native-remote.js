const sanitizeHost = (raw) => String(raw || '').trim().replace(/[^A-Za-z0-9._:-]/g, '');

export const detectTargetPlatform = (row) => {
  const m = row?.metrics || {};
  const p = String(m.platform || '').toLowerCase();
  if (p === 'darwin' || p === 'windows' || p === 'linux') return p;
  const osStr = String(m.os || '').toLowerCase();
  if (osStr.includes('mac') || osStr.includes('darwin')) return 'darwin';
  if (osStr.includes('win')) return 'windows';
  if (osStr.includes('linux') || osStr.includes('arch') || osStr.includes('ubuntu') || osStr.includes('omarchy')) return 'linux';
  const h = `${row?.name || ''} ${row?.host || ''}`.toLowerCase();
  if (/(?:^|[-_.])win(?:dows|\d*|$)/.test(h)) return 'windows';
  if (/mac|mbp|imac/.test(h)) return 'darwin';
  return 'unknown';
};

export const resolveNativeRemoteTarget = (row) => {
  if (!row || row.isSelf) return null;
  const m = row.metrics || {};
  const plat = detectTargetPlatform(row);
  const rawHost = sanitizeHost(m.tailscaleIp || m.ip || row.host || '');
  const host = rawHost && plat === 'darwin' && !rawHost.includes('.') && !/^\d/.test(rawHost) ? `${rawHost}.local` : rawHost;
  if (!host) return null;
  if (plat === 'darwin') {
    return { kind: 'vnc', label: '화면 공유', tip: `macOS 화면 공유 (vnc://${host})`, host, uri: `vnc://${host}`, platform: plat };
  }
  if (plat === 'windows') {
    return { kind: 'rdp', label: 'RDP', tip: `Windows 원격 데스크톱 (RDP · ${host})`, host, uri: `rdp://full%20address=s:${encodeURIComponent(host)}`, platform: plat };
  }
  if (plat === 'linux' && m.rdpReady) {
    return { kind: 'rdp', label: 'RDP', tip: `Linux RDP (${host})`, host, uri: `rdp://full%20address=s:${encodeURIComponent(host)}`, platform: plat };
  }
  if (plat === 'linux' && m.vncReady) {
    return { kind: 'vnc', label: 'VNC', tip: `VNC 화면 공유 (vnc://${host})`, host, uri: `vnc://${host}`, platform: plat };
  }
  return null;
};

export const buildRdpFileContent = (host) => [
  `full address:s:${sanitizeHost(host)}`,
  'prompt for credentials:i:1',
  'dynamic resolution:i:1',
  'smart sizing:i:1',
  'authentication level:i:2',
  '',
].join('\r\n');

export const launchNativeRemote = async (row, { exec, fs, appHome, notify, platform = 'macos' } = {}) => {
  const target = resolveNativeRemoteTarget(row);
  if (!target || !exec) {
    notify?.({ title: '원격 연결 정보 없음', body: '대상 머신의 IP 또는 호스트 주소를 아직 확인할 수 없습니다.', level: 'warning' });
    return { ok: false, reason: 'no_target' };
  }
  const plat = String(platform || '').toLowerCase();
  try {
    if (target.kind === 'vnc') {
      const cmd = plat === 'macos' ? ['open', [target.uri]] : (plat === 'windows' ? ['cmd', ['/c', 'start', '', target.uri]] : ['xdg-open', [target.uri]]);
      const r = await exec(cmd[0], cmd[1], { timeout: 8000 });
      const ok = r?.code === 0;
      notify?.({ title: ok ? `${target.label} 연결 열기` : `${target.label} 실행 실패`, body: ok ? `${row.label} (${target.uri})` : String(r?.stderr || '클라이언트를 열 수 없습니다.').slice(0, 140), level: ok ? 'info' : 'error' });
      return { ok, target };
    }
    if (plat === 'windows') {
      const r = await exec('mstsc.exe', [`/v:${target.host}`], { timeout: 8000 });
      const ok = r?.code === 0;
      notify?.({ title: ok ? 'RDP 연결 열기' : 'RDP 실행 실패', body: `${row.label} (${target.host})`, level: ok ? 'info' : 'error' });
      return { ok, target };
    }
    if (plat === 'macos') {
      const base = String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');
      const dir = `${base}/data/chat-layout`;
      const rdpPath = `${dir}/remote-session.rdp`;
      await fs?.mkdir?.(dir, { recursive: true }).catch(() => {});
      await fs?.writeFile?.(rdpPath, buildRdpFileContent(target.host));
      let r = await exec('open', ['-a', 'Windows App', rdpPath], { timeout: 8000 }).catch(() => null);
      if (!r || r.code !== 0) r = await exec('open', [rdpPath], { timeout: 8000 }).catch(() => null);
      const ok = r?.code === 0;
      notify?.({ title: ok ? 'RDP 연결 열기 (Windows App)' : 'RDP 앱을 찾을 수 없음', body: ok ? `${row.label} (${target.host})` : 'macOS에 Windows App(또는 RDP 클라이언트)을 설치해 주세요.', level: ok ? 'info' : 'warning' });
      return { ok, target };
    }
    for (const [bin, args] of [
      ['xfreerdp3', [`/v:${target.host}`, '/dynamic-resolution']],
      ['xfreerdp', [`/v:${target.host}`, '/dynamic-resolution']],
      ['wlfreerdp', [`/v:${target.host}`, '/dynamic-resolution']],
      ['remmina', ['-c', `rdp://${target.host}`]],
      ['xdg-open', [target.uri]],
    ]) {
      const r = await exec(bin, args, { timeout: 8000 }).catch(() => null);
      if (r && r.code === 0) {
        notify?.({ title: 'RDP 연결 열기', body: `${row.label} (${target.host})`, level: 'info' });
        return { ok: true, target };
      }
    }
    notify?.({ title: 'RDP 클라이언트 없음', body: `xfreerdp 또는 remmina를 설치해 주세요 (${target.host})`, level: 'warning' });
    return { ok: false, target };
  } catch (err) {
    notify?.({ title: `${target.label} 연결 오류`, body: String(err?.message || err).slice(0, 140), level: 'error' });
    return { ok: false, error: String(err?.message || err) };
  }
};
