import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha } from '../lib/format.js';
import { personaAvatar } from './persona-avatar.js';
import { badge, miniBtn, quoteToChat, uiIcon } from './primitives.js';

export const factoryCanvasPalette = (t, sem) => (sem?.dark ? {
  ground: '#090A0D',
  chrome: '#101217',
  panel: '#15181F',
  border: '#222732',
  borderStrong: '#313847',
  ink: '#F1F4F8',
  ink2: '#B6C0CE',
  muted: '#929DAD',
  emerald: '#34D399',
  emeraldSoft: '#0C261E',
  emeraldInk: '#6EE7B7',
  amber: '#FBBF24',
  amberSoft: '#2A200B',
  danger: '#B91C1C',
} : {
  ground: t.background,
  chrome: t.chrome,
  panel: t.surface,
  border: t.border,
  borderStrong: alpha(t.foreground, 0.22),
  ink: t.foreground,
  ink2: t.muted,
  muted: sem?.subtleText || t.dim,
  emerald: sem?.done || t.accent,
  emeraldSoft: alpha(sem?.done || t.accent, 0.12),
  emeraldInk: sem?.done || t.accent,
  amber: sem?.working || t.accent,
  amberSoft: alpha(sem?.working || t.accent, 0.14),
  danger: sem?.blocked || '#B91C1C',
});

export const FACTORY_WORKFLOW_PRESETS = [
  {
    id: 'code-pr-release',
    title: '코딩 · PR · 릴리즈',
    desc: 'DAG 설계 → Swarm 병렬 구현 → 교차 리뷰 → 승인 배포',
    prompt: 'mass-ulw DAG + /swarm으로 설계 → 병렬 구현 → 교차 리뷰 → 배포 파이프라인을 실행해줘: ',
  },
  {
    id: 'opengestalt-design',
    title: 'OpenGestalt 디자인 루프',
    desc: '루브릭 → 병렬 시안 Swarm → DOM·Slop 자동채점 → 오너 픽',
    prompt: 'OpenGestalt 디자인 루프로 루브릭 잠금 → 병렬 시안 생성 → 자동채점까지 진행해줘: ',
  },
  {
    id: 'deep-research-autorag',
    title: '딥 리서치 · AutoRAG',
    desc: '다중 조사 워커 → 근거 교차검증 → 구조화 보고서 산출',
    prompt: '/ulw-research 다중 조사 워커로 근거 교차검증 후 구조화 보고서를 작성해줘: ',
  },
  {
    id: 'cron-fleet-ops',
    title: '크론 · Git 훅 플릿 Ops',
    desc: '정기/커밋 트리거 → 원격 hc 점검 → 이상 시에만 승인 요청',
    prompt: '연결된 hc 플릿 상태를 점검하고 이상 항목만 요약해서 승인 요청해줘.',
  },
];

const MODE_DEFS = [
  { id: 'hybrid', label: 'Hybrid · 통합', legend: 'SOLID = DAG · ARC = @MENTION' },
  { id: 'dag', label: 'OmO DAG', legend: 'SOLID = WAVE · DASH = ERROR' },
  { id: 'swarm', label: 'AGY Swarm', legend: 'BOX = CLUSTER · ARC = @MENTION' },
];

export const renderFactoryModeBar = ({ view, t, sem }) => {
  const pal = factoryCanvasPalette(t, sem);
  const mode = view.factoryCanvasMode || 'hybrid';
  const curDef = MODE_DEFS.find((m) => m.id === mode) || MODE_DEFS[0];
  return h_flex().w_full().min_w(0).px(10).py(6).gap(6).items_center().flex_wrap()
    .rounded(9).bg(pal.chrome).border(1).border_color(pal.border)
    .child(h_flex().gap(4).items_center().children(MODE_DEFS.map((m) => {
      const on = m.id === mode;
      return h_flex().id(`fac-mode-${m.id}`).h(22).px(8).rounded(6).items_center().cursor_pointer()
        .bg(on ? pal.emeraldSoft : pal.panel).border(1).border_color(on ? pal.emerald : pal.border)
        .text_size(9.5).font_semibold().text_color(on ? pal.emeraldInk : pal.muted)
        .hover((s) => s.border_color(pal.emerald).text_color(pal.ink))
        .on_click((_e, ncx) => { view.factoryCanvasMode = m.id; ncx.notify(); })
        .child(m.label);
    })))
    .child(div().flex_1())
    .child(div().px(7).py(2).rounded(5).bg(pal.panel).border(1).border_color(pal.border)
      .text_size(8.5).font_semibold().text_color(pal.emeraldInk).child(curDef.legend));
};

