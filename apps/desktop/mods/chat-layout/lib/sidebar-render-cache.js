import { orderAgentsBySpaceOrder } from './agent-order.js';
import { filterNavigableAgents } from './channels.js';
import { normalizeMachine } from './launcher.js';
import { collectVisibleWorkspaceOrder } from './nav-order.js';
import { collectPinnedAddrs } from './pins.js';
import { buildHerdrAgentsModel, buildHerdrSpacesModel } from './sidebar-herdr-model.js';
import { collectVisibleSidebarAgentOrder } from './sidebar-scrub.js';
import { isNonAgentProgram } from './unassigned-hc.js';

const SIDEBAR_MODEL_TTL_MS = 2500;
const SIDEBAR_STATE_TTL_MS = 600;
const SIDEBAR_DORI_FEED_TTL_MS = 1200;
const COMPOSER_MENU_TTL_MS = 30000;
export const ROOM_WARM_INITIAL = 3;
export const ROOM_WARM_MID = 6;
export const ROOM_VISIBLE_INIT = 10;

const fastAgentSig = (list) => {
  let out = `${list.length}:`;
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    out += `${a?.address || ''},${a?.status || ''},${a?.space || ''},${a?.space_name || ''},${a?.pane || ''},${a?.tab || ''},${a?.tab_name || ''},${a?.branch || ''},${a?.cwd || ''},${a?.title || ''},${a?.pinned ? 1 : 0},${a?.program?.agent ? 1 : 0},${a?.program?.key || ''},${a?.program?.name || ''},${a?.app || ''},${a?.pane_name || ''},${a?.name || ''},${a?.isPrimaryAgent ? 1 : 0},${typeof a?.template === 'string' ? a.template : ''},${a?.labels ? Object.entries(a.labels).map(([k, v]) => `${k}=${v}`).join('/') : ''},${isNonAgentProgram(a) ? 1 : 0};`;
  }
  return out;
};

const fastSpaceSig = (list) => {
  let out = `${list.length}:`;
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i], tabs = Array.isArray(s?.tabs) ? s.tabs.map((tb) => `${tb?.id || ''}:${tb?.name || ''}`).join('~') : '';
    out += `${s?.id || ''},${s?.name || ''},${s?.active ? 1 : 0},${s?.status || ''},${tabs};`;
  }
  return out;
};

const fastTermSig = (list) => {
  let out = `${list.length}:`;
  for (let i = 0; i < list.length; i += 1) {
    const tm = list[i], lb = tm?.labels;
    const lbSig = lb ? `${lb['hc.role'] || ''}/${lb['gild.role'] || ''}/${lb['herdr-chat.role'] || ''}/${lb['omo.subagent'] || ''}/${lb['omo.role'] || ''}/${lb['omo.category'] || ''}/${lb['gild.hidden'] || ''}/${lb['gild.internal'] || ''}/${lb['herdr.hidden'] || ''}/${lb['herdr-chat.hidden'] || ''}/${lb['dori.hidden'] || ''}` : '';
    out += `${tm?.address || ''},${tm?.state || ''},${tm?.status || ''},${tm?.parent || ''},${tm?.name || ''},${tm?.pane_name || ''},${tm?.title || ''},${tm?.where || ''},${tm?.paneId || ''},${tm?.pane || ''},${tm?.foreground?.cwd || tm?.cwd || ''},${tm?.agent || ''},${tm?.program?.agent ? 1 : 0},${tm?.program?.key || ''},${tm?.program?.name || ''},${tm?.app || ''},${isNonAgentProgram(tm) ? 1 : 0},${tm?.isPrimaryAgent ? 1 : 0},${tm?.template || ''},${tm?.foreground?.name || ''},${lbSig};`;
  }
  return out;
};

