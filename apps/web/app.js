(() => {
  const isHttp = window.location.protocol.startsWith('http');
  const origin = isHttp
    ? window.location.origin.replace(/\/+$/, '')
    : 'https://gild.example';
  const WEB_HDRS = { 'content-type': 'application/json', 'x-requested-with': 'gild-web' };

  const isSafeHttpsUrl = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return false;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const cmdUnix = document.getElementById('cmd-unix');
  const cmdWin = document.getElementById('cmd-windows');
  if (cmdUnix) cmdUnix.textContent = `curl -fsSL ${origin}/install.sh | bash`;
  if (cmdWin) cmdWin.textContent = `irm ${origin}/install.ps1 | iex`;

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.os;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.os === target;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      document.querySelectorAll('.installer-body').forEach((panel) => {
        panel.classList.toggle('is-hidden', panel.dataset.panel !== target);
      });
    });
  });

  document.querySelectorAll('.preview-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.preview || 'both';
      const stage = document.getElementById('preview-stage');
      document.querySelectorAll('.preview-tab').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (stage) {
        stage.classList.remove('mode-both', 'mode-desktop', 'mode-mobile');
        stage.classList.add(`mode-${mode}`);
      }
    });
  });

  const previewStage = document.getElementById('preview-stage');
  const themeButtons = Array.from(document.querySelectorAll('.theme-pill[data-theme]'));
  const themeAutoBtn = document.getElementById('theme-auto-btn');
  const mockThemeName = document.getElementById('mock-theme-name');
  let themeAutoTimer = null;

  const applyPreviewTheme = (themeId) => {
    if (!previewStage || !themeId) return;
    previewStage.setAttribute('data-theme', themeId);
    themeButtons.forEach((b) => {
      const active = b.dataset.theme === themeId;
      b.classList.toggle('is-active', active);
      if (active && mockThemeName) mockThemeName.textContent = b.dataset.label || themeId;
    });
  };

  const stopThemeAuto = () => {
    if (themeAutoTimer) { clearInterval(themeAutoTimer); themeAutoTimer = null; }
    if (themeAutoBtn) {
      themeAutoBtn.classList.remove('is-active');
      themeAutoBtn.setAttribute('aria-pressed', 'false');
    }
  };

  themeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      stopThemeAuto();
      applyPreviewTheme(btn.dataset.theme);
    });
  });

  themeAutoBtn?.addEventListener('click', () => {
    if (themeAutoTimer) { stopThemeAuto(); return; }
    themeAutoBtn.classList.add('is-active');
    themeAutoBtn.setAttribute('aria-pressed', 'true');
    themeAutoTimer = setInterval(() => {
      const cur = previewStage?.getAttribute('data-theme') || 'atom-one-dark';
      const idx = themeButtons.findIndex((b) => b.dataset.theme === cur);
      const next = themeButtons[(idx + 1) % themeButtons.length];
      if (next) applyPreviewTheme(next.dataset.theme);
    }, 2600);
  });

  const mockDirectIcon = document.getElementById('mock-direct-icon');
  const mockDockIcon = document.getElementById('mock-dock-icon');
  document.querySelectorAll('.icon-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.icon-pill').forEach((b) => b.classList.toggle('is-active', b === btn));
      const src = btn.dataset.iconSrc;
      const cls = `ico ${btn.dataset.iconCls || 'ico-emerald'}`;
      if (mockDirectIcon && src) { mockDirectIcon.src = src; mockDirectIcon.className = cls; }
      if (mockDockIcon && src) { mockDockIcon.src = src; mockDockIcon.className = cls; }
    });
  });

  const mockBody = document.querySelector('.mock-desktop-body');
  const mockSlackBtn = document.getElementById('mock-slack-toggle');
  const mockPanelBtn = document.getElementById('mock-panel-toggle');
  const mockDirectRow = document.getElementById('mock-direct-row');
  const insTabs = Array.from(document.querySelectorAll('.mock-ins-tab'));
  const insPanels = Array.from(document.querySelectorAll('.mock-ins-pane'));

  const selectInsTab = (tabId) => {
    mockBody?.classList.remove('is-no-panel');
    insTabs.forEach((t) => t.classList.toggle('is-on', t.dataset.instab === tabId));
    insPanels.forEach((p) => p.classList.toggle('is-hidden', p.dataset.inspanel !== tabId));
    mockSlackBtn?.classList.toggle('is-on', tabId === 'slack');
    mockPanelBtn?.classList.toggle('is-on', tabId !== 'slack');
  };

  insTabs.forEach((tab) => tab.addEventListener('click', () => selectInsTab(tab.dataset.instab)));
  mockSlackBtn?.addEventListener('click', () => {
    const isSlackOn = mockSlackBtn.classList.contains('is-on') && !mockBody?.classList.contains('is-no-panel');
    if (isSlackOn) {
      mockBody?.classList.add('is-no-panel');
      mockSlackBtn.classList.remove('is-on');
      mockPanelBtn?.classList.remove('is-on');
    } else {
      selectInsTab('slack');
    }
  });
  mockPanelBtn?.addEventListener('click', () => {
    const isPanelOn = mockPanelBtn.classList.contains('is-on') && !mockBody?.classList.contains('is-no-panel');
    if (isPanelOn) {
      mockBody?.classList.add('is-no-panel');
      mockPanelBtn.classList.remove('is-on');
      mockSlackBtn?.classList.remove('is-on');
    } else {
      selectInsTab('work');
    }
  });
  mockDirectRow?.addEventListener('click', () => {
    mockDirectRow.classList.toggle('is-active');
    selectInsTab('slack');
  });

  const chatPane = document.getElementById('mock-chat-pane');
  const termPane = document.getElementById('mock-term-pane');
  document.querySelectorAll('.mock-mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.viewmode;
      document.querySelectorAll('.mock-mode-btn').forEach((b) => b.classList.toggle('is-on', b === btn));
      chatPane?.classList.toggle('is-hidden', m !== 'chat');
      termPane?.classList.toggle('is-hidden', m !== 'term');
    });
  });

  document.querySelectorAll('[data-work-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.nextElementSibling;
      if (!next || !next.classList.contains('mock-work-body')) return;
      const hidden = next.classList.toggle('is-hidden');
      const chev = btn.querySelector('.wk-chev');
      if (chev) chev.textContent = hidden ? '▸' : '▾';
    });
  });

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = document.getElementById(btn.dataset.copy);
      if (!el) return;
      try {
        await navigator.clipboard.writeText(el.textContent.trim());
        const prev = btn.textContent;
        btn.textContent = '복사됨';
        setTimeout(() => { btn.textContent = prev; }, 1600);
      } catch {
        btn.textContent = '선택 후 복사';
      }
    });
  });

  const statusPill = document.getElementById('relay-status-pill');
  const apkMeta = document.getElementById('apk-version-meta');
  const apkBtn = document.getElementById('apk-download-btn');
  const iosMeta = document.getElementById('ios-version-meta');
  const iosBtn = document.getElementById('ios-testflight-btn');
  const navAuthBtn = document.getElementById('nav-auth-btn');
  const navCtaBtn = document.getElementById('nav-cta-btn');
  const adminHeading = document.getElementById('admin-heading');
  const adminSubtitle = document.getElementById('admin-subtitle');
  const adminSessionActions = document.getElementById('admin-session-actions');
  const adminLoginBox = document.getElementById('admin-login-box');
  const adminGhLoginBtn = document.getElementById('admin-gh-login-btn');
  const adminDeviceBox = document.getElementById('admin-device-box');
  const deviceUserCode = document.getElementById('device-user-code');
  const deviceCopyBtn = document.getElementById('device-copy-btn');
  const deviceOpenLink = document.getElementById('device-open-link');
  const deviceCancelBtn = document.getElementById('device-cancel-btn');
  const devicePollHint = document.getElementById('device-poll-hint');
  const adminTabs = document.getElementById('admin-tabs');
  const adminRefreshBtn = document.getElementById('admin-refresh-btn');
  const adminLogoutBtn = document.getElementById('admin-logout-btn');
  const adminFeedback = document.getElementById('admin-feedback');
  const adminList = document.getElementById('admin-users-list');

  let session = { authorized: false, isAdmin: false, login: '' };
  let activeFilter = 'pending';
  let activePollTimer = null;
  let activeFlow = null;

  const setIosUnavailable = (metaText = 'TestFlight 공개 베타 링크 준비 중') => {
    if (iosBtn) {
      iosBtn.hidden = true;
      iosBtn.setAttribute('aria-disabled', 'true');
      iosBtn.classList.add('is-disabled');
      iosBtn.removeAttribute('href');
    }
    if (iosMeta) iosMeta.textContent = metaText;
  };

  const setApkUnavailable = (metaText = 'APK 배포 준비 중') => {
    if (apkBtn) {
      apkBtn.setAttribute('aria-disabled', 'true');
      apkBtn.classList.add('is-disabled');
      apkBtn.removeAttribute('href');
    }
    if (apkMeta) apkMeta.textContent = metaText;
  };

  const stopDevicePoll = () => {
    if (activePollTimer) { clearTimeout(activePollTimer); activePollTimer = null; }
    activeFlow = null;
    adminDeviceBox?.classList.add('is-hidden');
  };

  const setFeedback = (el, msg, kind = '') => {
    if (!el) return;
    el.className = `form-feedback${kind ? ` is-${kind}` : ''}`;
    el.textContent = msg || '';
  };

  const formatTime = (ms) => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    try {
      return new Date(n).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const updateSessionChrome = (pendingCount = null) => {
    if (session.authorized && session.isAdmin) {
      if (navAuthBtn) navAuthBtn.textContent = pendingCount ? `@${session.login} · 대기 ${pendingCount}` : `@${session.login} · Admin`;
      if (navCtaBtn) { navCtaBtn.textContent = '승인 관리'; navCtaBtn.setAttribute('href', '#admin-console'); }
      if (adminHeading) adminHeading.textContent = `@${session.login} · 운영자 승인 콘솔`;
      if (adminSubtitle) adminSubtitle.textContent = 'GitHub 운영자 계정으로 인증되었습니다. 대기 중인 신청을 바로 승인하거나 회수할 수 있습니다.';
      adminSessionActions?.classList.remove('is-hidden');
      adminLoginBox?.classList.add('is-hidden');
      adminTabs?.classList.remove('is-hidden');
      return;
    }
    if (session.authorized) {
      if (navAuthBtn) navAuthBtn.textContent = `@${session.login}`;
      if (navCtaBtn) { navCtaBtn.textContent = '설치하기'; navCtaBtn.setAttribute('href', '#install'); }
      if (adminHeading) adminHeading.textContent = `@${session.login} · 승인된 계정`;
      if (adminSubtitle) adminSubtitle.textContent = 'Gild 접근 권한이 승인되어 있습니다. 설치 명령어나 모바일 앱에서 바로 연결하세요.';
      adminSessionActions?.classList.remove('is-hidden');
      adminLoginBox?.classList.add('is-hidden');
      adminTabs?.classList.add('is-hidden');
      if (adminList) adminList.innerHTML = '';
      return;
    }
    if (navAuthBtn) navAuthBtn.textContent = 'GitHub 로그인';
    if (navCtaBtn) { navCtaBtn.textContent = '초대 신청'; navCtaBtn.setAttribute('href', '#access'); }
    if (adminHeading) adminHeading.textContent = 'GitHub 로그인 & 승인 관리';
    if (adminSubtitle) adminSubtitle.textContent = 'GitHub 계정으로 로그인하면 운영자 권한이 자동 인식되어 대기 중인 신청을 바로 확인·승인할 수 있습니다.';
    adminSessionActions?.classList.add('is-hidden');
    adminLoginBox?.classList.remove('is-hidden');
    adminTabs?.classList.add('is-hidden');
    if (adminList) adminList.innerHTML = '';
  };

  const renderUsers = (users) => {
    if (!adminList) return;
    adminList.innerHTML = '';
    if (!users.length) {
      const li = document.createElement('li');
      li.className = 'admin-row';
      li.textContent = activeFilter === 'pending' ? '현재 승인 대기 중인 신청이 없습니다.' : '해당 상태의 계정이 없습니다.';
      adminList.appendChild(li);
      return;
    }
    const labelMap = { pending: '대기', approved: '승인됨', revoked: '회수됨' };
    for (const u of users) {
      const li = document.createElement('li');
      li.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';

      const title = document.createElement('div');
      const handle = document.createElement('strong');
      handle.textContent = `@${u.login}`;
      const badge = document.createElement('span');
      badge.className = `admin-badge ${u.status || 'pending'}`;
      badge.textContent = labelMap[u.status] || u.status || '';
      title.append(handle, badge);

      const meta = document.createElement('span');
      meta.className = 'admin-row-meta';
      const when = formatTime(u.requestedAt || u.updatedAt);
      meta.textContent = [u.note || '메모 없음', when].filter(Boolean).join(' · ');
      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      if (u.status !== 'approved') {
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'btn btn-emerald btn-sm';
        approve.textContent = '승인';
        approve.addEventListener('click', () => mutateUser('approve', u.login));
        actions.appendChild(approve);
      }
      if (u.status !== 'revoked') {
        const revoke = document.createElement('button');
        revoke.type = 'button';
        revoke.className = 'btn btn-outline btn-sm';
        revoke.textContent = '회수';
        revoke.addEventListener('click', () => mutateUser('revoke', u.login));
        actions.appendChild(revoke);
      }
      li.append(info, actions);
      adminList.appendChild(li);
    }
  };

  const loadAdminUsers = async () => {
    if (!session.authorized || !session.isAdmin) return;
    setFeedback(adminFeedback, '신청 목록 불러오는 중...');
    try {
      const qs = activeFilter ? `?status=${encodeURIComponent(activeFilter)}` : '';
      const res = await fetch(`/api/admin/users${qs}`, { credentials: 'same-origin' });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFeedback(adminFeedback, data.error || `권한 확인 실패 (${res.status})`, 'err');
        return;
      }
      const c = data.counts || { pending: 0, approved: 0, revoked: 0, total: data.users.length };
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
      setTxt('cnt-pending', c.pending ?? 0);
      setTxt('cnt-approved', c.approved ?? 0);
      setTxt('cnt-revoked', c.revoked ?? 0);
      setTxt('cnt-total', c.total ?? data.users.length);
      updateSessionChrome(c.pending ?? 0);
      setFeedback(adminFeedback, '');
      renderUsers(data.users || []);
    } catch {
      setFeedback(adminFeedback, '관리자 API에 연결할 수 없습니다.', 'err');
    }
  };

  const mutateUser = async (action, login) => {
    try {
      const res = await fetch(`/api/admin/users/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: WEB_HDRS,
        body: JSON.stringify({ login }),
      });
      const data = await res.json();
      if (data.ok) {
        setFeedback(adminFeedback, `@${login} ${action === 'approve' ? '승인 완료' : '접근 회수 완료'}`, 'ok');
        await loadAdminUsers();
      } else {
        setFeedback(adminFeedback, data.error || '처리 실패', 'err');
      }
    } catch {
      setFeedback(adminFeedback, '요청 처리 중 네트워크 오류가 발생했습니다.', 'err');
    }
  };

  const startGithubLogin = async ({ note = '', feedbackEl = adminFeedback } = {}) => {
    stopDevicePoll();
    const targetFb = feedbackEl || adminFeedback;
    setFeedback(targetFb, 'GitHub 기기 인증 코드 발급 중...');
    document.getElementById('admin-console')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    try {
      const res = await fetch('/api/auth/github/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: WEB_HDRS,
        body: JSON.stringify({ deviceName: 'Gild Web Console', kind: 'client' }),
      });
      const data = await res.json();
      if (!data.ok || !data.userCode) {
        setFeedback(targetFb, data.error || 'GitHub 로그인을 시작할 수 없습니다.', 'err');
        return;
      }
      const fallbackUri = `https://github.com/login/device?user_code=${encodeURIComponent(data.userCode)}`;
      const candidateUri = data.verificationUriComplete || (data.verificationUri ? `${data.verificationUri}?user_code=${encodeURIComponent(data.userCode)}` : fallbackUri);
      const uri = isSafeHttpsUrl(candidateUri) ? candidateUri : fallbackUri;
      activeFlow = { flowId: data.flowId, verifier: data.verifier, note: String(note || '').trim(), intervalMs: Math.max(2, Number(data.interval || 5)) * 1000 };
      if (deviceUserCode) deviceUserCode.textContent = data.userCode;
      if (deviceOpenLink) deviceOpenLink.href = uri;
      if (devicePollHint) devicePollHint.textContent = 'GitHub에서 승인하면 신청 접수 또는 운영자 로그인이 자동으로 완료됩니다.';
      adminDeviceBox?.classList.remove('is-hidden');
      setFeedback(targetFb, '');

      const poll = async () => {
        if (!activeFlow) return;
        try {
          const pr = await fetch('/api/auth/github/poll', {
            method: 'POST',
            credentials: 'same-origin',
            headers: WEB_HDRS,
            body: JSON.stringify({
              flowId: activeFlow.flowId,
              verifier: activeFlow.verifier,
              deviceName: 'Gild Web Console',
              note: activeFlow.note,
              setCookie: true,
            }),
          });
          const pdata = await pr.json();
          if (pdata.ok && pdata.status === 'authorized') {
            stopDevicePoll();
            session = { authorized: true, isAdmin: Boolean(pdata.isAdmin), login: String(pdata.login || '') };
            updateSessionChrome();
            if (session.isAdmin) {
              setFeedback(adminFeedback, `@${session.login} 운영자 자동 인증 완료`, 'ok');
              await loadAdminUsers();
            } else {
              setFeedback(adminFeedback, `@${session.login} 로그인 완료 (승인된 사용자)`, 'ok');
              setFeedback(inviteResult, `@${session.login} 계정은 이미 승인되어 있습니다. 바로 설치·사용하실 수 있습니다.`, 'ok');
            }
            return;
          }
          if (pdata.ok && pdata.status === 'pending') {
            if (pdata.interval) activeFlow.intervalMs = Math.max(2, Number(pdata.interval)) * 1000;
            activePollTimer = setTimeout(poll, activeFlow.intervalMs);
            return;
          }
          stopDevicePoll();
          const isPending = pdata.status === 'approval_pending';
          const msg = pdata.error || '승인 대기 중이거나 인증이 취소되었습니다.';
          setFeedback(adminFeedback, msg, isPending ? 'ok' : 'err');
          if (inviteResult) setFeedback(inviteResult, msg, isPending ? 'ok' : 'err');
        } catch {
          activePollTimer = setTimeout(poll, activeFlow?.intervalMs || 5000);
        }
      };
      activePollTimer = setTimeout(poll, activeFlow.intervalMs);
    } catch {
      setFeedback(targetFb, '릴레이 서버에 연결할 수 없습니다.', 'err');
    }
  };

  const logout = async () => {
    stopDevicePoll();
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: WEB_HDRS, body: '{}' });
    } catch {}
    session = { authorized: false, isAdmin: false, login: '' };
    updateSessionChrome();
    setFeedback(adminFeedback, '로그아웃되었습니다.');
  };

  const hydrateHealth = async () => {
    if (!isHttp) {
      setIosUnavailable('오프라인 미리보기 — 릴레이 연결 시 자동 표시');
      return;
    }
    try {
      const res = await fetch('/api/health', { credentials: 'same-origin' });
      const h = await res.json();
      if (!h || !h.ok) {
        setIosUnavailable();
        return;
      }
      const lbl = statusPill?.querySelector('.status-label');
      if (lbl) {
        const ver = h.version ? `v${String(h.version).replace(/^v/i, '')}` : 'Relay';
        const e2ee = h.e2eeVersion ? String(h.e2eeVersion).replace(/^gonow-/i, '') : (h.e2eeSupported ? 'e2ee-v2' : 'live');
        lbl.textContent = `${ver} · ${e2ee}`;
      }
      if (h.apkAvailable) {
        if (apkBtn) {
          apkBtn.setAttribute('href', '/download/gild-android.apk');
          apkBtn.removeAttribute('aria-disabled');
          apkBtn.classList.remove('is-disabled');
        }
        if (apkMeta) apkMeta.textContent = `${h.apkVersion || 'Signed Release'} · Android · gonow-e2ee-v2`;
      } else if (h.apkAvailable === false) {
        setApkUnavailable('APK 배포 준비 중 (릴레이 업로드 대기)');
      }

      const tfUrl = String(h.iosTestflightUrl || '').trim();
      if (isSafeHttpsUrl(tfUrl) && iosBtn) {
        iosBtn.setAttribute('href', tfUrl);
        iosBtn.removeAttribute('aria-disabled');
        iosBtn.classList.remove('is-disabled');
        iosBtn.hidden = false;
        if (iosMeta) {
          iosMeta.textContent = h.iosVersion
            ? `${h.iosVersion} · TestFlight 공개 베타`
            : 'TestFlight 공개 베타 · iPhone & iPad';
        }
      } else {
        setIosUnavailable(h.iosVersion ? `${h.iosVersion} · TestFlight 링크 준비 중` : 'TestFlight 공개 베타 링크 준비 중');
      }

      session = { authorized: Boolean(h.authorized), isAdmin: Boolean(h.isAdmin), login: String(h.accountLogin || '') };
      updateSessionChrome();
      if (session.authorized && session.isAdmin) await loadAdminUsers();
    } catch {
      setIosUnavailable();
    }
  };

  navAuthBtn?.addEventListener('click', () => {
    if (session.authorized) {
      document.getElementById('admin-console')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      startGithubLogin();
    }
  });
  adminGhLoginBtn?.addEventListener('click', startGithubLogin);
  deviceCancelBtn?.addEventListener('click', () => { stopDevicePoll(); setFeedback(adminFeedback, '로그인이 취소되었습니다.'); });
  deviceCopyBtn?.addEventListener('click', async () => {
    const code = deviceUserCode?.textContent?.trim();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      deviceCopyBtn.textContent = '복사됨';
      setTimeout(() => { deviceCopyBtn.textContent = '복사'; }, 1400);
    } catch {}
  });
  adminRefreshBtn?.addEventListener('click', loadAdminUsers);
  adminLogoutBtn?.addEventListener('click', logout);

  document.querySelectorAll('.admin-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeFilter = tab.dataset.status || '';
      document.querySelectorAll('.admin-tab').forEach((t) => t.classList.toggle('is-active', t === tab));
      loadAdminUsers();
    });
  });

  const oneClickBtn = document.getElementById('oneclick-gh-btn');
  const inviteResult = document.getElementById('invite-result');
  oneClickBtn?.addEventListener('click', () => {
    const note = String(document.getElementById('gh-note')?.value || '').trim();
    startGithubLogin({ note, feedbackEl: inviteResult });
  });

  hydrateHealth();
})();