export const renderFactoryWaffleCard = ({ curRun, t, sem }) => {
  const pal = factoryCanvasPalette(t, sem);
  const total = Math.max(1, curRun?.total || 1);
  const done = curRun?.counts?.completed || 0;
  const running = curRun?.counts?.running || 0;
  const waiting = (curRun?.counts?.pending || 0) + (curRun?.counts?.paused || 0);
  const cells = 24;
  const doneCells = Math.min(cells, Math.round((done / total) * cells));
  const runCells = running > 0 ? Math.min(cells - doneCells, Math.max(1, Math.round((running / total) * cells))) : 0;
  const kind = curRun?.kind === 'swarm' ? 'SWARM' : (curRun?.kind === 'hybrid' ? 'HYBRID' : (curRun?.kind === 'canvas' ? 'CANVAS' : 'DAG'));

  return h_flex().w_full().min_w(0).px(10).py(8).gap(12).items_center().flex_wrap()
    .rounded(10).bg(pal.panel).border(1).border_color(running > 0 ? alpha(pal.emerald, 0.55) : pal.border)
    .child(v_flex().flex_1().min_w(160).gap(5)
      .child(h_flex().w_full().items_center().gap(6)
        .child(div().text_size(9.5).font_semibold().text_color(pal.ink2).child('통합 워크플로 진행'))
        .child(div().flex_1())
        .child(div().text_size(9.5).font_bold().text_color(pal.ink).child(`${done} / ${curRun?.total || 0}`)))
      .child(h_flex().gap(2).items_center().flex_wrap().children(Array.from({ length: cells }, (_, i) => {
        const col = i < doneCells ? pal.emerald : (i < doneCells + runCells ? pal.amber : alpha(pal.ink, 0.1));
        return div().size(8).rounded(2).bg(col);
      }))))
    .child(v_flex().gap(2).flex_shrink(0).min_w(116)
      .child(h_flex().gap(8).items_center().justify_between()
        .child(div().text_size(8.5).font_semibold().text_color(pal.muted).child('KIND'))
        .child(div().text_size(8.5).font_bold().text_color(pal.emeraldInk).child(kind)))
      .child(h_flex().gap(8).items_center().justify_between()
        .child(div().text_size(8.5).font_semibold().text_color(pal.muted).child('WORKERS'))
        .child(div().text_size(8.5).font_semibold().text_color(running > 0 ? pal.emerald : pal.ink2).child(`${running} live · ${waiting} zzz`))));
};

export const renderFactoryLeftRail = ({ view, insp, curRun, t, sem, onOpenWorker = null }) => {
  const pal = factoryCanvasPalette(t, sem);
  const sw = insp?.swarm || null;
  const rawBoard = Array.isArray(sw?.recentBoard) && sw.recentBoard.length > 0
    ? sw.recentBoard
    : (Array.isArray(curRun?.boardTail) ? curRun.boardTail : []);
  const recent = [...rawBoard].reverse().slice(0, 6);
  const memberByName = new Map((sw?.allMembers || sw?.members || []).map((m) => [String(m.name || '').toLowerCase(), m]));

  return v_flex().id('fac-left-rail').w(248).flex_shrink(0).gap(10)
    .child(v_flex().w_full().p(10).gap(6).rounded(10).bg(pal.chrome).border(1).border_color(pal.border)
      .child(div().text_size(8.5).font_bold().text_color(pal.muted).child('AGY WORKFLOW PRESETS'))
      .children(FACTORY_WORKFLOW_PRESETS.map((p, idx) =>
        v_flex().id(`fac-preset-${p.id}`).w_full().px(8).py(7).gap(2).rounded(8).cursor_pointer()
          .bg(idx === 0 ? pal.emeraldSoft : pal.panel)
          .border(1).border_color(idx === 0 ? alpha(pal.emerald, 0.55) : pal.border)
          .hover((s) => s.border_color(pal.emerald).bg(pal.emeraldSoft))
          .on_click((_e, ncx) => { quoteToChat(insp, p.prompt); ncx.notify(); })
          .child(div().text_size(10.5).font_bold().text_color(idx === 0 ? pal.emeraldInk : pal.ink).child(p.title))
          .child(div().text_size(9).text_color(pal.muted).child(p.desc))
      )))
    .child(v_flex().w_full().p(10).gap(6).rounded(10).bg(pal.chrome).border(1).border_color(pal.border)
      .child(h_flex().w_full().items_center().gap(6)
        .child(div().text_size(8.5).font_bold().text_color(pal.muted).child('SWARM BOARD (#DEFAULT)'))
        .child(div().flex_1())
        .child(badge(`${sw?.boardTotal || rawBoard.length} POSTS`, t, false)))
      .when(recent.length === 0, (e) => e.child(
        div().p(7).rounded(7).bg(pal.panel).border(1).border_color(pal.border).text_size(9.5).text_color(pal.muted)
          .child('보드 메시지가 도착하면 @mention 흐름과 함께 이곳에 실시간 표시됩니다.')
      ))
      .children(recent.map((b, idx) => {
        const sender = String(b?.agent || b?.sender || b?.channel || 'worker');
        const mem = memberByName.get(sender.toLowerCase()) || null;
        const txt = String(b?.preview || b?.text || '').trim();
        return v_flex().id(`fac-rail-b-${b?.seq ?? idx}-${idx}`).w_full().px(8).py(6).gap(3).rounded(7)
          .bg(pal.panel).border(1).border_color(pal.border)
          .when(Boolean(mem?.conversationId && onOpenWorker), (el) => el.cursor_pointer().hover((s) => s.border_color(pal.emerald)).on_click((_e, ncx) => onOpenWorker(mem, ncx)))
          .child(h_flex().w_full().gap(5).items_center()
            .child(personaAvatar({ address: mem?.conversationId || sender, name: sender, role: mem?.role || 'worker' }, mem?.phase === 'working' ? 'working' : 'idle', t, { size: 16, showTool: false, bgCutout: pal.panel }))
            .child(div().text_size(9.5).font_bold().text_color(pal.emeraldInk).truncate().child(`@${sender}`))
            .child(div().flex_1())
            .when(Boolean(mem?.conversationId && onOpenWorker), (x) => x.child(uiIcon('corner-up-right', 9.5, pal.muted))))
          .child(div().w_full().text_size(9.5).text_color(pal.ink2).child(txt.slice(0, 140)));
      })));
};
