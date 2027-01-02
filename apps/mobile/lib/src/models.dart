import 'inspector_models.dart';

export 'inspector_models.dart';

class GatewayProfile {
  const GatewayProfile({required this.name, required this.baseUrl, this.token = ''});
  final String name;
  final String baseUrl;
  final String token;

  String get cleanBaseUrl => baseUrl.trim().replaceAll(RegExp(r'/+$'), '');
  bool get isLoopback {
    final uri = Uri.tryParse(cleanBaseUrl);
    final host = (uri?.host ?? '').toLowerCase();
    return host == '127.0.0.1' || host == 'localhost' || host == '::1';
  }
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

final RegExp _genericSessionLabelRe = RegExp(
  r'^(?:antigravity|agy|codex|omo|omp|senpi|claude|claude-code|agent|sub-agent|shell|bash|zsh|fish|sh|nu|wsl|pwsh(?:\.exe)?|powershell(?:\.exe)?|cmd(?:\.exe)?|terminal|session|\d+|(?:agent|session|tab)[-_#\s]*\d+|sub\s+of\b.*|[A-Za-z]:\\.*|/(?:bin|usr|sbin|opt|System)/.*|[a-z0-9._-]+@[a-z0-9._-]+:[^\s]*)$',
  caseSensitive: false,
);
final RegExp _shortAddrLabelRe = RegExp(r'^(?:[a-z0-9._-]+/)?t[0-9a-z]{1,6}$', caseSensitive: false);
final RegExp _resumeUuidLabelRe = RegExp(r'(?:resume\s+conversation|conversation)\s+[0-9a-f-]{8,}', caseSensitive: false);

String stripSessionLabelPrefix(String raw) => raw.trim().replaceFirst(RegExp(r'^#+\s*'), '').trim();

bool isGenericSessionLabel(String raw, {String address = ''}) {
  final s = stripSessionLabelPrefix(raw);
  if (s.isEmpty || s == '~' || s == '/' || s.length <= 1) return true;
  final cleanAddr = address.trim();
  if (cleanAddr.isNotEmpty) {
    final bare = cleanAddr.contains('/') ? cleanAddr.substring(cleanAddr.indexOf('/') + 1) : cleanAddr;
    if (s == cleanAddr || (bare.isNotEmpty && s == bare)) return true;
  }
  return _genericSessionLabelRe.hasMatch(s) || _shortAddrLabelRe.hasMatch(s) || _resumeUuidLabelRe.hasMatch(s);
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
    this.fgPid = 0,
    this.createdMs = 0,
    this.resumeId = '',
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
  final int fgPid;
  final int createdMs;
  final String resumeId;
  final List<TerminalSession> children;

  static String _safeTruncate(String s, int maxLen) {
    if (s.length <= maxLen) return s.trimRight();
    var cut = s.substring(0, maxLen);
    if (cut.isNotEmpty) {
      final last = cut.codeUnitAt(cut.length - 1);
      if (last >= 0xD800 && last <= 0xDBFF) {
        cut = cut.substring(0, cut.length - 1);
      }
    }
    return cut.trimRight();
  }

  static bool _isDisambiguatedTabVariant(String disp, String tab) {
    final dispLow = disp.toLowerCase();
    if (dispLow.isEmpty || dispLow.length > 36) return false;
    final tabLow = tab.toLowerCase();
    final base32 = _safeTruncate(tabLow, 32);
    if (dispLow == base32) return true;
    final numMatch = RegExp(r'^(.+)( #([2-9]|[1-9]\d+))$').firstMatch(dispLow);
    if (numMatch != null) {
      final prefix = numMatch.group(1)!.trimRight();
      final suf = numMatch.group(2)!;
      final expectedPrefix = _safeTruncate(base32, (36 - suf.length).clamp(1, 32));
      return prefix == expectedPrefix;
    }
    final rtMatch = RegExp(r'^(.+)( · (?:agy|codex|claude|omo|session))$').firstMatch(dispLow);
    if (rtMatch != null) {
      final prefix = rtMatch.group(1)!.trimRight();
      final suf = rtMatch.group(2)!;
      final expectedPrefix = _safeTruncate(base32, (36 - suf.length).clamp(1, 32));
      return prefix == expectedPrefix;
    }
    return false;
  }

  String get effectiveName {
    final tab = stripSessionLabelPrefix(tabLabel);
    final disp = stripSessionLabelPrefix(displayName);
    final wsLow = stripSessionLabelPrefix(workspace).toLowerCase();
    // Specific non-generic Desktop tabLabel always takes precedence over stale/fallback displayName
    // (preserving relay-disambiguated variants like "Build UI · Codex" / "Build UI #2", including >32-char bases).
    if (tab.isNotEmpty && !isGenericSessionLabel(tab, address: address) && tab.toLowerCase() != wsLow) {
      return _isDisambiguatedTabVariant(disp, tab) ? disp : tab;
    }
    if (disp.isNotEmpty) return disp;
    if (tab.isNotEmpty && !isGenericSessionLabel(tab, address: address)) return tab;
    final cleanName = stripSessionLabelPrefix(name);
    return cleanName.isNotEmpty ? cleanName : name.trim();
  }
  String get effectiveTitle => sessionTitle.trim().isNotEmpty ? sessionTitle.trim() : title.trim();

  TerminalSession copyWith({String? sessionTitle, String? status, bool? isPinned, List<TerminalSession>? children}) => TerminalSession(
        address: address, machine: machine, name: name, workspace: workspace, tabLabel: tabLabel,
        displayName: displayName, role: role, sessionTitle: sessionTitle ?? this.sessionTitle,
        isCustomTitle: isCustomTitle, title: title, cwd: cwd, provider: provider, status: status ?? this.status,
        parent: parent, isAgent: isAgent, isSubAgent: isSubAgent, isDori: isDori,
        isDoriInternal: isDoriInternal, isPinned: isPinned ?? this.isPinned,
        fgPid: fgPid, createdMs: createdMs, resumeId: resumeId, children: children ?? this.children,
      );

  String get monogram {
    final clean = workspace.replaceAll(RegExp(r'^[^A-Za-z0-9가-힣]+'), '');
    if (clean.isEmpty) return 'HC';
    final parts = clean.split(RegExp(r'[-_\s/]+')).where((s) => s.isNotEmpty).toList();
    return parts.length >= 2
        ? '${parts[0][0]}${parts[1][0]}'.toUpperCase()
        : clean.substring(0, clean.length >= 2 ? 2 : 1).toUpperCase();
  }

  factory TerminalSession.fromJson(Map<String, dynamic> j) {
    final kids = asListVal(j['children']).map(TerminalSession.fromJson).toList();
    final rawSt = j['status'] == null ? null : '${j['status']}';
    final effSt = (rawSt != 'blocked' && kids.any((c) => c.status == 'working')) ? 'working' : rawSt;
    return TerminalSession(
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
        status: effSt,
        parent: j['parent'] == null ? null : '${j['parent']}',
        isAgent: j['isAgent'] == true,
        isSubAgent: j['isSubAgent'] == true,
        isDori: j['isDori'] == true || '${j['address']}'.startsWith('dori://'),
        isDoriInternal: j['isDoriInternal'] == true,
        isPinned: j['isPinned'] == true,
        fgPid: int.tryParse('${j['fgPid'] ?? 0}') ?? 0,
        createdMs: int.tryParse('${j['createdMs'] ?? 0}') ?? 0,
        resumeId: '${j['resumeId'] ?? ''}',
        children: kids,
      );
  }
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
    this.linkedLaneKey = '',
    this.linkedLaneTitle = '',
    this.linkedLaneAddress = '',
    this.linkedLaneStatus = '',
  });

  final String key, source, channel, channelName, thread, topic, threadTime, rootAuthor, lastPreview;
  final String linkedLaneKey, linkedLaneTitle, linkedLaneAddress, linkedLaneStatus;
  final List<String> participants;
  final int externalCount, followupCount;

  bool get hasLinkedLane => linkedLaneKey.isNotEmpty || linkedLaneAddress.isNotEmpty;

  factory DoriSlackThread.fromJson(Map<String, dynamic> j) {
    final lane = j['linkedLane'] is Map ? Map<String, dynamic>.from(j['linkedLane'] as Map) : const <String, dynamic>{};
    return DoriSlackThread(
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
      linkedLaneKey: '${lane['key'] ?? ''}',
      linkedLaneTitle: '${lane['title'] ?? ''}',
      linkedLaneAddress: '${lane['address'] ?? ''}',
      linkedLaneStatus: '${lane['status'] ?? ''}',
    );
  }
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
    this.attributionKind = '',
    this.invocationId = '',
    this.replyToId = '',
    this.senderId = '',
    this.recipientId = '',
    this.recipientLabel = '',
    this.promptPreview = '',
    this.provisional = false,
  });

  final String role, text, at, model, workSummary, source, channel, channelName, thread, threadTime, threadRootText, sender, threadKey;
  final String attributionKind, invocationId, replyToId, senderId, recipientId, recipientLabel, promptPreview;
  final List<WorkItem> work;
  final List<Map<String, dynamic>> media;
  final List<Map<String, dynamic>> artifacts;
  final bool external, provisional;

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
        attributionKind: '${j['attributionKind'] ?? j['kind'] ?? ''}',
        invocationId: '${j['invocationId'] ?? ''}',
        replyToId: '${j['replyToId'] ?? ''}',
        senderId: '${j['senderId'] ?? ''}',
        recipientId: '${j['recipientId'] ?? ''}',
        recipientLabel: '${j['recipientLabel'] ?? ''}',
        promptPreview: '${j['promptPreview'] ?? ''}',
        provisional: j['provisional'] == true,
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

