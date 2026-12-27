import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../inbox_model.dart';
import '../theme.dart';
import 'connection_sheet.dart';

/// Compact 60px Amp-style Machine / Orb rail for Pad and Foldable layouts.
class PadMachineRail extends StatelessWidget {
  const PadMachineRail({
    super.key,
    required this.controller,
    required this.selectedMachine,
    required this.onSelectMachine,
  });

  final HerdrAppController controller;
  final String? selectedMachine;
  final ValueChanged<String?> onSelectMachine;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = controller;

    return Container(
      key: const Key('pad-machine-rail'),
      width: 56,
      decoration: BoxDecoration(
        color: p.chrome,
        border: Border(right: BorderSide(color: p.hairline)),
      ),
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Column(
        children: [
          _railButton(
            p: p,
            key: const Key('pad-rail-all'),
            label: '전체',
            selected: selectedMachine == null,
            accentDot: c.blockedAgents.isNotEmpty ? p.yellow : null,
            onTap: () => onSelectMachine(null),
          ),
          const SizedBox(height: 6),
          Expanded(
            child: ListView(
              children: [
                for (final m in c.machines)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: Center(
                      child: _railButton(
                        p: p,
                        key: ValueKey('pad-rail-${m.name ?? 'local'}'),
                        label: machineMonogram(m),
                        selected: selectedMachine == (m.name ?? '__local__'),
                        accentDot: m.status == 'ready' ? p.green : p.dim,
                        onTap: () => onSelectMachine(m.name ?? '__local__'),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          _railButton(
            p: p,
            key: const Key('pad-rail-github'),
            label: 'GH',
            selected: !c.demoMode && c.activeProfile.token.isNotEmpty,
            accentDot: c.demoMode ? p.yellow : p.green,
            onTap: () => showConnectionSheet(context, c),
          ),
        ],
      ),
    );
  }

  Widget _railButton({
    required HerdrPalette p,
    required Key key,
    required String label,
    required bool selected,
    required VoidCallback onTap,
    Color? accentDot,
  }) =>
      Material(
        color: selected ? p.tonalWash : Colors.transparent,
        borderRadius: BorderRadius.circular(10),
        child: InkWell(
          key: key,
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          child: SizedBox(
            width: 40,
            height: 40,
            child: Stack(
              alignment: Alignment.center,
              children: [
                Text(
                  label,
                  style: TextStyle(
                    color: selected ? p.fg : p.dim,
                    fontSize: 11.5,
                    fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                    letterSpacing: -0.2,
                  ),
                ),
                if (accentDot != null)
                  Positioned(
                    right: 5,
                    top: 5,
                    child: Container(
                      width: 6,
                      height: 6,
                      decoration: BoxDecoration(
                        color: accentDot,
                        shape: BoxShape.circle,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
}