const buildLightweightSpaceRank = (spaceList, spaceOrder, archivedSet) => {
  const orderIdx = new Map((Array.isArray(spaceOrder) ? spaceOrder : []).map((id, i) => [id, i])), visible = [];
  for (let i = 0; i < spaceList.length; i += 1) {
    const s = spaceList[i]; if (!s?.id || archivedSet?.has?.(`${normalizeMachine(s.machine) || 'local'}::space::${s.id}`)) continue;
    visible.push({ id: s.id, ord: orderIdx.has(s.id) ? orderIdx.get(s.id) : 99999, idx: i });
  }
  visible.sort((a, b) => (a.ord - b.ord) || (a.idx - b.idx));
  return { rankMap: new Map(visible.map((v, i) => [v.id, i])), totalSpaces: visible.length };
};

export const resolveSidebarStateMemo = (view, readFn, normalizeFn, now = Date.now(), rev = null) => {
  const prev = view?._sbStateMemo;
  const hasRev = rev !== null && rev !== undefined && rev !== 0;
  if (prev) {
    if (hasRev && prev.rev === rev) return prev.val;
    if (!hasRev && (now - prev.at) < SIDEBAR_STATE_TTL_MS) return prev.val;
  }
  const raw = readFn();
  const arch = Array.isArray(raw?.archived) ? raw.archived : [];
  const ord = Array.isArray(raw?.spaceOrder) ? raw.spaceOrder : [];
  const sig = `${raw?.viewMode || ''}|${arch.length}|${arch[0]?.key || ''}|${arch[arch.length - 1]?.key || ''}|${ord.join(',')}`;
  if (prev && prev.sig === sig) {
    prev.at = now;
    if (hasRev) prev.rev = rev;
    return prev.val;
  }
  const sidebarState = normalizeFn(raw);
  const archivedSet = new Set(sidebarState.archived.map((e) => e.key));
  const val = { sidebarState, archivedSet };
  if (view) view._sbStateMemo = { sig, at: now, rev: hasRev ? rev : null, val };
  return val;
};

export const resolveSidebarDoriFeedMemo = (view, readFn, now = Date.now(), rev = null) => {
  const prev = view?._sbDoriFeedMemo;
  const hasRev = rev !== null && rev !== undefined && rev !== 0;
  if (prev) {
    if (hasRev && prev.rev === rev) return prev.val;
    if (!hasRev && (now - prev.at) < SIDEBAR_DORI_FEED_TTL_MS) return prev.val;
  }
  const val = readFn() || {};
  if (view) view._sbDoriFeedMemo = { at: now, rev: hasRev ? rev : null, val };
  return val;
};

const EMPTY_SB_MODELS = Object.freeze({ chatAgents: [], spacesModel: { groups: [], totalSpaces: 0 }, agentsModel: { groups: [], totalAgents: 0, needsCount: 0 }, visibleOrder: [], visibleWorkspaceOrder: [], pinnedAddrs: new Set() });

