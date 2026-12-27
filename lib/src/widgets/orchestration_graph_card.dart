import 'package:flutter/material.dart';
import '../theme.dart';

class OrchestrationGraphCard extends StatefulWidget {
  const OrchestrationGraphCard({
    super.key,
    required this.graph,
    required this.provider,
    this.configPath = '',
    this.extraPaths = const [],
  });

  final Map<String, dynamic> graph;
  final String provider;
  final String configPath;
  final List<String> extraPaths;

  @override
  State<OrchestrationGraphCard> createState() => _OrchestrationGraphCardState();
}

class _OrchestrationGraphCardState extends State<OrchestrationGraphCard> {
  bool _open = true;
  final Set<String> _collapsedBranches = {};

  Color _toneColor(String tone, HerdrPalette p) {
    switch (tone.toLowerCase()) {
      case 'codex':
        return p.green;
      case 'carbon':
        return const Color(0xFFC084FC);
      case 'neon':
        return p.accent;
      default:
        return p.muted;
    }
  }

  Widget _pill(String text, Color color, {Color? bg}) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(
          color: bg ?? color.withValues(alpha: 0.16),
          borderRadius: BorderRadius.circular(5),
          border: Border.all(color: color.withValues(alpha: 0.4)),
        ),
        child: Text(text, style: TextStyle(color: color, fontSize: 10, fontWeight: FontWeight.w700)),
      );

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final root = widget.graph['root'] is Map ? Map<String, dynamic>.from(widget.graph['root'] as Map) : const <String, dynamic>{};
    final policy = widget.graph['policy'] is Map ? Map<String, dynamic>.from(widget.graph['policy'] as Map) : const <String, dynamic>{};
    final branches = ((widget.graph['branches'] as List?) ?? const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    if (branches.isEmpty) return const SizedBox.shrink();

    final isOmo = widget.provider.toLowerCase() == 'omo';
    final rootMode = '${root['mode'] ?? policy['session_mode'] ?? 'direct'}';
    final rootTitle = rootMode == 'orchestrator' && '${root['planner'] ?? ''}'.isNotEmpty
        ? '${root['planner']} → ${root['executor'] ?? 'Executor'}'
        : '${root['model'] ?? 'Main'}';

    return Container(
      key: const Key('mobile-orchestration-graph-card'),
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: p.accent.withValues(alpha: 0.45)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            onTap: () => setState(() => _open = !_open),
            child: Row(
              children: [
                Icon(Icons.auto_awesome_rounded, size: 15, color: p.accent),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    isOmo ? 'OmO 오케스트레이션 (~/.omo)' : 'AGY + OmO 오케스트레이션',
                    style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                  ),
                ),
                Icon(_open ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 18, color: p.muted),
              ],
            ),
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 5,
            runSpacing: 4,
            children: [
              if ('${policy['session_mode'] ?? ''}'.isNotEmpty) _pill('mode: ${policy['session_mode']}', p.accent),
              if ('${policy['routing_strategy'] ?? ''}'.isNotEmpty) _pill('${policy['routing_strategy']}', p.muted, bg: p.chrome),
              if ('${policy['reasoning_floor'] ?? ''}'.isNotEmpty && '${policy['reasoning_floor']}' != 'none')
                _pill('floor: ${policy['reasoning_floor']}', p.muted, bg: p.chrome),
            ],
          ),
          if (widget.configPath.isNotEmpty || widget.extraPaths.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              [widget.configPath, ...widget.extraPaths].where((s) => s.isNotEmpty).join('\n'),
              style: TextStyle(color: p.dim, fontSize: 10, fontFamily: 'monospace'),
            ),
          ],
          if (_open) ...[
            const SizedBox(height: 8),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
              decoration: BoxDecoration(
                color: p.green.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: p.green.withValues(alpha: 0.45)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('ROOT · ${root['label'] ?? 'Main Orchestrator'}', style: TextStyle(color: p.green, fontSize: 10, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 2),
                  Text(rootTitle, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700)),
                ],
              ),
            ),
            const SizedBox(height: 8),
            for (final br in branches) _buildBranch(br, p),
          ],
        ],
      ),
    );
  }

  Widget _buildBranch(Map<String, dynamic> br, HerdrPalette p) {
    final bid = '${br['id'] ?? br['label'] ?? ''}';
    final disabled = br['disabled'] == true;
    final tone = disabled ? p.red : _toneColor('${br['tone'] ?? br['provider'] ?? ''}', p);
    final tiers = ((br['tiers'] as List?) ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final expanded = !_collapsedBranches.contains(bid);
    final hasAnyCap = tiers.any((tr) => tr['cap'] is num && (tr['cap'] as num) > 0);
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: tone.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            onTap: () => setState(() {
              if (expanded) { _collapsedBranches.add(bid); } else { _collapsedBranches.remove(bid); }
            }),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
              child: Row(
                children: [
                  Container(width: 7, height: 7, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
                  const SizedBox(width: 6),
                  Expanded(child: Text('${br['label'] ?? bid}', style: TextStyle(color: tone, fontSize: 11.5, fontWeight: FontWeight.w700))),
                  if (disabled) _pill('OFF', p.red) else if (!hasAnyCap && '${br['provider'] ?? ''}' == 'codex') _pill('∞', p.green),
                  const SizedBox(width: 4),
                  Icon(expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 16, color: p.muted),
                ],
              ),
            ),
          ),
          if (expanded)
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
              child: Column(
                children: [
                  for (final tr in tiers) _buildTier(tr, tone, p),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildTier(Map<String, dynamic> tr, Color tone, HerdrPalette p) {
    final cap = tr['cap'] is num && (tr['cap'] as num) > 0 ? (tr['cap'] as num).toInt() : null;
    final roles = ((tr['roles'] as List?) ?? const []).map((e) => '$e').where((s) => s.isNotEmpty).toList();
    final fb = tr['fallback'] is Map ? Map<String, dynamic>.from(tr['fallback'] as Map) : null;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(top: 5),
      padding: const EdgeInsets.all(7),
      decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.border)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(width: 3, height: 12, decoration: BoxDecoration(color: tone, borderRadius: BorderRadius.circular(99))),
              const SizedBox(width: 6),
              Expanded(child: Text('${tr['model'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w700))),
              if (cap != null) _pill('cap $cap', p.yellow),
            ],
          ),
          if (roles.isNotEmpty) ...[
            const SizedBox(height: 5),
            Wrap(
              spacing: 4,
              runSpacing: 4,
              children: [
                for (final r in roles)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(4), border: Border.all(color: p.border)),
                    child: Text(r, style: TextStyle(color: p.muted, fontSize: 10)),
                  ),
              ],
            ),
          ],
          if (fb != null && '${fb['model'] ?? ''}'.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text('↳ 부재 시 ${fb['model']}', style: TextStyle(color: p.dim, fontSize: 10)),
          ],
        ],
      ),
    );
  }
}
