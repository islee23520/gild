import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const readUi = (rel) => fs.readFileSync(new URL(`../mods/chat-layout/ui/${rel}`, import.meta.url), 'utf8');

test('unified chrome action ownership policy removes duplicate topbar/sidebar buttons, keeps narrow-sidebar Resume, and uses a single Chat/Term toggle', () => {
  const sidebar = readUi('sidebar.js');
  const feedbar = readUi('feedbar.js');
  const doriHcHeader = readUi('dori-hc-header.js');
  const topbar = readUi('topbar.js');
  const primitives = readUi('primitives.js');
  const sidePanelDrop = readUi('side-panel-drop.js');

  // Left sidebar owns New Session (single button), Resume (always visible even when narrow), and Machines (footer only)
  assert.equal(sidebar.includes('sidebar-new-tab'), true);
  assert.equal(sidebar.includes("hdrBtn('sidebar-history'"), true);
  assert.equal(sidebar.includes("!tightSb, (e) => e.child(hdrBtn('sidebar-history'"), false, 'Resume must stay available in narrow visible sidebars');
  assert.equal(sidebar.includes('sidebar-machines-footer'), true);
  assert.equal(sidebar.includes('sidebar-machines-btn'), false, 'duplicate top machines icon must stay removed');
  assert.equal(sidebar.includes('sec-spaces-add'), false, 'duplicate spaces header + button must stay removed');

  // Feed/thread, direct-bot, and dori-hc headers share hidden-sidebar fallback (New Session, Resume, Machines) ONLY when showTopTabs is true
  assert.equal(feedbar.includes('const fallbackBtns = showTopTabs ? ['), true);
  assert.equal(feedbar.includes('feed-new-tab-${pid}'), true);
  assert.equal(feedbar.includes('feed-resume-btn-${pid}'), true);
  assert.equal(feedbar.includes('feed-machines-btn-${pid}'), true);
  assert.equal((feedbar.match(/fallbackBtns\.length > 0/g) || []).length, 2, 'direct-bot and standard headers must render fallbackBtns only when sidebar is hidden');
  assert.equal(feedbar.includes('renderDoriHcFeedHeader(ctx, { livePill, scrollBottomBtn, sem, fallbackBtns })'), true);
  assert.equal(doriHcHeader.includes('fallbackBtns.length > 0'), true, 'dori-hc header variant must render hidden-sidebar fallbackBtns');
  assert.equal(feedbar.includes('dori-hdr-panel-btn'), false, 'duplicate direct-bot right-panel button must stay removed');
  assert.equal(feedbar.includes("target.name || 'Direct Bot'"), true, 'desktop header must use neutral Direct Bot fallback');

  // Topbar Layout popover does not duplicate Launch or Chat/Term toggle
  assert.equal(topbar.includes('sw-launch'), false);
  assert.equal(topbar.includes('sw-toggle-view'), false);
  assert.equal(topbar.includes('top-right-sidebar-btn'), true);

  // Single-button Chat <-> Term toggle in primitives & side panel
  assert.equal(primitives.includes('-mode-toggle'), true);
  assert.equal(primitives.includes('-mode-seg'), false, 'viewModeToggle must render one single toggle button');
  assert.equal(sidePanelDrop.includes('rs-sp-mode-toggle'), true);
  assert.equal(sidePanelDrop.includes("modeBtn('chat'"), false);
});
