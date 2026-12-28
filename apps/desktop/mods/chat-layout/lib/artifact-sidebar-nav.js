import { ARTIFACT_KEY, FEED_ARTIFACT_KEY, TARGET_KEY, VIEW_MODE_KEY, resolveViewMode } from './channels.js';
import { mediaKindOf } from './media-kinds.js';

export const selectSidebarArtifactItem = ({
  view, item, listBundle, listMachine, currentPath, nextCx, openInMain = false,
  shared, setShared, run,
}) => {
  if (!item?.path) return null;
  view.viewerZoom = 1;
  const ik = mediaKindOf(item);
  const img = ik === 'image';
  const rich = ik === 'audio' || ik === 'video' || ik === 'model3d';
  const nextMachine = item.machine ?? listMachine ?? null;
  const cachedImg = img ? view.imgCache?.get?.(`${nextMachine ? 'remote' : 'local'}|${nextMachine || ''}|${item.path}`) : null;
  const nextRef = {
    path: item.path,
    name: item.name,
    kind: item.kind || (ik === 'doc' ? '' : ik),
    session: item.session || listBundle?.address || '',
    machine: nextMachine,
    rel: cachedImg?.status === 'ready' ? cachedImg.rel : '',
    pinned: true,
  };
  if (listBundle?.address) view.selectedBySession?.set(listBundle.address, item.path);
  setShared(ARTIFACT_KEY, nextRef);
  const curFeedArt = shared(FEED_ARTIFACT_KEY);
  if (openInMain || (curFeedArt?.path && currentPath && curFeedArt.path === currentPath)) {
    setShared(FEED_ARTIFACT_KEY, { ...nextRef, ownerAddr: listBundle?.address || shared(TARGET_KEY) || '', seq: Date.now() });
    if (openInMain) {
      run?.('layout.show', { id: 'feed' });
      run?.('layout.hide', { id: 'thread' });
    }
  }
  if (img) {
    const k = nextMachine ? 'remote' : 'local';
    view.imgCache?.ensure?.(nextCx, { key: `${k}|${k === 'remote' ? nextMachine : ''}|${item.path}`, src: item.path, label: item.name, kind: k, machine: nextMachine, explicit: true });
  } else if (!rich) {
    view.loadArtifact?.(nextCx, nextRef, true);
  }
  if (!openInMain) view.artifactSidebarFocus?.focus?.();
  nextCx?.notify?.();
  return nextRef;
};

export const handleSidebarArtifactKey = ({
  ev, view, filteredItems, currentPath, currentArt, rel, reviewSession, artMachine,
  listBundle, listMachine, nextCx, shared, setShared, run,
}) => {
  if (view.artReviewOpen) return false;
  const k = String(ev?.key || '').toLowerCase();
  const m = ev?.modifiers || {};
  if (m.platform || m.control || m.alt) return false;
  if (k === 'escape' && shared(FEED_ARTIFACT_KEY)?.path) {
    setShared(FEED_ARTIFACT_KEY, null);
    if (resolveViewMode(shared(VIEW_MODE_KEY)) === 'terminal') { run?.('layout.hide', { id: 'feed' }); run?.('layout.show', { id: 'thread' }); }
    nextCx?.stop_propagation?.();
    nextCx?.notify?.();
    return true;
  }
  if (!Array.isArray(filteredItems) || filteredItems.length === 0) return false;
  const curI = filteredItems.findIndex((it) => it.path === currentPath);
  if (k === 'up' || k === 'arrowup' || k === 'left' || k === 'arrowleft') {
    nextCx?.stop_propagation?.();
    const ni = curI <= 0 ? filteredItems.length - 1 : curI - 1;
    selectSidebarArtifactItem({ view, item: filteredItems[ni], listBundle, listMachine, currentPath, nextCx, openInMain: false, shared, setShared, run });
    return true;
  }
  if (k === 'down' || k === 'arrowdown' || k === 'right' || k === 'arrowright') {
    nextCx?.stop_propagation?.();
    const ni = curI < 0 ? 0 : (curI + 1) % filteredItems.length;
    selectSidebarArtifactItem({ view, item: filteredItems[ni], listBundle, listMachine, currentPath, nextCx, openInMain: false, shared, setShared, run });
    return true;
  }
  if (k === 'enter' && currentPath) {
    nextCx?.stop_propagation?.();
    view.openArtifactViewer({ ...currentArt, rel: rel || currentArt?.rel || '', session: reviewSession, machine: artMachine });
    return true;
  }
  return false;
};
