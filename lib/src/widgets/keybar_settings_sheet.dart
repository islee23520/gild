import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../input_keys.dart';
import '../theme.dart';

/// Modal sheet for customizing Ovis / Herdr-parity auxiliary keybar presets,
/// individual key toggles, and composer input key behavior.
Future<void> showKeybarSettingsSheet(BuildContext context, HerdrAppController controller) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) => _KeybarSettingsSheet(controller: controller),
  );
}

class _KeybarSettingsSheet extends StatefulWidget {
  const _KeybarSettingsSheet({required this.controller});
  final HerdrAppController controller;

  @override
  State<_KeybarSettingsSheet> createState() => _KeybarSettingsSheetState();
}

class _KeybarSettingsSheetState extends State<_KeybarSettingsSheet> {
  late List<String> _ids;

  @override
  void initState() {
    super.initState();
    _ids = List<String>.from(widget.controller.terminalAuxKeyIds);
  }

  void _apply(List<String> next) {
    final norm = normalizeAuxKeyIds(next);
    setState(() => _ids = norm);
    widget.controller.setTerminalAuxKeyIds(norm);
  }

  bool _atMinLimit = false;

  void _toggleKey(String id) {
    if (_ids.contains(id)) {
      if (_ids.length <= 2) {
        setState(() => _atMinLimit = true);
        return;
      }
      _atMinLimit = false;
      _apply(_ids.where((x) => x != id).toList());
    } else {
      _atMinLimit = false;
      _apply([..._ids, id]);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final preset = detectAuxPresetId(_ids);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.8),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(child: Text('보조키 · 키바 편집 (Ovis · Herdr)', style: TextStyle(color: p.fg, fontSize: 15.5, fontWeight: FontWeight.w700))),
                  TextButton(onPressed: () => _apply(kDefaultAuxKeyIds), child: const Text('기본값')),
                  IconButton(onPressed: () => Navigator.of(context).pop(), icon: Icon(Icons.close_rounded, size: 20, color: p.muted)),
                ],
              ),
              Text(
                _atMinLimit ? '최소 2개 이상의 보조키가 필요합니다.' : 'Ctrl / Alt 고정 모디파이어와 우측 키보드·전송(⏎)은 항상 유지됩니다.',
                style: TextStyle(color: _atMinLimit ? p.yellow : p.muted, fontSize: 11.5),
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: [
                  for (final entry in const [('agent', '오비스/허더 기본'), ('dev', '코딩·기호 확장'), ('compact', '미니멀')])
                    ChoiceChip(
                      key: Key('aux-preset-${entry.$1}'),
                      label: Text(entry.$2, style: const TextStyle(fontSize: 12)),
                      selected: preset == entry.$1,
                      onSelected: (_) => _apply(kAuxKeyPresets[entry.$1]!),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              Divider(height: 1, color: p.border),
              const SizedBox(height: 6),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final def in kAllAuxKeys)
                      CheckboxListTile(
                        key: Key('aux-toggle-${def.id}'),
                        dense: true,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 2),
                        value: _ids.contains(def.id),
                        onChanged: (_) => _toggleKey(def.id),
                        title: Row(
                          children: [
                            Container(
                              constraints: const BoxConstraints(minWidth: 46),
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              alignment: Alignment.center,
                              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.border)),
                              child: Text(def.label, style: TextStyle(color: p.fg, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                            ),
                            const SizedBox(width: 10),
                            Expanded(child: Text(def.hint, style: TextStyle(color: p.muted, fontSize: 12), overflow: TextOverflow.ellipsis)),
                          ],
                        ),
                      ),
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
