import 'dart:convert';
import 'models.dart';

const String kGonowAttrPrefsKey = 'herdr.gonow_attributions.v1';
const int kMaxGonowAttrPerSession = 32;

const Set<String> kValidAttributionKinds = {
  'user-call',
  'gonow-reply',
  'gonow-to-agent',
  'agent-to-gonow',
};

const Set<String> _privateSources = {
  'slack-dm',
  'discord-dm',
  'dm',
  'private',
  'internal',
  'system',
};

final RegExp _internalLineRe = RegExp(
  r'^\s*(?:<SYSTEM_MESSAGE>|<thought>|</thought>|\[omo-native\b|Thought for \d+s|\[hc-relay\b|\[internal\b)',
  caseSensitive: false,
);

String sanitizePublicAttributionText(String raw) {
  final stripped = raw
      .replaceAll(RegExp(r'<thought>[\s\S]*?</thought>', caseSensitive: false), '')
      .replaceAll(RegExp(r'<SYSTEM_MESSAGE>[\s\S]*?</SYSTEM_MESSAGE>', caseSensitive: false), '');
  final kept = stripped.split(RegExp(r'\r?\n')).where((l) => !_internalLineRe.hasMatch(l));
  return kept.join('\n').trim();
}

class GonowAttributionRecord {
  const GonowAttributionRecord({
    required this.id,
    required this.invocationId,
    required this.sessionAddress,
    required this.kind,
    required this.senderId,
    required this.recipientId,
    required this.senderLabel,
    required this.recipientLabel,
    required this.replyToId,
    required this.promptPreview,
    required this.text,
    required this.at,
    this.seq = 0,
    this.provisional = false,
  });

  final String id;
  final String invocationId;
  final String sessionAddress;
  final String kind;
  final String senderId;
  final String recipientId;
  final String senderLabel;
  final String recipientLabel;
  final String replyToId;
  final String promptPreview;
  final String text;
  final String at;
  final int seq;
  final bool provisional;

  Map<String, dynamic> toJson() => {
        'id': id,
        'invocationId': invocationId,
        'sessionAddress': sessionAddress,
        'kind': kind,
        'senderId': senderId,
        'recipientId': recipientId,
        'senderLabel': senderLabel,
        'recipientLabel': recipientLabel,
        'replyToId': replyToId,
        'promptPreview': promptPreview,
        'text': text,
        'at': at,
        'seq': seq,
        'provisional': provisional,
      };

  static GonowAttributionRecord? fromJson(
    Map<String, dynamic> j, {
    required String expectedSessionAddress,
    Set<String>? knownInvocations,
  }) {
    final kind = '${j['kind'] ?? ''}'.trim();
    if (!kValidAttributionKinds.contains(kind)) return null;
    if (j['internal'] == true || j['private'] == true || j['isPrivateDm'] == true) return null;
    if ('${j['visibility'] ?? 'public'}'.trim().toLowerCase() == 'private') return null;
    if (_privateSources.contains('${j['originSource'] ?? ''}'.trim().toLowerCase())) return null;
    if (_privateSources.contains('${j['sourceKind'] ?? ''}'.trim().toLowerCase())) return null;

    final sess = '${j['sessionAddress'] ?? ''}'.trim();
    final target = expectedSessionAddress.trim();
    if (target.isEmpty || sess.isEmpty || sess != target) return null;

    final inv = '${j['invocationId'] ?? ''}'.trim();
    final senderId = '${j['senderId'] ?? ''}'.trim();
    final recipientId = '${j['recipientId'] ?? ''}'.trim();
    if (inv.isEmpty || senderId.isEmpty || recipientId.isEmpty) return null;
    if (kind != 'user-call' && knownInvocations != null && knownInvocations.isNotEmpty && !knownInvocations.contains(inv)) {
      return null;
    }

    final clean = sanitizePublicAttributionText('${j['text'] ?? ''}');
    if (clean.isEmpty) return null;
    final id = '${j['id'] ?? ''}'.trim();
    final seq = (j['seq'] is int) ? j['seq'] as int : int.tryParse('${j['seq'] ?? 0}') ?? 0;
    final at = '${j['at'] ?? ''}'.trim();
    return GonowAttributionRecord(
      id: id.isNotEmpty ? id : '$inv:$kind:$senderId:$seq',
      invocationId: inv,
      sessionAddress: sess,
      kind: kind,
      senderId: senderId,
      recipientId: recipientId,
      senderLabel: '${j['senderLabel'] ?? ''}'.trim(),
      recipientLabel: '${j['recipientLabel'] ?? ''}'.trim(),
      replyToId: '${j['replyToId'] ?? inv}'.trim(),
      promptPreview: '${j['promptPreview'] ?? ''}'.replaceAll(RegExp(r'\s+'), ' ').trim(),
      text: clean,
      at: at.isNotEmpty ? at : DateTime.now().toIso8601String(),
      seq: seq,
      provisional: j['provisional'] == true,
    );
  }

  ChatTurn toChatTurn() => ChatTurn(
        role: kind == 'user-call' ? 'user' : 'agent',
        text: text,
        at: at,
        source: 'dori-summon',
        sender: senderLabel,
        attributionKind: kind,
        invocationId: invocationId,
        replyToId: replyToId,
        senderId: senderId,
        recipientId: recipientId,
        recipientLabel: recipientLabel,
        promptPreview: promptPreview,
        provisional: provisional,
      );
}

