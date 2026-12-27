import 'dart:async';
import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import '../workspace_folder_memory.dart';
import 'launch_resume_tab.dart';

Future<void> showLaunchSessionSheet(
  BuildContext context,
  HerdrAppController controller, {
  String initialTab = 'new',
  String? initialMachine,
  bool hasInitialMachine = false,
  String initialCwd = '',
  String initialWorkspace = '',
}) async {
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: HerdrPalette.of(context).chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(18))),
    builder: (ctx) => _LaunchAndResumeSheet(
      controller: controller,
      initialTab: initialTab,
      initialMachine: initialMachine,
      hasInitialMachine: hasInitialMachine,
      initialCwd: initialCwd,
      initialWorkspace: initialWorkspace,
    ),
  );
}

class _LaunchAndResumeSheet extends StatefulWidget {
  const _LaunchAndResumeSheet({
    required this.controller,
    required this.initialTab,
    this.initialMachine,
    this.hasInitialMachine = false,
    this.initialCwd = '',
    this.initialWorkspace = '',
  });
  final HerdrAppController controller;
  final String initialTab;
  final String? initialMachine;
  final bool hasInitialMachine;
  final String initialCwd;
  final String initialWorkspace;

  @override
  State<_LaunchAndResumeSheet> createState() => _LaunchAndResumeSheetState();
}

class _LaunchAndResumeSheetState extends State<_LaunchAndResumeSheet> {
  late String _tab;
  String? _machine;
  String _workspace = '';
  String _cmd = 'agy';
  String _providerFilter = 'all';
  bool _allFolders = true, _loadingHistory = false, _busy = false;
  String _error = '', _lastHistoryKey = '';
  Map<String, String> _savedFolders = const {};
  List<Map<String, dynamic>> _history = const [];
  Timer? _cwdDebounce;
  final TextEditingController _cwdCtrl = TextEditingController();
  final TextEditingController _searchCtrl = TextEditingController();

  @override
  void initState() {
    super.initState();
    _tab = widget.initialTab == 'resume' ? 'resume' : 'new';
    final act = widget.controller.activeSession;
    _machine = widget.hasInitialMachine
        ? widget.initialMachine
        : ((act != null && !act.isDori) ? act.machine : (widget.controller.machines.isNotEmpty ? widget.controller.machines.first.name : null));
    _workspace = widget.initialWorkspace.trim().isNotEmpty
        ? widget.initialWorkspace.trim()
        : ((act != null && !act.isDori) ? act.workspace.trim() : '');
    final initialCwd = isUsableFolderPath(widget.initialCwd)
        ? widget.initialCwd.trim()
        : resolveMobileWorkspaceFolder(
            activeSession: act,
            terminals: widget.controller.terminals,
            machine: _machine,
            workspace: _workspace,
          );
    if (initialCwd.isNotEmpty) {
      _cwdCtrl.text = initialCwd;
      _allFolders = false;
    }
    _hydrateSavedFolders();
    if (_tab == 'resume') _loadHistory();
  }

  Future<void> _hydrateSavedFolders() async {
    final loaded = await loadSavedWorkspaceFolders();
    if (!mounted) return;
    _savedFolders = loaded;
    if (_cwdCtrl.text.trim().isEmpty) {
      final resolved = resolveMobileWorkspaceFolder(
        activeSession: widget.controller.activeSession,
        terminals: widget.controller.terminals,
        machine: _machine,
        workspace: _workspace,
        saved: loaded,
      );
      if (resolved.isNotEmpty) {
        setState(() {
          _cwdCtrl.text = resolved;
          _allFolders = false;
        });
        if (_tab == 'resume') _loadHistory(force: true);
        return;
      }
    }
    setState(() {});
  }

  @override
  void dispose() {
    _cwdDebounce?.cancel();
    _cwdCtrl.dispose();
    _searchCtrl.dispose();
    super.dispose();
  }

  String _currentHistoryKey() => '${_machine ?? ''}|${_allFolders ? '' : _cwdCtrl.text.trim()}|$_providerFilter';

  Future<void> _loadHistory({bool force = false}) async {
    final key = _currentHistoryKey();
    if (!force && key == _lastHistoryKey && (_loadingHistory || _history.isNotEmpty)) return;
    _lastHistoryKey = key;
    setState(() { _loadingHistory = true; _error = ''; });
    try {
      final list = await widget.controller.fetchSessionHistory(machine: _machine, cwd: _allFolders ? '' : _cwdCtrl.text.trim(), provider: _providerFilter);
      if (mounted && _lastHistoryKey == key) setState(() { _history = list; _loadingHistory = false; });
    } catch (err) {
      if (mounted && _lastHistoryKey == key) setState(() { _error = '이전 세션 조회 실패: $err'; _loadingHistory = false; });
    }
  }

