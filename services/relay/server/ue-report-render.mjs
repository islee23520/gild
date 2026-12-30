const escapeHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const isUnrealAutomationReportHtml = (html = '') => {
  const s = String(html || '');
  return (
    s.includes('/bower_components/dustjs-linkedin/') ||
    (s.includes('Automation Test Results') && s.includes('/bower_components/'))
  );
};

export const renderUnrealAutomationReportHtml = (rawJsonText, { fileName = 'index.html' } = {}) => {
  let report = null;
  try {
    report = JSON.parse(String(rawJsonText || '').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  if (!report || typeof report !== 'object') return null;

  const succeeded = Number(report.succeeded || 0);
  const warnings = Number(report.succeededWithWarnings || 0);
  const failed = Number(report.failed || 0);
  const notRun = Number(report.notRun || 0);
  const duration = Number(report.totalDuration || 0);
  const created = escapeHtml(report.reportCreatedOn || '');
  const devices = Array.isArray(report.devices) ? report.devices : [];
  const tests = Array.isArray(report.tests) ? report.tests : [];

  const statusTone = failed > 0 ? '#ef4444' : (warnings > 0 ? '#f59e0b' : '#22c55e');
  const statusLabel = failed > 0 ? `FAILED (${failed})` : (warnings > 0 ? `WARNINGS (${warnings})` : `PASSED (${succeeded})`);

  const deviceCards = devices.map((d) => {
    const bits = [d.platform, d.oSVersion, d.gPU, d.cPUModel, d.rAMInGB ? `${d.rAMInGB}GB RAM` : '', d.renderMode]
      .map((v) => String(v || '').trim()).filter(Boolean);
    return `<div class="card dev"><div class="dev-name">${escapeHtml(d.deviceName || d.instanceName || 'Device')}</div><div class="muted">${escapeHtml(bits.join(' · '))}</div></div>`;
  }).join('');

  const testRows = tests.map((t, idx) => {
    const st = String(t.state || 'Unknown');
    const stLow = st.toLowerCase();
    const cls = stLow.includes('fail') ? 'fail' : (Number(t.warnings || 0) > 0 || stLow.includes('warn') ? 'warn' : (stLow.includes('success') || stLow.includes('pass') ? 'pass' : 'muted'));
    const entries = Array.isArray(t.entries) ? t.entries : [];
    const artifacts = Array.isArray(t.artifacts) ? t.artifacts : [];
    const dur = Number(t.duration || 0).toFixed(3);
    const entryHtml = entries.length
      ? `<div class="entries">${entries.slice(0, 60).map((e) => {
          const ev = e?.event || e || {};
          const et = String(ev.type || 'Info');
          const eCls = et.toLowerCase().includes('err') ? 'fail' : (et.toLowerCase().includes('warn') ? 'warn' : 'muted');
          const loc = e?.filename ? ` (${escapeHtml(e.filename)}:${escapeHtml(e.lineNumber || '')})` : '';
          return `<div class="entry"><span class="tag ${eCls}">${escapeHtml(et)}</span><span>${escapeHtml(ev.message || JSON.stringify(ev))}${loc}</span></div>`;
        }).join('')}</div>`
      : '<div class="muted small">상세 로그 엔트리 없음</div>';
    const artHtml = artifacts.length
      ? `<div class="arts">${artifacts.map((a) => {
          const fn = escapeHtml(a.name || a.id || 'artifact');
          const rel = a.files?.unapproved || a.files?.approved || a.files?.difference || '';
          return rel && /\.(png|jpe?g|webp|gif)$/i.test(rel)
            ? `<figure class="art"><img src="${escapeHtml(rel)}" alt="${fn}" loading="lazy"/><figcaption>${fn}</figcaption></figure>`
            : `<div class="muted small">Artifact: ${fn}</div>`;
        }).join('')}</div>`
      : '';
    return `<details class="test ${cls}" ${idx < 3 || cls === 'fail' ? 'open' : ''}>
      <summary>
        <span class="badge ${cls}">${escapeHtml(st)}</span>
        <span class="t-main"><span class="t-name">${escapeHtml(t.testDisplayName || t.fullTestPath || `Test #${idx + 1}`)}</span><span class="t-path">${escapeHtml(t.fullTestPath || '')}</span></span>
        <span class="t-meta">${dur}s${t.warnings ? ` · W:${t.warnings}` : ''}${t.errors ? ` · E:${t.errors}` : ''}</span>
      </summary>
      <div class="t-body">${entryHtml}${artHtml}</div>
    </details>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Unreal Automation Test Results</title>
<style>
  :root{color-scheme:dark light;--bg:#0f1117;--card:#171b24;--bd:#283042;--fg:#e8edf5;--muted:#9aa6bd;--pass:#22c55e;--warn:#f59e0b;--fail:#ef4444;--acc:#60a5fa}
  @media(prefers-color-scheme:light){:root{--bg:#f6f8fb;--card:#fff;--bd:#dbe2ee;--fg:#141a24;--muted:#5c687d}}
  *{box-sizing:border-box} body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg);line-height:1.45}
  .wrap{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
  .hdr{display:flex;flex-wrap:wrap;align-items:center;gap:10px;justify-content:space-between;padding:14px 16px;background:var(--card);border:1px solid var(--bd);border-radius:12px}
  .title{font-size:17px;font-weight:700;margin:0}.sub{font-size:12px;color:var(--muted);margin-top:2px}
  .pill{padding:5px 11px;border-radius:999px;font-size:12px;font-weight:700;color:#fff;background:${statusTone}}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
  .kpi{background:var(--card);border:1px solid var(--bd);border-radius:10px;padding:12px}.kpi .v{font-size:22px;font-weight:800}.kpi .l{font-size:11px;color:var(--muted);margin-top:2px}
  .pass-c{color:var(--pass)}.warn-c{color:var(--warn)}.fail-c{color:var(--fail)}
  .card{background:var(--card);border:1px solid var(--bd);border-radius:10px;padding:12px}.dev-name{font-weight:700;font-size:13px;margin-bottom:3px}
  .muted{color:var(--muted);font-size:12px}.small{font-size:11.5px}
  details.test{background:var(--card);border:1px solid var(--bd);border-left:3px solid var(--bd);border-radius:10px;overflow:hidden}
  details.test.pass{border-left-color:var(--pass)}details.test.warn{border-left-color:var(--warn)}details.test.fail{border-left-color:var(--fail)}
  summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:10px;padding:11px 12px}summary::-webkit-details-marker{display:none}
  .badge{font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:6px;flex-shrink:0;background:rgba(148,163,184,.18)}
  .badge.pass{color:var(--pass);background:rgba(34,197,94,.16)}.badge.warn{color:var(--warn);background:rgba(245,158,11,.16)}.badge.fail{color:var(--fail);background:rgba(239,68,68,.16)}
  .t-main{flex:1;min-width:0;display:flex;flex-direction:column}.t-name{font-weight:600;font-size:13.5px;word-break:break-word}.t-path{font-size:11px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all}
  .t-meta{font-size:11.5px;color:var(--muted);font-family:ui-monospace,monospace;flex-shrink:0}
  .t-body{padding:10px 12px;border-top:1px solid var(--bd);display:flex;flex-direction:column;gap:8px}
  .entry{display:flex;gap:8px;font-size:12px;font-family:ui-monospace,monospace;word-break:break-word}.tag{font-size:10px;font-weight:700;padding:1px 5px;border-radius:4px;height:fit-content}
  .tag.fail{color:var(--fail);background:rgba(239,68,68,.15)}.tag.warn{color:var(--warn);background:rgba(245,158,11,.15)}.tag.muted{color:var(--muted);background:rgba(148,163,184,.14)}
  .arts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}.art{margin:0}.art img{width:100%;border-radius:8px;border:1px solid var(--bd)}.art figcaption{font-size:11px;color:var(--muted);margin-top:4px}
</style>
</head>
<body>
<div class="wrap">
  <div class="hdr">
    <div><h1 class="title">Unreal Automation Test Results</h1><div class="sub">${escapeHtml(fileName)}${created ? ` · ${created}` : ''} · Total ${duration.toFixed(2)}s</div></div>
    <div class="pill">${statusLabel}</div>
  </div>
  <div class="grid">
    <div class="kpi"><div class="v pass-c">${succeeded}</div><div class="l">Succeeded</div></div>
    <div class="kpi"><div class="v warn-c">${warnings}</div><div class="l">Warnings</div></div>
    <div class="kpi"><div class="v fail-c">${failed}</div><div class="l">Failed</div></div>
    <div class="kpi"><div class="v">${notRun}</div><div class="l">Not Run</div></div>
  </div>
  ${deviceCards}
  <div style="display:flex;flex-direction:column;gap:8px">${testRows || '<div class="card muted">테스트 항목이 없습니다.</div>'}</div>
</div>
</body>
</html>`;
};
