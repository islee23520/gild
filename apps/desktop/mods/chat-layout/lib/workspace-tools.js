import { isRealAgent } from './channels.js';
import { bareAddr, shortPath, stripAnsi } from './format.js';
import { normalizeMachine } from './launcher.js';
import { isInternalHiddenTerminal, isUnassignedAgentTerminal } from './unassigned-hc.js';

export const TOOL_TARGET_KEY = 'chat-layout:tool-target';

export const TOOL_QUICK_KEYS = [
  ['↑', ['up']], ['↓', ['down']], ['←', ['left']], ['→', ['right']],
  ['Enter', ['enter']], ['Space', ['space']], ['Esc', ['esc']], ['q', ['q']], ['Ctrl+C', ['ctrl+c']],
];

const cleanWsName = (raw) => String(raw || '').trim().replace(/^#+\s*/, '');
const normCwd = (raw) => String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const isHomeOnlyPath = (p) => /^(\/home\/[^/]+|\/users\/[^/]+|[a-z]:\/users\/[^/]+|~)$/.test(p);

const matchesWorkspaceScope = ({ toolSpaceId, toolMach, toolWs, toolCwd, activeSpaceId, effMachine, effWsName, effCwd }) => {
  if (activeSpaceId && toolSpaceId && toolSpaceId === activeSpaceId) return true;
  if (toolMach !== effMachine) return false;
  if (effWsName && toolWs && toolWs.toLowerCase() === effWsName) return true;
  if (effCwd && toolCwd && !isHomeOnlyPath(effCwd) && !isHomeOnlyPath(toolCwd)) {
    if (toolCwd === effCwd || toolCwd.startsWith(`${effCwd}/`)) return true;
  }
  return false;
};

const workspaceFromWhereOrCwd = (tm, spaceName = '') => {
  const sp = cleanWsName(spaceName);
  if (sp) return sp;
  const where = String(tm?.where || '').trim();
  if (where) {
    const idx = where.indexOf(' / ');
    const head = cleanWsName(idx >= 0 ? where.slice(0, idx) : where);
    if (head) return head;
  }
  const cwd = String(tm?.foreground?.cwd || tm?.cwd || '').trim().replace(/[\\/]+$/, '');
  if (!cwd) return '';
  const base = cwd.split(/[\\/]/).pop() || '';
  return cleanWsName(base);
};

const resolveToolProgramName = (pane, tm) => {
  const fgName = String(tm?.foreground?.name || '').trim();
  const progName = String(pane?.program?.name || tm?.program?.name || '').trim();
  const rawName = String(pane?.name || tm?.name || '').trim();
  const agent = String(tm?.agent || '').trim();
  return fgName || progName || rawName || agent || 'terminal';
};

export const collectWorkspaceToolTerminals = ({
  spaceList = [],
  allPanes = [],
  allAgents = [],
  liveTerminals = [],
  hiddenAddrs = new Set(),
  activeSpaceId = '',
  activeWorkspaceName = '',
  activeCwd = '',
  activeMachine = undefined,
  scopeToWorkspace = true,
} = {}) => {
  const liveOnly = (Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address && (!t.state || t.state === 'live'));
  const termByAddr = new Map(liveOnly.map((t) => [t.address, t]));
  const spaceById = new Map((Array.isArray(spaceList) ? spaceList : []).filter((s) => s?.id).map((s) => [s.id, s]));
  const activeSpace = activeSpaceId ? (spaceById.get(activeSpaceId) || null) : null;
  const effWsName = cleanWsName(activeWorkspaceName || activeSpace?.name || '').toLowerCase();
  const effMachine = normalizeMachine(activeMachine !== undefined ? activeMachine : (activeSpace?.machine ?? null));
  const effCwd = normCwd(activeCwd || activeSpace?.folder || '');
  const hasScope = Boolean(scopeToWorkspace && (activeSpaceId || effWsName || (effCwd && !isHomeOnlyPath(effCwd))));
  const realAgentAddrs = new Set(
    (Array.isArray(allAgents) ? allAgents : [])
      .filter((a) => a?.address && isRealAgent(a))
      .map((a) => a.address),
  );
  const seen = new Set();
  const out = [];

  for (const p of Array.isArray(allPanes) ? allPanes : []) {
    const addr = String(p?.terminal || '').trim();
    if (!addr || seen.has(addr) || hiddenAddrs?.has?.(addr) || realAgentAddrs.has(addr)) continue;
    const tm = termByAddr.get(addr) || null;
    if (tm && (isInternalHiddenTerminal(tm) || isUnassignedAgentTerminal(tm))) continue;
    if (p?.program?.agent) continue;
    seen.add(addr);
    const sp = p?.space ? spaceById.get(p.space) : null;
    const wsName = workspaceFromWhereOrCwd(tm, sp?.name || '');
    const mach = normalizeMachine(sp?.machine || (addr.includes('/') ? addr.split('/')[0] : null));
    const cwd = String(tm?.foreground?.cwd || p?.cwd || tm?.cwd || '').trim();
    const isCur = matchesWorkspaceScope({
      toolSpaceId: sp?.id || p?.space || '', toolMach: mach, toolWs: wsName, toolCwd: normCwd(cwd),
      activeSpaceId, effMachine, effWsName, effCwd,
    });
    if (hasScope && !isCur) continue;
    out.push({
      address: addr,
      shortAddr: bareAddr(addr),
      machine: mach,
      machineLabel: mach || 'local',
      spaceId: sp?.id || p?.space || '',
      tabId: p?.tab || null,
      paneId: p?.pane || null,
      workspaceName: wsName || '미배정 워크스페이스',
      programName: resolveToolProgramName(p, tm),
      title: String(p?.title || tm?.title || '').trim(),
      cwd,
      folder: shortPath(cwd),
      isCurrentWorkspace: isCur,
      isUnassigned: false,
    });
  }

  for (const tm of liveOnly) {
    const addr = String(tm.address || '').trim();
    if (!addr || seen.has(addr) || hiddenAddrs?.has?.(addr) || realAgentAddrs.has(addr)) continue;
    if (isInternalHiddenTerminal(tm) || isUnassignedAgentTerminal(tm)) continue;
    seen.add(addr);
    const mach = normalizeMachine(addr.includes('/') ? addr.split('/')[0] : null);
    const cwd = String(tm.foreground?.cwd || tm.cwd || '').trim();
    const wsName = workspaceFromWhereOrCwd(tm, '');
    const isCur = matchesWorkspaceScope({
      toolSpaceId: '', toolMach: mach, toolWs: wsName, toolCwd: normCwd(cwd),
      activeSpaceId, effMachine, effWsName, effCwd,
    });
    if (hasScope && !isCur) continue;
    out.push({
      address: addr,
      shortAddr: bareAddr(addr),
      machine: mach,
      machineLabel: mach || 'local',
      spaceId: '',
      tabId: null,
      paneId: null,
      workspaceName: wsName || '미배정 워크스페이스',
      programName: resolveToolProgramName(null, tm),
      title: String(tm.title || '').trim(),
      cwd,
      folder: shortPath(cwd),
      isCurrentWorkspace: isCur,
      isUnassigned: true,
    });
  }

  return out.sort((a, b) => {
    if (a.isCurrentWorkspace !== b.isCurrentWorkspace) return a.isCurrentWorkspace ? -1 : 1;
    const wsCmp = a.workspaceName.localeCompare(b.workspaceName);
    if (wsCmp !== 0) return wsCmp;
    return a.programName.localeCompare(b.programName) || a.address.localeCompare(b.address);
  });
};

const SIDEBAR_TERM_ID = 'artifact-pane-term';

const findPaneNode = (node, id) => {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i += 1) {
      const hit = findPaneNode(node.children[i], id);
      if (hit) return hit;
    }
  }
  return null;
};

