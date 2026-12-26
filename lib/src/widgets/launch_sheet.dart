import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'launch_resume_tab.dart';

Future<void> showLaunchSessionSheet(
  BuildContext context,
  HerdrAppController controller, {
  String initialTab = 'new',
}) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) => _LaunchAndResumeSheet(controller: controller, initialTab: initialTab),
  );
}

class _LaunchAndResumeSheet extends StatefulWidget {
  const _LaunchAndResumeSheet({required this.controller, required this.initialTab});
  final HerdrAppController controller;
  final String initialTab;

  @override
  State<_LaunchAndResumeSheet> createState() => _LaunchAndResumeSheetState();
}

class _LaunchAndResumeSheetState extends State<_LaunchAndResumeSheet> {
  late String _tab;
  String? _machine;
  String _cmd = 'agy';
  String _providerFilter = 'all';
  bool _allFolders = true, _loadingHistory = false, _busy = false;
  String _error = '';
  List<Map<String, dynamic>> _history = const [];
  final TextEditingController _cwdCtrl = TextEditingController();
  final TextEditingController _searchCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _tab = widget.initialTab == 'resume' ? 'resume' : 'new';
    final act = widget.controller.activeSession;
    _machine = (act != null && !act.isDori) ? act.machine : (widget.controller.machines.isNotEmpty ? widget.controller.machines.first.name : null);
    if (act != null && !act.isDori && act.cwd.isNotEmpty) {
      _cwdCtrl.text = act.cwd;
      _allFolders = false;
    }
    if (_tab == 'resume') _loadHistory();
  }

  @override
  void dispose() {
    _cwdCtrl.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadHistory() async {
    setState(() { _loadingHistory = true; _error = ''; });
    try {
      final list = await widget.controller.fetchSessionHistory(machine: _machine, cwd: _allFolders ? '' : _cwdCtrl.text.trim(), provider: _providerFilter);
      if (mounted) setState(() { _history = list; _loadingHistory = false; });
    } catch (err) {
      if (mounted) setState(() { _error = '이전 세션 조회 실패: $err'; _loadingHistory = false; });
    }
  }

  Future<void> _resumeItem(Map<String, dynamic> it) async {
    if (_busy) return;
    setState(() { _busy = true; _error = ''; });
    try {
      final res = await widget.controller.resumeSession(
        provider: '${it['provider'] ?? 'agy'}',
        id: '${it['id'] ?? ''}',
        machine: _machine,
        cwd: '${it['cwd'] ?? ''}'.isNotEmpty ? '${it['cwd']}' : _cwdCtrl.text.trim(),
      );
      if (!mounted) return;
      if (res['ok'] == true) {
        Navigator.of(context).pop();
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('세션 이어가기 시작: ${res['address'] ?? it['id']}')));
      } else {
        setState(() { _error = '${res['error'] ?? '세션 이어가기 실패'}'; _busy = false; });
      }
    } catch (err) {
      if (mounted) setState(() { _error = '세션 이어가기 실패: $err'; _busy = false; });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 12, 16, MediaQuery.of(context).viewInsets.bottom + 16),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.82),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: SegmentedButton<String>(
                      segments: const [
                        ButtonSegment(value: 'new', icon: Icon(Icons.add_rounded, size: 15), label: Text('새 세션')),
                        ButtonSegment(value: 'resume', icon: Icon(Icons.history_rounded, size: 15), label: Text('이어가기 (Resume)')),
                      ],
                      selected: {_tab},
                      onSelectionChanged: (s) {
                        final next = s.first;
                        setState(() => _tab = next);
                        if (next == 'resume' && _history.isEmpty && !_loadingHistory) _loadHistory();
                      },
                    ),
                  ),
                  IconButton(onPressed: () => Navigator.of(context).pop(), icon: Icon(Icons.close_rounded, size: 20, color: p.muted)),
                ],
              ),
              const SizedBox(height: 10),
              DropdownButtonFormField<String?>(
                initialValue: c.machines.any((m) => m.name == _machine) ? _machine : (c.machines.isNotEmpty ? c.machines.first.name : null),
                decoration: const InputDecoration(labelText: '대상 머신', isDense: true, border: OutlineInputBorder()),
                items: [for (final m in c.machines) DropdownMenuItem<String?>(value: m.name, child: Text(m.label))],
                onChanged: (v) { setState(() => _machine = v); if (_tab == 'resume') _loadHistory(); },
              ),
              const SizedBox(height: 10),
              if (_tab == 'new') ...[
                DropdownButtonFormField<String>(
                  initialValue: _cmd,
                  decoration: const InputDecoration(labelText: '실행 프로그램', isDense: true, border: OutlineInputBorder()),
                  items: const [
                    DropdownMenuItem(value: 'agy', child: Text('Antigravity (agy)')),
                    DropdownMenuItem(value: 'codex', child: Text('OpenAI Codex')),
                    DropdownMenuItem(value: 'omo', child: Text('OmO')),
                    DropdownMenuItem(value: 'claude', child: Text('Claude Code')),
                    DropdownMenuItem(value: 'shell', child: Text('Plain Terminal (shell)')),
                  ],
                  onChanged: (v) => setState(() => _cmd = v ?? 'agy'),
                ),
                const SizedBox(height: 10),
                TextField(controller: _cwdCtrl, decoration: const InputDecoration(labelText: '작업 폴더 경로 (선택)', isDense: true, border: OutlineInputBorder())),
                const SizedBox(height: 14),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton.icon(
                    onPressed: _busy ? null : () async {
                      setState(() => _busy = true);
                      try {
                        await c.launchSession(machine: _machine, cwd: _cwdCtrl.text, argv: _cmd == 'shell' ? null : [_cmd]);
                        if (context.mounted) Navigator.of(context).pop();
                      } finally {
                        if (mounted) setState(() => _busy = false);
                      }
                    },
                    icon: const Icon(Icons.rocket_launch_rounded, size: 16),
                    label: const Text('실행'),
                  ),
                ),
              ] else
                Flexible(
                  child: LaunchResumeTab(
                    controller: c,
                    providerFilter: _providerFilter,
                    allFolders: _allFolders,
                    loading: _loadingHistory,
                    busy: _busy,
                    error: _error,
                    items: _history,
                    searchCtrl: _searchCtrl,
                    onFilterChanged: (v) { setState(() => _providerFilter = v); _loadHistory(); },
                    onToggleAllFolders: () { setState(() => _allFolders = !_allFolders); _loadHistory(); },
                    onSearchChanged: () => setState(() {}),
                    onRefresh: _loadHistory,
                    onResume: _resumeItem,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
