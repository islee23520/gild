import 'dart:async';
import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../terminal_viewport.dart';
import '../theme.dart';
import 'feed_chrome.dart';
import 'inline_github_card.dart';
import 'main_agent_icon_badge.dart';
import 'markdown_view.dart';
import 'turn_attachments.dart';

class ChatFeedView extends StatefulWidget {
  const ChatFeedView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<ChatFeedView> createState() => _ChatFeedViewState();
}

class _ChatFeedViewState extends State<ChatFeedView> {
  final ScrollController _scroll = ScrollController();
  final Set<int> _expandedWork = {};
  bool _stickToBottom = true;
  bool _userDragging = false;
  double _lastScrollOffset = 0.0;
  double _lastMaxExtent = 0.0;
  int _lastTurnCount = 0;
  String _lastContentSig = '';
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
    _lastTurnCount = widget.controller.turns.length;
    _lastContentSig = _computeContentSig();
    _scroll.addListener(_onScroll);
    widget.controller.channels.feed.addListener(_onDataChanged);
    widget.controller.channels.scrollBottom.addListener(_onScrollBottomRequested);
    if (_lastTurnCount > 0) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _settleToBottom(passes: 3));
    }
  }

  void _onScrollBottomRequested() {
    if (!mounted) return;
    final instant = widget.controller.scrollBottomInstant;
    widget.controller.scrollBottomInstant = false;
    if (!_stickToBottom) setState(() => _stickToBottom = true);
    if (instant) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _settleToBottom(passes: 3));
      return;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => _jumpBottom(animate: true));
    _kbScrollTimer?.cancel();
    _kbScrollTimer = Timer(const Duration(milliseconds: 240), () {
      if (mounted && _stickToBottom) _settleToBottom(passes: 2);
    });
  }

  void _settleToBottom({int passes = 2}) {
    if (!mounted || !_stickToBottom || _userDragging) return;
    _jumpBottom(animate: false);
    if (passes > 1) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_stickToBottom || _userDragging || !_scroll.hasClients) return;
        if (_scroll.position.maxScrollExtent > _scroll.offset + 2.0) {
          _settleToBottom(passes: passes - 1);
        }
      });
    }
  }

  void _onScroll() {
    if (!mounted || !_scroll.hasClients) return;
    final offset = _scroll.offset;
    final max = _scroll.position.maxScrollExtent;
    final nearBottom = (max - offset) <= 56;
    final scrolledUp = offset < _lastScrollOffset - 2.0;
    final grewOnly = max > _lastMaxExtent + 1.0 && !scrolledUp && !_userDragging;
    _lastScrollOffset = offset;
    _lastMaxExtent = max;
    if (nearBottom) {
      if (!_stickToBottom) setState(() => _stickToBottom = true);
    } else if (!grewOnly && (_userDragging || scrolledUp)) {
      if (_stickToBottom) setState(() => _stickToBottom = false);
    }
  }

  String _computeContentSig() {
    final c = widget.controller;
    final turns = c.turns;
    final last = turns.isNotEmpty ? turns.last : null;
    final s = c.activeSession;
    final working = s?.status == 'working' || c.sending;
    return '${turns.length}:${last?.text.length ?? 0}:${last?.work.length ?? 0}:${last?.workSummary.length ?? 0}:${last?.media.length ?? 0}:${last?.artifacts.length ?? 0}:${working ? 1 : 0}';
  }

  void _onDataChanged() {
    if (!mounted) return;
    final addr = widget.controller.activeAddress;
    var switched = false;
    if (addr != _lastAddress) {
      switched = true;
      _lastAddress = addr;
      _expandedWork.clear();
      _stickToBottom = true;
      _lastTurnCount = -1;
      _lastContentSig = '';
    }
    final count = widget.controller.turns.length;
    final sig = _computeContentSig();
    if (count != _lastTurnCount || sig != _lastContentSig) {
      final wasEmptyOrSwitched = switched || _lastTurnCount <= 0;
      _lastTurnCount = count;
      _lastContentSig = sig;
      if (_stickToBottom && count > 0) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (wasEmptyOrSwitched) {
            _settleToBottom(passes: 3);
          } else {
            _jumpBottom(animate: false);
          }
        });
      }
    }
  }

  void _jumpBottom({bool animate = true}) {
    if (!mounted || !_scroll.hasClients) return;
    final target = _scroll.position.maxScrollExtent;
    _lastScrollOffset = target;
    _lastMaxExtent = target;
    if (animate) {
      _scroll.animateTo(target, duration: const Duration(milliseconds: 180), curve: Curves.easeOut);
    } else {
      _scroll.jumpTo(target);
    }
    if (!_stickToBottom) setState(() => _stickToBottom = true);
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

  List<ChatTurn> _visibleTurns() {
    final c = widget.controller, s = c.activeSession;
    if (s?.isDori != true) return c.turns;
    if (c.doriThreadKey != null) return c.turns.where((t) => t.threadKey == c.doriThreadKey).toList();
    if (c.doriSourceFilter == 'direct') return c.turns.where((t) => !t.external && t.threadKey.isEmpty).toList();
    return c.turns;
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context), c = widget.controller, session = c.activeSession;
    final list = (c.turnsAddress == null || c.turnsAddress == c.activeAddress) ? _visibleTurns() : const <ChatTurn>[];
    final mq = MediaQuery.of(context);
    final bottomInset = mq.viewInsets.bottom;
    if (bottomInset > _lastBottomInset + 1 && _stickToBottom) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _stickToBottom) _jumpBottom(animate: false);
      });
    }
    _lastBottomInset = bottomInset;
    final showTyping = session != null && !c.chatLoading && (session.status == 'working' || c.sending || c.hasPendingReply(session.address));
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
                Expanded(
                  child: list.isEmpty && c.chatLoading && session != null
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
                      : list.isEmpty && !showTyping
                      ? (c.connectionError != null || (session == null && !c.demoMode))
                          ? Center(child: SingleChildScrollView(child: InlineGithubCard(controller: c)))
                          : Center(child: Text(session == null ? '하단 세션 탭에서 대상을 선택하세요' : '${session.effectiveName} 대화가 아직 없습니다', style: TextStyle(color: p.dim, fontSize: 13.5)))
                      : NotificationListener<ScrollNotification>(
                          onNotification: (n) {
                            if (n is ScrollStartNotification && n.dragDetails != null) {
                              _userDragging = true;
                            } else if (n is ScrollUpdateNotification && n.dragDetails != null) {
                              _userDragging = true;
                            } else if (n is ScrollEndNotification) {
                              _userDragging = false;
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
                              physics: const AlwaysScrollableScrollPhysics(),
                              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                              padding: const EdgeInsets.fromLTRB(12, 12, 12, 18),
                              itemCount: list.length + (showTyping ? 1 : 0),
                              itemBuilder: (ctx, idx) => idx >= list.length
                                  ? LiveWorkingActivityBox(controller: c, session: session!)
                                  : _buildTurnCard(ctx, p, c, list[idx], idx),
                            ),
                          ),
                        ),
                ),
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
              Positioned(right: 14, bottom: 12, child: FilledButton.tonalIcon(onPressed: _jumpBottom, icon: const Icon(Icons.arrow_downward_rounded, size: 15), label: const Text('최신', style: TextStyle(fontSize: 12)))),
          ],
        ),
      ),
    );
  }

  Widget _buildTurnCard(BuildContext context, HerdrPalette p, HerdrAppController c, ChatTurn turn, int idx) {
    final isUser = turn.role == 'user', workOpen = _expandedWork.contains(idx);
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: turn.external ? p.raised : (isUser ? p.raised : Colors.transparent),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: turn.external ? p.purple.withValues(alpha: 0.55) : (isUser ? p.border : Colors.transparent)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Row(
                  children: [
                    if (c.activeSession?.isDori == true && !isUser && !turn.external) ...[
                      MainAgentIconBadge(presetId: c.mainAgentIcon, size: 16),
                      const SizedBox(width: 6),
                    ],
                    Flexible(
                      child: Text(
                        turn.external ? '${turn.channelName} · @${turn.sender}' : (isUser ? 'You' : (c.activeSession?.effectiveName ?? 'Agent')),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: turn.external ? p.purple : (isUser ? p.muted : p.fg), fontWeight: FontWeight.w700, fontSize: 12),
                      ),
                    ),
                    if (turn.model.isNotEmpty) ...[
                      const SizedBox(width: 6),
                      Flexible(
                        child: Text(turn.model, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11)),
                      ),
                    ],
                    if (turn.threadTime.isNotEmpty) ...[
                      const SizedBox(width: 6),
                      Text('${turn.threadTime} 스레드', style: TextStyle(color: p.muted, fontSize: 11)),
                    ],
                  ],
                ),
              ),
              if (turn.external && turn.threadKey.isNotEmpty && c.doriThreadKey != turn.threadKey) ...[
                const SizedBox(width: 8),
                InkWell(
                  onTap: () => c.setDoriThreadIsolation(turn.threadKey, replyExternal: true),
                  child: Text('스레드 열기 →', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600)),
                ),
              ],
            ],
          ),
          if (turn.threadRootText.isNotEmpty && turn.external) ...[
            const SizedBox(height: 4),
            Text('원본: ${turn.threadRootText}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5)),
          ],
          if (turn.work.isNotEmpty) ...[
            const SizedBox(height: 6),
            InkWell(
              onTap: () => setState(() => workOpen ? _expandedWork.remove(idx) : _expandedWork.add(idx)),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(6)),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(workOpen ? Icons.expand_more : Icons.chevron_right, size: 15, color: p.muted),
                    const SizedBox(width: 4),
                    Flexible(
                      child: Text(
                        turn.workSummary.isNotEmpty ? turn.workSummary : '${turn.work.length} tools',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.muted, fontSize: 11.5),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            if (workOpen)
              Container(
                margin: const EdgeInsets.only(top: 6),
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(6)),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    for (final w in turn.work)
                      Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Text('• ${w.name} ${w.summary}', style: TextStyle(color: p.muted, fontSize: 11.5, fontFamily: 'monospace'))),
                  ],
                ),
              ),
          ],
          if (turn.text.isNotEmpty) ...[const SizedBox(height: 6), MarkdownBlockView(text: turn.text)],
          TurnAttachmentsStrip(controller: c, turn: turn),
        ],
      ),
    );
  }
}
