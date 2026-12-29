import { orderAgentsBySpaceOrder } from './agent-order.js';
import { isRealAgent } from './channels.js';
import { collectVisibleWorkspaceOrder } from './nav-order.js';
import { buildHerdrAgentsModel, buildHerdrSpacesModel } from './sidebar-herdr-model.js';
import { collectVisibleSidebarAgentOrder } from './sidebar-scrub.js';

const SIDEBAR_MODEL_TTL_MS = 350;
const COMPOSER_MENU_TTL_MS = 250;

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
  const spacesModel = activeTab !== 'sessions'
    ? buildHerdrSpacesModel({ machineList, spaceList, allPanes, liveTerminals, allAgents, hiddenAddrs, spaceOrder, archivedSet, query })
    : (view?._lastSpacesModel || { groups: [], totalSpaces: spaceList.length });
  const agentsModel = activeTab !== 'sessions'
    ? buildHerdrAgentsModel({ chatAgents, liveTerminals, paneMap, pins, pinOverrides, spacesModel, hiddenAddrs, machineList, query, changedMap, now })
    : (view?._lastAgentsModel || { groups: [], totalAgents: chatAgents.length, needsCount: chatAgents.filter((a) => a.status === 'blocked').length });
  if (view && activeTab !== 'sessions') {
    view._lastSpacesModel = spacesModel;
    view._lastAgentsModel = agentsModel;
  }
  const visibleOrder = collectVisibleSidebarAgentOrder({ activeTab, spacesModel, agentsModel });
  const visibleWorkspaceOrder = collectVisibleWorkspaceOrder({ activeTab, spacesModel, agentsModel });
  const val = { chatAgents, spacesModel, agentsModel, visibleOrder, visibleWorkspaceOrder };
  if (view) view._sbModelsMemo = { sig, at: now, val };
  return val;
};

export const resolveSidebarDoriThreadsMemo = (view, feed, doriMachine, collectFn, attachFn, labelFn) => {
  const turns = feed?.turns || [];
  const lanes = feed?.hc?.lanes || [];
  const prev = view?._sbDoriThreadsMemo;
  if (prev && prev.turns === turns && prev.lanes === lanes && prev.machine === doriMachine) return prev.val;
  const val = attachFn(collectFn(turns, labelFn), lanes, doriMachine, labelFn);
  if (view) view._sbDoriThreadsMemo = { turns, lanes, machine: doriMachine, val };
  return val;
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

export const resolveComposerMenuMemo = (view, sig, buildFn, now = Date.now()) => {
  const prev = view?._composerMenuMemo;
  if (prev && prev.sig === sig && (now - prev.at) < COMPOSER_MENU_TTL_MS) return prev.val;
  const val = buildFn();
  if (view) view._composerMenuMemo = { sig, at: now, val };
  return val;
};
