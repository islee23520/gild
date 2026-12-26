import 'inspector_models.dart';

export 'inspector_models.dart';

class GatewayProfile {
  const GatewayProfile({required this.name, required this.baseUrl, this.token = ''});
  final String name;
  final String baseUrl;
  final String token;

  String get cleanBaseUrl => baseUrl.trim().replaceAll(RegExp(r'/+$'), '');
  Map<String, dynamic> toJson() => {'name': name, 'baseUrl': cleanBaseUrl, 'token': token};
  factory GatewayProfile.fromJson(Map<String, dynamic> j) => GatewayProfile(
        name: '${j['name'] ?? 'Gateway'}',
        baseUrl: '${j['baseUrl'] ?? 'http://127.0.0.1:4178'}',
        token: '${j['token'] ?? ''}',
      );
}

class MachineInfo {
  const MachineInfo({required this.name, required this.label, required this.status, this.hostName});
  final String? name;
  final String? hostName;
  final String label;
  final String status;

  factory MachineInfo.fromJson(Map<String, dynamic> j) => MachineInfo(
        name: j['name'] == null || '${j['name']}'.isEmpty ? null : '${j['name']}',
        hostName: j['hostName'] == null || '${j['hostName']}'.trim().isEmpty ? null : '${j['hostName']}'.trim(),
        label: '${j['label'] ?? j['name'] ?? 'This machine'}',
        status: '${j['status'] ?? 'ready'}',
      );
}

class TerminalSession {
  const TerminalSession({
    required this.address,
    required this.name,
    required this.workspace,
    required this.provider,
    required this.isAgent,
    this.machine,
    this.tabLabel = '',
    this.displayName = '',
    this.role = '',
    this.sessionTitle = '',
    this.isCustomTitle = false,
    this.title = '',
    this.cwd = '',
    this.status,
    this.parent,
    this.isSubAgent = false,
    this.isDori = false,
    this.isDoriInternal = false,
    this.isPinned = false,
    this.children = const [],
  });

  final String address;
  final String? machine;
  final String name;
  final String workspace;
  final String tabLabel;
  final String displayName;
  final String role;
  final String sessionTitle;
  final bool isCustomTitle;
  final String title;
  final String cwd;
  final String provider;
  final String? status;
  final String? parent;
  final bool isAgent;
  final bool isSubAgent;
  final bool isDori;
  final bool isDoriInternal;
  final bool isPinned;
  final List<TerminalSession> children;

  String get effectiveName => displayName.trim().isNotEmpty ? displayName.trim() : name;
  String get effectiveTitle => sessionTitle.trim().isNotEmpty ? sessionTitle.trim() : title.trim();

  TerminalSession copyWith({String? sessionTitle, String? status, bool? isPinned, List<TerminalSession>? children}) => TerminalSession(
        address: address, machine: machine, name: name, workspace: workspace, tabLabel: tabLabel,
        displayName: displayName, role: role, sessionTitle: sessionTitle ?? this.sessionTitle,
        isCustomTitle: isCustomTitle, title: title, cwd: cwd, provider: provider, status: status ?? this.status,
        parent: parent, isAgent: isAgent, isSubAgent: isSubAgent, isDori: isDori,
        isDoriInternal: isDoriInternal, isPinned: isPinned ?? this.isPinned, children: children ?? this.children,
      );

  String get monogram {
    final clean = workspace.replaceAll(RegExp(r'^[^A-Za-z0-9가-힣]+'), '');
    if (clean.isEmpty) return 'HC';
    final parts = clean.split(RegExp(r'[-_\s/]+')).where((s) => s.isNotEmpty).toList();
    return parts.length >= 2
        ? '${parts[0][0]}${parts[1][0]}'.toUpperCase()
        : clean.substring(0, clean.length >= 2 ? 2 : 1).toUpperCase();
  }

  factory TerminalSession.fromJson(Map<String, dynamic> j) => TerminalSession(
        address: '${j['address'] ?? ''}',
        machine: j['machine'] == null || '${j['machine']}'.isEmpty ? null : '${j['machine']}',
        name: '${j['name'] ?? j['address'] ?? 'Session'}',
        workspace: '${j['workspace'] ?? j['name'] ?? ''}',
        tabLabel: '${j['tabLabel'] ?? ''}',
        displayName: '${j['displayName'] ?? ''}',
        role: '${j['role'] ?? ''}',
        sessionTitle: '${j['sessionTitle'] ?? ''}',
        isCustomTitle: j['isCustomTitle'] == true,
        title: '${j['title'] ?? ''}',
        cwd: '${j['cwd'] ?? ''}',
        provider: '${j['provider'] ?? 'generic'}',
        status: j['status'] == null ? null : '${j['status']}',
        parent: j['parent'] == null ? null : '${j['parent']}',
        isAgent: j['isAgent'] == true,
        isSubAgent: j['isSubAgent'] == true,
        isDori: j['isDori'] == true || '${j['address']}'.startsWith('dori://'),
        isDoriInternal: j['isDoriInternal'] == true,
        isPinned: j['isPinned'] == true,
        children: asListVal(j['children']).map(TerminalSession.fromJson).toList(),
      );
}

class DoriInfo {
  const DoriInfo({required this.address, required this.label, this.machine, this.hcCount = 0});
  final String address;
  final String label;
  final String? machine;
  final int hcCount;

