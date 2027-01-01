import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../system_notice.dart';
import '../teammate_avatars.dart';
import '../terminal_viewport.dart';
import '../theme.dart';
import '../workspace_guests.dart';
import 'dori_avatar_badge.dart';
import 'dori_inline_thread_card.dart';
import 'dori_threads_inbox.dart';
import 'feed_chrome.dart';
import 'inline_github_card.dart';
import 'markdown_view.dart';
import 'turn_attachments.dart';
import 'user_profile_avatar.dart';

const double _kFeedAvatarSize = 28.0;
const double _kKeyboardDismissDragThreshold = 72.0;

class ChatFeedView extends StatefulWidget {
  const ChatFeedView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<ChatFeedView> createState() => _ChatFeedViewState();
}

class _ChatFeedViewState extends State<ChatFeedView> {
  final ScrollController _scroll = ScrollController();
  final Set<int> _expandedWork = {};
  final Set<int> _expandedNotices = {};
  final Set<String> _expandedDoriThreads = {};
  bool _stickToBottom = true;
  bool _userDragging = false;
  double _dragDismissAccum = 0.0;
  bool _dismissedOnCurrentDrag = false;
  DragUpdateDetails? _lastCountedDragDetails;
  String? _lastAddress;
  final Map<int, Offset> _pointers = {};
  double _pinchStartDist = 0, _pinchStartScale = 1.0;
  bool _showZoomBadge = false;
  Timer? _zoomBadgeTimer;
  Timer? _kbScrollTimer;
  double _lastBottomInset = 0;

  @override
  void initState() {
    super.initState();
    _lastAddress = widget.controller.activeAddress;
    _scroll.addListener(_onScroll);
    widget.controller.channels.feed.addListener(_onDataChanged);
    widget.controller.channels.scrollBottom.addListener(_onScrollBottomRequested);
  }

  void _onScrollBottomRequested() {
    if (!mounted) return;
    final instant = widget.controller.scrollBottomInstant;
    widget.controller.scrollBottomInstant = false;
    if (!_stickToBottom) setState(() => _stickToBottom = true);
    WidgetsBinding.instance.addPostFrameCallback((_) => _jumpBottom(animate: !instant));
    if (!instant) {
      _kbScrollTimer?.cancel();
      _kbScrollTimer = Timer(const Duration(milliseconds: 220), () {
        if (mounted && _stickToBottom) _jumpBottom(animate: false);
      });
    }
  }

  void _onScroll() {
    if (!mounted || !_scroll.hasClients) return;
    final nearBottom = _scroll.offset <= 56.0;
    if (nearBottom) {
      if (!_stickToBottom) {
        setState(() => _stickToBottom = true);
        widget.controller.onChatFeedScrollContextChanged(readingAboveBottom: false);
      }
    } else if (_userDragging || _scroll.offset > 56.0) {
      if (_stickToBottom) {
        setState(() => _stickToBottom = false);
        if (_userDragging) {
          widget.controller.onChatFeedScrollContextChanged(readingAboveBottom: true);
        }
      }
    }
  }

