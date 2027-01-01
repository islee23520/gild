(() => {
  const isHttp = window.location.protocol.startsWith('http');
  const origin = isHttp
    ? window.location.origin.replace(/\/+$/, '')
    : 'https://gild.example';
  const WEB_HDRS = { 'content-type': 'application/json', 'x-requested-with': 'gild-web' };
  const i18n = () => window.GildI18n;
  const t = (key, vars) => (i18n()?.t ? i18n().t(key, vars) : key);
  const lang = () => (i18n()?.getLang ? i18n().getLang() : 'en');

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
    insTabs.forEach((tb) => tb.classList.toggle('is-on', tb.dataset.instab === tabId));
    insPanels.forEach((pn) => pn.classList.toggle('is-hidden', pn.dataset.inspanel !== tabId));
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

  const canvasBoard = document.getElementById('canvas-stage-panel');
  const canvasModeButtons = Array.from(document.querySelectorAll('.canvas-mode-btn'));
  const canvasModeReadout = document.getElementById('canvas-mode-readout');
  const canvasGhostToggle = document.getElementById('canvas-ghost-toggle');
  const canvasDeltaCopy = document.getElementById('canvas-delta-copy');

  const syncCanvasGhostUi = () => {
    if (!canvasBoard || !canvasGhostToggle || typeof canvasBoard.classList?.contains !== 'function') return;
    const on = canvasBoard.classList.contains('show-ghost');
    canvasGhostToggle.classList.toggle('is-active', on);
    canvasGhostToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    canvasGhostToggle.textContent = on ? t('canvas.ghostToggle') : t('canvas.ghostToggleOff');
    if (canvasDeltaCopy) {
      canvasDeltaCopy.textContent = on ? t('canvas.deltaStaged') : t('canvas.deltaClean');
    }
  };

  const syncCanvasModeUi = (mode) => {
    const attrMode = typeof canvasBoard?.getAttribute === 'function' ? canvasBoard.getAttribute('data-canvas-mode') : '';
    const activeMode = mode || attrMode || 'hybrid';
    if (canvasModeReadout) canvasModeReadout.textContent = t('canvas.modeReadout', { mode: activeMode });
  };

  canvasModeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.canvasMode || 'hybrid';
      canvasModeButtons.forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      canvasBoard?.setAttribute('data-canvas-mode', mode);
      syncCanvasModeUi(mode);
    });
  });

  canvasGhostToggle?.addEventListener('click', () => {
    if (!canvasBoard) return;
    canvasBoard.classList.toggle('show-ghost');
    syncCanvasGhostUi();
  });

  syncCanvasModeUi();
  syncCanvasGhostUi();

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const el = document.getElementById(btn.dataset.copy);
      if (!el) return;
      try {
        await navigator.clipboard.writeText(el.textContent.trim());
        btn.textContent = t('install.copied');
        setTimeout(() => { btn.textContent = t('install.copy'); }, 1600);
      } catch {
        btn.textContent = t('install.selectCopy');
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
  let lastHealth = null;
  let lastPendingCount = null;
  let lastUsers = null;

  const setIosUnavailable = (metaText = t('install.iosUnavailable')) => {
    if (iosBtn) {
      iosBtn.hidden = true;
      iosBtn.setAttribute('aria-disabled', 'true');
      iosBtn.classList.add('is-disabled');
      iosBtn.removeAttribute('href');
    }
    if (iosMeta) iosMeta.textContent = metaText;
  };

  const setApkUnavailable = (metaText = t('install.apkUnavailable')) => {
    if (apkBtn) {
      apkBtn.setAttribute('aria-disabled', 'true');
      apkBtn.classList.add('is-disabled');
      apkBtn.removeAttribute('href');
    }
    if (apkMeta) apkMeta.textContent = metaText;
  };

  const stopDevicePoll = () => {
    loginStartGen += 1;
    if (activePollTimer) { clearTimeout(activePollTimer); activePollTimer = null; }
    if (startAbort) { try { startAbort.abort(); } catch {} startAbort = null; }
    if (pollAbort) { try { pollAbort.abort(); } catch {} pollAbort = null; }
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
      const loc = lang() === 'ko' ? 'ko-KR' : 'en-US';
      return new Date(n).toLocaleString(loc, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const updateSessionChrome = (pendingCount = lastPendingCount) => {
    lastPendingCount = pendingCount;
    if (session.authorized && session.isAdmin) {
      if (navAuthBtn) navAuthBtn.textContent = pendingCount ? t('nav.adminPending', { login: session.login, count: pendingCount }) : `@${session.login} · Admin`;
      if (navCtaBtn) { navCtaBtn.textContent = t('nav.manageAccess'); navCtaBtn.setAttribute('href', '#admin-console'); }
      if (adminHeading) adminHeading.textContent = t('adm.headingAdmin', { login: session.login });
      if (adminSubtitle) adminSubtitle.textContent = t('adm.subtitleAdmin');
      adminSessionActions?.classList.remove('is-hidden');
      adminLoginBox?.classList.add('is-hidden');
      adminTabs?.classList.remove('is-hidden');
      return;
    }
    if (session.authorized) {
      if (navAuthBtn) navAuthBtn.textContent = `@${session.login}`;
      if (navCtaBtn) { navCtaBtn.textContent = t('nav.install'); navCtaBtn.setAttribute('href', '#install'); }
      if (adminHeading) adminHeading.textContent = t('adm.headingUser', { login: session.login });
      if (adminSubtitle) adminSubtitle.textContent = t('adm.subtitleUser');
      adminSessionActions?.classList.remove('is-hidden');
      adminLoginBox?.classList.add('is-hidden');
      adminTabs?.classList.add('is-hidden');
      if (adminList) adminList.innerHTML = '';
      return;
    }
    if (navAuthBtn) navAuthBtn.textContent = t('nav.signIn');
    if (navCtaBtn) { navCtaBtn.textContent = t('nav.requestAccess'); navCtaBtn.setAttribute('href', '#access'); }
    if (adminHeading) adminHeading.textContent = t('adm.headingDefault');
    if (adminSubtitle) adminSubtitle.textContent = t('adm.subtitleDefault');
    adminSessionActions?.classList.add('is-hidden');
    adminLoginBox?.classList.remove('is-hidden');
    adminTabs?.classList.add('is-hidden');
    if (adminList) adminList.innerHTML = '';
  };

  const renderUsers = (users) => {
    lastUsers = users;
    if (!adminList) return;
    adminList.innerHTML = '';
    if (!users.length) {
      const li = document.createElement('li');
      li.className = 'admin-row';
      li.textContent = activeFilter === 'pending' ? t('adm.emptyPending') : t('adm.emptyOther');
      adminList.appendChild(li);
      return;
    }
    const labelMap = { pending: t('adm.statusPending'), approved: t('adm.statusApproved'), revoked: t('adm.statusRevoked') };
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
      meta.textContent = [u.note || t('adm.noNote'), when].filter(Boolean).join(' · ');
      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'admin-row-actions';
      if (u.status !== 'approved') {
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'btn btn-emerald btn-sm';
        approve.textContent = t('adm.approve');
        approve.addEventListener('click', () => mutateUser('approve', u.login));
        actions.appendChild(approve);
      }
      if (u.status !== 'revoked') {
        const revoke = document.createElement('button');
        revoke.type = 'button';
        revoke.className = 'btn btn-outline btn-sm';
        revoke.textContent = t('adm.revoke');
        revoke.addEventListener('click', () => mutateUser('revoke', u.login));
        actions.appendChild(revoke);
      }
      li.append(info, actions);
      adminList.appendChild(li);
    }
  };

  let sessionEpoch = 0;
  let loginStartGen = 0;
  let adminLoadAbort = null;
  let healthAbort = null;
  let pollAbort = null;
  let startAbort = null;
  const mutateAborts = new Set();
  let loggingOut = false;
  const bumpSessionEpoch = () => {
    sessionEpoch += 1;
    loginStartGen += 1;
    for (const ref of [adminLoadAbort, healthAbort, pollAbort, startAbort, ...mutateAborts]) {
      if (ref) { try { ref.abort(); } catch {} }
    }
    adminLoadAbort = null;
    healthAbort = null;
    pollAbort = null;
    startAbort = null;
    mutateAborts.clear();
    return sessionEpoch;
  };

  const clearAdminViewData = () => {
    lastUsers = null;
    lastPendingCount = null;
    if (adminList) {
      adminList.textContent = '';
      if (Array.isArray(adminList.children)) adminList.children.length = 0;
    }
    for (const id of ['cnt-pending', 'cnt-approved', 'cnt-revoked', 'cnt-total']) {
      const el = document.getElementById(id);
      if (el) el.textContent = '0';
    }
  };

  const handleSessionExpired = (statusMsg = '') => {
    stopDevicePoll();
    bumpSessionEpoch();
    const wasAuthed = Boolean(session.authorized);
    session = { authorized: false, isAdmin: false, login: '' };
    clearAdminViewData();
    updateSessionChrome(null);
    if (wasAuthed || statusMsg) {
      setFeedback(adminFeedback, statusMsg || t('adm.loggedOut'), 'err');
    }
  };

  const loadAdminUsers = async ({ preserveFeedback = false } = {}) => {
    if (!session.authorized || !session.isAdmin) return;
    const myEpoch = sessionEpoch;
    if (adminLoadAbort) { try { adminLoadAbort.abort(); } catch {} }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    adminLoadAbort = ctrl;
    if (!preserveFeedback) setFeedback(adminFeedback, t('adm.loadingUsers'));
    try {
      const qs = activeFilter ? `?status=${encodeURIComponent(activeFilter)}` : '';
      const res = await fetch(`/api/admin/users${qs}`, {
        credentials: 'same-origin',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (myEpoch !== sessionEpoch) return;
      if (res.status === 401) {
        handleSessionExpired(t('adm.authCheckFailed', { status: 401 }));
        return;
      }
      const data = await res.json();
      if (myEpoch !== sessionEpoch || !session.authorized || !session.isAdmin) return;
      if (!res.ok || !data.ok) {
        if (!preserveFeedback) setFeedback(adminFeedback, data.error || t('adm.authCheckFailed', { status: res.status }), 'err');
        return;
      }
      const c = data.counts || { pending: 0, approved: 0, revoked: 0, total: data.users.length };
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
      setTxt('cnt-pending', c.pending ?? 0);
      setTxt('cnt-approved', c.approved ?? 0);
      setTxt('cnt-revoked', c.revoked ?? 0);
      setTxt('cnt-total', c.total ?? data.users.length);
      updateSessionChrome(c.pending ?? 0);
      if (!preserveFeedback) setFeedback(adminFeedback, '');
      renderUsers(data.users || []);
    } catch (err) {
      if (myEpoch !== sessionEpoch || err?.name === 'AbortError') return;
      if (!preserveFeedback) setFeedback(adminFeedback, t('adm.apiUnreachable'), 'err');
    }
  };

  const mutateUser = async (action, login) => {
    if (loggingOut || !session.authorized || !session.isAdmin) return;
    const myEpoch = sessionEpoch;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctrl) mutateAborts.add(ctrl);
    try {
      const res = await fetch(`/api/admin/users/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: WEB_HDRS,
        ...(ctrl ? { signal: ctrl.signal } : {}),
        body: JSON.stringify({ login }),
      });
      if (loggingOut || myEpoch !== sessionEpoch) return;
      if (res.status === 401) {
        handleSessionExpired(t('adm.authCheckFailed', { status: 401 }));
        return;
      }
      const data = await res.json();
      if (loggingOut || myEpoch !== sessionEpoch || !session.authorized || !session.isAdmin) return;
      if (data.ok) {
        setFeedback(adminFeedback, action === 'approve' ? t('adm.userApproved', { login }) : t('adm.userRevoked', { login }), 'ok');
        await loadAdminUsers();
      } else {
        setFeedback(adminFeedback, data.error || t('adm.actionFailed'), 'err');
      }
    } catch (err) {
      if (loggingOut || myEpoch !== sessionEpoch || err?.name === 'AbortError') return;
      setFeedback(adminFeedback, t('adm.networkError'), 'err');
    } finally {
      if (ctrl) mutateAborts.delete(ctrl);
    }
  };

  const startGithubLogin = async ({ note = '', feedbackEl = adminFeedback } = {}) => {
    if (loggingOut) return;
    stopDevicePoll();
    const myEpoch = sessionEpoch;
    const myGen = ++loginStartGen;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    startAbort = ctrl;
    const targetFb = feedbackEl || adminFeedback;
    setFeedback(targetFb, t('adm.startingDevice'));
    document.getElementById('admin-console')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    try {
      const res = await fetch('/api/auth/github/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: WEB_HDRS,
        ...(ctrl ? { signal: ctrl.signal } : {}),
        body: JSON.stringify({ deviceName: 'Gild Web Console', kind: 'client' }),
      });
      if (loggingOut || myEpoch !== sessionEpoch || myGen !== loginStartGen) return;
      const data = await res.json();
      if (loggingOut || myEpoch !== sessionEpoch || myGen !== loginStartGen) return;
      if (!data.ok || !data.userCode) {
        setFeedback(targetFb, data.error || t('adm.startFailed'), 'err');
        return;
      }
      const fallbackUri = `https://github.com/login/device?user_code=${encodeURIComponent(data.userCode)}`;
      const candidateUri = data.verificationUriComplete || (data.verificationUri ? `${data.verificationUri}?user_code=${encodeURIComponent(data.userCode)}` : fallbackUri);
      const uri = isSafeHttpsUrl(candidateUri) ? candidateUri : fallbackUri;
      activeFlow = { flowId: data.flowId, verifier: data.verifier, note: String(note || '').trim(), intervalMs: Math.max(2, Number(data.interval || 5)) * 1000 };
      if (deviceUserCode) deviceUserCode.textContent = data.userCode;
      if (deviceOpenLink) deviceOpenLink.href = uri;
      if (devicePollHint) devicePollHint.textContent = t('adm.deviceHintActive');
      adminDeviceBox?.classList.remove('is-hidden');
      setFeedback(targetFb, '');

      const poll = async () => {
        if (loggingOut || !activeFlow) return;
        const myEpoch = sessionEpoch;
        const myFlowId = activeFlow.flowId;
        if (pollAbort) { try { pollAbort.abort(); } catch {} }
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        pollAbort = ctrl;
        try {
          const pr = await fetch('/api/auth/github/poll', {
            method: 'POST',
            credentials: 'same-origin',
            headers: WEB_HDRS,
            ...(ctrl ? { signal: ctrl.signal } : {}),
            body: JSON.stringify({
              flowId: activeFlow.flowId,
              verifier: activeFlow.verifier,
              deviceName: 'Gild Web Console',
              note: activeFlow.note,
              setCookie: true,
            }),
          });
          if (loggingOut || myEpoch !== sessionEpoch || activeFlow?.flowId !== myFlowId) return;
          const pdata = await pr.json();
          if (loggingOut || myEpoch !== sessionEpoch || activeFlow?.flowId !== myFlowId) return;
          if (pdata.ok && pdata.status === 'authorized') {
            stopDevicePoll();
            bumpSessionEpoch();
            clearAdminViewData();
            session = { authorized: true, isAdmin: Boolean(pdata.isAdmin), login: String(pdata.login || '') };
            updateSessionChrome();
            if (session.isAdmin) {
              setFeedback(adminFeedback, t('adm.adminAuthed', { login: session.login }), 'ok');
              await loadAdminUsers();
            } else {
              setFeedback(adminFeedback, t('adm.userAuthed', { login: session.login }), 'ok');
              setFeedback(inviteResult, t('adm.userAuthedInvite', { login: session.login }), 'ok');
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
          const msg = pdata.error || t('adm.pendingOrCanceled');
          setFeedback(adminFeedback, msg, isPending ? 'ok' : 'err');
          if (inviteResult) setFeedback(inviteResult, msg, isPending ? 'ok' : 'err');
        } catch (err) {
          if (loggingOut || myEpoch !== sessionEpoch || activeFlow?.flowId !== myFlowId || err?.name === 'AbortError') return;
          activePollTimer = setTimeout(poll, activeFlow?.intervalMs || 5000);
        }
      };
      activePollTimer = setTimeout(poll, activeFlow.intervalMs);
    } catch (err) {
      if (loggingOut || myEpoch !== sessionEpoch || myGen !== loginStartGen || err?.name === 'AbortError') return;
      setFeedback(targetFb, t('adm.relayUnreachable'), 'err');
    }
  };

  const logout = async () => {
    if (loggingOut) return;
    stopDevicePoll();
    loggingOut = true;
    if (adminGhLoginBtn) adminGhLoginBtn.disabled = true;
    if (adminLogoutBtn) adminLogoutBtn.disabled = true;
    bumpSessionEpoch();
    let logoutOk = false;
    let errMsg = '';
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers: WEB_HDRS, body: '{}' });
      logoutOk = Boolean(res && res.ok);
      if (!logoutOk) errMsg = t('adm.authCheckFailed', { status: res?.status || 500 });
    } catch {
      errMsg = t('adm.networkError');
    } finally {
      loggingOut = false;
      if (adminGhLoginBtn) adminGhLoginBtn.disabled = false;
      if (adminLogoutBtn) adminLogoutBtn.disabled = false;
    }
    if (logoutOk) {
      session = { authorized: false, isAdmin: false, login: '' };
      clearAdminViewData();
      bumpSessionEpoch();
      updateSessionChrome(null);
      setFeedback(adminFeedback, t('adm.loggedOut'));
    } else {
      setFeedback(adminFeedback, errMsg || t('adm.actionFailed'), 'err');
      await hydrateHealth({ preserveFeedback: true });
    }
  };

  const applyHealthUi = (h) => {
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
        const verQ = h.apkVersion ? `?v=${encodeURIComponent(String(h.apkVersion))}` : '';
        apkBtn.setAttribute('href', `/download/gild-android.apk${verQ}`);
        apkBtn.removeAttribute('aria-disabled');
        apkBtn.classList.remove('is-disabled');
      }
      if (apkMeta) apkMeta.textContent = t('install.apkMetaVer', { ver: h.apkVersion || 'Signed Release' });
    } else if (h.apkAvailable === false) {
      setApkUnavailable();
    }

    const tfUrl = String(h.iosTestflightUrl || '').trim();
    if (isSafeHttpsUrl(tfUrl) && iosBtn) {
      iosBtn.setAttribute('href', tfUrl);
      iosBtn.removeAttribute('aria-disabled');
      iosBtn.classList.remove('is-disabled');
      iosBtn.hidden = false;
      if (iosMeta) {
        iosMeta.textContent = h.iosVersion
          ? t('install.iosVerBeta', { ver: h.iosVersion })
          : t('install.iosDefaultBeta');
      }
    } else {
      setIosUnavailable(h.iosVersion ? t('install.iosVerUnavailable', { ver: h.iosVersion }) : t('install.iosUnavailable'));
    }
  };

  let lastRevalidateAt = 0;
  const hydrateHealth = async ({ preserveFeedback = false } = {}) => {
    if (!isHttp) {
      setIosUnavailable(t('install.iosOffline'));
      return;
    }
    if (loggingOut) return;
    const myEpoch = sessionEpoch;
    if (healthAbort) { try { healthAbort.abort(); } catch {} }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    healthAbort = ctrl;
    try {
      const res = await fetch('/api/health', {
        credentials: 'same-origin',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (loggingOut || myEpoch !== sessionEpoch) return;
      if (res.status === 401) {
        handleSessionExpired(t('adm.authCheckFailed', { status: 401 }));
        return;
      }
      const h = await res.json();
      if (loggingOut || myEpoch !== sessionEpoch) return;
      lastHealth = h;
      applyHealthUi(h);
      if (!h || !h.ok) return;
      const prevAuth = Boolean(session.authorized);
      const prevAdmin = Boolean(session.isAdmin);
      const prevLogin = String(session.login || '');
      const nextAuth = Boolean(h.authorized);
      const nextAdmin = Boolean(h.isAdmin);
      const nextLogin = String(h.accountLogin || h.login || '');
      if (prevAuth && !nextAuth) {
        handleSessionExpired(t('adm.loggedOut'));
        return;
      }
      const identityChanged = prevAuth !== nextAuth || prevAdmin !== nextAdmin || prevLogin !== nextLogin;
      if (identityChanged) {
        bumpSessionEpoch();
        clearAdminViewData();
      }
      session = { authorized: nextAuth, isAdmin: nextAdmin, login: nextLogin };
      updateSessionChrome();
      if (session.authorized && session.isAdmin) await loadAdminUsers({ preserveFeedback: preserveFeedback && !identityChanged });
    } catch (err) {
      if (loggingOut || myEpoch !== sessionEpoch || err?.name === 'AbortError') return;
      setIosUnavailable();
    }
  };
  const revalidateActiveSession = () => {
    if (loggingOut || !session.authorized) return;
    const now = Date.now();
    if (now - lastRevalidateAt < 5000) return;
    lastRevalidateAt = now;
    hydrateHealth();
  };
  window.addEventListener('focus', revalidateActiveSession);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') revalidateActiveSession();
  });

  navAuthBtn?.addEventListener('click', () => {
    if (session.authorized) {
      document.getElementById('admin-console')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      startGithubLogin();
    }
  });
  adminGhLoginBtn?.addEventListener('click', startGithubLogin);
  deviceCancelBtn?.addEventListener('click', () => { stopDevicePoll(); setFeedback(adminFeedback, t('adm.loginCanceled')); });
  deviceCopyBtn?.addEventListener('click', async () => {
    const code = deviceUserCode?.textContent?.trim();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      deviceCopyBtn.textContent = t('install.copied');
      setTimeout(() => { deviceCopyBtn.textContent = t('install.copy'); }, 1400);
    } catch {}
  });
  adminRefreshBtn?.addEventListener('click', loadAdminUsers);
  adminLogoutBtn?.addEventListener('click', logout);

  document.querySelectorAll('.admin-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeFilter = tab.dataset.status || '';
      document.querySelectorAll('.admin-tab').forEach((tb) => tb.classList.toggle('is-active', tb === tab));
      loadAdminUsers();
    });
  });

  const oneClickBtn = document.getElementById('oneclick-gh-btn');
  const inviteResult = document.getElementById('invite-result');
  oneClickBtn?.addEventListener('click', () => {
    const note = String(document.getElementById('gh-note')?.value || '').trim();
    startGithubLogin({ note, feedbackEl: inviteResult });
  });

  i18n()?.onChange?.(() => {
    if (lastHealth) applyHealthUi(lastHealth);
    else if (!isHttp) setIosUnavailable(t('install.iosOffline'));
    updateSessionChrome();
    syncCanvasModeUi();
    syncCanvasGhostUi();
    if (Array.isArray(lastUsers) && session.authorized && session.isAdmin) renderUsers(lastUsers);
  });

  hydrateHealth();
})();