class PendingQuestion {
  const PendingQuestion({required this.question, this.options = const [], this.multi = false});
  final String question;
  final List<PromptOption> options;
  final bool multi;

  factory PendingQuestion.fromJson(Map<String, dynamic> j) => PendingQuestion(
        question: '${j['question'] ?? '응답이 필요합니다'}',
        options: asListVal(j['options']).map(PromptOption.fromJson).toList(),
        multi: j['multi'] == true,
      );
}

class ArtifactReviewComment {
  const ArtifactReviewComment({
    required this.id,
    required this.artifactName,
    required this.artifactPath,
    required this.text,
    this.section = '',
    this.createdAtMs = 0,
  });

  final String id;
  final String artifactName;
  final String artifactPath;
  final String section;
  final String text;
  final int createdAtMs;

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': artifactName,
        'artifactName': artifactName,
        'path': artifactPath,
        if (section.isNotEmpty) 'section': section,
        'text': text,
      };
}

class PendingPrompt {
  const PendingPrompt({
    required this.kind,
    required this.title,
    this.contextLines = const [],
    this.options = const [],
    this.questions = const [],
    this.multi = false,
    this.artifact,
    this.artifacts = const [],
    this.tuiMode,
    this.pendingCount = 0,
  });
  final String kind, title;
  final List<String> contextLines;
  final List<PromptOption> options;
  final List<PendingQuestion> questions;
  final bool multi;
  final Map<String, dynamic>? artifact;
  final List<Map<String, dynamic>> artifacts;
  final String? tuiMode;
  final int pendingCount;

