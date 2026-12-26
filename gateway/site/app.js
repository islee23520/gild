(() => {
  const origin = window.location.protocol.startsWith('http')
    ? window.location.origin.replace(/\/+$/, '')
    : 'https://gild.example';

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
  if (window.location.protocol.startsWith('http')) {
    fetch('/api/health').then((r) => r.json()).then((h) => {
      if (!h || !h.ok) return;
      const lbl = statusPill?.querySelector('.status-label');
      if (lbl) lbl.textContent = `v${h.version || '0.3.0'} · ${h.e2eeSupported ? 'E2EE' : 'Live'}`;
      if (h.apkAvailable && apkMeta) {
        apkMeta.textContent = `${h.apkVersion || 'Latest'} · Signed Android Release`;
      } else if (apkBtn && h.apkAvailable === false) {
        apkMeta.textContent = 'APK 배포 준비 중 (관리자 업로드 대기)';
      }
    }).catch(() => {});
  }

  const inviteForm = document.getElementById('invite-form');
  const inviteResult = document.getElementById('invite-result');
  inviteForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const login = String(document.getElementById('gh-login')?.value || '').trim().replace(/^@+/, '');
    const note = String(document.getElementById('gh-note')?.value || '').trim();
    if (!login) return;
    inviteResult.className = 'form-feedback';
    inviteResult.textContent = '신청 접수 중...';
    try {
      const res = await fetch('/api/access/request', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login, note }),
      });
      const data = await res.json();
      if (data.ok) {
        inviteResult.className = 'form-feedback is-ok';
        inviteResult.textContent = data.status === 'approved'
          ? `@${data.login} 계정은 이미 승인되어 있습니다. 지금 바로 로그인할 수 있습니다.`
          : `@${data.login} 계정의 사용 신청이 접수되었습니다. 운영자 승인 후 바로 사용할 수 있습니다.`;
      } else {
        inviteResult.className = 'form-feedback is-err';
        inviteResult.textContent = data.error || '신청 처리에 실패했습니다.';
      }
    } catch {
      inviteResult.className = 'form-feedback is-err';
      inviteResult.textContent = '릴레이 서버에 연결할 수 없습니다.';
    }
  });

  const adminTokenInput = document.getElementById('admin-token');
  const adminLoadBtn = document.getElementById('admin-load-btn');
  const adminFeedback = document.getElementById('admin-feedback');
  const adminList = document.getElementById('admin-users-list');

  const renderUsers = (users) => {
    adminList.innerHTML = '';
    if (!users.length) {
      const li = document.createElement('li');
      li.className = 'admin-row';
      li.textContent = '등록된 신청 내역이 없습니다.';
      adminList.appendChild(li);
      return;
    }
    for (const u of users) {
      const li = document.createElement('li');
      li.className = 'admin-row';
      const info = document.createElement('div');
      info.className = 'admin-row-info';
      const title = document.createElement('strong');
      title.textContent = `@${u.login} · ${u.status}`;
      const meta = document.createElement('span');
      meta.className = 'admin-row-meta';
      meta.textContent = u.note || '메모 없음';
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

  const loadUsers = async () => {
    const token = String(adminTokenInput?.value || '').trim();
    if (!token) {
      adminFeedback.className = 'form-feedback is-err';
      adminFeedback.textContent = 'Owner Bearer Token을 입력해 주세요.';
      return;
    }
    adminFeedback.className = 'form-feedback';
    adminFeedback.textContent = '불러오는 중...';
    try {
      const res = await fetch('/api/admin/users', { headers: { authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        adminFeedback.className = 'form-feedback is-err';
        adminFeedback.textContent = data.error || `권한 확인 실패 (${res.status})`;
        return;
      }
      adminFeedback.className = 'form-feedback is-ok';
      adminFeedback.textContent = `총 ${data.users.length}개 계정 불러옴`;
      renderUsers(data.users);
    } catch {
      adminFeedback.className = 'form-feedback is-err';
      adminFeedback.textContent = '관리자 API에 연결할 수 없습니다.';
    }
  };

  const mutateUser = async (action, login) => {
    const token = String(adminTokenInput?.value || '').trim();
    if (!token) return;
    const res = await fetch(`/api/admin/users/${action}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ login }),
    });
    const data = await res.json();
    if (data.ok) {
      adminFeedback.className = 'form-feedback is-ok';
      adminFeedback.textContent = `@${login} ${action === 'approve' ? '승인 완료' : '접근 회수 완료'}`;
      await loadUsers();
    } else {
      adminFeedback.className = 'form-feedback is-err';
      adminFeedback.textContent = data.error || '처리 실패';
    }
  };

  adminLoadBtn?.addEventListener('click', loadUsers);
})();
