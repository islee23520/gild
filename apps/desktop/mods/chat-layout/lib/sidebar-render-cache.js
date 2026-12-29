import { orderAgentsBySpaceOrder } from './agent-order.js';
import { isRealAgent } from './channels.js';
import { normalizeMachine } from './launcher.js';
import { collectVisibleWorkspaceOrder } from './nav-order.js';
import { buildHerdrAgentsModel, buildHerdrSpacesModel } from './sidebar-herdr-model.js';
import { collectVisibleSidebarAgentOrder } from './sidebar-scrub.js';

const SIDEBAR_MODEL_TTL_MS = 2500;
const SIDEBAR_STATE_TTL_MS = 600;
const SIDEBAR_DORI_FEED_TTL_MS = 1200;
const COMPOSER_MENU_TTL_MS = 250;
export const ROOM_WARM_INITIAL = 4;
export const ROOM_WARM_MID = 10;
export const ROOM_VISIBLE_INIT = 16;

const fastAgentSig = (list) => {
  let out = `${list.length}:`;
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    out += `${a?.address || ''},${a?.status || ''},${a?.space || ''},${a?.pinned ? 1 : 0};`;
  }
  return out;
};

const fastSpaceSig = (list) => {
  let out = `${list.length}:`;
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    out += `${s?.id || ''},${s?.name || ''},${s?.active ? 1 : 0},${s?.status || ''};`;
  }
  return out;
};

const fastTermSig = (list) => {
  let out = `${list.length}:`;
  for (let i = 0; i < list.length; i += 1) {
    const tm = list[i];
    out += `${tm?.address || ''},${tm?.status || ''},${tm?.parent || ''};`;
  }
  return out;
};

const buildLightweightSpaceRank = (spaceList, spaceOrder, archivedSet) => {
  const orderIdx = new Map((Array.isArray(spaceOrder) ? spaceOrder : []).map((id, i) => [id, i]));
  const visible = [];
  for (let i = 0; i < spaceList.length; i += 1) {
    const s = spaceList[i];
    if (!s?.id) continue;
    const mach = normalizeMachine(s.machine);
    if (archivedSet?.has?.(`${mach || 'local'}::space::${s.id}`)) continue;
    visible.push({ id: s.id, ord: orderIdx.has(s.id) ? orderIdx.get(s.id) : 99999, idx: i });
  }
  visible.sort((a, b) => (a.ord - b.ord) || (a.idx - b.idx));
  const rankMap = new Map();
  for (let i = 0; i < visible.length; i += 1) rankMap.set(visible[i].id, i);
  return { rankMap, totalSpaces: visible.length };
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

export const resolveSidebarModelsMemo = (view, params) => {
  const {
    activeTab, machineList, spaceList, allPanes, liveTerminals, allAgents,
    paneMap, hiddenAddrs, spaceOrder, archivedSet, pins, pinOverrides, query, changedMap, now = Date.now(),
  } = params;
  const pinOvSig = pinOverrides ? Object.keys(pinOverrides).map((k) => `${k}:${pinOverrides[k]?.pinned ? 1 : 0}`).join(',') : '';
  const sig = [
    activeTab,
    fastSpaceSig(spaceList),
    fastAgentSig(allAgents),
    fastTermSig(liveTerminals),
    allPanes.length,
    machineList.length,
    hiddenAddrs?.size || 0,
    archivedSet?.size || 0,
    (spaceOrder || []).join(','),
    (pins || []).length,
    pinOvSig,
    query || '',
  ].join('|');
  const prev = view?._sbModelsMemo;
  if (prev && prev.sig === sig && (now - prev.at) < SIDEBAR_MODEL_TTL_MS) return prev.val;

  const chatAgents = orderAgentsBySpaceOrder(
    allAgents.filter((a) => isRealAgent(a) && !hiddenAddrs.has(a.address)),
    spaceList, allPanes, spaceOrder,
  );
  let spacesModel;
  let spaceRankMap = null;
  if (activeTab === 'spaces') {
    spacesModel = buildHerdrSpacesModel({ machineList, spaceList, allPanes, liveTerminals, allAgents, hiddenAddrs, spaceOrder, archivedSet, query });
  } else {
    const lite = buildLightweightSpaceRank(spaceList, spaceOrder, archivedSet);
    spaceRankMap = lite.rankMap;
    spacesModel = view?._lastSpacesModel
      ? { ...view._lastSpacesModel, totalSpaces: lite.totalSpaces }
      : { groups: [], totalSpaces: lite.totalSpaces };
  }
  const needAgentsModel = activeTab === 'priority' || activeTab === 'agents';
  const agentsModel = needAgentsModel
    ? buildHerdrAgentsModel({ chatAgents, liveTerminals, paneMap, pins, pinOverrides, spacesModel, spaceRankMap, hiddenAddrs, machineList, query, changedMap, now })
    : (view?._lastAgentsModel || { groups: [], totalAgents: chatAgents.length, needsCount: chatAgents.filter((a) => a.status === 'blocked').length });
  if (view) {
    if (activeTab === 'spaces') view._lastSpacesModel = spacesModel;
    if (needAgentsModel) view._lastAgentsModel = agentsModel;
  }
  const visibleOrder = collectVisibleSidebarAgentOrder({ activeTab, spacesModel, agentsModel });
  const visibleWorkspaceOrder = collectVisibleWorkspaceOrder({ activeTab, spacesModel, agentsModel });
  const val = { chatAgents, spacesModel, agentsModel, visibleOrder, visibleWorkspaceOrder };
  if (view) view._sbModelsMemo = { sig, at: now, val };
  return val;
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
  !String(view?.draft || '')
  && !view?.slashManualOpen
  && !view?.mentionManualOpen
  && !view?.fileManualOpen
  && !view?.doriMentionManualOpen
  && !view?.doriRecipientPickerOpen
  && !view?.personaMentionManualOpen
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
  const prog = item?.agent?.program;
  const tabLabel = item?.tabLabel || item?.agent?.tabLabel || '';
  const title = item?.title || item?.agent?.title || '';
  const sig = `${item?.address || ''}|${item?.spaceName || ''}|${item?.detail || ''}|${tabLabel}|${title}|${prog?.key || prog?.name || ''}`;
  const hit = cache?.get(item?.address || '');
  if (hit && hit.sig === sig && hit.store === personaStore && hit.duty === dutyMap) return hit.val;
  const val = resolveFn(
    { address: item.address, spaceName: item.spaceName, name: item.detail, tabLabel, title, program: prog },
    personaStore, null, null, dutyMap,
  );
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
