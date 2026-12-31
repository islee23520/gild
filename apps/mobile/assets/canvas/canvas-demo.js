export function createDemoCanvasDoc() {
  const rows = [
    ['owner', 'trigger', 'You · Owner', '목표·음성·크론', 'TRIGGER', 'owner', 'owner', 24, 200, null, 'spec', { prompt: 'Start unified workflow.' }],
    ['sora', 'agent', '소라 · 설계', '스펙·웨이브 분해', 'COORDINATOR', 'architect', 'sora', 248, 112, 'spec', 'plan', { prompt: 'Decompose into DAG waves and swarm cluster.' }],
    ['haeun', 'agent', '하은 · 기억', '기억·DESIGN 주입', 'MEMFS · TOKEN', 'visual-engineering', 'haeun', 248, 288, 'spec', 'any', { prompt: 'Load DESIGN.md tokens and durable memory.' }],
    ['taemin', 'join', '병렬 배치', '격리 브랜치·스폰', 'SPLIT · 태민', 'systems', 'taemin', 488, 200, 'any', 'task', { mode: 'join' }],
    ['mina', 'agent', 'Studio UI', 'canvas-*.js · 0 deps', 'MINA · WORKING', 'visual-engineering', 'mina', 720, 72, 'task', 'diff', { cluster: 'default', prompt: 'Build zero-dep obsidian studio.' }],
    ['leo', 'hc_lane', 'E2EE Relay', 'codex · 0 deps', 'LEO · HC_LANE', 'ops', 'leo', 720, 200, 'task', 'diff', { cluster: 'default', prompt: 'Wire authenticated relay endpoints.' }],
    ['juno', 'agent', '핫픽스 대기', '@호출 시 기상', 'JUNO · WAITING', 'quick', 'juno', 720, 328, 'task', 'diff', { cluster: 'default', prompt: 'Standby hotfix lane.' }],
    ['sion', 'swarm_group', '시온 · #4', '검증 후 게이트 전달', '@VERIFIER', 'review', 'sion', 1008, 176, 'diff', 'report', { mode: 'loop', prompt: 'Verify tests, LOC cap, and WCAG AA.' }],
    ['gate', 'approval_gate', '오너 승인', 'Touch ID 대기', 'APPROVAL', 'owner', 'owner', 1248, 112, 'report', 'any', { mode: 'approval_gate' }],
    ['rev', 'branch', '롤백 분기', '1 undone', 'ROLLBACK', 'systems', 'taemin', 1248, 288, 'report', 'any', { mode: 'branch' }],
  ];
  const nodes = Object.fromEntries(rows.map(([id, kind, label, subtitle, role, category, teammateId, x, y, inT, outT, extra = {}]) => [
    id, { id, kind, label, subtitle, role, category, teammateId, position: { x, y }, inputs: inT ? [{ id: 'in', label: inT, dataType: inT }] : [], outputs: outT ? [{ id: 'out', label: outT, dataType: outT }] : [], prompt: '', ...extra },
  ]));
  const linkDefs = [
    ['e1', 'data', 'owner', 'sora'], ['e2', 'data', 'owner', 'haeun'], ['e3', 'data', 'sora', 'taemin'], ['e4', 'data', 'haeun', 'taemin'],
    ['e5', 'data', 'taemin', 'mina'], ['e6', 'data', 'taemin', 'leo'], ['e7', 'data', 'taemin', 'juno'], ['e8', 'data', 'mina', 'sion'],
    ['e9', 'data', 'leo', 'sion'], ['e10', 'data', 'juno', 'sion'], ['e11', 'data', 'sion', 'gate'], ['e12', 'error', 'sion', 'rev'],
    ['e13', 'error', 'rev', 'haeun'], ['m1', 'mention', 'mina', 'leo', '@leo'], ['m2', 'mention', 'taemin', 'juno', '@juno'],
  ];
  const edges = Object.fromEntries(linkDefs.map(([id, kind, f, t, label]) => [id, { id, kind, from: { nodeId: f, portId: 'out' }, to: { nodeId: t, portId: 'in' }, ...(label ? { label } : {}) }]));
  return { schema: 'gild-canvas-v1', id: 'demo-hybrid', title: 'Gild Unified Canvas · OmO DAG × AGY Swarm', rev: 1, nodes, edges };
}

export const demoOverlay = () => ({
  statuses: { owner: 'running', sora: 'done', haeun: 'done', taemin: 'running', mina: 'running', leo: 'running', juno: 'waiting', sion: 'running', gate: 'paused', rev: 'waiting' },
  boardTail: [
    { who: '@sora', text: '웨이브 3단계 분해 완료, 스웜 클러스터에 태스크 배정.' },
    { who: '@mina', text: '@leo Studio UI 포트 계약 확정 · /api/canvas/* 연결 대기.' },
    { who: '@leo', text: 'E2EE v2 RPC 및 인증 SSE 엔드포인트 테스트 통과.' },
    { who: '@sion', text: 'LOC<=250 및 WCAG AA 4.5:1 검증 #4 수행 중.' },
  ],
  pendingApprovals: [
    { challengeId: 'ap-1', nodeId: 'gate', teammateId: 'mina', title: '미나 · E2EE Canvas 라우트 머지', subtitle: 'diff +188 / -14 · verify-local 통과', pauseReason: 'awaiting_approval' },
    { challengeId: 'ap-2', nodeId: 'gate', teammateId: 'leo', title: '레오 · 플릿 배포 태그 푸시', subtitle: 'host-local 검증 완료 · Touch ID 대기', pauseReason: 'awaiting_approval' },
  ],
  activePillIdx: 0, tryCount: 4, keptCount: 6, waffleDone: 15, waffleTotal: 24,
});
