import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'theme.dart';

class ShortcutGuideItem {
  const ShortcutGuideItem({
    required this.keys,
    required this.label,
    required this.category,
  });

  final String keys;
  final String label;
  final String category;
}

const List<ShortcutGuideItem> kMobileShortcutGuide = [
  ShortcutGuideItem(keys: 'Ctrl/Cmd + Shift + \\', label: '채팅 / 터미널 전환', category: '화면'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd + Shift + I', label: '채팅 입력창 포커스', category: '화면'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd + Shift + ↓', label: '최신 메시지로 이동', category: '화면'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd + B', label: '사이드바 열기 / 닫기', category: '화면'),
  ShortcutGuideItem(keys: 'Alt + Shift + ↑ / ↓', label: '이전 / 다음 에이전트', category: '탐색'),
  ShortcutGuideItem(keys: 'Ctrl + Shift + PgUp / PgDn', label: '이전 / 다음 워크스페이스 (표시 순서)', category: '탐색'),
  ShortcutGuideItem(keys: 'Alt + [ / ] · Ctrl + Tab', label: '이전 / 다음 세션 탭', category: '탐색'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd / Alt + 1 ~ 9', label: '1~9번 상단 탭 · 세션 바로 전환', category: '탐색'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd + Shift + R', label: '이전 세션 이어가기 (Resume)', category: '실행'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd + Alt + N', label: '새 세션 · 런처 열기', category: '실행'),
  ShortcutGuideItem(keys: 'Alt + V · Alt + Shift + V', label: '음성 통화 시작 / 종료', category: '실행'),
  ShortcutGuideItem(keys: 'Shift + Tab · Esc', label: '모드 전환 · 실행 중단 (입력창 비어있을 때)', category: '입력'),
  ShortcutGuideItem(keys: 'Ctrl/Cmd + /', label: '단축키 안내 보기', category: '도움말'),
];

Map<ShortcutActivator, VoidCallback> buildDesktopParityShortcutBindings({
  required VoidCallback onToggleThread,
  required VoidCallback onAgentPrev,
  required VoidCallback onAgentNext,
  required VoidCallback onSpacePrev,
  required VoidCallback onSpaceNext,
  required VoidCallback onTabPrev,
  required VoidCallback onTabNext,
  required void Function(int zeroBasedIdx) onSelectTabIndex,
  required VoidCallback onFocusInput,
  required VoidCallback onResume,
  required VoidCallback onLatest,
  required VoidCallback onNewChat,
  required VoidCallback onToggleVoice,
  required VoidCallback onToggleSidebar,
  required VoidCallback onShowHelp,
}) {
  final map = <ShortcutActivator, VoidCallback>{
    // Chat / Terminal toggle (Desktop: ctrl-shift-\, ctrl-|)
    const SingleActivator(LogicalKeyboardKey.backslash, control: true, shift: true): onToggleThread,
    const SingleActivator(LogicalKeyboardKey.backslash, meta: true, shift: true): onToggleThread,
    const SingleActivator(LogicalKeyboardKey.bar, control: true, shift: true): onToggleThread,
    const SingleActivator(LogicalKeyboardKey.bar, control: true): onToggleThread,
    // Prev / Next agent (Desktop: alt-shift-up / down)
    const SingleActivator(LogicalKeyboardKey.arrowUp, alt: true, shift: true): onAgentPrev,
    const SingleActivator(LogicalKeyboardKey.arrowDown, alt: true, shift: true): onAgentNext,
    // Prev / Next workspace (Desktop: ctrl-shift-pageup / pagedown)
    const SingleActivator(LogicalKeyboardKey.pageUp, control: true, shift: true): onSpacePrev,
    const SingleActivator(LogicalKeyboardKey.pageDown, control: true, shift: true): onSpaceNext,
    const SingleActivator(LogicalKeyboardKey.pageUp, meta: true, shift: true): onSpacePrev,
    const SingleActivator(LogicalKeyboardKey.pageDown, meta: true, shift: true): onSpaceNext,
    // Prev / Next tab (Desktop: alt-[ / alt-] / ctrl-shift-tab / ctrl-tab)
    const SingleActivator(LogicalKeyboardKey.bracketLeft, alt: true): onTabPrev,
    const SingleActivator(LogicalKeyboardKey.bracketRight, alt: true): onTabNext,
    const SingleActivator(LogicalKeyboardKey.tab, control: true, shift: true): onTabPrev,
    const SingleActivator(LogicalKeyboardKey.tab, control: true): onTabNext,
    // Focus composer input (Desktop: ctrl-shift-i)
    const SingleActivator(LogicalKeyboardKey.keyI, control: true, shift: true): onFocusInput,
    const SingleActivator(LogicalKeyboardKey.keyI, meta: true, shift: true): onFocusInput,
    // Resume session (Desktop: ctrl-shift-r)
    const SingleActivator(LogicalKeyboardKey.keyR, control: true, shift: true): onResume,
    const SingleActivator(LogicalKeyboardKey.keyR, meta: true, shift: true): onResume,
    // Scroll to latest (Desktop: ctrl-shift-down)
    const SingleActivator(LogicalKeyboardKey.arrowDown, control: true, shift: true): onLatest,
    const SingleActivator(LogicalKeyboardKey.arrowDown, meta: true, shift: true): onLatest,
    // New session launcher (Desktop: ctrl-alt-n)
    const SingleActivator(LogicalKeyboardKey.keyN, control: true, alt: true): onNewChat,
    const SingleActivator(LogicalKeyboardKey.keyN, meta: true, alt: true): onNewChat,
    // Voice toggle / call (Desktop: alt-v / alt-shift-v)
    const SingleActivator(LogicalKeyboardKey.keyV, alt: true): onToggleVoice,
    const SingleActivator(LogicalKeyboardKey.keyV, alt: true, shift: true): onToggleVoice,
    // Sidebar toggle (iPad / desktop ergonomics)
    const SingleActivator(LogicalKeyboardKey.keyB, control: true): onToggleSidebar,
    const SingleActivator(LogicalKeyboardKey.keyB, meta: true): onToggleSidebar,
    // Shortcuts help sheet
    const SingleActivator(LogicalKeyboardKey.slash, control: true): onShowHelp,
    const SingleActivator(LogicalKeyboardKey.slash, meta: true): onShowHelp,
  };

  const digits = [
    LogicalKeyboardKey.digit1,
    LogicalKeyboardKey.digit2,
    LogicalKeyboardKey.digit3,
    LogicalKeyboardKey.digit4,
    LogicalKeyboardKey.digit5,
    LogicalKeyboardKey.digit6,
    LogicalKeyboardKey.digit7,
    LogicalKeyboardKey.digit8,
    LogicalKeyboardKey.digit9,
  ];
  for (var i = 0; i < digits.length; i++) {
    final idx = i;
    map[SingleActivator(digits[i], alt: true)] = () => onSelectTabIndex(idx);
    map[SingleActivator(digits[i], control: true)] = () => onSelectTabIndex(idx);
    map[SingleActivator(digits[i], meta: true)] = () => onSelectTabIndex(idx);
  }
  return map;
}

Future<void> showKeyboardShortcutsSheet(BuildContext context) {
  final p = HerdrPalette.of(context);
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: p.chrome,
    isScrollControlled: true,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
    builder: (ctx) => SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(ctx).size.height * 0.72),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 14, 10, 10),
              child: Row(
                children: [
                  Icon(Icons.keyboard_rounded, size: 18, color: p.accent),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '키보드 단축키 (데스크톱 동일)',
                      style: TextStyle(color: p.fg, fontSize: 14.5, fontWeight: FontWeight.w700),
                    ),
                  ),
                  IconButton(
                    onPressed: () => Navigator.of(ctx).pop(),
                    icon: Icon(Icons.close_rounded, size: 18, color: p.muted),
                  ),
                ],
              ),
            ),
            Divider(height: 1, color: p.hairline),
            Flexible(
              child: ListView.separated(
                shrinkWrap: true,
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                itemCount: kMobileShortcutGuide.length,
                separatorBuilder: (_, _) => Divider(height: 1, color: p.hairline.withValues(alpha: 0.5)),
                itemBuilder: (_, idx) {
                  final item = kMobileShortcutGuide[idx];
                  return Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(item.label, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w500)),
                        ),
                        const SizedBox(width: 10),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                          decoration: BoxDecoration(
                            color: p.surface,
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(color: p.hairline),
                          ),
                          child: Text(
                            item.keys,
                            style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