export const setRightSidebarToolTerminal = (tree, terminalAddr = '') => {
  if (!tree || typeof tree !== 'object') return null;
  const addr = String(terminalAddr || '').trim();
  const pane = findPaneNode(tree, 'artifact-pane');
  if (!pane) return null;
  const existingChild = pane.type === 'column' && Array.isArray(pane.children)
    ? pane.children.find((c) => c?.id === SIDEBAR_TERM_ID) : null;
  if (addr ? (pane.type === 'column' && String(existingChild?.content?.terminal || '').trim() === addr) : (pane.type === 'block' && !existingChild)) {
    return null;
  }
  let changed = false;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (node.id === 'artifact-pane') {
      const termChild = node.type === 'column' && Array.isArray(node.children) ? node.children.find((c) => c?.id === SIDEBAR_TERM_ID) : null;
      const curAddr = String(termChild?.content?.terminal || '').trim();
      const base = { id: 'artifact-pane', size: node.size || { px: 420 }, min: node.min || 300, hidden: Boolean(node.hidden) };
      if (addr) {
        if (node.type === 'column' && curAddr === addr) return node;
        changed = true;
        return {
          ...base, type: 'column', resizable: true,
          children: [
            { id: 'artifact-pane-top', type: 'block', size: { px: 96 }, min: 76, content: { mod: 'chat-layout', props: { role: 'artifact-sidebar' } } },
            { id: SIDEBAR_TERM_ID, type: 'block', size: { weight: 1 }, min: 160, content: { terminal: addr } },
          ],
        };
      }
      if (node.type === 'block' && !termChild) return node;
      changed = true;
      return { ...base, type: 'block', content: { mod: 'chat-layout', props: { role: 'artifact-sidebar' } } };
    }
    return Array.isArray(node.children) ? { ...node, children: node.children.map(walk) } : node;
  };
  const next = walk(JSON.parse(JSON.stringify(tree)));
  return changed ? next : null;
};

