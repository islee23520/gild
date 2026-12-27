import crypto from 'node:crypto';

const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const renderGithubSetupPage = ({ origin, info, banner = '', isError = false }) => {
  const suffix = crypto.randomBytes(2).toString('hex');
  const manifest = JSON.stringify({
    name: `herdr-chat-relay-${suffix}`,
    url: origin,
    redirect_url: `${origin}/setup/github-app/callback`,
    public: false,
    default_permissions: {},
    default_events: [],
    request_oauth_on_install: false,
  });
  const appSettingsUrl = info.appUrl || 'https://github.com/settings/apps';
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Herdr Chat — GitHub App Setup</title>
<style>
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0d1117;color:#e6edf3;padding:24px 16px;line-height:1.5}
  .card{max-width:560px;margin:0 auto;background:#161b22;border:1px solid #30363d;border-radius:12px;padding:20px}
  h1{margin:0 0 8px;font-size:19px} p{color:#8b949e;font-size:13.5px;margin:8px 0}
  .ok{background:#122b1b;border:1px solid #2ea043;color:#7ee787;padding:10px 12px;border-radius:8px;margin:12px 0;font-size:13px}
  .err{background:#301518;border:1px solid #f85149;color:#ffa198;padding:10px 12px;border-radius:8px;margin:12px 0;font-size:13px}
  .btn{display:inline-block;background:#238636;color:#fff;border:none;border-radius:8px;padding:10px 16px;font-size:14px;font-weight:600;cursor:pointer;text-decoration:none}
  .btn-sec{background:#21262d;border:1px solid #30363d;color:#e6edf3}
  input{width:100%;box-sizing:border-box;background:#0d1117;color:#e6edf3;border:1px solid #30363d;border-radius:8px;padding:10px;font-family:monospace;font-size:13px;margin:8px 0}
  hr{border:none;border-top:1px solid #21262d;margin:18px 0}
  code{background:#21262d;padding:2px 6px;border-radius:4px;font-size:12px}
</style></head><body><div class="card">
  <h1>Herdr Chat · GitHub App 인증 설정 (Ovis 방식)</h1>
  <p>모바일 앱이 <code>github.com/login/device</code> RFC 8628 Device Flow로 이 릴레이 허브에 안전하게 로그인합니다. Client Secret은 사용하지 않으며 허용된 본인 GitHub 계정만 접근 가능합니다.</p>
  ${banner ? `<div class="${isError ? 'err' : 'ok'}">${esc(banner)}</div>` : ''}
  ${info.githubEnabled ? `<div class="ok">
    <strong>Client ID 등록됨</strong> (<code>${esc(info.clientIdPrefix)}</code> · 허용 계정 ${info.allowedCount}명 · 연결 기기 ${info.deviceCount}대)<br/>
    GitHub App 설정 페이지에서 <strong>Enable Device Flow</strong> 체크박스만 켜고 저장하면 바로 모바일 로그인할 수 있습니다.<br/><br/>
    <a class="btn" href="${esc(appSettingsUrl)}" target="_blank" rel="noopener">GitHub App 설정 열기 (Enable Device Flow 체크)</a>
  </div>` : ''}
  <h2 style="font-size:15px;margin:16px 0 6px">방법 1. 원클릭 GitHub App 자동 생성</h2>
  <p>버튼을 누르면 비공개 GitHub App이 자동 생성되고 <code>Client ID</code>가 이 게이트웨이에 자동 저장됩니다.</p>
  <form action="https://github.com/settings/apps/new" method="post">
    <input type="hidden" name="manifest" value="${esc(manifest)}"/>
    <button type="submit" class="btn">1클릭으로 GitHub App 생성</button>
  </form>
  <hr/>
  <h2 style="font-size:15px;margin:0 0 6px">방법 2. 기존 GitHub App Client ID 직접 입력</h2>
  <form action="/setup/github-app/client-id" method="post">
    <input type="text" name="client_id" placeholder="Iv23li... 또는 Ov23li..." required/>
    <button type="submit" class="btn btn-sec">Client ID 저장</button>
  </form>
</div></body></html>`;
};