export const resolveSidebarModelsMemo = (view, params) => {
  const {
    activeTab, machineList, spaceList, allPanes, liveTerminals, allAgents,
    paneMap, hiddenAddrs, spaceOrder, archivedSet, pins, pinOverrides, query, changedMap, changedRev = null, snapRef = null, collapsedMap = null, cx = null, now = Date.now(),
  } = params;
  const colMap = collapsedMap || view?.collapsed || null;
  let pinOvNextExp = Infinity;
  const pinOvParts = [];
  if (pinOverrides && typeof pinOverrides === 'object') {
    for (const k of Object.keys(pinOverrides).sort()) {
      const ov = pinOverrides[k];
      if (!ov) continue;
      const exp = (Number(ov.at) || 0) + 4000;
      if (now < exp) { pinOvParts.push(`${k}:${ov.pinned ? 1 : 0}`); if (exp < pinOvNextExp) pinOvNextExp = exp; }
    }
  }
  const pinOvSig = pinOvParts.join(',');
  const priFoldSig = activeTab === 'priority' && colMap instanceof Map ? ['pri-blocked', 'pri-working', 'pri-done', 'pri-idle'].map((id) => (colMap.has(`herdr-ag:${id}`) ? (colMap.get(`herdr-ag:${id}`) ? '1' : '0') : 'd')).join('') : '';
  const prev = view?._sbModelsMemo, r = prev?.refs;
  if (snapRef && prev && r && prev.snapRef === snapRef && r[0] === activeTab && r[1] === priFoldSig && r[2] === pinOvSig && r[3] === (query || '') && r[4] === hiddenAddrs && r[5] === archivedSet && r[6] === spaceOrder && r[7] === pins && r[8] === paneMap && r[9] === changedMap && r[10] === changedRev && (now - prev.at) < SIDEBAR_MODEL_TTL_MS && now < (prev.pinOvNextExp || Infinity)) return prev.val;
  const compute = () => {
    const paneSig = allPanes.map((p) => `${p?.pane || ''}:${p?.tab || ''}:${p?.terminal || ''}:${p?.space || ''}:${p?.branch || ''}:${p?.cwd || ''}:${p?.title || ''}:${p?.program?.agent ? 1 : 0}:${p?.program?.key || ''}:${p?.program?.name || ''}:${p?.pane_name || ''}:${p?.name || ''}:${p?.isPrimaryAgent ? 1 : 0}:${typeof p?.template === 'string' ? p.template : ''}:${p?.labels ? Object.entries(p.labels).map(([k, v]) => `${k}=${v}`).join('/') : ''}:${isNonAgentProgram(p) ? 1 : 0}`).join(',');
    const paneMapSig = paneMap instanceof Map ? `${paneMap.size}:${[...paneMap.values()].map((p) => `${p?.pane || ''}:${p?.terminal || ''}:${p?.cwd || ''}:${p?.branch || ''}`).join(',')}` : '';
    const chgSig = changedRev != null ? `r:${changedRev}` : Object.keys(changedMap || {}).sort().map((k) => `${k}:${changedMap[k]?.at || 0}`).join(',');
    const machSig = machineList.map((m) => `${m?.id || m?.machine_id || ''}:${m?.name || ''}`).join(',');
    const hiddenSig = hiddenAddrs?.size ? [...hiddenAddrs].sort().join(',') : '', pinsSig = (pins || []).map((p) => p?.id || p?.address || p?.key || '').join(',');
    const sig = [activeTab, priFoldSig, fastSpaceSig(spaceList), fastAgentSig(allAgents), fastTermSig(liveTerminals), paneSig, paneMapSig, chgSig, machSig, hiddenSig, archivedSet?.size ? [...archivedSet].sort().join(',') : '', (spaceOrder || []).join(','), pinsSig, pinOvSig, query || ''].join('|');
    const refs = snapRef ? [activeTab, priFoldSig, pinOvSig, query || '', hiddenAddrs, archivedSet, spaceOrder, pins, paneMap, changedMap, changedRev] : null;
    const curPrev = view?._sbModelsMemo;
    if (curPrev && curPrev.sig === sig && (now - curPrev.at) < SIDEBAR_MODEL_TTL_MS && now < (curPrev.pinOvNextExp || Infinity)) { curPrev.snapRef = snapRef; curPrev.refs = refs; return curPrev.val; }
    const pinnedAddrs = collectPinnedAddrs({ pins, pinOverrides, allAgents, now }), normHidden = new Set([...(hiddenAddrs || [])].map((h) => String(h || '').trim()).filter(Boolean));
    const chatAgents = orderAgentsBySpaceOrder(filterNavigableAgents(allAgents, allPanes, liveTerminals, machineList).filter((a) => !normHidden.has(String(a?.address || '').trim())), spaceList, allPanes, spaceOrder);
    let spacesModel, spaceRankMap = null;
    if (activeTab === 'spaces') spacesModel = buildHerdrSpacesModel({ machineList, spaceList, allPanes, liveTerminals, allAgents, hiddenAddrs: normHidden, pinnedAddrs, spaceOrder, archivedSet, query });
    else { const lite = buildLightweightSpaceRank(spaceList, spaceOrder, archivedSet); spaceRankMap = lite.rankMap; spacesModel = { groups: [], totalSpaces: lite.totalSpaces }; }
    const agentsModel = (activeTab === 'priority' || activeTab === 'agents') ? buildHerdrAgentsModel({ chatAgents, allAgents, liveTerminals, paneMap, pins, pinOverrides, spacesModel, spaceList, spaceRankMap, hiddenAddrs: normHidden, machineList, query, changedMap, now }) : { groups: [], totalAgents: chatAgents.length, needsCount: chatAgents.filter((a) => a.status === 'blocked').length };
    const val = { chatAgents, spacesModel, agentsModel, visibleOrder: collectVisibleSidebarAgentOrder({ activeTab, spacesModel, agentsModel, collapsedMap: colMap }), visibleWorkspaceOrder: collectVisibleWorkspaceOrder({ activeTab, spacesModel, agentsModel, collapsedMap: colMap }), pinnedAddrs };
    if (view) view._sbModelsMemo = { sig, snapRef, refs, at: now, pinOvNextExp, val };
    return val;
  };
  if (cx?.timer?.after && view) {
    if (!view._sbModelsPending || (now - (view._sbModelsPendingAt || 0)) >= 3000) {
      view._sbModelsPending = true; view._sbModelsPendingAt = now;
      cx.timer.after(0, (ncx) => { try { compute(); } catch {} finally { view._sbModelsPending = false; view._sbModelsPendingAt = 0; } ncx?.notify?.(); });
    }
    return prev?.val || EMPTY_SB_MODELS;
  }
  return compute();
};

