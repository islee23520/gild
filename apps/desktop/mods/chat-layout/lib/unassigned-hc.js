import { buildParentIndex, resolveParentAddress } from './dori-visibility.js';
import { bareAddr, shortPath } from './format.js';
import { normalizeMachine } from './launcher.js';

const KNOWN_AGENT_RE = /^(?:antigravity|agy|claude(?:-code)?|codex|omo|pi|opencode|aider|gemini|cursor-agent)$/i;
const NON_AGENT_PROGRAM_RE = /^(?:mole|mo|bash|zsh|fish|sh|dash|ash|ksh|tcsh|csh|pwsh|powershell|cmd(?:\.exe)?|nvim|vim|vi|nano|tmux|screen|htop|btop|top|glances|lazygit|tig|yazi|ranger|lf|mc|fzf|watch|less|more|man|ssh|sftp|mosh)$/i;
const SHELL_WRAP_RE = /^(?:ba|z|fi|da|a|k|tc|c)?sh$|^env$/i;

const cmdBase = (raw) => String(raw || '').trim().split(/[\\/]/).pop().toLowerCase();

export const isNonAgentProgram = (obj) => {
  if (!obj || typeof obj !== 'object') return false;
  const direct = [
    obj.program?.key, obj.program?.name, obj.app, obj.report?.app, obj.status?.app,
    obj.agent, obj.pane_name, obj.name,
  ].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean);
  if (direct.some((v) => KNOWN_AGENT_RE.test(v))) return false;
  if (direct.some((v) => NON_AGENT_PROGRAM_RE.test(v))) return true;
  const argv = Array.isArray(obj.foreground?.argv) ? obj.foreground.argv : (Array.isArray(obj.fgArgv) ? obj.fgArgv : null);
  if (argv?.length) {
    const b0 = cmdBase(argv[0]);
    const target = SHELL_WRAP_RE.test(b0) && argv[1] && !String(argv[1]).startsWith('-') ? cmdBase(argv[1]) : b0;
    if (target && KNOWN_AGENT_RE.test(target)) return false;
    if (target && NON_AGENT_PROGRAM_RE.test(target)) return true;
  }
  return false;
};

export const isInternalHiddenTerminal = (tm) => {
  if (!tm || typeof tm !== 'object') return false;
  const labels = tm.labels && typeof tm.labels === 'object' ? tm.labels : null;
  if (!labels) return false;
  if (String(labels['herdr-chat.role'] || '').trim().toLowerCase() === 'host') return true;
  const isTrue = (v) => v === true || String(v || '').trim().toLowerCase() === 'true';
  return isTrue(labels['herdr-chat.hidden']) || isTrue(labels['dori.hidden']) || isTrue(labels['herdr.hidden']);
};

export const isUnassignedAgentTerminal = (tm) => {
  if (!tm || typeof tm !== 'object') return false;
  if (isNonAgentProgram(tm)) return false;
  if (tm.program && typeof tm.program.agent === 'boolean') return tm.program.agent;
  const app = String(tm.report?.app || tm.status?.app || '').trim();
  if (app && KNOWN_AGENT_RE.test(app)) return true;
  const ag = String(tm.agent || '').trim();
  if (ag && KNOWN_AGENT_RE.test(ag)) return true;
  const fg = String(tm.foreground?.name || '').trim();
  if (fg && KNOWN_AGENT_RE.test(fg)) return true;
  const tpl = String(tm.template || '').trim();
  if (tpl && KNOWN_AGENT_RE.test(tpl.split('-')[0])) return true;
  return false;
};

export const describeUnassignedTerminal = (tm) => {
  const addr = String(tm?.address || '').trim();
  const machine = addr.includes('/') ? normalizeMachine(addr.split('/')[0]) : null;
  const cwd = tm?.foreground?.cwd || tm?.cwd || null;
  const rawName = String(tm?.name || '').trim();
  const rawTitle = String(tm?.title || '').trim();
  const progName = String(tm?.program?.name || tm?.agent || tm?.template || '').trim();
  const displayName = rawName || (rawTitle && !/^[~/]|^[A-Za-z]:\\/.test(rawTitle) ? rawTitle : '') || progName || bareAddr(addr) || 'HC';
  const status = typeof tm?.status === 'string' ? tm.status : (tm?.status?.state || null);
  const isAgent = isUnassignedAgentTerminal(tm);
  return {
    address: addr,
    machine,
    cwd,
    fgPid: tm?.foreground?.pid || null,
    fgArgv: Array.isArray(tm?.foreground?.argv) ? tm.foreground.argv : (Array.isArray(tm?.argv) ? tm.argv : null),
    createdMs: tm?.created_ms || null,
    spaceId: '',
    tabId: null,
    paneId: null,
    parentAddress: null,
    name: displayName,
    tabLabel: `hc ${bareAddr(addr)}`,
    spaceName: displayName,
    folder: shortPath(cwd),
    branch: null,
    title: rawTitle || rawName || null,
    status: status || 'idle',
    seq: tm?.status_ms || 0,
    app: tm?.report?.app || tm?.status?.app || null,
    where: tm?.where || null,
    tmAgent: tm?.agent || null,
    tmTemplate: tm?.template || null,
    program: tm?.program || (progName ? { name: progName, agent: isAgent } : null),
    isAgent,
    isSubAgent: true,
    isUnassigned: true,
  };
};

