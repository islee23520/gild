import 'dart:async';
import 'package:flutter/material.dart';
import '../agent_radar.dart';
import '../models.dart';
import '../theme.dart';

class _HandoffProviderOption {
  const _HandoffProviderOption({
    required this.id,
    required this.label,
    required this.subtitle,
  });

  final String id;
  final String label;
  final String subtitle;
}

const List<_HandoffProviderOption> _kHandoffProviders = [
  _HandoffProviderOption(id: 'agy', label: 'Antigravity (agy)', subtitle: '오케스트레이션 및 멀티스텝 구현'),
  _HandoffProviderOption(id: 'codex', label: 'Codex (codex)', subtitle: '코드 구현·디버깅·리뷰'),
  _HandoffProviderOption(id: 'omo', label: 'OmO (omo)', subtitle: '자율 워커 및 서브에이전트'),
  _HandoffProviderOption(id: 'grok', label: 'Grok (grok)', subtitle: '빠른 추론 및 탐색'),
  _HandoffProviderOption(id: 'gemini', label: 'Gemini (gemini)', subtitle: '대용량 컨텍스트 분석'),
];

class AgentRadarStrip extends StatefulWidget {
  const AgentRadarStrip({
    super.key,
    required this.sessions,
    this.lastActivityByAddr,
    required this.onSelectSession,
    required this.onHandoff,
    this.quietThresholdMin = 5,
    this.now,
    this.nowBuilder,
    this.refreshInterval = const Duration(seconds: 30),
    this.initiallyExpanded = false,
  });

  final List<TerminalSession> sessions;
  final Map<String, DateTime>? lastActivityByAddr;
  final ValueChanged<TerminalSession> onSelectSession;
  final void Function(TerminalSession from, String provider, String? machine) onHandoff;
  final int quietThresholdMin;
  final DateTime? now;
  final DateTime Function()? nowBuilder;
  final Duration? refreshInterval;
  final bool initiallyExpanded;

  @override
  State<AgentRadarStrip> createState() => _AgentRadarStripState();
}

class _AgentRadarStripState extends State<AgentRadarStrip> {
  late bool _expanded;
  Timer? _tickTimer;

  @override
  void initState() {
    super.initState();
    _expanded = widget.initiallyExpanded;
    _restartTicker();
  }