  factory PendingPrompt.fromJson(Map<String, dynamic> j) => PendingPrompt(
        kind: '${j['kind'] ?? 'blocked'}',
        title: '${j['title'] ?? '응답이 필요합니다'}',
        contextLines: (j['contextLines'] is List) ? (j['contextLines'] as List).map((e) => '$e').toList() : const [],
        options: asListVal(j['options']).map(PromptOption.fromJson).toList(),
        questions: asListVal(j['questions']).map(PendingQuestion.fromJson).toList(),
        multi: j['multi'] == true,
        artifact: j['artifact'] is Map ? Map<String, dynamic>.from(j['artifact'] as Map) : null,
        artifacts: asListVal(j['artifacts']),
        tuiMode: j['tuiMode']?.toString(),
        pendingCount: (j['pendingCount'] as num?)?.toInt() ?? 0,
      );
}

class QuotedReply {
  const QuotedReply({
    required this.sender,
    required this.preview,
    required this.snippet,
    this.role = '',
    this.address = '',
  });

  final String sender;
  final String role;
  final String preview;
  final String snippet;
  final String address;

  static const int _maxLines = 4;
  static const int _maxChars = 360;
  static const int _maxPreview = 110;

  static String _collapse(String raw) => raw.replaceAll(RegExp(r'\s+'), ' ').trim();

  static QuotedReply? fromTurn({
    required String sender,
    required String text,
    String role = '',
    String address = '',
  }) {
    final rawLines = text.replaceAll('\r\n', '\n').split('\n');
    final picked = <String>[];
    var total = 0;
    var truncated = false;
    for (final raw in rawLines) {
      final clean = raw.replaceFirst(RegExp(r'^>\s*'), '').trim();
      if (clean.isEmpty) continue;
      if (picked.length >= _maxLines) {
        truncated = true;
        break;
      }
      if (total + clean.length > _maxChars) {
        final rem = (_maxChars - total).clamp(24, _maxChars);
        picked.add('${clean.substring(0, rem).trimRight()}…');
        truncated = true;
        break;
      }
      picked.add(clean);
      total += clean.length;
    }
    if (picked.isEmpty) return null;
    if (truncated && !picked.last.endsWith('…')) {
      picked[picked.length - 1] = '${picked.last}…';
    }
    final snippet = picked.join('\n');
    final flat = _collapse(snippet);
    final preview = flat.length > _maxPreview ? '${flat.substring(0, _maxPreview - 1).trimRight()}…' : flat;
    final cleanSender = _collapse(sender);
    return QuotedReply(
      sender: cleanSender.isEmpty ? 'Agent' : cleanSender,
      role: _collapse(role),
      preview: preview,
      snippet: snippet,
      address: address,
    );
  }

  String formatOutbound(String replyText) {
    final reply = replyText.trim();
    if (reply.startsWith('/')) return reply;
    final lines = snippet.split('\n').where((l) => l.isNotEmpty).toList();
    if (lines.isEmpty) return reply;
    final head = sender.isNotEmpty ? '> **$sender**: ${lines.first}' : '> ${lines.first}';
    final tail = lines.skip(1).map((l) => '> $l');
    final block = [head, ...tail].join('\n');
    return reply.isEmpty ? block : '$block\n\n$reply';
  }
}