  TerminalSession toSession({bool waiting = false}) => TerminalSession(
        address: address,
        machine: machine,
        name: label,
        workspace: label,
        provider: 'dori',
        status: waiting ? 'working' : 'idle',
        isAgent: true,
        isDori: true,
      );

  factory DoriInfo.fromJson(Map<String, dynamic> j) => DoriInfo(
        address: '${j['address'] ?? 'dori://local'}',
        label: '${j['label'] ?? 'Direct Bot'}',
        machine: j['machine'] == null ? null : '${j['machine']}',
        hcCount: asIntVal(j['hcCount']),
      );
}

class DoriSlackThread {
  const DoriSlackThread({
    required this.key,
    required this.source,
    required this.channel,
    required this.channelName,
    required this.thread,
    required this.topic,
    this.threadTime = '',
    this.rootAuthor = '',
    this.participants = const [],
    this.externalCount = 0,
    this.followupCount = 0,
    this.lastPreview = '',
  });

  final String key, source, channel, channelName, thread, topic, threadTime, rootAuthor, lastPreview;
  final List<String> participants;
  final int externalCount, followupCount;

  factory DoriSlackThread.fromJson(Map<String, dynamic> j) => DoriSlackThread(
        key: '${j['key'] ?? ''}',
        source: '${j['source'] ?? 'slack'}',
        channel: '${j['channel'] ?? ''}',
        channelName: '${j['channelName'] ?? j['channel'] ?? ''}',
        thread: '${j['thread'] ?? ''}',
        topic: '${j['topic'] ?? ''}',
        threadTime: '${j['threadTime'] ?? ''}',
        rootAuthor: '${j['rootAuthor'] ?? ''}',
        participants: (j['participants'] is List) ? (j['participants'] as List).map((e) => '$e').toList() : const [],
        externalCount: asIntVal(j['externalCount']),
        followupCount: asIntVal(j['followupCount']),
        lastPreview: '${j['lastPreview'] ?? ''}',
      );
}

class WorkItem {
  const WorkItem({required this.name, required this.summary, required this.category});
  final String name, summary, category;

  factory WorkItem.fromJson(Map<String, dynamic> j) => WorkItem(
        name: '${j['name'] ?? 'tool'}',
        summary: '${j['summary'] ?? ''}',
        category: '${j['category'] ?? 'other'}',
      );
}

class ChatTurn {
  const ChatTurn({
    required this.role,
    required this.text,
    this.at = '',
    this.model = '',
    this.work = const [],
    this.workSummary = '',
    this.media = const [],
    this.artifacts = const [],
    this.source = 'direct',
    this.channel = '',
    this.channelName = '',
    this.thread = '',
    this.threadTime = '',
    this.threadRootText = '',
    this.sender = '',
    this.threadKey = '',
    this.external = false,
  });

  final String role, text, at, model, workSummary, source, channel, channelName, thread, threadTime, threadRootText, sender, threadKey;
  final List<WorkItem> work;
  final List<Map<String, dynamic>> media;
  final List<Map<String, dynamic>> artifacts;
  final bool external;

  factory ChatTurn.fromJson(Map<String, dynamic> j) => ChatTurn(
        role: '${j['role'] ?? 'agent'}',
        text: '${j['text'] ?? ''}',
        at: '${j['at'] ?? ''}',
        model: '${j['model'] ?? ''}',
        work: asListVal(j['work']).map(WorkItem.fromJson).toList(),
        workSummary: '${j['workSummary'] ?? ''}',
        media: asListVal(j['media']),
        artifacts: asListVal(j['artifacts']),
        source: '${j['source'] ?? 'direct'}',
        channel: '${j['channel'] ?? ''}',
        channelName: '${j['channelName'] ?? j['channel'] ?? ''}',
        thread: '${j['thread'] ?? ''}',
        threadTime: '${j['threadTime'] ?? ''}',
        threadRootText: '${j['threadRootText'] ?? ''}',
        sender: '${j['sender'] ?? ''}',
        threadKey: '${j['threadKey'] ?? ''}',
        external: j['external'] == true,
      );
}

class PromptOption {
  const PromptOption({required this.index, required this.label, this.recommended = false, this.keys = const []});
  final int index;
  final String label;
  final bool recommended;
  final List<String> keys;

  factory PromptOption.fromJson(Map<String, dynamic> j) => PromptOption(
        index: asIntVal(j['index'], 1),
        label: '${j['label'] ?? ''}',
        recommended: j['recommended'] == true,
        keys: (j['keys'] is List) ? (j['keys'] as List).map((e) => '$e').toList() : const [],
      );
}

class PendingPrompt {
  const PendingPrompt({required this.kind, required this.title, this.contextLines = const [], this.options = const [], this.multi = false});
  final String kind, title;
  final List<String> contextLines;
  final List<PromptOption> options;
  final bool multi;

  factory PendingPrompt.fromJson(Map<String, dynamic> j) => PendingPrompt(
        kind: '${j['kind'] ?? 'blocked'}',
        title: '${j['title'] ?? '응답이 필요합니다'}',
        contextLines: (j['contextLines'] is List) ? (j['contextLines'] as List).map((e) => '$e').toList() : const [],
        options: asListVal(j['options']).map(PromptOption.fromJson).toList(),
        multi: j['multi'] == true,
      );
}
