import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../main_agent_icon.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'main_agent_icon_badge.dart';

class TopLocationChip extends StatelessWidget {
  const TopLocationChip({super.key, required this.location, this.mainAgentIcon = kDefaultMainAgentIcon});
  final TopBarLocation location;
  final String mainAgentIcon;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    if (location.kind == TopBarLocationKind.dori) {
      return Padding(
        key: const Key('top-location-chip'),
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 3),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            MainAgentIconBadge(presetId: mainAgentIcon, size: 18),
            const SizedBox(width: 7),
            Flexible(
              child: Text(
                location.botLabel,
                key: const Key('top-loc-bot'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700, letterSpacing: -0.2),
              ),
            ),
            Text('  ·  ', style: TextStyle(color: p.dim, fontSize: 12)),
            Flexible(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 120),
                child: Text(
                  location.machineLabel,
                  key: const Key('top-loc-machine'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.dim, fontSize: 12, fontWeight: FontWeight.w500),
                ),
              ),
            ),
          ],
        ),
      );
    }

    if (location.kind == TopBarLocationKind.space) {
      return Row(
        key: const Key('top-location-chip'),
        children: [
          Flexible(
            child: Text(
              location.spaceDisplay,
              key: const Key('top-loc-space'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 14.5, fontWeight: FontWeight.w700, letterSpacing: -0.2),
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 7),
            child: Text('/', style: TextStyle(color: p.dim.withValues(alpha: 0.65), fontSize: 12.5, fontWeight: FontWeight.w500)),
          ),
          Flexible(
            child: ConstrainedBox(
              key: const Key('top-loc-machine'),
              constraints: const BoxConstraints(maxWidth: 136),
              child: Text(
                location.machineLabel,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: p.dim,
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
          ),
        ],
      );
    }

    return Padding(
      key: const Key('top-location-chip'),
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 3),
      child: Text(location.machineLabel, style: TextStyle(color: p.muted, fontSize: 12.5, fontWeight: FontWeight.w600)),
    );
  }
}

class QuickWorkspaceStrip extends StatelessWidget {
  const QuickWorkspaceStrip({super.key, required this.controller, required this.localMachineLabel});
  final HerdrAppController controller;
  final String localMachineLabel;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Container(
      key: const Key('mobile-quick-workspace-strip'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: p.bg,
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            for (final agent in controller.navigableRootAgents)
              _quickChip(p, agent, controller.activeAddress == agent.address),
          ],
        ),
      ),
    );
  }

  Widget _quickChip(HerdrPalette p, TerminalSession agent, bool active) {
    final machLabel = formatFlatListMachine(agent, localLabel: localMachineLabel);
    final remote = isRemoteSession(agent);
    final label = agent.isDori ? agent.name : cleanSpaceName(agent.workspace);
    return Padding(
      padding: const EdgeInsets.only(right: 6),
      child: InkWell(
        onTap: () => controller.selectSession(agent.address),
        borderRadius: BorderRadius.circular(7),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: active ? p.tonalWash : Colors.transparent,
            borderRadius: BorderRadius.circular(7),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (agent.isDori)
                MainAgentIconBadge(presetId: controller.mainAgentIcon, size: 15)
              else
                Container(
                  width: 6,
                  height: 6,
                  decoration: BoxDecoration(
                    color: p.statusColor(agent.status),
                    shape: BoxShape.circle,
                  ),
                ),
              const SizedBox(width: 6),
              Text(
                label.isEmpty ? agent.name : label,
                style: TextStyle(color: active ? p.fg : p.muted, fontSize: 11.5, fontWeight: active ? FontWeight.w600 : FontWeight.w500),
              ),
              const SizedBox(width: 5),
              Text(
                machLabel,
                style: TextStyle(color: remote ? p.muted : p.dim, fontSize: 10, fontWeight: FontWeight.w500),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
