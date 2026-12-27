import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../gateway_rpc.dart';
import '../theme.dart';
import '../ui_regions.dart';

class _MachineSessionGroup {
  const _MachineSessionGroup({
    required this.key,
    required this.label,
    required this.isLocal,
    required this.online,
    required this.items,
  });

  final String key;
  final String label;
  final bool isLocal;
  final bool online;
  final List<Map<String, dynamic>> items;
}

class AllMachineSessionsTab extends StatefulWidget {
  const AllMachineSessionsTab({
    super.key,
    required this.controller,
    this.query = '',
    this.machineFilter,
    this.compact = false,
    this.shrinkWrap = false,
    this.onSessionOpened,
  });

  final HerdrAppController controller;
  final String query;
  final String? machineFilter;
  final bool compact;
  final bool shrinkWrap;
  final ValueChanged<String>? onSessionOpened;

  @override
  State<AllMachineSessionsTab> createState() => _AllMachineSessionsTabState();
}

class _AllMachineSessionsTabState extends State<AllMachineSessionsTab> {
  String? _busyKey;
  bool _archivedOpen = false;
  final Set<String> _folded = <String>{};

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

  String _itemKey(Map<String, dynamic> it) {
    final mach = '${it['machine'] ?? '__local__'}';
    final prov = '${it['provider'] ?? 'agy'}';
    final id = '${it['id'] ?? ''}';
    return '$mach|$prov|$id';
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

  bool _isLiveItem(HerdrAppController c, Map<String, dynamic> it) {
    final liveAddr = '${it['liveAddress'] ?? ''}'.trim();
    if (liveAddr.isEmpty) return false;
    return locateSessionByAddress(liveAddr, c.doriInfo, c.terminals) != null;
  }

  ({List<_MachineSessionGroup> groups, List<Map<String, dynamic>> archivedItems}) _partitionSessions(
    HerdrAppController c,
  ) {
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
    final archivedItems = <Map<String, dynamic>>[];
    for (final it in c.fleetSessionHistory) {
      final prov = '${it['provider'] ?? 'agy'}'.trim().toLowerCase();
      final rawMach = it['machine'];
      final machStr = rawMach == null ? '' : '$rawMach'.trim();
      final isLocal = it['isLocal'] == true || machStr.isEmpty || machStr == '__local__';
      final key = isLocal ? '__local__' : machStr;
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
      ));
    }
    return (groups: groups, archivedItems: archivedItems);
  }

  Future<void> _onTapItem(Map<String, dynamic> it) async {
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

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    return ValueListenableBuilder<int>(
      valueListenable: c.channels.chrome,
      builder: (context, _, _) {
        final p = HerdrPalette.of(context);
        final part = _partitionSessions(c);
        final groups = part.groups;
        final archivedItems = part.archivedItems;
        final activeCount = groups.fold<int>(0, (sum, g) => sum + g.items.length);
        final loading = c.fleetSessionHistoryLoading;
        final error = c.fleetSessionHistoryError;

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
              const SizedBox(width: 4),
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

        final bodyChildren = <Widget>[
          if (loading && groups.isEmpty && archivedItems.isEmpty)
            Padding(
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
            )
          else if (error.isNotEmpty && groups.isEmpty && archivedItems.isEmpty)
            Padding(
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
            )
          else if (groups.isEmpty && archivedItems.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24, horizontal: 12),
              child: Center(
                child: Text(
                  widget.query.trim().isNotEmpty ? '검색 조건에 맞는 세션이 없습니다' : '표시할 세션 기록이 없습니다',
                  style: TextStyle(color: p.dim, fontSize: 12),
                ),
              ),
            )
          else ...[
            if (groups.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 12),
                child: Center(
                  child: Text('활성 세션이 없습니다', style: TextStyle(color: p.dim, fontSize: 11.5)),
                ),
              )
            else
              for (final grp in groups) ...[
                _buildMachineHeader(p, grp),
                if (!_folded.contains(grp.key))
                  for (final it in grp.items) _buildSessionRow(p, c, grp, it),
              ],
            if (archivedItems.isNotEmpty) ...[
              _buildArchivedHeader(p, archivedItems.length),
              if (_archivedOpen)
                for (final it in archivedItems) _buildArchivedSessionRow(p, c, it),
            ],
          ],
        ];

        if (widget.shrinkWrap) {
          return Column(
            key: const Key('all-machine-sessions-tab'),
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              headerBar,
              ...bodyChildren,
            ],
          );
        }

        return Column(
          key: const Key('all-machine-sessions-tab'),
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            headerBar,
            Expanded(
              child: ListView(
                padding: const EdgeInsets.only(bottom: 18),
                keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                children: bodyChildren,
              ),
            ),
          ],
        );
      },
    );
  }

  Widget _buildMachineHeader(HerdrPalette p, _MachineSessionGroup grp) {
    final folded = _folded.contains(grp.key);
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

    return Padding(
      padding: EdgeInsets.symmetric(horizontal: widget.compact ? 2 : 10, vertical: 2),
      child: Container(
        padding: EdgeInsets.symmetric(
          horizontal: widget.compact ? 6 : 10,
          vertical: widget.compact ? 6 : 7,
        ),
        decoration: BoxDecoration(
          color: p.quietWash,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          children: [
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
        ),
      ),
    );
  }

  Widget _buildSessionRow(
    HerdrPalette p,
    HerdrAppController c,
    _MachineSessionGroup grp,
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
    final relTime = _formatRelativeTime(it['time']);
    final live = _isLiveItem(c, it);
    final liveAddr = '${it['liveAddress'] ?? ''}'.trim();
    final selected = live && liveAddr.isNotEmpty && c.activeAddress == liveAddr;
    final keyStr = _itemKey(it);
    final busy = _busyKey == keyStr;

    return LayoutBuilder(
      builder: (context, constraints) {
        final veryNarrow = constraints.maxWidth < 205;
        return Padding(
          padding: EdgeInsets.symmetric(horizontal: widget.compact ? 0 : 8, vertical: 1),
          child: InkWell(
            key: Key('fleet-session-${grp.key}-$id'),
            onTap: _busyKey != null ? null : () => _onTapItem(it),
            onLongPress: _busyKey != null ? null : () => _onToggleArchive(it),
            borderRadius: BorderRadius.circular(8),
            child: Container(
              padding: EdgeInsets.symmetric(
                horizontal: veryNarrow ? 6 : (widget.compact ? 7 : 10),
                vertical: widget.compact ? 6.5 : 8,
              ),
              decoration: BoxDecoration(
                color: selected ? p.tonalWash : Colors.transparent,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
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
                        const SizedBox(height: 2),
                        Row(
                          children: [
                            if (space.isNotEmpty)
                              Flexible(
                                child: Text(
                                  '#$space',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500),
                                ),
                              ),
                            if (space.isNotEmpty && relTime.isNotEmpty)
                              Text(' · ', style: TextStyle(color: p.dim.withValues(alpha: 0.6), fontSize: 10.5)),
                            if (relTime.isNotEmpty)
                              Text(
                                relTime,
                                maxLines: 1,
                                style: TextStyle(
                                  color: p.dim,
                                  fontSize: 10.5,
                                  fontFeatures: const [FontFeature.tabularFigures()],
                                ),
                              ),
                          ],
                        ),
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
                  else ...[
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
                          key: Key('fleet-session-archive-${grp.key}-$id'),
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
      },
    );
  }
}