  void _applyFolder(String folder, {String? workspace, bool reloadIfResume = true}) {
    final clean = folder.trim();
    setState(() {
      _cwdCtrl.text = clean;
      if (workspace != null) _workspace = workspace;
      _allFolders = !isUsableFolderPath(clean);
    });
    if (reloadIfResume && _tab == 'resume') _loadHistory(force: true);
  }

  Future<void> _resumeItem(Map<String, dynamic> it) async {
    if (_busy) return;
    setState(() { _busy = true; _error = ''; });
    try {
      final usedCwd = '${it['cwd'] ?? ''}'.trim().isNotEmpty ? '${it['cwd']}'.trim() : _cwdCtrl.text.trim();
      if (isUsableFolderPath(usedCwd)) {
        _savedFolders = await saveWorkspaceFolder(machine: _machine, workspace: _workspace, cwd: usedCwd, existing: _savedFolders);
      }
      final res = await widget.controller.resumeSession(
        provider: '${it['provider'] ?? 'agy'}',
        id: '${it['id'] ?? ''}',
        machine: _machine,
        cwd: usedCwd,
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
                        setState(() {
                          _tab = next;
                          if (next == 'resume' && isUsableFolderPath(_cwdCtrl.text)) {
                            _allFolders = false;
                          }
                        });
                        if (next == 'resume') _loadHistory();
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
                onChanged: (v) {
                  final nextFolder = resolveMobileWorkspaceFolder(
                    activeSession: c.activeSession,
                    terminals: c.terminals,
                    machine: v,
                    saved: _savedFolders,
                  );
                  setState(() {
                    _machine = v;
                    _workspace = '';
                    _cwdCtrl.text = nextFolder;
                    _allFolders = !isUsableFolderPath(nextFolder);
                  });
                  if (_tab == 'resume') _loadHistory(force: true);
                },
              ),
              const SizedBox(height: 8),
              Builder(builder: (_) {
                final wsOpts = workspaceFolderOptionsForMachine(terminals: c.terminals, machine: _machine, saved: _savedFolders);
                final curNorm = _cwdCtrl.text.trim().replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '').toLowerCase();
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    TextField(
                      key: const Key('launch-cwd-field'),
                      controller: _cwdCtrl,
                      onChanged: (val) {
                        final usable = isUsableFolderPath(val);
                        if (usable && _allFolders) setState(() => _allFolders = false);
                        if (_tab == 'resume') {
                          _cwdDebounce?.cancel();
                          _cwdDebounce = Timer(const Duration(milliseconds: 300), () {
                            if (mounted && _tab == 'resume') _loadHistory(force: true);
                          });
                        }
                      },
                      onSubmitted: (_) {
                        if (_tab == 'resume') _loadHistory(force: true);
                      },
                      decoration: InputDecoration(
                        labelText: '작업 폴더 경로',
                        hintText: '워크스페이스 경로 (비워두면 기본 홈)',
                        isDense: true,
                        border: const OutlineInputBorder(),
                        suffixIcon: _cwdCtrl.text.isNotEmpty
                            ? IconButton(
                                tooltip: '지우기',
                                icon: const Icon(Icons.clear_rounded, size: 16),
                                onPressed: () => _applyFolder('', workspace: ''),
                              )
                            : null,
                      ),
                    ),
                    if (wsOpts.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: [
                            for (final opt in wsOpts.take(8))
                              Padding(
                                padding: const EdgeInsets.only(right: 6),
                                child: ChoiceChip(
                                  key: Key('launch-ws-${opt.label}'),
                                  label: Text('# ${opt.label}', style: const TextStyle(fontSize: 11)),
                                  selected: curNorm == opt.cwd.replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '').toLowerCase(),
                                  onSelected: (_) => _applyFolder(opt.cwd, workspace: opt.workspace),
                                  visualDensity: VisualDensity.compact,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ],
                  ],
                );
              }),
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
                const SizedBox(height: 14),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton.icon(
                    onPressed: _busy ? null : () async {
                      setState(() => _busy = true);
                      try {
                        final usedCwd = _cwdCtrl.text.trim();
                        if (isUsableFolderPath(usedCwd)) {
                          _savedFolders = await saveWorkspaceFolder(machine: _machine, workspace: _workspace, cwd: usedCwd, existing: _savedFolders);
                        }
                        await c.launchSession(machine: _machine, cwd: usedCwd, argv: _cmd == 'shell' ? null : [_cmd]);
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
                    currentCwd: _cwdCtrl.text.trim(),
                    loading: _loadingHistory,
                    busy: _busy,
                    error: _error,
                    items: _history,
                    searchCtrl: _searchCtrl,
                    onFilterChanged: (v) { setState(() => _providerFilter = v); _loadHistory(force: true); },
                    onToggleAllFolders: () { setState(() => _allFolders = !_allFolders); _loadHistory(force: true); },
                    onSearchChanged: () => setState(() {}),
                    onRefresh: () => _loadHistory(force: true),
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
