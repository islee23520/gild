import 'package:flutter/material.dart';
import 'app_controller.dart';
import 'theme.dart';
import 'widgets/answer_card.dart';
import 'widgets/bottom_status_bar.dart';
import 'widgets/chat_feed_view.dart';
import 'widgets/composer_bar.dart';
import 'widgets/connection_sheet.dart';
import 'widgets/right_inspector_drawer.dart';
import 'widgets/sessions_drawer.dart';
import 'widgets/terminal_view.dart';

class HerdrHomeScreen extends StatefulWidget {
  const HerdrHomeScreen({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<HerdrHomeScreen> createState() => _HerdrHomeScreenState();
}

class _HerdrHomeScreenState extends State<HerdrHomeScreen> {
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

  void _openInspector(InspectorTab tab, bool wide) {
    widget.controller.inspectorTab = tab;
    widget.controller.refreshSidePanels();
    if (!wide) {
      _scaffoldKey.currentState?.openEndDrawer();
    } else {
      setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final p = HerdrPalette.of(context);
        final c = widget.controller;
        final session = c.activeSession;
        final wide = MediaQuery.of(context).size.width >= 960;

        return Scaffold(
          key: _scaffoldKey,
          drawer: wide ? null : SessionsDrawer(controller: c),
          endDrawer: wide ? null : RightInspectorDrawer(controller: c),
          appBar: AppBar(
            leading: wide
                ? null
                : IconButton(
                    key: const Key('open-sessions-drawer-btn'),
                    icon: const Icon(Icons.menu_rounded),
                    onPressed: () => _scaffoldKey.currentState?.openDrawer(),
                  ),
            titleSpacing: 4,
            title: InkWell(
              onTap: () => showConnectionSheet(context, c),
              borderRadius: BorderRadius.circular(8),
              child: Row(
                children: [
                  Container(
                    width: 9,
                    height: 9,
                    decoration: BoxDecoration(
                      color: session?.isDori == true ? p.purple : p.statusColor(session?.status),
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          session == null ? 'Herdr Chat' : (session.isDori ? session.name : '#${session.workspace}'),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.fg, fontSize: 15, fontWeight: FontWeight.w700),
                        ),
                        Text(
                          session == null
                              ? (c.demoMode ? '데모 모드 · 탭하여 연결' : c.activeProfile.cleanBaseUrl)
                              : '${session.name} · ${session.address}${c.demoMode ? ' · DEMO' : ''}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.muted, fontSize: 11),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            actions: [
              IconButton(
                tooltip: '이전 루트 에이전트',
                visualDensity: VisualDensity.compact,
                onPressed: () => c.stepRootAgent(-1),
                icon: const Icon(Icons.chevron_left_rounded),
              ),
              IconButton(
                tooltip: '다음 루트 에이전트',
                visualDensity: VisualDensity.compact,
                onPressed: () => c.stepRootAgent(1),
                icon: const Icon(Icons.chevron_right_rounded),
              ),
              if (session != null && !session.isDori)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 4),
                  child: SegmentedButton<ChatViewMode>(
                    key: const Key('chat-term-segmented-toggle'),
                    showSelectedIcon: false,
                    style: const ButtonStyle(visualDensity: VisualDensity.compact),
                    segments: const [
                      ButtonSegment(value: ChatViewMode.chat, label: Text('Chat', style: TextStyle(fontSize: 11.5))),
                      ButtonSegment(value: ChatViewMode.terminal, label: Text('Term', style: TextStyle(fontSize: 11.5))),
                    ],
                    selected: {c.activeViewMode},
                    onSelectionChanged: (s) => c.setViewMode(s.first),
                  ),
                ),
              IconButton(
                key: const Key('open-inspector-drawer-btn'),
                tooltip: '우측 인스펙터 (홈 · Git · 설정)',
                onPressed: () => _openInspector(c.inspectorTab, wide),
                icon: const Icon(Icons.vertical_split_rounded),
              ),
            ],
          ),
          body: SafeArea(
            top: false,
            child: Row(
              children: [
                if (wide) SessionsDrawer(controller: c, isPermanent: true),
                Expanded(
                  child: Column(
                    children: [
                      if (!wide && c.navigableRootAgents.length > 1) _buildQuickWorkspaceStrip(p, c),
                      Expanded(
                        child: c.activeViewMode == ChatViewMode.terminal
                            ? NativeTerminalView(controller: c)
                            : ChatFeedView(controller: c),
                      ),
                      NeedsAnswerCard(controller: c),
                      ComposerBar(controller: c),
                      UnifiedBottomStatusBar(
                        controller: c,
                        onOpenInspectorTab: (tab) => _openInspector(tab, wide),
                      ),
                    ],
                  ),
                ),
                if (wide) RightInspectorDrawer(controller: c, isPermanent: true),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildQuickWorkspaceStrip(HerdrPalette p, HerdrAppController c) {
    return Container(
      key: const Key('mobile-quick-workspace-strip'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: p.chrome,
        border: Border(bottom: BorderSide(color: p.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            for (final agent in c.navigableRootAgents)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: InkWell(
                  onTap: () => c.selectSession(agent.address),
                  borderRadius: BorderRadius.circular(7),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: c.activeAddress == agent.address ? p.accent.withValues(alpha: 0.2) : p.raised,
                      borderRadius: BorderRadius.circular(7),
                      border: Border.all(color: c.activeAddress == agent.address ? p.accent : p.border),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 7,
                          height: 7,
                          decoration: BoxDecoration(
                            color: agent.isDori ? p.purple : p.statusColor(agent.status),
                            shape: BoxShape.circle,
                          ),
                        ),
                        const SizedBox(width: 5),
                        Text(
                          agent.isDori ? agent.name : '[${agent.monogram}] ${agent.workspace}',
                          style: TextStyle(
                            color: c.activeAddress == agent.address ? p.accent : p.fg,
                            fontSize: 11.5,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