  @override
  void didUpdateWidget(covariant ChatFeedView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.channels.feed.removeListener(_onDataChanged);
      oldWidget.controller.channels.scrollBottom.removeListener(_onScrollBottomRequested);
      widget.controller.channels.feed.addListener(_onDataChanged);
      widget.controller.channels.scrollBottom.addListener(_onScrollBottomRequested);
      _lastAddress = widget.controller.activeAddress;
    }
  }

  void _onDataChanged() {
    if (!mounted) return;
    final addr = widget.controller.activeAddress;
    if (addr != _lastAddress) {
      _lastAddress = addr;
      _expandedWork.clear();
      _expandedNotices.clear();
      _expandedDoriThreads.clear();
      _stickToBottom = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _jumpBottom(animate: false));
    }
    setState(() {});
  }

  void _jumpBottom({bool animate = true}) {
    if (!mounted || !_scroll.hasClients) return;
    if (_scroll.offset <= 0.5) {
      if (!_stickToBottom) setState(() => _stickToBottom = true);
      return;
    }
    if (animate) {
      _scroll.animateTo(0.0, duration: const Duration(milliseconds: 180), curve: Curves.easeOut);
    } else {
      _scroll.jumpTo(0.0);
    }
    if (!_stickToBottom) {
      setState(() => _stickToBottom = true);
      widget.controller.onChatFeedScrollContextChanged(readingAboveBottom: false);
    }
  }

  @override
  void dispose() {
    _zoomBadgeTimer?.cancel();
    _kbScrollTimer?.cancel();
    widget.controller.channels.feed.removeListener(_onDataChanged);
    widget.controller.channels.scrollBottom.removeListener(_onScrollBottomRequested);
    _scroll.dispose();
    super.dispose();
  }

  void _onPtrDown(PointerDownEvent e) {
    _pointers[e.pointer] = e.position;
    if (_pointers.length == 2) {
      final pts = _pointers.values.toList(), d = (pts[0] - pts[1]).distance;
      if (d > 8) { _zoomBadgeTimer?.cancel(); _pinchStartDist = d; _pinchStartScale = widget.controller.chatTextScale; setState(() => _showZoomBadge = true); }
    }
  }
  void _onPtrMove(PointerMoveEvent e) {
    if (!_pointers.containsKey(e.pointer)) return;
    _pointers[e.pointer] = e.position;
    if (_pointers.length == 2 && _pinchStartDist > 8) {
      final pts = _pointers.values.toList();
      widget.controller.setChatTextScale(computePinchTextScale(_pinchStartScale, (pts[0] - pts[1]).distance / _pinchStartDist), persist: false);
    }
  }
  void _onPtrEnd(int pointer) {
    _pointers.remove(pointer);
    if (_pointers.length < 2 && _showZoomBadge) {
      _pinchStartDist = 0;
      widget.controller.flushDisplayPrefs();
      _zoomBadgeTimer?.cancel();
      _zoomBadgeTimer = Timer(const Duration(milliseconds: 700), () { if (mounted) setState(() => _showZoomBadge = false); });
    }
  }

  List<DirectTimelineEntry> _visibleEntries() {
    final c = widget.controller, s = c.activeSession;
    if (s?.isDori == true && c.doriSourceFilter == 'direct' && c.doriThreadKey == null) {
      return buildDirectTimelineEntries(c.turns, c.doriThreads);
    }
    return _visibleTurns().map(DirectTimelineEntry.turn).toList();
  }

  List<ChatTurn> _visibleTurns() {
    final c = widget.controller, s = c.activeSession;
    final base = s?.isDori == true
        ? (c.doriThreadKey != null
            ? c.turns.where((t) => t.threadKey == c.doriThreadKey).toList()
            : (c.doriSourceFilter == 'direct'
                ? c.turns.where((t) => !t.external && t.threadKey.isEmpty).toList()
                : c.turns))
        : c.turns;
    final summoned = s?.isDori == true ? const <ChatTurn>[] : c.summonedTurnsFor(c.activeAddress);
    return mergeTurnsChronologically(base, summoned);
  }

  String _shortTime(String raw) {
    if (raw.trim().isEmpty) return '';
    final dt = DateTime.tryParse(raw.trim());
    if (dt == null) return raw.length <= 8 ? raw : '';
    final loc = dt.toLocal();
    return '${loc.hour.toString().padLeft(2, '0')}:${loc.minute.toString().padLeft(2, '0')}';
  }

  void _showBubbleActions(BuildContext context, HerdrAppController c, ChatTurn turn, {String? senderLabel, String roleLabel = ''}) {
    if (turn.text.trim().isEmpty) return;
    HapticFeedback.mediumImpact();
    final p = HerdrPalette.of(context);
    final who = (senderLabel != null && senderLabel.trim().isNotEmpty)
        ? senderLabel.trim()
        : (turn.role == 'user' ? 'You' : (c.activeSession?.effectiveName ?? 'Agent'));
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: p.chrome,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
      builder: (ctx) => SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(Icons.content_copy_rounded, color: p.accent),
              title: Text('메시지 복사', style: TextStyle(color: p.fg, fontWeight: FontWeight.w600)),
              onTap: () {
                Clipboard.setData(ClipboardData(text: turn.text));
                Navigator.of(ctx).pop();
                ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('복사됨'), duration: Duration(seconds: 1)));
              },
            ),
            ListTile(
              leading: Icon(Icons.reply_rounded, color: p.accent),
              title: Text('인용 답장', style: TextStyle(color: p.fg, fontWeight: FontWeight.w600)),
              onTap: () {
                c.setQuoteReply(sender: who, role: roleLabel, text: turn.text);
                Navigator.of(ctx).pop();
              },
            ),
            if (turn.source == 'dori-summon' && c.activeSession != null && !c.activeSession!.isDori)
              ListTile(
                leading: Icon(Icons.send_rounded, color: p.green),
                title: Text('이 세션 에이전트에게 전달', style: TextStyle(color: p.fg, fontWeight: FontWeight.w600)),
                onTap: () {
                  Navigator.of(ctx).pop();
                  c.forwardToActiveSession(turn.text);
                },
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context), c = widget.controller, session = c.activeSession;
    final feedMatchesActive = c.turnsAddress == null || c.turnsAddress == c.activeAddress;
    final entries = feedMatchesActive ? _visibleEntries() : const <DirectTimelineEntry>[];
    final mq = MediaQuery.of(context);
    final bottomInset = mq.viewInsets.bottom;
    if (bottomInset > _lastBottomInset + 1 && _stickToBottom) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _stickToBottom) _jumpBottom(animate: false);
      });
    }
    _lastBottomInset = bottomInset;
    final showTyping = session != null && !c.chatLoading && (session.status == 'working' || c.sending || c.hasPendingReply(session.address));
    final showLoadOlder = session != null && !session.isDori && feedMatchesActive && (c.hasMoreOlderTurns || c.loadingOlderHistory);
    final bottomOffset = showTyping ? 1 : 0;
    final totalItems = entries.length + bottomOffset + (showLoadOlder ? 1 : 0);
    return Listener(
      key: const Key('chat-pinch-surface'),
      behavior: HitTestBehavior.translucent,
      onPointerDown: _onPtrDown,
      onPointerMove: _onPtrMove,
      onPointerUp: (e) => _onPtrEnd(e.pointer),
      onPointerCancel: (e) => _onPtrEnd(e.pointer),
      child: MediaQuery(
        data: mq.copyWith(textScaler: TextScaler.linear(c.chatTextScale)),
        child: Stack(
          children: [
            Column(
              children: [
                if (session?.isDori == true) DoriThreadFilterBar(controller: c),
                if (c.chatRefreshing && entries.isNotEmpty)
                  LinearProgressIndicator(
                    key: const Key('chat-refreshing-bar'),
                    minHeight: 2,
                    color: p.accent,
                    backgroundColor: p.border.withValues(alpha: 0.35),
                  ),
                Expanded(
                  child: (session?.isDori == true && c.doriSourceFilter == 'threads' && c.doriThreadKey == null)
                      ? DoriThreadsInbox(controller: c)
                      : entries.isEmpty && c.chatLoading && session != null
                      ? Center(
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.2, color: p.accent)),
                              const SizedBox(height: 10),
                              Text('${session.effectiveName} 불러오는 중…', style: TextStyle(color: p.dim, fontSize: 12.5)),
                            ],
                          ),
                        )
                      : entries.isEmpty && !showTyping && !showLoadOlder
                      ? (c.connectionError != null || (session == null && !c.demoMode))
                          ? Center(child: SingleChildScrollView(child: InlineGithubCard(controller: c)))
                          : Center(child: Text(session == null ? '하단 세션 탭에서 대상을 선택하세요' : '${session.effectiveName} 대화가 아직 없습니다', style: TextStyle(color: p.dim, fontSize: 13.5)))
                      : NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (n.metrics.axis != Axis.vertical) return false;
                            if (n is ScrollStartNotification) {
                              _dragDismissAccum = 0.0;
                              _dismissedOnCurrentDrag = false;
                              _lastCountedDragDetails = null;
                              if (n.dragDetails != null) {
                                _userDragging = true;
                              }
                            } else if (n is ScrollUpdateNotification && n.dragDetails != null) {
                              _userDragging = true;
                              if (!identical(n.dragDetails, _lastCountedDragDetails)) {
                                _lastCountedDragDetails = n.dragDetails;
                                final dy = n.dragDetails!.delta.dy != 0.0
                                    ? n.dragDetails!.delta.dy
                                    : (n.scrollDelta ?? 0.0);
                                _dragDismissAccum += dy.abs();
                                if (!_dismissedOnCurrentDrag && _dragDismissAccum >= _kKeyboardDismissDragThreshold) {
                                  _dismissedOnCurrentDrag = true;
                                  FocusManager.instance.primaryFocus?.unfocus();
                                }
                              }
                            } else if (n is OverscrollNotification && n.dragDetails != null) {
                              _userDragging = true;
                              if (!identical(n.dragDetails, _lastCountedDragDetails)) {
                                _lastCountedDragDetails = n.dragDetails;
                                final dy = n.dragDetails!.delta.dy != 0.0
                                    ? n.dragDetails!.delta.dy
                                    : n.overscroll;
                                _dragDismissAccum += dy.abs();
                                if (!_dismissedOnCurrentDrag && _dragDismissAccum >= _kKeyboardDismissDragThreshold) {
                                  _dismissedOnCurrentDrag = true;
                                  FocusManager.instance.primaryFocus?.unfocus();
                                }
                              }
                            } else if ((n is ScrollUpdateNotification && n.dragDetails == null) ||
                                (n is OverscrollNotification && n.dragDetails == null)) {
                              _lastCountedDragDetails = null;
                            } else if (n is ScrollEndNotification) {
                              _userDragging = false;
                              _dragDismissAccum = 0.0;
                              _dismissedOnCurrentDrag = false;
                              _lastCountedDragDetails = null;
                            }
                            return false;
                          },
                          child: RefreshIndicator(
                            color: p.accent,
                            onRefresh: () async {
                              await Future.wait([
                                c.refreshStateOnly(forceSync: true),
                                c.refreshActiveChat(force: true),
                              ]);
                            },
                            child: ListView.builder(
                              controller: _scroll,
                              reverse: true,
                              physics: const AlwaysScrollableScrollPhysics(),
                              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.manual,
                              padding: const EdgeInsets.fromLTRB(14, 12, 14, 18),
                              itemCount: totalItems,
                              itemBuilder: (ctx, revIdx) {
                                if (showTyping && revIdx == 0) {
                                  return LiveWorkingActivityBox(controller: c, session: session);
                                }
                                final entryOffset = revIdx - bottomOffset;
                                if (showLoadOlder && entryOffset == entries.length) {
                                  return _buildLoadOlderBar(ctx, p, c, entries.length);
                                }
                                final idx = entries.length - 1 - entryOffset;
                                final entry = entries[idx];
                                if (entry.isInlineThread) {
                                  final grp = entry.inlineThread!;
                                  final open = _expandedDoriThreads.contains(grp.threadKey);
                                  return DoriInlineThreadCard(
                                    controller: c,
                                    group: grp,
                                    index: idx,
                                    expanded: open,
                                    onToggleExpanded: () => setState(() {
                                      if (open) {
                                        _expandedDoriThreads.remove(grp.threadKey);
                                      } else {
                                        _expandedDoriThreads.add(grp.threadKey);
                                      }
                                    }),
                                    onStartReply: (mode) {
                                      setState(() => _expandedDoriThreads.add(grp.threadKey));
                                      c.setDoriInlineReply(grp.threadKey, replyMode: mode);
                                    },
                                  );
                                }
                                return _buildTurnBubble(ctx, p, c, entry.turn!, idx, isLastTurn: idx == entries.length - 1);
                              },
                            ),
                          ),
                        ),
                ),
                MobileTodoStrip(controller: c),
              ],
            ),
            if (_showZoomBadge)
              Positioned(
                top: 12, left: 0, right: 0,
                child: Center(child: GestureDetector(
                  onTap: () => c.setChatTextScale(1.0),
                  child: Container(
                    key: const Key('chat-pinch-badge'), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                    decoration: BoxDecoration(color: p.fg.withValues(alpha: 0.9), borderRadius: BorderRadius.circular(999)),
                    child: Text('${(c.chatTextScale * 100).round()}%', style: TextStyle(color: p.bg, fontSize: 12, fontFamily: 'monospace', fontWeight: FontWeight.w800)),
                  ),
                )),
              ),
            if (!_stickToBottom)
              Positioned(
                right: 12,
                bottom: hasActiveMobileTodoStrip(c) ? 40 : 10,
                child: Material(
                  color: p.surface,
                  elevation: 2,
                  shadowColor: Colors.black.withValues(alpha: p.isDark ? 0.36 : 0.10),
                  borderRadius: BorderRadius.circular(999),
                  child: InkWell(
                    key: const Key('chat-jump-latest-btn'),
                    onTap: _jumpBottom,
                    borderRadius: BorderRadius.circular(999),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(999),
                        border: Border.all(color: p.hairline),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.arrow_downward_rounded, size: 13, color: p.fg),
                          const SizedBox(width: 4),
                          Text('최신', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildLoadOlderBar(BuildContext context, HerdrPalette p, HerdrAppController c, int displayCount) {
    final remaining = c.totalChatTurns - c.turns.length;
    final loadLabel = remaining > 0 ? '이전 대화 더 불러오기 (+$remaining)' : '이전 대화 더 불러오기';
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 800),
        child: Padding(
          padding: const EdgeInsets.only(top: 2, bottom: 14),
          child: Container(
            key: const Key('chat-load-older-bar'),
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: p.hairline),
            ),
            child: c.loadingOlderHistory
                ? Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      SizedBox(
                        width: 13,
                        height: 13,
                        child: CircularProgressIndicator(strokeWidth: 1.8, color: p.accent),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        '이전 대화 불러오는 중…',
                        style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w600),
                      ),
                    ],
                  )
                : Wrap(
                    alignment: WrapAlignment.center,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: 8,
                    runSpacing: 6,
                    children: [
                      InkWell(
                        key: const Key('chat-load-older-more-btn'),
                        borderRadius: BorderRadius.circular(8),
                        onTap: () {
                          HapticFeedback.selectionClick();
                          c.loadOlderChatHistory();
                        },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                          decoration: BoxDecoration(
                            color: p.tonalWash,
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: p.accent.withValues(alpha: 0.35)),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(Icons.history_rounded, size: 13.5, color: p.accent),
                              const SizedBox(width: 5),
                              Text(
                                loadLabel,
                                style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600),
                              ),
                            ],
                          ),
                        ),
                      ),
                      InkWell(
                        key: const Key('chat-load-all-btn'),
                        borderRadius: BorderRadius.circular(8),
                        onTap: () {
                          HapticFeedback.selectionClick();
                          c.loadOlderChatHistory(loadAll: true);
                        },
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                          decoration: BoxDecoration(
                            color: p.quietWash,
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: p.hairline),
                          ),
                          child: Text(
                            '처음부터 보기',
                            style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w600),
                          ),
                        ),
                      ),
                    ],
                  ),
          ),
        ),
      ),
    );
  }

  Widget _buildCompletedBadge(HerdrPalette p) => Container(
        key: const Key('chat-turn-completed-badge'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        decoration: BoxDecoration(
          color: p.green.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: p.green.withValues(alpha: 0.30)),
        ),
        child: Text(
          '✓ 작업 완료',
          style: TextStyle(color: p.green, fontSize: 10.5, fontWeight: FontWeight.w600),
        ),
      );

  Widget _buildTurnBubble(
    BuildContext context,
    HerdrPalette p,
    HerdrAppController c,
    ChatTurn turn,
    int idx, {
    bool isLastTurn = false,
  }) {
    final isUser = turn.role == 'user';
    final isDoriSession = c.activeSession?.isDori == true;
    final isSummon = turn.source == 'dori-summon';
    final isSub = turn.role == 'subagent';
    final workOpen = _expandedWork.contains(idx);
    final timeStr = _shortTime(turn.at);

    if (isUser) {
      final sysNotice = (!isDoriSession && !isSummon) ? classifySystemNoticeTurn(turn.text) : null;
      if (sysNotice != null) {
        final open = _expandedNotices.contains(idx);
        final isRelay = sysNotice.kind == 'relay';
        return Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: InkWell(
            key: ValueKey('msg-sys-notice-$idx'),
            onTap: () => setState(() => open ? _expandedNotices.remove(idx) : _expandedNotices.add(idx)),
            borderRadius: BorderRadius.circular(8),
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: p.quietWash,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(children: [
                    Icon(isRelay ? Icons.subdirectory_arrow_right_rounded : Icons.info_outline_rounded, size: 13, color: isRelay ? p.accent : p.dim),
                    const SizedBox(width: 6),
                    Text(isRelay ? 'from ${sysNotice.sender}' : sysNotice.sender, style: TextStyle(color: isRelay ? p.accent : p.muted, fontSize: 11, fontWeight: FontWeight.w600)),
                    const SizedBox(width: 6),
                    Expanded(child: Text(sysNotice.summary, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5))),
                    Icon(open ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 15, color: p.dim),
                  ]),
                  if (open) ...[
                    const SizedBox(height: 6),
                    SelectableText(sysNotice.fullText, style: TextStyle(color: p.muted, fontSize: 11.5, height: 1.45)),
                  ],
                ],
              ),
            ),
          ),
        );
      }
      return Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 800),
          child: Padding(
            padding: const EdgeInsets.only(bottom: 18),
            child: GestureDetector(
              onLongPress: () => _showBubbleActions(context, c, turn, senderLabel: '나'),
              child: Row(
                key: ValueKey('msg-user-bubble-$idx'),
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 1),
                    child: UserProfileAvatar(controller: c, size: _kFeedAvatarSize),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.baseline,
                          textBaseline: TextBaseline.alphabetic,
                          children: [
                            Flexible(
                              child: Text(
                                '나',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: p.fg, fontWeight: FontWeight.w700, fontSize: 12.5),
                              ),
                            ),
                            if (timeStr.isNotEmpty) ...[
                              const SizedBox(width: 7),
                              Text(timeStr, style: TextStyle(color: p.dim, fontSize: 11)),
                            ],
                          ],
                        ),
                        if (turn.text.isNotEmpty || turn.media.isNotEmpty || turn.artifacts.isNotEmpty) ...[
                          const SizedBox(height: 6),
                          Container(
                            width: double.infinity,
                            decoration: BoxDecoration(
                              color: p.userBubble,
                              borderRadius: BorderRadius.circular(13),
                              border: Border.all(color: p.border),
                            ),
                            child: ClipRRect(
                              borderRadius: BorderRadius.circular(12),
                              child: Container(
                                padding: const EdgeInsets.fromLTRB(12, 9, 12, 10),
                                decoration: BoxDecoration(
                                  border: Border(left: BorderSide(color: p.accent.withValues(alpha: 0.85), width: 2.5)),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    if (turn.text.isNotEmpty) MarkdownBlockView(text: turn.text),
                                    TurnAttachmentsStrip(controller: c, turn: turn),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    final doriName = (c.doriInfo?.label.trim().isNotEmpty == true) ? c.doriInfo!.label.trim() : 'Direct Bot';
    final attrKind = isSummon ? (turn.attributionKind.isNotEmpty ? turn.attributionKind : 'gonow-reply') : '';
    final isDelegation = isSummon && attrKind == 'gonow-to-agent';
    final isAgentResult = isSummon && attrKind == 'agent-to-gonow';
    final teammate = (isDoriSession || (isSummon && !isAgentResult))
        ? null
        : (isSub && turn.sender.isNotEmpty ? teammateForKey(turn.sender) : teammateForSession(c.activeSession));
    final senderLabel = isAgentResult
        ? '${turn.sender.isNotEmpty ? turn.sender : (c.activeSession?.effectiveName ?? '담당 에이전트')} → ${turn.recipientLabel.isNotEmpty ? turn.recipientLabel : doriName}'
        : (isDelegation
            ? '${turn.sender.isNotEmpty ? turn.sender : doriName} → ${turn.recipientLabel.isNotEmpty ? turn.recipientLabel : (c.activeSession?.effectiveName ?? '담당 에이전트')}'
            : (isSummon
                ? (turn.sender.isNotEmpty ? turn.sender : doriName)
                : (turn.external
                    ? '${turn.channelName} · @${turn.sender}'
                    : (isDoriSession
                        ? (c.activeSession?.effectiveName.isNotEmpty == true ? c.activeSession!.effectiveName : doriName)
                        : (isSub && turn.sender.isNotEmpty
                            ? turn.sender
                            : (c.activeSession?.effectiveName.isNotEmpty == true ? c.activeSession!.effectiveName : 'Agent'))))));
    final provRaw = (c.activeSession?.provider ?? '').trim().toLowerCase();
    final provBadge = switch (provRaw) {
      'agy' || 'antigravity' => 'AGY',
      'codex' => 'Codex',
      'claude' => 'Claude',
      'omo' || 'omp' || 'senpi' => 'OmO',
      _ => provRaw.isNotEmpty && provRaw != 'generic' ? provRaw.toUpperCase() : '',
    };
    final badgeText = isAgentResult
        ? '결과'
        : (isDelegation
            ? '작업 요청'
            : (isSummon
                ? (turn.provisional ? '호출 전달됨' : '답변')
                : (turn.external
                    ? '외부'
                    : (isSub ? 'Sub' : provBadge))));
    final showCompletedBadge = isLastTurn &&
        !isDoriSession &&
        !isSummon &&
        turn.role == 'agent' &&
        !c.sending &&
        !c.hasPendingReply(c.activeAddress) &&
        c.activeSession?.status == 'done' &&
        c.pendingPrompt == null;
    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 800),
        child: Padding(
          padding: const EdgeInsets.only(bottom: 18),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 1),
                child: (isDoriSession || (isSummon && !isAgentResult))
                    ? DoriAvatarBadge(controller: c, size: _kFeedAvatarSize, showStatusDot: true)
                    : TeammateAvatarBadge(teammate: teammate!, size: _kFeedAvatarSize),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Flexible(
                          child: Text(
                            senderLabel,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.fg, fontWeight: FontWeight.w700, fontSize: 13.5),
                          ),
                        ),
                        if (badgeText.isNotEmpty) ...[
                          const SizedBox(width: 7),
                          Flexible(
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1.5),
                              decoration: BoxDecoration(
                                color: (isDelegation ? p.yellow : p.accent).withValues(alpha: 0.12),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Text(
                                badgeText,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  color: isDelegation ? p.yellow : p.accent,
                                  fontSize: 10.5,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                          ),
                        ],
                        if (timeStr.isNotEmpty) ...[
                          const SizedBox(width: 7),
                          Text(timeStr, style: TextStyle(color: p.dim, fontSize: 11)),
                        ],
                      ],
                    ),
                    if (isSummon && !isDelegation && turn.promptPreview.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 3),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text('↩ ', style: TextStyle(color: p.dim, fontSize: 11)),
                            Flexible(
                              child: Text(
                                turn.promptPreview,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: p.dim, fontSize: 11),
                              ),
                            ),
                          ],
                        ),
                      ),
                    if (turn.work.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Container(
                        width: double.infinity,
                        decoration: BoxDecoration(
                          color: p.chrome,
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: p.hairline),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            InkWell(
                              onTap: () => setState(() => workOpen ? _expandedWork.remove(idx) : _expandedWork.add(idx)),
                              borderRadius: BorderRadius.circular(10),
                              child: Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6.5),
                                child: Row(
                                  children: [
                                    Icon(Icons.check_circle_outline_rounded, size: 13.5, color: p.green),
                                    const SizedBox(width: 6),
                                    Expanded(
                                      child: Text(
                                        turn.workSummary.isNotEmpty ? turn.workSummary : '${turn.work.length}개 도구 실행',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600),
                                      ),
                                    ),
                                    Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                                      decoration: BoxDecoration(
                                        color: p.quietWash,
                                        borderRadius: BorderRadius.circular(999),
                                      ),
                                      child: Text(
                                        '${turn.work.length}',
                                        style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w700, fontFeatures: const [FontFeature.tabularFigures()]),
                                      ),
                                    ),
                                    const SizedBox(width: 4),
                                    Icon(
                                      workOpen ? Icons.keyboard_arrow_down_rounded : Icons.chevron_right_rounded,
                                      size: 15,
                                      color: p.dim,
                                    ),
                                  ],
                                ),
                              ),
                            ),
                            if (workOpen)
                              Container(
                                width: double.infinity,
                                padding: const EdgeInsets.fromLTRB(10, 6, 10, 8),
                                decoration: BoxDecoration(
                                  color: p.bg.withValues(alpha: 0.55),
                                  borderRadius: const BorderRadius.vertical(bottom: Radius.circular(9)),
                                  border: Border(top: BorderSide(color: p.hairline)),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    for (final w in turn.work)
                                      Padding(
                                        padding: const EdgeInsets.symmetric(vertical: 2),
                                        child: Row(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Padding(
                                              padding: const EdgeInsets.only(top: 2),
                                              child: Icon(Icons.terminal_rounded, size: 11.5, color: p.accent),
                                            ),
                                            const SizedBox(width: 6),
                                            Expanded(
                                              child: Text(
                                                '${w.name} ${w.summary}'.trim(),
                                                maxLines: 2,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace'),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                if (turn.text.isNotEmpty || turn.media.isNotEmpty || turn.artifacts.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  GestureDetector(
                    onLongPress: () => _showBubbleActions(context, c, turn, senderLabel: senderLabel, roleLabel: badgeText),
                    child: Container(
                      key: ValueKey('msg-agent-bubble-$idx'),
                      width: double.infinity,
                      padding: isDelegation
                          ? const EdgeInsets.fromLTRB(10, 6, 8, 6)
                          : EdgeInsets.zero,
                      decoration: isDelegation
                          ? BoxDecoration(
                              color: p.surface,
                              borderRadius: BorderRadius.circular(8),
                              border: Border(left: BorderSide(color: p.yellow, width: 2)),
                            )
                          : null,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (turn.threadRootText.isNotEmpty && turn.external) ...[
                            Text('원본: ${turn.threadRootText}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11)),
                            const SizedBox(height: 4),
                          ],
                          if (turn.text.isNotEmpty) MarkdownBlockView(text: turn.text),
                          TurnAttachmentsStrip(controller: c, turn: turn),
                          if (turn.text.trim().isNotEmpty || showCompletedBadge) ...[
                            const SizedBox(height: 5),
                            Wrap(
                              spacing: 6,
                              runSpacing: 4,
                              crossAxisAlignment: WrapCrossAlignment.center,
                              children: [
                                if (showCompletedBadge) _buildCompletedBadge(p),
                                if (turn.text.trim().isNotEmpty) ...[
                                  InkWell(
                                    key: ValueKey('msg-quote-btn-$idx'),
                                    borderRadius: BorderRadius.circular(6),
                                    onTap: () {
                                      HapticFeedback.selectionClick();
                                      c.setQuoteReply(sender: senderLabel, role: badgeText, text: turn.text);
                                    },
                                    child: Padding(
                                      padding: const EdgeInsets.fromLTRB(0, 2, 6, 2),
                                      child: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Icon(Icons.reply_rounded, size: 12.5, color: p.dim),
                                          const SizedBox(width: 3),
                                          Text('인용', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w500)),
                                        ],
                                      ),
                                    ),
                                  ),
                                  InkWell(
                                    key: ValueKey('msg-copy-btn-$idx'),
                                    borderRadius: BorderRadius.circular(6),
                                    onTap: () {
                                      HapticFeedback.selectionClick();
                                      Clipboard.setData(ClipboardData(text: turn.text));
                                      ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(content: Text('복사됨'), duration: Duration(seconds: 1)));
                                    },
                                    child: Padding(
                                      padding: const EdgeInsets.fromLTRB(0, 2, 6, 2),
                                      child: Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Icon(Icons.content_copy_rounded, size: 11.5, color: p.dim),
                                          const SizedBox(width: 3),
                                          Text('복사', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w500)),
                                        ],
                                      ),
                                    ),
                                  ),
                                  if (isSummon && attrKind == 'gonow-reply' && !isDoriSession)
                                    InkWell(
                                      key: ValueKey('summon-forward-$idx'),
                                      borderRadius: BorderRadius.circular(7),
                                      onTap: () => c.forwardToActiveSession(turn.text, invocationId: turn.invocationId, promptPreview: turn.promptPreview),
                                      child: Container(
                                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                        decoration: BoxDecoration(
                                          color: p.secondaryBtn,
                                          borderRadius: BorderRadius.circular(7),
                                        ),
                                        child: Text('→ 담당 에이전트에 작업 요청', style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
                                      ),
                                    ),
                                ],
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ] else if (showCompletedBadge) ...[
                  const SizedBox(height: 6),
                  _buildCompletedBadge(p),
                ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
