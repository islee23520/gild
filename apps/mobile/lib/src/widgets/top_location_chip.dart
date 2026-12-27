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
      return Container(
        key: const Key('top-location-chip'),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(
          color: p.accent.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(7),
          border: Border.all(color: p.accent.withValues(alpha: 0.4)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            MainAgentIconBadge(presetId: mainAgentIcon, size: 17),
            const SizedBox(width: 6),
            Flexible(
              child: Text(
                location.botLabel,
                key: const Key('top-loc-bot'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700),
              ),
            ),
            Text(' · ', style: TextStyle(color: p.dim, fontSize: 12)),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 110),
              child: Text(
                location.machineLabel,
                key: const Key('top-loc-machine'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.accent, fontSize: 12, fontWeight: FontWeight.w600),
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
          Container(
            key: const Key('top-loc-machine'),
            constraints: const BoxConstraints(maxWidth: 132),
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
            decoration: BoxDecoration(
              color: location.isRemote ? p.accent.withValues(alpha: 0.16) : p.raised,
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: location.isRemote ? p.accent.withValues(alpha: 0.5) : p.border),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  location.isRemote ? Icons.public_rounded : Icons.terminal_rounded,
                  size: 12,
                  color: location.isRemote ? p.accent : p.muted,
                ),
                const SizedBox(width: 4),
                Flexible(
                  child: Text(
                    location.machineLabel,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: location.isRemote ? p.accent : p.fg,
                      fontSize: 11.5,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Text('/', style: TextStyle(color: p.dim, fontSize: 13, fontWeight: FontWeight.w600)),
          ),
          Expanded(
            child: Text(
              location.spaceDisplay,
              key: const Key('top-loc-space'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 14.5, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      );
    }

    return Container(
      key: const Key('top-location-chip'),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.border)),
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
        color: p.chrome,
        border: Border(bottom: BorderSide(color: p.border)),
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
            color: active ? p.accent.withValues(alpha: 0.2) : p.raised,
            borderRadius: BorderRadius.circular(7),
            border: Border.all(color: active ? p.accent : p.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (agent.isDori)
                MainAgentIconBadge(presetId: controller.mainAgentIcon, size: 15)
              else
                Container(
                  width: 7,
                  height: 7,
                  decoration: BoxDecoration(
                    color: p.statusColor(agent.status),
                    shape: BoxShape.circle,
                  ),
                ),
              const SizedBox(width: 5),
              Text(
                label.isEmpty ? agent.name : label,
                style: TextStyle(color: active ? p.fg : p.muted, fontSize: 11.5, fontWeight: FontWeight.w600),
              ),
              const SizedBox(width: 5),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                decoration: BoxDecoration(
                  color: remote ? p.accent.withValues(alpha: 0.16) : p.bg,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(
                  machLabel,
                  style: TextStyle(color: remote ? p.accent : p.dim, fontSize: 9.5, fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