export const syncRightSidebarToolTerminal = ({ activeTab, tools = [], selectedAddr = '', isDrawerOverlay = false, layout, run, checking } = {}) => {
  const wanted = !isDrawerOverlay && activeTab === 'tools' && tools.length > 0
    ? (tools.find((it) => it.address === selectedAddr)?.address || tools[0].address)
    : '';
  if (!checking?.() && typeof layout === 'function' && typeof run === 'function') {
    const next = setRightSidebarToolTerminal(layout(), wanted);
    if (next) run('layout.set', { layout: next });
  }
  return Boolean(wanted);
};

export const formatToolScreenLines = (raw, maxLines = 42) => {
  const clean = stripAnsi(String(raw || '')).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean.split('\n');
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  return lines.slice(-maxLines);
};

export const refreshToolScreen = (view, addr, cx, { hc, force = false } = {}) => {
  if (!view || !addr || !hc || !cx?.spawn) return;
  const map = view.toolScreens || (view.toolScreens = new Map());
  const cur = map.get(addr);
  const now = Date.now();
  if (!force && cur && (cur.loading || (now - (cur.at || 0)) < 1800)) return;
  map.set(addr, { ...(cur || { lines: [], error: '' }), loading: true });
  cx.spawn(async (ncx) => {
    try {
      const res = await hc(['read', '--lines', '60', addr]).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
      if (res?.code === 0) {
        map.set(addr, { lines: formatToolScreenLines(res.stdout, 44), error: '', loading: false, at: Date.now() });
      } else {
        map.set(addr, { lines: cur?.lines || [], error: String(res?.stderr || '화면을 읽지 못했습니다.').trim(), loading: false, at: Date.now() });
      }
    } finally {
      ncx?.notify?.();
    }
  });
};

export const sendToolKey = (addr, keys, view, cx, { hc, notify } = {}) => {
  if (!addr || !Array.isArray(keys) || !keys.length || !hc || !cx?.spawn) return;
  cx.spawn(async (ncx) => {
    const res = await hc(['keys', addr, ...keys]).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
    if (res?.code !== 0) {
      notify?.({ title: '도구 키 전송 실패', body: String(res?.stderr || res?.stdout || '').trim(), level: 'error' });
    }
    ncx?.timer?.after?.(180, (tCx) => refreshToolScreen(view, addr, tCx || ncx, { hc, force: true }));
    ncx?.notify?.();
  });
};

export const sendToolCommand = (addr, text, view, cx, { hc, notify, onDone = null } = {}) => {
  const val = String(text || '');
  if (!addr || !val.trim() || !hc || !cx?.spawn) return;
  cx.spawn(async (ncx) => {
    const res = await hc(['send', '--force', addr, val]).catch((err) => ({ code: 1, stderr: String(err?.message || err) }));
    if (res?.code !== 0) {
      notify?.({ title: '도구 명령 전송 실패', body: String(res?.stderr || res?.stdout || '').trim(), level: 'error' });
      onDone?.(false);
    } else {
      onDone?.(true);
      ncx?.timer?.after?.(260, (tCx) => refreshToolScreen(view, addr, tCx || ncx, { hc, force: true }));
    }
    ncx?.notify?.();
  });
};
