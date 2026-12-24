import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';

Future<void> showLaunchSessionSheet(BuildContext context, HerdrAppController controller) async {
  String? selectedMachine = controller.machines.isNotEmpty ? controller.machines.first.name : null;
  final cwdCtrl = TextEditingController();
  String selectedCmd = 'agy';

  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
    builder: (ctx) {
      final p = HerdrPalette.of(ctx);
      return StatefulBuilder(
        builder: (ctx, setModal) => Padding(
          padding: EdgeInsets.fromLTRB(16, 16, 16, MediaQuery.of(ctx).viewInsets.bottom + 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('새 에이전트 / 터미널 실행', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
              const SizedBox(height: 12),
              DropdownButtonFormField<String?>(
                initialValue: selectedMachine,
                decoration: const InputDecoration(labelText: '대상 머신', isDense: true, border: OutlineInputBorder()),
                items: [for (final m in controller.machines) DropdownMenuItem<String?>(value: m.name, child: Text(m.label))],
                onChanged: (v) => setModal(() => selectedMachine = v),
              ),
              const SizedBox(height: 10),
              DropdownButtonFormField<String>(
                initialValue: selectedCmd,
                decoration: const InputDecoration(labelText: '실행 프로그램', isDense: true, border: OutlineInputBorder()),
                items: const [
                  DropdownMenuItem(value: 'agy', child: Text('Antigravity (agy)')),
                  DropdownMenuItem(value: 'codex', child: Text('OpenAI Codex')),
                  DropdownMenuItem(value: 'omo', child: Text('OmO')),
                  DropdownMenuItem(value: 'claude', child: Text('Claude Code')),
                  DropdownMenuItem(value: 'shell', child: Text('Plain Terminal (shell)')),
                ],
                onChanged: (v) => setModal(() => selectedCmd = v ?? 'agy'),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: cwdCtrl,
                decoration: const InputDecoration(labelText: '작업 폴더 경로 (선택)', isDense: true, border: OutlineInputBorder()),
              ),
              const SizedBox(height: 14),
              Align(
                alignment: Alignment.centerRight,
                child: FilledButton.icon(
                  onPressed: () async {
                    await controller.launchSession(machine: selectedMachine, cwd: cwdCtrl.text, argv: selectedCmd == 'shell' ? null : [selectedCmd]);
                    if (ctx.mounted) Navigator.of(ctx).pop();
                  },
                  icon: const Icon(Icons.rocket_launch_rounded, size: 16),
                  label: const Text('실행'),
                ),
              ),
            ],
          ),
        ),
      );
    },
  );
}