List<GonowAttributionRecord> reconcileMobileAttributions({
  required String sessionAddress,
  List<GonowAttributionRecord> existing = const [],
  List<Map<String, dynamic>> incomingRaw = const [],
}) {
  final target = sessionAddress.trim();
  if (target.isEmpty) return const [];

  final knownInv = <String>{};
  for (final e in existing) {
    if (e.sessionAddress == target && e.kind == 'user-call' && e.invocationId.isNotEmpty) {
      knownInv.add(e.invocationId);
    }
  }
  for (final raw in incomingRaw) {
    if ('${raw['sessionAddress'] ?? ''}'.trim() == target &&
        '${raw['kind'] ?? ''}'.trim() == 'user-call' &&
        '${raw['invocationId'] ?? ''}'.trim().isNotEmpty) {
      knownInv.add('${raw['invocationId']}'.trim());
    }
  }
  if (knownInv.isEmpty) return const [];

  final promptByInv = <String, String>{};
  final byId = <String, GonowAttributionRecord>{};
  final finalKinds = <String>{};

  void ingest(GonowAttributionRecord rec) {
    if (rec.kind == 'user-call' && !promptByInv.containsKey(rec.invocationId)) {
      promptByInv[rec.invocationId] = rec.promptPreview.isNotEmpty
          ? rec.promptPreview
          : rec.text.replaceFirst(RegExp(r'^@[^\s]+\s*'), '').trim();
    }
    if (!rec.provisional) finalKinds.add('${rec.invocationId}::${rec.kind}');
    final prev = byId[rec.id];
    if (prev == null || (prev.provisional && !rec.provisional)) byId[rec.id] = rec;
  }

  for (final e in existing) {
    if (e.sessionAddress == target && (e.kind == 'user-call' || knownInv.contains(e.invocationId))) {
      ingest(e);
    }
  }
  for (final raw in incomingRaw) {
    final parsed = GonowAttributionRecord.fromJson(raw, expectedSessionAddress: target, knownInvocations: knownInv);
    if (parsed != null) ingest(parsed);
  }

  final out = <GonowAttributionRecord>[];
  for (final rec in byId.values) {
    if (rec.provisional && finalKinds.contains('${rec.invocationId}::${rec.kind}')) continue;
    final linked = rec.promptPreview.isNotEmpty ? rec.promptPreview : (promptByInv[rec.invocationId] ?? '');
    out.add(linked == rec.promptPreview
        ? rec
        : GonowAttributionRecord(
            id: rec.id,
            invocationId: rec.invocationId,
            sessionAddress: rec.sessionAddress,
            kind: rec.kind,
            senderId: rec.senderId,
            recipientId: rec.recipientId,
            senderLabel: rec.senderLabel,
            recipientLabel: rec.recipientLabel,
            replyToId: rec.replyToId,
            promptPreview: linked,
            text: rec.text,
            at: rec.at,
            seq: rec.seq,
            provisional: rec.provisional,
          ));
  }

  const stage = <String, int>{
    'user-call': 0,
    'gonow-reply': 1,
    'gonow-to-agent': 2,
    'agent-to-gonow': 3,
  };
  int tsOf(GonowAttributionRecord r) => DateTime.tryParse(r.at)?.millisecondsSinceEpoch ?? 0;
  out.sort((a, b) {
    if (a.invocationId == b.invocationId) {
      final sa = stage[a.kind] ?? 9;
      final sb = stage[b.kind] ?? 9;
      if (sa != sb) return sa.compareTo(sb);
    }
    final dt = tsOf(a).compareTo(tsOf(b));
    if (dt != 0) return dt;
    if (a.seq != b.seq) return a.seq.compareTo(b.seq);
    return a.id.compareTo(b.id);
  });
  return out.length > kMaxGonowAttrPerSession ? out.sublist(out.length - kMaxGonowAttrPerSession) : out;
}

String encodeAttributionMap(Map<String, List<GonowAttributionRecord>> map) {
  final obj = <String, dynamic>{
    for (final entry in map.entries)
      if (entry.value.isNotEmpty) entry.key: [for (final r in entry.value) r.toJson()],
  };
  return jsonEncode(obj);
}

Map<String, List<GonowAttributionRecord>> decodeAttributionMap(String? raw) {
  if (raw == null || raw.trim().isEmpty) return <String, List<GonowAttributionRecord>>{};
  try {
    final decoded = jsonDecode(raw);
    if (decoded is! Map) return <String, List<GonowAttributionRecord>>{};
    final out = <String, List<GonowAttributionRecord>>{};
    decoded.forEach((k, v) {
      final addr = '$k'.trim();
      if (addr.isEmpty || v is! List) return;
      final list = reconcileMobileAttributions(
        sessionAddress: addr,
        incomingRaw: [for (final item in v) if (item is Map) Map<String, dynamic>.from(item)],
      );
      if (list.isNotEmpty) out[addr] = list;
    });
    return out;
  } catch (_) {
    return <String, List<GonowAttributionRecord>>{};
  }
}
