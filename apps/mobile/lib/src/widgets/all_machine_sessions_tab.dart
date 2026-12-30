import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../gateway_rpc.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';

enum _SessionGroupMode { machine, workspace, recent }

class _WorkspaceSessionGroup {
  const _WorkspaceSessionGroup({
    required this.key,
    required this.label,
    required this.items,
  });

  final String key;
  final String label;
  final List<Map<String, dynamic>> items;
}

class _MachineSessionGroup {
  const _MachineSessionGroup({
    required this.key,
    required this.label,
    required this.isLocal,
    required this.online,
    required this.items,
    required this.workspaces,
  });

  final String key;
  final String label;
  final bool isLocal;
  final bool online;
  final List<Map<String, dynamic>> items;
  final List<_WorkspaceSessionGroup> workspaces;
}

class AllMachineSessionsTab extends StatefulWidget {
  const AllMachineSessionsTab({
    super.key,
    required this.controller,
    this.query = '',
    this.machineFilter,
    this.compact = false,
    this.shrinkWrap = false,
    this.veryNarrow,
    this.padding,
    this.leadingHeader,
    this.leadingHeaderBuilders,
    this.trailingFooter,
    this.onSessionOpened,
  });

  final HerdrAppController controller;
  final String query;
  final String? machineFilter;
  final bool compact;
  final bool shrinkWrap;
  final bool? veryNarrow;
  final EdgeInsetsGeometry? padding;
  final Widget? leadingHeader;
  final List<WidgetBuilder>? leadingHeaderBuilders;
  final Widget? trailingFooter;
  final ValueChanged<String>? onSessionOpened;

  @override
  State<AllMachineSessionsTab> createState() => _AllMachineSessionsTabState();
}