  @override
  void didUpdateWidget(covariant AgentRadarStrip oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.now != widget.now || oldWidget.refreshInterval != widget.refreshInterval) {
      _restartTicker();
    }
  }

  void _restartTicker() {
    _tickTimer?.cancel();
    _tickTimer = null;
    final interval = widget.refreshInterval;
    if (widget.now == null && interval != null && interval > Duration.zero) {
      _tickTimer = Timer.periodic(interval, (_) {
        if (mounted) setState(() {});
      });
    }
  }

  @override
  void dispose() {
    _tickTimer?.cancel();
    _tickTimer = null;
    super.dispose();
  }

  void _toggleExpanded() {
    setState(() => _expanded = !_expanded);
  }

  Future<void> _openHandoffPicker(BuildContext context, AgentRadarItem item) async {
    final p = HerdrPalette.of(context);
    final selected = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: p.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (sheetCtx) {
        final sp = HerdrPalette.of(sheetCtx);
        final targetHost = item.session.machine?.trim().isNotEmpty == true
            ? item.session.machine!.trim()
            : 'local';
        return SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Center(
                  child: Container(
                    width: 36,
                    height: 4,
                    margin: const EdgeInsets.only(bottom: 12),
                    decoration: BoxDecoration(
                      color: sp.dim.withValues(alpha: 0.4),
                      borderRadius: BorderRadius.circular(999),
                    ),
                  ),
                ),
                Text(
                  '에이전트 핸드오프',
                  style: TextStyle(color: sp.fg, fontSize: 15, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 4),
                Text(
                  '${item.session.effectiveName} ($targetHost)의 최근 컨텍스트를 넘겨받을 하네스를 선택하세요.',
                  style: TextStyle(color: sp.muted, fontSize: 12),
                ),
                const SizedBox(height: 12),
                for (final opt in _kHandoffProviders)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: Material(
                      color: sp.raised,
                      borderRadius: BorderRadius.circular(12),
                      child: InkWell(
                        key: Key('agent-radar-provider-${opt.id}'),
                        borderRadius: BorderRadius.circular(12),
                        onTap: () => Navigator.of(sheetCtx).pop(opt.id),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      opt.label,
                                      style: TextStyle(
                                        color: sp.fg,
                                        fontSize: 13.5,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      opt.subtitle,
                                      style: TextStyle(color: sp.dim, fontSize: 11.5),
                                    ),
                                  ],
                                ),
                              ),
                              Icon(Icons.arrow_forward_ios_rounded, size: 13, color: sp.dim),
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
      },
    );
    if (selected != null && selected.isNotEmpty) {
      widget.onHandoff(item.session, selected, item.session.machine);
    }
  }

  Widget _buildSummaryChip(HerdrPalette p, String label, int count, Color color) {
    final active = count > 0;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: active ? color.withValues(alpha: p.isDark ? 0.16 : 0.12) : p.quietWash,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(
          color: active ? color.withValues(alpha: p.isDark ? 0.45 : 0.32) : p.hairline,
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 6,
            height: 6,
            decoration: BoxDecoration(
              color: active ? color : p.dim.withValues(alpha: 0.55),
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 5),
          Text(
            '$label $count',
            style: TextStyle(
              color: active ? p.fg : p.muted,
              fontSize: 11.5,
              fontWeight: active ? FontWeight.w700 : FontWeight.w500,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildAttentionRow(BuildContext context, HerdrPalette p, AgentRadarItem item) {
    final isNeeds = item.kind == AgentRadarKind.needs;
    final badgeColor = isNeeds ? p.red : p.yellow;
    final badgeLabel = isNeeds ? '확인 필요' : '정체';
    final idleText = formatRadarIdle(item.idleMinutes);

    return Container(
      margin: const EdgeInsets.only(top: 6),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: p.hairline),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: () => widget.onSelectSession(item.session),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: badgeColor.withValues(alpha: p.isDark ? 0.2 : 0.14),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            badgeLabel,
                            style: TextStyle(
                              color: badgeColor,
                              fontSize: 10.5,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            item.session.effectiveName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: p.fg,
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Text(
                          idleText,
                          style: TextStyle(
                            color: badgeColor,
                            fontSize: 11,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      item.displayTitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.muted, fontSize: 11.5),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              TextButton(
                key: Key('agent-radar-handoff-${item.session.address}'),
                onPressed: () => _openHandoffPicker(context, item),
                style: TextButton.styleFrom(
                  backgroundColor: p.accent.withValues(alpha: p.isDark ? 0.18 : 0.12),
                  foregroundColor: p.accent,
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  minimumSize: const Size(0, 30),
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                ),
                child: const Text(
                  '핸드오프',
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final snapshot = buildLocalAgentRadar(
      widget.sessions,
      lastActivityByAddr: widget.lastActivityByAddr,
      now: widget.now ?? widget.nowBuilder?.call(),
      quietThresholdMin: widget.quietThresholdMin,
    );
    if (snapshot.isEmpty) return const SizedBox.shrink();

    final p = HerdrPalette.of(context);
    final attention = snapshot.attentionItems;

    return Container(
      key: const Key('agent-radar-strip'),
      margin: const EdgeInsets.fromLTRB(12, 8, 12, 4),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: p.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(
          color: snapshot.hasAttention
              ? (snapshot.needsCount > 0 ? p.red : p.yellow).withValues(alpha: p.isDark ? 0.35 : 0.28)
              : p.border,
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      _buildSummaryChip(p, '확인 필요', snapshot.needsCount, p.red),
                      const SizedBox(width: 6),
                      _buildSummaryChip(p, '정체', snapshot.quietCount, p.yellow),
                      const SizedBox(width: 6),
                      _buildSummaryChip(p, '작업 중', snapshot.workCount, p.accent),
                      const SizedBox(width: 6),
                      _buildSummaryChip(p, '완료', snapshot.doneCount, p.green),
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 4),
              InkWell(
                key: const Key('agent-radar-expand-btn'),
                onTap: _toggleExpanded,
                borderRadius: BorderRadius.circular(8),
                child: Padding(
                  padding: const EdgeInsets.all(4),
                  child: Icon(
                    _expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                    size: 18,
                    color: p.muted,
                  ),
                ),
              ),
            ],
          ),
          if (_expanded) ...[
            if (attention.isEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8, left: 2, bottom: 2),
                child: Text(
                  '확인 필요하거나 정체된 에이전트가 없습니다.',
                  style: TextStyle(color: p.dim, fontSize: 11.5),
                ),
              )
            else
              for (final item in attention) _buildAttentionRow(context, p, item),
          ],
        ],
      ),
    );
  }
}