export const hasLiveParentTerminal = (tm, liveTerminals = [], parentIdx = null) => {
  if (!tm?.parent) return false;
  const idx = parentIdx || buildParentIndex((Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address && t.state === 'live'));
  return Boolean(resolveParentAddress(tm.parent, tm.address, idx));
};

export const collectUnassignedHcTerminals = ({
  liveTerminals = [],
  allPanes = [],
  allAgents = [],
  spaceList = null,
  machineList = [],
  hiddenAddrs = new Set(),
} = {}) => {
  const liveOnly = (Array.isArray(liveTerminals) ? liveTerminals : []).filter((t) => t?.address && t.state === 'live');
  const parentIdx = buildParentIndex(liveOnly, machineList);
  const validSpaces = Array.isArray(spaceList) ? new Set(spaceList.map((s) => s?.id).filter(Boolean)) : null;
  const validPanes = (allPanes || []).filter((p) => p && (!validSpaces || !p.space || validSpaces.has(p.space)));
  const paneTerms = new Set(validPanes.map((p) => p?.terminal).filter(Boolean));
  const validPaneIds = new Set(validPanes.map((p) => p?.pane).filter(Boolean));
  const placedAgents = new Set((allAgents || []).filter((a) => a?.address && (
    (a.pane && (validSpaces ? validPaneIds.has(a.pane) : true))
    || (a.space && (!validSpaces || validSpaces.has(a.space)))
  )).map((a) => a.address));
  const seen = new Set();
  const out = [];
  for (const tm of liveOnly) {
    const addr = String(tm?.address || '').trim();
    if (!addr || seen.has(addr)) continue;
    if (hasLiveParentTerminal(tm, liveOnly, parentIdx)) continue;
    if (paneTerms.has(addr) || placedAgents.has(addr)) continue;
    if (hiddenAddrs?.has?.(addr) || isInternalHiddenTerminal(tm)) continue;
    seen.add(addr);
    const info = describeUnassignedTerminal(tm);
    const mach = info.machine;
    out.push({
      terminal: tm,
      info,
      address: addr,
      machine: mach,
      name: info.name,
      cwd: info.cwd || '',
      status: info.status,
      isAgent: info.isAgent,
      archiveKey: `${mach || 'local'}::unassigned::${addr}`,
    });
  }
  return out;
};

export const appendUnassignedSpaceRows = ({
  liveTerminals = [], allPanes = [], allAgents = [], spaceList = null, machineList = [], hiddenAddrs = new Set(),
  archivedSet = new Set(), query = '', ensureMachine,
}) => {
  const q = String(query || '').trim().toLowerCase();
  let added = 0;
  for (const u of collectUnassignedHcTerminals({ liveTerminals, allPanes, allAgents, spaceList, machineList, hiddenAddrs })) {
    if (archivedSet.has(u.archiveKey)) continue;
    const whereWs = String(u.terminal?.where || '').split(' / ')[0].trim();
    const cwdWs = String(u.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
    const workspaceHint = (whereWs || cwdWs).replace(/^#+\s*/, '');
    const hay = `${u.name} ${u.address} ${u.cwd} ${workspaceHint} ${u.terminal?.agent || ''} ${u.machine || 'local'}`.toLowerCase();
    if (q && !hay.includes(q)) continue;
    const grp = ensureMachine(u.machine);
    grp.spaces.push({
      space: null, id: `hc:${u.address}`, machine: u.machine, name: u.name, cwd: u.cwd, branch: '', gitTail: '',
      workspaceHint,
      isWorktree: false, isUnassigned: true, isUnassignedAgent: u.isAgent, unassignedAddress: u.address,
      unassignedTerminal: u.terminal, active: false, status: u.status, agentCount: u.isAgent ? 1 : 0,
      agents: u.isAgent ? [u.info] : [], primaryAgent: u.info, panes: [], archiveKey: u.archiveKey,
    });
    added += 1;
  }
  return added;
};

export const mergeUnassignedAgents = ({ chatAgents = [], liveTerminals = [], paneMap = new Map(), spaceList = null, machineList = [], hiddenAddrs = new Set() }) => {
  const listed = new Set(chatAgents.map((a) => a?.address).filter(Boolean));
  const extra = collectUnassignedHcTerminals({ liveTerminals, allPanes: [...paneMap.values()], allAgents: chatAgents, spaceList, machineList, hiddenAddrs })
    .filter((u) => u.isAgent && !listed.has(u.address))
    .map((u) => ({ ...u.info, space: `hc:${u.address}`, space_name: u.name, pane: null, pinned: false }));
  return extra.length ? [...chatAgents, ...extra] : chatAgents;
};

export const appendUnassignedOrphanAgents = ({ liveTerminals = [], allPanes = [], allAgents = [], spaceList = null, machineList = [], hiddenAddrs = new Set(), coveredAddrs = new Set(), ensureGroup }) => {
  for (const u of collectUnassignedHcTerminals({ liveTerminals, allPanes, allAgents, spaceList, machineList, hiddenAddrs })) {
    if (!u.isAgent || coveredAddrs.has(u.address)) continue;
    coveredAddrs.add(u.address);
    const mg = ensureGroup(u.machine);
    mg.orphanAgents.push({ info: u.info, children: [] });
    mg.sessionCount += 1;
    if (u.info.status === 'blocked') mg.blockedCount += 1;
  }
};