class _AllMachineSessionsTabState extends State<AllMachineSessionsTab> {
  String? _busyKey;
  bool _archivedOpen = false;
  bool _selectMode = false;
  _SessionGroupMode _groupMode = _SessionGroupMode.machine;
  final Set<String> _folded = <String>{};
  final Set<String> _selectedActive = <String>{};
  final Set<String> _selectedArchived = <String>{};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        widget.controller.loadAllMachineSessionHistory(provider: 'all');
      }
    });
  }

  @override
  void didUpdateWidget(covariant AllMachineSessionsTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          widget.controller.loadAllMachineSessionHistory(provider: 'all');
        }
      });
    }
  }

  void _refresh() {
    HapticFeedback.selectionClick();
    widget.controller.loadAllMachineSessionHistory(provider: 'all', force: true);
  }

  void _onToggleArchive(Map<String, dynamic> it) {
    HapticFeedback.selectionClick();
    widget.controller.toggleArchiveFleetSession(it);
  }

  void _toggleSelectMode() {
    HapticFeedback.selectionClick();
    setState(() {
      _selectMode = !_selectMode;
      if (!_selectMode) {
        _selectedActive.clear();
        _selectedArchived.clear();
      }
    });
  }

  void _enterSelectWith(String archKey, {bool archived = false}) {
    if (archKey.isEmpty) return;
    HapticFeedback.mediumImpact();
    setState(() {
      _selectMode = true;
      if (archived) {
        _selectedArchived.add(archKey);
      } else {
        _selectedActive.add(archKey);
      }
    });
  }

  void _toggleSelectedKey(String archKey, {bool archived = false}) {
    if (archKey.isEmpty) return;
    HapticFeedback.selectionClick();
    setState(() {
      final target = archived ? _selectedArchived : _selectedActive;
      if (!target.remove(archKey)) target.add(archKey);
    });
  }

  void _toggleGroupSelection(List<Map<String, dynamic>> items) {
    final keys = [
      for (final it in items)
        if (archiveKeyForFleetSession(it).isNotEmpty) archiveKeyForFleetSession(it),
    ];
    if (keys.isEmpty) return;
    HapticFeedback.selectionClick();
    setState(() {
      final allOn = keys.every(_selectedActive.contains);
      if (allOn) {
        _selectedActive.removeAll(keys);
      } else {
        _selectedActive.addAll(keys);
      }
    });
  }

  Future<void> _archiveSelectedBatch(List<Map<String, dynamic>> allActive) async {
    final picked = [
      for (final it in allActive)
        if (_selectedActive.contains(archiveKeyForFleetSession(it))) it,
    ];
    if (picked.isEmpty) return;
    HapticFeedback.mediumImpact();
    setState(() {
      _selectedActive.clear();
      if (_selectedArchived.isEmpty) _selectMode = false;
    });
    await widget.controller.archiveFleetSessionsBatch(picked);
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      SnackBar(content: Text('${picked.length}개 세션을 보관함으로 이동했습니다'), duration: const Duration(seconds: 2)),
    );
  }

  Future<void> _restoreSelectedBatch(List<Map<String, dynamic>> allArchived) async {
    final keys = [
      for (final it in allArchived)
        if (_selectedArchived.contains(archiveKeyForFleetSession(it))) archiveKeyForFleetSession(it),
    ];
    if (keys.isEmpty) return;
    HapticFeedback.mediumImpact();
    setState(() {
      _selectedArchived.clear();
      if (_selectedActive.isEmpty) _selectMode = false;
    });
    await widget.controller.unarchiveSidebarKeysBatch(keys);
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      SnackBar(content: Text('${keys.length}개 세션을 복원했습니다'), duration: const Duration(seconds: 2)),
    );
  }

  String _itemKey(Map<String, dynamic> it) {
    final mach = '${it['machine'] ?? '__local__'}';
    final prov = '${it['provider'] ?? 'agy'}';
    final id = '${it['id'] ?? ''}';
    return '$mach|$prov|$id';
  }

  String _machineKeyOf(Map<String, dynamic> it) {
    final rawMach = it['machine'];
    final machStr = rawMach == null ? '' : '$rawMach'.trim();
    final isLocal = it['isLocal'] == true || machStr.isEmpty || machStr == '__local__';
    return isLocal ? '__local__' : machStr;
  }

  String _providerChipLabel(String prov) => switch (prov.toLowerCase()) {
        'agy' => 'AGY',
        'codex' => 'CDX',
        'claude' => 'CLD',
        'omo' => 'OMO',
        'opencode' => 'OC',
        _ => prov.length > 3 ? prov.substring(0, 3).toUpperCase() : prov.toUpperCase(),
      };

  Color _providerChipTone(HerdrPalette p, String prov) => switch (prov.toLowerCase()) {
        'agy' => p.accent,
        'codex' => p.green,
        'claude' => p.purple,
        'omo' => p.yellow,
        'opencode' => Color.lerp(p.accent, p.green, 0.5)!,
        _ => p.muted,
      };

  String _formatRelativeTime(dynamic raw) {
    final ms = raw is num ? raw.toInt() : int.tryParse('${raw ?? ''}') ?? 0;
    if (ms <= 0) return '';
    final diff = DateTime.now().difference(DateTime.fromMillisecondsSinceEpoch(ms));
    if (diff.isNegative || diff.inMinutes < 1) return '방금';
    if (diff.inMinutes < 60) return '${diff.inMinutes}m';
    if (diff.inHours < 24) return '${diff.inHours}h';
    if (diff.inDays < 14) return '${diff.inDays}d';
    final d = DateTime.fromMillisecondsSinceEpoch(ms);
    return '${d.month.toString().padLeft(2, '0')}/${d.day.toString().padLeft(2, '0')}';
  }

  String _resolveSpaceLabel(Map<String, dynamic> it) {
    final sp = cleanSpaceName('${it['spaceName'] ?? ''}');
    if (sp.isNotEmpty) return sp;
    final cwd = '${it['cwd'] ?? ''}'.trim().replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '');
    if (cwd.isEmpty) return '';
    final parts = cwd.split('/').where((e) => e.isNotEmpty).toList();
    return parts.isEmpty ? '' : cleanSpaceName(parts.last);
  }

  String _workspaceBucketLabel(Map<String, dynamic> it) {
    final sp = _resolveSpaceLabel(it);
    return sp.isNotEmpty ? sp : '기본 워크스페이스';
  }

  bool _isLiveItem(Set<String> liveAddrs, Map<String, dynamic> it) {
    final liveAddr = '${it['liveAddress'] ?? ''}'.trim();
    return liveAddr.isNotEmpty && liveAddrs.contains(liveAddr);
  }

  List<_WorkspaceSessionGroup> _groupByWorkspace(List<Map<String, dynamic>> items, {String keyPrefix = ''}) {
    final buckets = <String, List<Map<String, dynamic>>>{};
    final labels = <String, String>{};
    for (final it in items) {
      final label = _workspaceBucketLabel(it);
      final k = '${keyPrefix.isEmpty ? '' : '$keyPrefix::'}${label.toLowerCase()}';
      labels.putIfAbsent(k, () => label);
      buckets.putIfAbsent(k, () => <Map<String, dynamic>>[]).add(it);
    }
    int maxTime(List<Map<String, dynamic>> list) {
      var best = 0;
      for (final x in list) {
        final t = x['time'] is num ? (x['time'] as num).toInt() : int.tryParse('${x['time'] ?? ''}') ?? 0;
        if (t > best) best = t;
      }
      return best;
    }
    final keys = [...buckets.keys]..sort((a, b) {
        final tb = maxTime(buckets[b]!);
        final ta = maxTime(buckets[a]!);
        if (tb != ta) return tb.compareTo(ta);
        return (labels[a] ?? a).toLowerCase().compareTo((labels[b] ?? b).toLowerCase());
      });
    return [
      for (final k in keys)
        _WorkspaceSessionGroup(key: k, label: labels[k] ?? k, items: buckets[k]!),
    ];
  }

  ({
    List<_MachineSessionGroup> groups,
    List<_WorkspaceSessionGroup> workspaceGroups,
    List<Map<String, dynamic>> activeItems,
    List<Map<String, dynamic>> archivedItems,
    Map<String, String> machineLabels,
  }) _partitionSessions(HerdrAppController c) {
    final q = widget.query.trim().toLowerCase();
    final mf = widget.machineFilter;
    final localLabel = resolveLocalMachineLabel(c.machines);
    final archivedKeys = c.sidebarState.archivedKeys;

    final onlineByKey = <String, bool>{};
    final labelByKey = <String, String>{};
    final order = <String>[];

    for (final m in c.machines) {
      final k = m.name ?? '__local__';
      onlineByKey[k] = m.status != 'offline';
      labelByKey[k] = m.name ?? m.hostName ?? localLabel;
      if (!order.contains(k)) order.add(k);
    }
    for (final fm in c.fleetSessionMachines) {
      final rawK = fm['key'];
      final k = (rawK == null || '$rawK'.trim().isEmpty) ? '__local__' : '$rawK'.trim();
      onlineByKey.putIfAbsent(k, () => true);
      labelByKey.putIfAbsent(k, () => '${fm['name'] ?? (k == '__local__' ? localLabel : k)}');
      if (!order.contains(k)) order.add(k);
    }

    final buckets = <String, List<Map<String, dynamic>>>{};
    final activeItems = <Map<String, dynamic>>[];
    final archivedItems = <Map<String, dynamic>>[];
    for (final it in c.fleetSessionHistory) {
      final prov = '${it['provider'] ?? 'agy'}'.trim().toLowerCase();
      final key = _machineKeyOf(it);
      final isLocal = key == '__local__';
      final machLabel = '${it['machineName'] ?? ''}'.trim().isNotEmpty
          ? '${it['machineName']}'.trim()
          : (labelByKey[key] ?? (isLocal ? localLabel : key));

      if (mf != null && mf.isNotEmpty) {
        if (mf == '__local__' && !isLocal) continue;
        if (mf != '__local__' && key != mf && machLabel != mf) continue;
      }

      if (q.isNotEmpty) {
        final hay = '${it['title'] ?? ''} ${it['spaceName'] ?? ''} ${it['cwd'] ?? ''} $machLabel $prov ${it['id'] ?? ''}'.toLowerCase();
        if (!hay.contains(q)) continue;
      }

      final archKey = archiveKeyForFleetSession(it);
      if (archKey.isNotEmpty && archivedKeys.contains(archKey)) {
        archivedItems.add(it);
        continue;
      }

      labelByKey.putIfAbsent(key, () => machLabel);
      onlineByKey.putIfAbsent(key, () => true);
      if (!order.contains(key)) order.add(key);
      buckets.putIfAbsent(key, () => <Map<String, dynamic>>[]).add(it);
      activeItems.add(it);
    }

    final groups = <_MachineSessionGroup>[];
    final sortedKeys = [...buckets.keys]..sort((a, b) {
        if (a == '__local__' && b != '__local__') return -1;
        if (b == '__local__' && a != '__local__') return 1;
        final ia = order.indexOf(a);
        final ib = order.indexOf(b);
        if (ia >= 0 && ib >= 0 && ia != ib) return ia.compareTo(ib);
        return (labelByKey[a] ?? a).toLowerCase().compareTo((labelByKey[b] ?? b).toLowerCase());
      });

    for (final k in sortedKeys) {
      final items = buckets[k]!;
      groups.add(_MachineSessionGroup(
        key: k,
        label: labelByKey[k] ?? (k == '__local__' ? localLabel : k),
        isLocal: k == '__local__',
        online: onlineByKey[k] ?? true,
        items: items,
        workspaces: _groupByWorkspace(items, keyPrefix: k),
      ));
    }
    return (
      groups: groups,
      workspaceGroups: _groupByWorkspace(activeItems),
      activeItems: activeItems,
      archivedItems: archivedItems,
      machineLabels: labelByKey,
    );
  }

  Future<void> _onTapItem(Map<String, dynamic> it) async {
    if (_selectMode) {
      _toggleSelectedKey(archiveKeyForFleetSession(it));
      return;
    }
    final k = _itemKey(it);
    if (_busyKey != null) return;
    HapticFeedback.selectionClick();
    setState(() => _busyKey = k);
    try {
      final ok = await widget.controller.attachOrResumeFleetSession(it);
      if (!mounted) return;
      if (ok) {
        final openedAddr = widget.controller.activeAddress ?? '${it['liveAddress'] ?? ''}'.trim();
        widget.onSessionOpened?.call(openedAddr);
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('세션 연결에 실패했습니다')),
        );
      }
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('세션 연결 실패: $err')),
      );
    } finally {
      if (mounted) setState(() => _busyKey = null);
    }
  }

  Widget _buildCheckBox(HerdrPalette p, {required bool checked, bool indeterminate = false}) {
    final active = checked || indeterminate;
    return Container(
      width: 16,
      height: 16,
      decoration: BoxDecoration(
        color: active ? p.accent : Colors.transparent,
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: active ? p.accent : p.dim, width: 1.2),
      ),
      alignment: Alignment.center,
      child: active
          ? Icon(
              checked ? Icons.check_rounded : Icons.remove_rounded,
              size: 11.5,
              color: p.bg,
            )
          : null,
    );
  }

  Widget _buildGroupModeBar(HerdrPalette p) {
    Widget tab(_SessionGroupMode mode, String label, String keyName) {
      final on = _groupMode == mode;
      return Expanded(
        child: InkWell(
          key: Key(keyName),
          onTap: () {
            HapticFeedback.selectionClick();
            setState(() => _groupMode = mode);
          },
          borderRadius: BorderRadius.circular(6),
          child: Container(
            height: 24,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: on ? p.surface : Colors.transparent,
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: on ? p.fg : p.dim,
                fontSize: 10.5,
                fontWeight: on ? FontWeight.w700 : FontWeight.w600,
              ),
            ),
          ),
        ),
      );
    }

    return Padding(
      padding: EdgeInsets.fromLTRB(widget.compact ? 4 : 12, 2, widget.compact ? 4 : 12, 4),
      child: Container(
        padding: const EdgeInsets.all(2),
        decoration: BoxDecoration(
          color: p.quietWash,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          children: [
            tab(_SessionGroupMode.machine, '머신별', 'all-sessions-group-machine'),
            tab(_SessionGroupMode.workspace, '워크스페이스', 'all-sessions-group-workspace'),
            tab(_SessionGroupMode.recent, '최근', 'all-sessions-group-recent'),
          ],
        ),
      ),
    );
  }

  Widget _buildBatchBar(
    HerdrPalette p,
    List<Map<String, dynamic>> activeItems,
    List<Map<String, dynamic>> archivedItems,
  ) {
    final activeKeys = activeItems.map(archiveKeyForFleetSession).where((k) => k.isNotEmpty).toSet();
    final archivedKeys = archivedItems.map(archiveKeyForFleetSession).where((k) => k.isNotEmpty).toSet();
    final selActive = _selectedActive.where(activeKeys.contains).length;
    final selArchived = _selectedArchived.where(archivedKeys.contains).length;
    final allActiveSelected = activeKeys.isNotEmpty && selActive == activeKeys.length;

    return Padding(
      padding: EdgeInsets.fromLTRB(widget.compact ? 4 : 12, 2, widget.compact ? 4 : 12, 6),
      child: Container(
        key: const Key('all-sessions-batch-bar'),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: p.accent.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: p.accent.withValues(alpha: 0.35)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(
                '${selActive + selArchived}개 선택',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w700),
              ),
            ),
            InkWell(
              key: const Key('all-sessions-batch-select-all'),
              onTap: () => _toggleGroupSelection(activeItems),
              borderRadius: BorderRadius.circular(6),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                child: Text(
                  allActiveSelected ? '해제' : '전체',
                  style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600),
                ),
              ),
            ),
            if (selActive > 0) ...[
              const SizedBox(width: 4),
              InkWell(
                key: const Key('all-sessions-batch-archive'),
                onTap: () => _archiveSelectedBatch(activeItems),
                borderRadius: BorderRadius.circular(6),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                  decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(6)),
                  child: Text('보관 ($selActive)', style: TextStyle(color: p.bg, fontSize: 10.5, fontWeight: FontWeight.w700)),
                ),
              ),
            ],
            if (selArchived > 0) ...[
              const SizedBox(width: 4),
              InkWell(
                key: const Key('all-sessions-batch-restore'),
                onTap: () => _restoreSelectedBatch(archivedItems),
                borderRadius: BorderRadius.circular(6),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                  decoration: BoxDecoration(color: p.green, borderRadius: BorderRadius.circular(6)),
                  child: Text('복원 ($selArchived)', style: TextStyle(color: p.bg, fontSize: 10.5, fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    return ValueListenableBuilder<int>(
      valueListenable: c.channels.chrome,
      builder: (context, _, _) {
        final p = HerdrPalette.of(context);
        final part = _partitionSessions(c);
        final groups = part.groups;
        final workspaceGroups = part.workspaceGroups;
        final activeItems = part.activeItems;
        final archivedItems = part.archivedItems;
        final activeCount = activeItems.length;
        final loading = c.fleetSessionHistoryLoading;
        final error = c.fleetSessionHistoryError;
        final liveAddrs = <String>{
          if (c.doriInfo != null) c.doriInfo!.address,
        };
        final visitedNodes = Set<TerminalSession>.identity();
        final stack = <TerminalSession>[...c.terminals];
        while (stack.isNotEmpty) {
          final node = stack.removeLast();
          if (!visitedNodes.add(node)) continue;
          liveAddrs.add(node.address);
          if (node.children.isNotEmpty) {
            stack.addAll(node.children);
          }
        }

        final headerBar = Padding(
          padding: EdgeInsets.fromLTRB(widget.compact ? 4 : 14, widget.compact ? 2 : 6, widget.compact ? 2 : 12, 4),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  '전체 머신 세션 · $activeCount',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: p.muted,
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
              ),
              if (activeCount > 0 || archivedItems.isNotEmpty) ...[
                InkWell(
                  key: const Key('all-sessions-select-toggle'),
                  onTap: _toggleSelectMode,
                  borderRadius: BorderRadius.circular(6),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                    decoration: BoxDecoration(
                      color: _selectMode ? p.accent.withValues(alpha: 0.16) : p.quietWash,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(color: _selectMode ? p.accent.withValues(alpha: 0.45) : p.hairline),
                    ),
                    child: Text(
                      _selectMode ? '완료' : '선택',
                      style: TextStyle(
                        color: _selectMode ? p.accent : p.muted,
                        fontSize: 10,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 4),
              ],
              Tooltip(
                message: '전체 머신 세션 새로고침',
                child: InkWell(
                  key: const Key('all-sessions-refresh-btn'),
                  onTap: loading ? null : _refresh,
                  borderRadius: BorderRadius.circular(6),
                  child: Padding(
                    padding: const EdgeInsets.all(4),
                    child: loading
                        ? SizedBox(
                            width: 13,
                            height: 13,
                            child: CircularProgressIndicator(strokeWidth: 1.8, color: p.dim),
                          )
                        : Icon(Icons.refresh_rounded, size: 15, color: p.dim),
                  ),
                ),
              ),
            ],
          ),
        );

        Widget buildVirtualList(bool veryNarrow) {
          final builders = <WidgetBuilder>[];
          final hasExternalHeader = widget.leadingHeader != null || (widget.leadingHeaderBuilders?.isNotEmpty ?? false);
          if (widget.leadingHeaderBuilders != null && widget.leadingHeaderBuilders!.isNotEmpty) {
            builders.addAll(widget.leadingHeaderBuilders!);
          } else if (widget.leadingHeader != null) {
            builders.add((_) => widget.leadingHeader!);
          }
          if (hasExternalHeader || widget.shrinkWrap) {
            builders.add((_) => headerBar);
            if (activeCount > 0 || archivedItems.isNotEmpty) {
              builders.add((_) => _buildGroupModeBar(p));
            }
            if (_selectMode) {
              builders.add((_) => _buildBatchBar(p, activeItems, archivedItems));
            }
          }

          if (loading && groups.isEmpty && archivedItems.isEmpty) {
            builders.add((_) => Padding(
                  padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 12),
                  child: Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: p.muted)),
                        const SizedBox(height: 10),
                        Text('전체 머신 세션 불러오는 중…', style: TextStyle(color: p.dim, fontSize: 11.5)),
                      ],
                    ),
                  ),
                ));
          } else if (error.isNotEmpty && groups.isEmpty && archivedItems.isEmpty) {
            builders.add((_) => Padding(
                  padding: const EdgeInsets.symmetric(vertical: 20, horizontal: 12),
                  child: Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text('세션 목록을 불러오지 못했습니다', style: TextStyle(color: p.red, fontSize: 12, fontWeight: FontWeight.w600)),
                        const SizedBox(height: 4),
                        Text(error, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: TextStyle(color: p.dim, fontSize: 11)),
                        const SizedBox(height: 8),
                        TextButton.icon(
                          onPressed: _refresh,
                          icon: const Icon(Icons.refresh_rounded, size: 14),
                          label: const Text('다시 시도', style: TextStyle(fontSize: 11.5)),
                        ),
                      ],
                    ),
                  ),
                ));
          } else if (groups.isEmpty && archivedItems.isEmpty) {
            builders.add((_) => Padding(
                  padding: const EdgeInsets.symmetric(vertical: 24, horizontal: 12),
                  child: Center(
                    child: Text(
                      widget.query.trim().isNotEmpty ? '검색 조건에 맞는 세션이 없습니다' : '표시할 세션 기록이 없습니다',
                      style: TextStyle(color: p.dim, fontSize: 12),
                    ),
                  ),
                ));
          } else {
            if (activeItems.isEmpty) {
              builders.add((_) => Padding(
                    padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 12),
                    child: Center(
                      child: Text('활성 세션이 없습니다', style: TextStyle(color: p.dim, fontSize: 11.5)),
                    ),
                  ));
            } else if (_groupMode == _SessionGroupMode.machine) {
              for (final grp in groups) {
                builders.add((_) => _buildMachineHeader(p, grp));
                if (!_folded.contains(grp.key)) {
                  if (grp.workspaces.length == 1 && grp.workspaces.first.label == '기본 워크스페이스') {
                    for (final it in grp.items) {
                      builders.add((_) => _buildSessionRow(
                            p,
                            c,
                            liveAddrs,
                            grp.key,
                            it,
                            veryNarrow: veryNarrow,
                            showMachine: false,
                            showSpace: false,
                          ));
                    }
                  } else {
                    for (final ws in grp.workspaces) {
                      builders.add((_) => _buildWorkspaceHeader(p, ws, nested: true));
                      if (!_folded.contains('ws:${ws.key}')) {
                        for (final it in ws.items) {
                          builders.add((_) => _buildSessionRow(
                                p,
                                c,
                                liveAddrs,
                                grp.key,
                                it,
                                veryNarrow: veryNarrow,
                                showMachine: false,
                                showSpace: false,
                                indent: 10,
                              ));
                        }
                      }
                    }
                  }
                }
              }
            } else if (_groupMode == _SessionGroupMode.workspace) {
              for (final ws in workspaceGroups) {
                builders.add((_) => _buildWorkspaceHeader(p, ws, nested: false));
                if (!_folded.contains('ws:${ws.key}')) {
                  for (final it in ws.items) {
                    final mKey = _machineKeyOf(it);
                    final mLabel = part.machineLabels[mKey] ?? '';
                    builders.add((_) => _buildSessionRow(
                          p,
                          c,
                          liveAddrs,
                          mKey,
                          it,
                          veryNarrow: veryNarrow,
                          showMachine: true,
                          machineLabel: mLabel,
                          showSpace: false,
                        ));
                  }
                }
              }
            } else {
              for (final it in activeItems) {
                final mKey = _machineKeyOf(it);
                final mLabel = part.machineLabels[mKey] ?? '';
                builders.add((_) => _buildSessionRow(
                      p,
                      c,
                      liveAddrs,
                      mKey,
                      it,
                      veryNarrow: veryNarrow,
                      showMachine: true,
                      machineLabel: mLabel,
                      showSpace: true,
                    ));
              }
            }
            if (archivedItems.isNotEmpty) {
              builders.add((_) => _buildArchivedHeader(p, archivedItems.length));
              if (_archivedOpen) {
                for (final it in archivedItems) {
                  builders.add((_) => _buildArchivedSessionRow(p, c, it));
                }
              }
            }
          }

          if (widget.trailingFooter != null) {
            builders.add((_) => widget.trailingFooter!);
          }

          if (widget.shrinkWrap) {
            return ListView.builder(
              key: const Key('all-machine-sessions-tab'),
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              padding: widget.padding ?? EdgeInsets.zero,
              itemCount: builders.length,
              itemBuilder: (ctx, i) => builders[i](ctx),
            );
          }

          if (hasExternalHeader) {
            return ListView.builder(
              key: const Key('all-machine-sessions-tab'),
              padding: widget.padding ?? const EdgeInsets.only(bottom: 18),
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              itemCount: builders.length,
              itemBuilder: (ctx, i) => builders[i](ctx),
            );
          }

          return Column(
            key: const Key('all-machine-sessions-tab'),
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              headerBar,
              if (activeCount > 0 || archivedItems.isNotEmpty) _buildGroupModeBar(p),
              if (_selectMode) _buildBatchBar(p, activeItems, archivedItems),
              Expanded(
                child: ListView.builder(
                  padding: widget.padding ?? const EdgeInsets.only(bottom: 18),
                  keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                  itemCount: builders.length,
                  itemBuilder: (ctx, i) => builders[i](ctx),
                ),
              ),
            ],
          );
        }

        if (widget.veryNarrow != null) {
          return buildVirtualList(widget.veryNarrow!);
        }
        return LayoutBuilder(
          builder: (_, constraints) => buildVirtualList(constraints.maxWidth < 205),
        );
      },
    );
  }

  ({bool all, bool some}) _selectionStateFor(List<Map<String, dynamic>> items) {
    final keys = [
      for (final it in items)
        if (archiveKeyForFleetSession(it).isNotEmpty) archiveKeyForFleetSession(it),
    ];
    if (keys.isEmpty) return (all: false, some: false);
    final hits = keys.where(_selectedActive.contains).length;
    return (all: hits == keys.length, some: hits > 0);
  }

  Widget _buildMachineHeader(HerdrPalette p, _MachineSessionGroup grp) {
    final folded = _folded.contains(grp.key);
    final sel = _selectMode ? _selectionStateFor(grp.items) : (all: false, some: false);
    return InkWell(
      key: Key('all-sessions-machine-${grp.key}'),
      onTap: () => setState(() {
        if (folded) {
          _folded.remove(grp.key);
        } else {
          _folded.add(grp.key);
        }
      }),
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: EdgeInsets.fromLTRB(widget.compact ? 4 : 14, 8, widget.compact ? 4 : 14, 4),
        child: Row(
          children: [
            if (_selectMode) ...[
              InkWell(
                key: Key('all-sessions-machine-chk-${grp.key}'),
                onTap: () => _toggleGroupSelection(grp.items),
                borderRadius: BorderRadius.circular(4),
                child: Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: _buildCheckBox(p, checked: sel.all, indeterminate: sel.some && !sel.all),
                ),
              ),
            ],
            Container(
              width: 6,
              height: 6,
              decoration: BoxDecoration(color: grp.online ? p.green : p.dim, shape: BoxShape.circle),
            ),
            const SizedBox(width: 6),
            Icon(grp.isLocal ? Icons.computer_rounded : Icons.dns_rounded, size: 12.5, color: p.dim),
            const SizedBox(width: 5),
            Expanded(
              child: Text(
                grp.label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w700),
              ),
            ),
            Text('${grp.items.length}', style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w600)),
            const SizedBox(width: 2),
            Icon(folded ? Icons.chevron_right : Icons.expand_more, size: 13.5, color: p.dim),
          ],
        ),
      ),
    );
  }

  Widget _buildWorkspaceHeader(HerdrPalette p, _WorkspaceSessionGroup ws, {required bool nested}) {
    final fKey = 'ws:${ws.key}';
    final folded = _folded.contains(fKey);
    final sel = _selectMode ? _selectionStateFor(ws.items) : (all: false, some: false);
    final leftPad = (widget.compact ? 4.0 : 14.0) + (nested ? 12.0 : 0.0);
    return InkWell(
      key: Key('all-sessions-ws-${ws.key}'),
      onTap: () => setState(() {
        if (folded) {
          _folded.remove(fKey);
        } else {
          _folded.add(fKey);
        }
      }),
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: EdgeInsets.fromLTRB(leftPad, nested ? 5 : 8, widget.compact ? 4 : 14, 3),
        child: Row(
          children: [
            if (_selectMode) ...[
              InkWell(
                key: Key('all-sessions-ws-chk-${ws.key}'),
                onTap: () => _toggleGroupSelection(ws.items),
                borderRadius: BorderRadius.circular(4),
                child: Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: _buildCheckBox(p, checked: sel.all, indeterminate: sel.some && !sel.all),
                ),
              ),
            ],
            Icon(Icons.folder_outlined, size: nested ? 12 : 13, color: p.dim),
            const SizedBox(width: 5),
            Expanded(
              child: Text(
                '#${ws.label}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: nested ? p.dim : p.muted,
                  fontSize: nested ? 10.5 : 11,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            Text('${ws.items.length}', style: TextStyle(color: p.dim, fontSize: 10, fontWeight: FontWeight.w600)),
            const SizedBox(width: 2),
            Icon(folded ? Icons.chevron_right : Icons.expand_more, size: 13, color: p.dim),
          ],
        ),
      ),
    );
  }

  Widget _buildArchivedHeader(HerdrPalette p, int count) {
    return Padding(
      padding: EdgeInsets.fromLTRB(widget.compact ? 2 : 12, 10, widget.compact ? 2 : 12, 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Divider(height: 1, color: p.hairline),
          const SizedBox(height: 6),
          InkWell(
            key: const Key('all-sessions-archived-toggle'),
            onTap: () {
              HapticFeedback.selectionClick();
              setState(() => _archivedOpen = !_archivedOpen);
            },
            borderRadius: BorderRadius.circular(6),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 5),
              child: Row(
                children: [
                  Icon(_archivedOpen ? Icons.expand_more : Icons.chevron_right, size: 14, color: p.dim),
                  const SizedBox(width: 4),
                  Icon(Icons.archive_outlined, size: 13, color: p.dim),
                  const SizedBox(width: 5),
                  Expanded(
                    child: Text(
                      '보관함 ($count)',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w700),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildArchivedSessionRow(
    HerdrPalette p,
    HerdrAppController c,
    Map<String, dynamic> it,
  ) {
    final prov = '${it['provider'] ?? 'agy'}'.trim().toLowerCase();
    final chip = _providerChipLabel(prov);
    final chipTone = _providerChipTone(p, prov);
    final id = '${it['id'] ?? ''}'.trim();
    final shortId = id.length >= 8 ? id.substring(0, 8) : id;
    final rawTitle = '${it['title'] ?? ''}'.trim();
    final title = rawTitle.isNotEmpty ? rawTitle : '$chip · $shortId';
    final space = _resolveSpaceLabel(it);
    final machLabel = '${it['machineName'] ?? ''}'.trim();
    final subParts = [
      if (machLabel.isNotEmpty) machLabel,
      if (space.isNotEmpty) '#$space',
    ];
    final archKey = archiveKeyForFleetSession(it);
    final checked = _selectMode && _selectedArchived.contains(archKey);

    return Padding(
      padding: EdgeInsets.symmetric(horizontal: widget.compact ? 2 : 10, vertical: 2),
      child: InkWell(
        onTap: _selectMode ? () => _toggleSelectedKey(archKey, archived: true) : null,
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: EdgeInsets.symmetric(
            horizontal: widget.compact ? 6 : 10,
            vertical: widget.compact ? 6 : 7,
          ),
          decoration: BoxDecoration(
            color: checked ? p.accent.withValues(alpha: 0.14) : p.quietWash,
            borderRadius: BorderRadius.circular(8),
          ),
          child: Row(
            children: [
              if (_selectMode) ...[
                _buildCheckBox(p, checked: checked),
                const SizedBox(width: 7),
              ],
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                decoration: BoxDecoration(
                  color: chipTone.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(5),
                  border: Border.all(color: chipTone.withValues(alpha: 0.22)),
                ),
                child: Text(
                  chip,
                  style: TextStyle(
                    color: chipTone.withValues(alpha: 0.8),
                    fontSize: 9,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              const SizedBox(width: 7),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.muted, fontSize: widget.compact ? 11.5 : 12.5, fontWeight: FontWeight.w600),
                    ),
                    if (subParts.isNotEmpty) ...[
                      const SizedBox(height: 1.5),
                      Text(
                        subParts.join(' · '),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.dim, fontSize: 10),
                      ),
                    ],
                  ],
                ),
              ),
              if (!_selectMode) ...[
                const SizedBox(width: 6),
                InkWell(
                  key: Key('fleet-session-unarchive-$archKey'),
                  onTap: () {
                    HapticFeedback.selectionClick();
                    c.unarchiveSidebarKey(archKey);
                  },
                  borderRadius: BorderRadius.circular(999),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                    decoration: BoxDecoration(
                      color: p.tonalWash,
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(color: p.hairline),
                    ),
                    child: Text(
                      '복원',
                      style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildSessionRow(
    HerdrPalette p,
    HerdrAppController c,
    Set<String> liveAddrs,
    String machKey,
    Map<String, dynamic> it, {
    required bool veryNarrow,
    bool showMachine = false,
    String machineLabel = '',
    bool showSpace = true,
    double indent = 0,
  }) {
    final prov = '${it['provider'] ?? 'agy'}'.trim().toLowerCase();
    final chip = _providerChipLabel(prov);
    final chipTone = _providerChipTone(p, prov);
    final id = '${it['id'] ?? ''}'.trim();
    final shortId = id.length >= 8 ? id.substring(0, 8) : id;
    final rawTitle = '${it['title'] ?? ''}'.trim();
    final title = rawTitle.isNotEmpty ? rawTitle : '$chip · $shortId';
    final space = _resolveSpaceLabel(it);
    final relTime = _formatRelativeTime(it['time']);
    final live = _isLiveItem(liveAddrs, it);
    final liveAddr = '${it['liveAddress'] ?? ''}'.trim();
    final selected = live && liveAddr.isNotEmpty && c.activeAddress == liveAddr;
    final keyStr = _itemKey(it);
    final archKey = archiveKeyForFleetSession(it);
    final checked = _selectMode && archKey.isNotEmpty && _selectedActive.contains(archKey);
    final busy = _busyKey == keyStr;
    final subParts = <String>[
      if (showMachine && machineLabel.isNotEmpty) machineLabel,
      if (showSpace && space.isNotEmpty) '#$space',
      if (relTime.isNotEmpty) relTime,
    ];

    return Padding(
      padding: EdgeInsets.fromLTRB((widget.compact ? 0 : 8) + indent, 1, widget.compact ? 0 : 8, 1),
      child: InkWell(
        key: Key('fleet-session-$machKey-$id'),
        onTap: _busyKey != null ? null : () => _onTapItem(it),
        onLongPress: _busyKey != null ? null : () => _enterSelectWith(archKey),
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: EdgeInsets.symmetric(
            horizontal: veryNarrow ? 6 : (widget.compact ? 7 : 10),
            vertical: widget.compact ? 6.5 : 8,
          ),
          decoration: BoxDecoration(
            color: checked ? p.accent.withValues(alpha: 0.14) : (selected ? p.tonalWash : Colors.transparent),
            borderRadius: BorderRadius.circular(8),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              if (_selectMode) ...[
                _buildCheckBox(p, checked: checked),
                SizedBox(width: veryNarrow ? 6 : 8),
              ],
              Container(
                padding: EdgeInsets.symmetric(horizontal: veryNarrow ? 4 : 5.5, vertical: 2),
                decoration: BoxDecoration(
                  color: chipTone.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(5),
                  border: Border.all(color: chipTone.withValues(alpha: 0.3)),
                ),
                child: Text(
                  chip,
                  style: TextStyle(
                    color: chipTone,
                    fontSize: 9.5,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.2,
                  ),
                ),
              ),
              SizedBox(width: veryNarrow ? 6 : 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: p.fg,
                        fontSize: widget.compact ? 12 : 13,
                        fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                      ),
                    ),
                    if (subParts.isNotEmpty) ...[
                      const SizedBox(height: 2),
                      Text(
                        subParts.join(' · '),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: p.dim,
                          fontSize: 10.5,
                          fontWeight: FontWeight.w500,
                          fontFeatures: const [FontFeature.tabularFigures()],
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 6),
              if (busy)
                SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 1.8, color: p.fg),
                )
              else if (!_selectMode) ...[
                Container(
                  padding: EdgeInsets.symmetric(horizontal: veryNarrow ? 5.5 : 7.5, vertical: 3),
                  decoration: BoxDecoration(
                    color: live ? p.green.withValues(alpha: 0.14) : p.tonalWash,
                    borderRadius: BorderRadius.circular(999),
                    border: Border.all(
                      color: live ? p.green.withValues(alpha: 0.42) : p.hairline,
                    ),
                  ),
                  child: Text(
                    live ? '열림' : '연결',
                    style: TextStyle(
                      color: live ? p.green : p.fg,
                      fontSize: 10,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                if (!veryNarrow) ...[
                  const SizedBox(width: 4),
                  Tooltip(
                    message: '아카이브',
                    child: InkWell(
                      key: Key('fleet-session-archive-$machKey-$id'),
                      onTap: () => _onToggleArchive(it),
                      borderRadius: BorderRadius.circular(6),
                      child: Padding(
                        padding: const EdgeInsets.all(4),
                        child: Icon(Icons.archive_outlined, size: 14.5, color: p.dim),
                      ),
                    ),
                  ),
                ],
              ],
            ],
          ),
        ),
      ),
    );
  }
}