const doriThreadsSig = (feed, turns, lanes, doriMachine) => {
  const t0 = turns[0], tN = turns[turns.length - 1];
  let lSig = `${lanes.length}`;
  for (let i = 0; i < lanes.length; i += 1) {
    const ln = lanes[i];
    lSig += `,${ln?.key || ''}:${ln?.status || ''}:${ln?.thread || ''}:${ln?.updatedAt || ''}`;
  }
  return `${doriMachine || ''}|${feed?.updatedAt || ''}|${turns.length}:${t0?.at || ''}:${tN?.at || ''}:${tN?.text?.length || 0}|${lSig}`;
};

export const resolveSidebarDoriThreadsMemo = (view, feed, doriMachine, collectFn, attachFn, labelFn) => {
  const turns = feed?.turns || [];
  const lanes = feed?.hc?.lanes || [];
  const prev = view?._sbDoriThreadsMemo;
  if (prev && prev.turns === turns && prev.lanes === lanes && prev.machine === doriMachine) return prev.val;
  const sig = doriThreadsSig(feed, turns, lanes, doriMachine);
  if (prev && prev.sig === sig) return prev.val;
  const val = attachFn(collectFn(turns, labelFn), lanes, doriMachine, labelFn);
  if (view) view._sbDoriThreadsMemo = { sig, turns, lanes, machine: doriMachine, val };
  return val;
};

export const resolveRoomRenderLimit = (view, roomAddr, totalItems, cx = null, initCap = ROOM_VISIBLE_INIT) => {
  const key = String(roomAddr || '');
  const manual = view?.turnLimits instanceof Map ? Number(view.turnLimits.get(key) || 0) : 0;
  const full = manual > 0 ? manual : initCap;
  if (!view || !key || totalItems <= ROOM_WARM_INITIAL) return full;
  const stage = view._warmedRoomAddr === key ? (view._warmedRoomStage || 2) : 0;
  if (stage >= 2) return full;
  if (!cx?.timer?.after) { view._warmedRoomAddr = key; view._warmedRoomStage = 2; return full; }
  if (stage === 0) {
    if (view._warmingRoomKey !== `${key}:1`) {
      view._warmingRoomKey = `${key}:1`;
      cx.timer.after(16, (ncx) => {
        if (view._warmingRoomKey === `${key}:1`) {
          view._warmedRoomAddr = key;
          view._warmedRoomStage = totalItems <= ROOM_WARM_MID ? 2 : 1;
          ncx.notify();
        }
      });
    }
    return Math.min(full, ROOM_WARM_INITIAL);
  }
  if (view._warmingRoomKey !== `${key}:2`) {
    view._warmingRoomKey = `${key}:2`;
    cx.timer.after(48, (ncx) => {
      if (view._warmingRoomKey === `${key}:2`) {
        view._warmedRoomAddr = key;
        view._warmedRoomStage = 2;
        ncx.notify();
      }
    });
  }
  return Math.min(full, ROOM_WARM_MID);
};

