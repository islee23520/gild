export const OWNER_CAST = {
  id: 'owner',
  name: 'You',
  koName: '오너',
  role: 'Owner Operator',
  vibe: '목표 · 트리거 · 생체 승인',
  avatarFile: 'user-avatar.png',
  initial: 'Y',
  ringToken: '#34D399',
  tintToken: '#0C261E',
};

export const TEAMMATE_CAST = [
  { id: 'sora', name: 'Sora', koName: '소라', role: 'Sharp Architect', vibe: '차분한 구조 설계자', avatarFile: 'teammate-sora.png', initial: 'S', ringToken: '#34D399', tintToken: '#0C261E' },
  { id: 'mina', name: 'Mina', koName: '미나', role: 'Fast Builder', vibe: '속도전 실행가', avatarFile: 'teammate-mina.png', initial: 'M', ringToken: '#6EE7B7', tintToken: '#0C261E' },
  { id: 'yuna', name: 'Yuna', koName: '유나', role: 'Deep Debugger', vibe: '정밀 추적 분석가', avatarFile: 'teammate-yuna.png', initial: 'U', ringToken: '#B6C0CE', tintToken: '#15181F' },
  { id: 'haeun', name: 'Haeun', koName: '하은', role: 'Visual Craft', vibe: '디테일 UI 장인', avatarFile: 'teammate-haeun.png', initial: 'H', ringToken: '#FBBF24', tintToken: '#2A200B' },
  { id: 'taemin', name: 'Taemin', koName: '태민', role: 'Systems Guard', vibe: '안정성 수호자', avatarFile: 'teammate-taemin.png', initial: 'T', ringToken: '#929DAD', tintToken: '#15181F' },
  { id: 'sion', name: 'Sion', koName: '시온', role: 'Creative Strategist', vibe: '발상 전환 전략가', avatarFile: 'teammate-sion.png', initial: 'Si', ringToken: '#34D399', tintToken: '#0C261E' },
  { id: 'juno', name: 'Juno', koName: '주노', role: 'Pragmatic Fixer', vibe: '유쾌한 실용 해결사', avatarFile: 'teammate-juno.png', initial: 'J', ringToken: '#929DAD', tintToken: '#101217' },
  { id: 'leo', name: 'Leo', koName: '레오', role: 'Steady Ops', vibe: '든든한 백엔드 파트너', avatarFile: 'teammate-leo.png', initial: 'L', ringToken: '#B6C0CE', tintToken: '#101217' },
];

export const DEFAULT_AVATAR_FILE = 'gild-default-avatar.png';

const ROLE_HINTS = [
  [/architect|coord|plan|spec|설계/, 'sora'],
  [/visual|design|memfs|memory|token|기억|디자인/, 'haeun'],
  [/debug|trace|analy|audit|연구|분석/, 'yuna'],
  [/guard|security|split|dispatch|launch|배치|보안/, 'taemin'],
  [/verif|strateg|review|gate|loop|검증/, 'sion'],
  [/fix|hotfix|repair|patch|핫픽스|수정/, 'juno'],
  [/ops|relay|deploy|infra|hc_lane|백엔드|배포/, 'leo'],
  [/build|quick|code|ui|worker|구현|실행/, 'mina'],
];

export function fnv1a32(input) {
  const s = String(input ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function fmix32(input) {
  let h = input >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h >>> 0;
}

export function characterById(id) {
  const key = String(id ?? '').trim().toLowerCase();
  if (!key || key === 'auto') return null;
  if (key === 'owner' || key === 'you') return OWNER_CAST;
  return TEAMMATE_CAST.find((tm) => tm.id === key) || null;
}

export function resolveCharacterForNode(node) {
  if (!node || typeof node !== 'object') return TEAMMATE_CAST[0];
  const explicit = characterById(node.teammateId || node.characterId);
  if (explicit) return explicit;
  if (node.kind === 'trigger' || node.kind === 'approval_gate') return OWNER_CAST;
  const hay = [node.role, node.category, node.kind, node.label, node.mode]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  for (const [re, cid] of ROLE_HINTS) {
    if (re.test(hay)) return characterById(cid) || TEAMMATE_CAST[0];
  }
  const seed = String(node.id || node.label || 'sora').trim().toLowerCase();
  return TEAMMATE_CAST[fmix32(fnv1a32(seed)) % TEAMMATE_CAST.length];
}

export function avatarUrlFor(charId, avatarBaseUrl) {
  const ch = characterById(charId);
  const file = ch ? ch.avatarFile : DEFAULT_AVATAR_FILE;
  const base = String(avatarBaseUrl ?? '').trim().replace(/\/+$/, '');
  return base ? `${base}/${file}` : `../avatars/${file}`;
}

export function allCharacters() {
  return [OWNER_CAST, ...TEAMMATE_CAST];
}