export const EMPTY_COMPOSER_MENUS = Object.freeze({
  slashOpen: false, slashLoading: false, slashTrigger: '/', slashItems: [],
  mentionDet: { open: false, query: '', startIndex: -1, endIndex: -1 }, mentionOpen: false, mentionItems: [],
  doriMentionDet: { open: false, query: '', startIndex: -1, endIndex: -1 }, doriMentionOpen: false, doriPickerOpen: false, doriRoom: null, doriMentionItems: [],
  personaMentionDet: { open: false, query: '', startIndex: -1, endIndex: -1 }, personaMentionOpen: false, personaMentionItems: [],
  fileDet: { open: false, query: '', startIndex: -1, endIndex: -1 }, fileOpen: false, fileLoading: false, fileItems: [],
});

export const isComposerMenuIdle = (view) => Boolean(
  !view?.slashManualOpen
  && !view?.mentionManualOpen
  && !view?.fileManualOpen
  && !view?.doriMentionManualOpen
  && !view?.doriRecipientPickerOpen
  && !view?.personaMentionManualOpen
  && ((view?.ta && view.inputFocused === false)
    || !String(view?.draft || '')
    || !/[/@$#]/.test(String(view?.draft || '')))
);

export const resolveSidebarMachinesMemo = (view, readFn, now = Date.now(), ttlMs = 4000) => {
  const prev = view?._sbMachinesMemo;
  if (prev && (now - prev.at) < ttlMs) return prev.val;
  const val = readFn() || [];
  if (view) view._sbMachinesMemo = { at: now, val };
  return val;
};

export const resolveSharedRevMemo = (view, slot, readFn, rev = null, ttlMs = 1200, now = Date.now()) => {
  const bag = view ? (view._sharedRevMemo || (view._sharedRevMemo = {})) : null;
  const prev = bag?.[slot];
  const hasRev = rev !== null && rev !== undefined && rev !== 0;
  if (prev && (hasRev ? prev.rev === rev : (now - prev.at) < ttlMs)) return prev.val;
  const val = readFn();
  if (bag) bag[slot] = { at: now, rev: hasRev ? rev : null, val };
  return val;
};

export const resolveAgentPersonaMemo = (view, item, personaStore, dutyMap, resolveFn) => {
  const cache = view ? (view._sbPersonaMemo || (view._sbPersonaMemo = new Map())) : null;
  const ag = item?.agent, prog = ag?.program, progLow = String(prog?.name || '').toLowerCase();
  const rawTab = String(item?.tabLabel || ag?.tabLabel || ag?.tab_name || '').trim();
  const tabLabel = rawTab && !/^tab\s*#(?:\d+|undefined|null)$/i.test(rawTab) && (!progLow || rawTab.toLowerCase() !== progLow) ? rawTab : '';
  const rawTitle = String(item?.title || ag?.title || '').trim();
  const title = rawTitle && rawTitle.toLowerCase() !== progLow && rawTitle.toLowerCase() !== rawTab.toLowerCase() ? rawTitle : '';
  const name = ag?.pane_name || (ag?.tabLabel ? ag?.name : '') || item?.name || prog?.name || item?.detail || '';
  const sig = `${item?.address || ''}|${item?.spaceName || ''}|${name}|${tabLabel}|${title}|${prog?.key || prog?.name || ''}`;
  const hit = cache?.get(item?.address || '');
  if (hit && hit.sig === sig && hit.store === personaStore && hit.duty === dutyMap) return hit.val;
  const val = resolveFn({ address: item.address, spaceName: item.spaceName, name, tabLabel, title, program: prog }, personaStore, null, null, dutyMap);
  if (cache) { if (cache.size > 96) cache.clear(); cache.set(item?.address || '', { sig, store: personaStore, duty: dutyMap, val }); }
  return val;
};

export const resolveComposerMenuMemo = (view, sig, buildFn, now = Date.now()) => {
  const prev = view?._composerMenuMemo;
  if (prev && prev.sig === sig && (now - prev.at) < COMPOSER_MENU_TTL_MS) return prev.val;
  const val = buildFn();
  if (view) view._composerMenuMemo = { sig, at: now, val };
  return val;
};
