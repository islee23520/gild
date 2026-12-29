import 'dart:convert';
import 'models.dart';

enum DoriReplyPolicy { readOnly, draftApprove, botOnlyAuto }

enum DoriThreadBucket { needsYou, done }

const String kDoriInboxPolicyPrefsKey = 'gild.dori_inbox_policy.v1';

String doriReplyPolicyId(DoriReplyPolicy policy) => switch (policy) {
      DoriReplyPolicy.readOnly => 'read-only',
      DoriReplyPolicy.draftApprove => 'draft-approve',
      DoriReplyPolicy.botOnlyAuto => 'bot-only-auto',
    };

String doriReplyPolicyLabel(DoriReplyPolicy policy) => switch (policy) {
      DoriReplyPolicy.readOnly => '읽기 전용',
      DoriReplyPolicy.draftApprove => '초안 승인',
      DoriReplyPolicy.botOnlyAuto => '봇 단독 자동응답',
    };

DoriReplyPolicy parseDoriReplyPolicy(String? raw) {
  final s = (raw ?? '').trim().toLowerCase();
  if (s == 'read-only' || s == 'readonly') return DoriReplyPolicy.readOnly;
  if (s == 'bot-only-auto' || s == 'bot_only_auto') return DoriReplyPolicy.botOnlyAuto;
  return DoriReplyPolicy.draftApprove;
}

class DoriInboxState {
  const DoriInboxState({
    this.doneSigs = const {},
    this.hiddenDoneSigs = const {},
  });

  final Map<String, String> doneSigs;
  final Map<String, String> hiddenDoneSigs;

  DoriInboxState markDone(DoriSlackThread th) {
    if (th.key.isEmpty) return this;
    final nextDone = Map<String, String>.from(doneSigs)..[th.key] = computeDoriThreadSig(th);
    final nextHidden = Map<String, String>.from(hiddenDoneSigs)..remove(th.key);
    return DoriInboxState(doneSigs: nextDone, hiddenDoneSigs: nextHidden);
  }

  DoriInboxState reopen(String key) {
    if (key.isEmpty) return this;
    final nextDone = Map<String, String>.from(doneSigs)..remove(key);
    final nextHidden = Map<String, String>.from(hiddenDoneSigs)..remove(key);
    return DoriInboxState(doneSigs: nextDone, hiddenDoneSigs: nextHidden);
  }

  DoriInboxState clearDone(Iterable<DoriSlackThread> doneThreads) {
    final nextHidden = Map<String, String>.from(hiddenDoneSigs);
    for (final th in doneThreads) {
      if (th.key.isEmpty) continue;
      nextHidden[th.key] = computeDoriThreadSig(th);
    }
    return DoriInboxState(doneSigs: doneSigs, hiddenDoneSigs: nextHidden);
  }

  bool isHiddenDone(DoriSlackThread th) => hiddenDoneSigs[th.key] == computeDoriThreadSig(th);

  Map<String, dynamic> toJson() => {
        'doneSigs': doneSigs,
        'hiddenDoneSigs': hiddenDoneSigs,
      };

  static DoriInboxState fromJson(Map<String, dynamic>? raw) {
    if (raw == null) return const DoriInboxState();
    Map<String, String> parseMap(dynamic v) => v is Map
        ? v.map((k, val) => MapEntry('$k', '$val'))
        : const <String, String>{};
    return DoriInboxState(
      doneSigs: parseMap(raw['doneSigs']),
      hiddenDoneSigs: parseMap(raw['hiddenDoneSigs']),
    );
  }

  static ({DoriReplyPolicy policy, DoriInboxState state}) decodePrefs(String? rawJson) {
    if (rawJson == null || rawJson.trim().isEmpty) {
      return (policy: DoriReplyPolicy.draftApprove, state: const DoriInboxState());
    }
    try {
      final decoded = jsonDecode(rawJson);
      if (decoded is Map<String, dynamic>) {
        return (
          policy: parseDoriReplyPolicy('${decoded['policy'] ?? ''}'),
          state: DoriInboxState.fromJson(decoded['state'] is Map ? Map<String, dynamic>.from(decoded['state'] as Map) : null),
        );
      }
    } catch (_) {}
    return (policy: DoriReplyPolicy.draftApprove, state: const DoriInboxState());
  }

  static String encodePrefs(DoriReplyPolicy policy, DoriInboxState state) => jsonEncode({
        'policy': doriReplyPolicyId(policy),
        'state': state.toJson(),
      });
}

class DoriThreadTriage {
  const DoriThreadTriage({
    required this.bucket,
    required this.reason,
    required this.dualTag,
    required this.botOnlyTag,
    required this.ambiguous,
    required this.autoEligible,
    required this.needsDraft,
    required this.draftText,
    required this.threadSig,
  });

  final DoriThreadBucket bucket;
  final String reason;
  final bool dualTag;
  final bool botOnlyTag;
  final bool ambiguous;
  final bool autoEligible;
  final bool needsDraft;
  final String draftText;
  final String threadSig;
}

class DoriTriagedThread {
  const DoriTriagedThread({required this.thread, required this.triage});
  final DoriSlackThread thread;
  final DoriThreadTriage triage;
}

class DoriPartitionedThreads {
  const DoriPartitionedThreads({required this.needsYou, required this.done});
  final List<DoriTriagedThread> needsYou;
  final List<DoriTriagedThread> done;
}

final RegExp _ambiguousCueRe = RegExp(r'(\?|확인|승인|결정|맞나요|알려|부탁|검토|할까요|괜찮을까요|어떻게)', caseSensitive: false);
final RegExp _botAskOwnerRe = RegExp(r'(\?|확인해\s*주|승인해\s*주|결정해\s*주|어떻게\s*할까요|알려\s*주|보낼까요|진행할까요|될까요|괜찮을까요|맞나요)', caseSensitive: false);
final RegExp _slackMentionRe = RegExp(r'<@([UW][A-Z0-9]+)(?:\|([^>]+))?>');
final RegExp _plainAtRe = RegExp(r'(?<![A-Za-z0-9._%+-])@([a-zA-Z0-9._-]{2,32})');
final RegExp _botTokenRe = RegExp(r'\bbot\b|_bot$|-bot$|^direct-bot$|^dori$', caseSensitive: false);

String computeDoriThreadSig(DoriSlackThread th) =>
    '${th.threadTime}|${th.externalCount}|${th.followupCount}|${th.lastPreview}';

bool _isBotToken(String tok, String botLabel) {
  final t = tok.trim().toLowerCase();
  final lbl = botLabel.trim().toLowerCase();
  if (t.isEmpty) return false;
  if (lbl.isNotEmpty) {
    final lblSlug = lbl.replaceAll(RegExp(r'\s+'), '-');
    final lblCompact = lbl.replaceAll(RegExp(r'\s+'), '');
    final lblUnder = lbl.replaceAll(RegExp(r'\s+'), '_');
    if (t == lbl || t == lblSlug || t == lblCompact || t == lblUnder) return true;
  }
  return _botTokenRe.hasMatch(t);
}

String buildSuggestedReplyDraft(DoriSlackThread th, List<ChatTurn> threadTurns) {
  ChatTurn? lastExt;
  for (final tn in threadTurns.reversed) {
    if (tn.external && tn.role != 'agent' && tn.text.trim().isNotEmpty) {
      lastExt = tn;
      break;
    }
  }
  final raw = (lastExt?.text ?? (th.topic.isNotEmpty ? th.topic : th.channelName)).replaceAll(RegExp(r'\s+'), ' ').trim();
  final shortRef = raw.length > 48 ? '${raw.substring(0, 47).trimRight()}…' : (raw.isEmpty ? '요청' : raw);
  return '확인했습니다. "$shortRef" 건 검토 후 바로 공유드리겠습니다.';
}

DoriThreadTriage classifyDoriThread(
  DoriSlackThread th,
  List<ChatTurn> threadTurns,
  DoriInboxState inboxState, {
  DoriReplyPolicy policy = DoriReplyPolicy.draftApprove,
  String botLabel = 'Direct Bot',
}) {
  final sig = computeDoriThreadSig(th);
  if (inboxState.doneSigs[th.key] == sig) {
    return DoriThreadTriage(
      bucket: DoriThreadBucket.done,
      reason: 'archived',
      dualTag: false,
      botOnlyTag: false,
      ambiguous: false,
      autoEligible: false,
      needsDraft: false,
      draftText: '',
      threadSig: sig,
    );
  }

  final laneSt = th.linkedLaneStatus.trim().toLowerCase();
  if (laneSt == 'done' || laneSt == 'closed') {
    return DoriThreadTriage(
      bucket: DoriThreadBucket.done,
      reason: 'lane-done',
      dualTag: false,
      botOnlyTag: false,
      ambiguous: false,
      autoEligible: false,
      needsDraft: false,
      draftText: '',
      threadSig: sig,
    );
  }

  final laneActive = laneSt == 'working' || laneSt == 'blocked';
  final lastTurn = threadTurns.isNotEmpty ? threadTurns.last : null;
  if (lastTurn != null && !laneActive) {
    if (!lastTurn.external && lastTurn.role == 'user') {
      return DoriThreadTriage(
        bucket: DoriThreadBucket.done,
        reason: 'user-replied',
        dualTag: false,
        botOnlyTag: false,
        ambiguous: false,
        autoEligible: false,
        needsDraft: false,
        draftText: '',
        threadSig: sig,
      );
    }
    if (lastTurn.role == 'agent' && !_botAskOwnerRe.hasMatch(lastTurn.text)) {
      return DoriThreadTriage(
        bucket: DoriThreadBucket.done,
        reason: 'bot-resolved',
        dualTag: false,
        botOnlyTag: false,
        ambiguous: false,
        autoEligible: false,
        needsDraft: false,
        draftText: '',
        threadSig: sig,
      );
    }
  }

  final texts = <String>[
    if (th.topic.isNotEmpty) th.topic,
    if (th.lastPreview.isNotEmpty) th.lastPreview,
    for (final tn in threadTurns)
      if (tn.external && tn.role != 'agent' && tn.text.trim().isNotEmpty) tn.text,
  ];
  final combined = texts.join('\n');
  final mentions = <String>{};
  for (final m in _slackMentionRe.allMatches(combined)) {
    final tok = (m.group(2) ?? m.group(1) ?? '').trim();
    if (tok.isNotEmpty) mentions.add(tok);
  }
  for (final m in _plainAtRe.allMatches(combined)) {
    final tok = (m.group(1) ?? '').trim();
    if (tok.isNotEmpty) mentions.add(tok);
  }
  var hasBot = false;
  var hasUser = false;
  for (final tok in mentions) {
    if (_isBotToken(tok, botLabel)) {
      hasBot = true;
    } else {
      hasUser = true;
    }
  }
  final dualTag = hasBot && hasUser;
  final botOnlyTag = hasBot && !hasUser;
  final ambiguous = _ambiguousCueRe.hasMatch(combined);
  final autoEligible = policy == DoriReplyPolicy.botOnlyAuto && botOnlyTag && !dualTag && !ambiguous;
  final needsDraft = policy != DoriReplyPolicy.readOnly && !autoEligible;
  final draftText = needsDraft ? buildSuggestedReplyDraft(th, threadTurns) : '';
  final reason = dualTag ? 'dual-tag' : (ambiguous ? 'ambiguous' : 'unanswered');
  return DoriThreadTriage(
    bucket: DoriThreadBucket.needsYou,
    reason: reason,
    dualTag: dualTag,
    botOnlyTag: botOnlyTag,
    ambiguous: ambiguous,
    autoEligible: autoEligible,
    needsDraft: needsDraft,
    draftText: draftText,
    threadSig: sig,
  );
}

DoriPartitionedThreads partitionDoriThreads(
  List<DoriSlackThread> threads,
  List<ChatTurn> allTurns,
  DoriInboxState inboxState, {
  DoriReplyPolicy policy = DoriReplyPolicy.draftApprove,
  String botLabel = 'Direct Bot',
}) {
  final turnsByKey = <String, List<ChatTurn>>{};
  for (final tn in allTurns) {
    final k = tn.threadKey.trim();
    if (k.isEmpty) continue;
    turnsByKey.putIfAbsent(k, () => <ChatTurn>[]).add(tn);
  }
  final needsYou = <DoriTriagedThread>[];
  final done = <DoriTriagedThread>[];
  for (final th in threads) {
    if (th.key.isEmpty) continue;
    final triage = classifyDoriThread(
      th,
      turnsByKey[th.key] ?? const [],
      inboxState,
      policy: policy,
      botLabel: botLabel,
    );
    final item = DoriTriagedThread(thread: th, triage: triage);
    if (triage.bucket == DoriThreadBucket.done) {
      if (!inboxState.isHiddenDone(th)) done.add(item);
    } else {
      needsYou.add(item);
    }
  }
  return DoriPartitionedThreads(needsYou: needsYou, done: done);
}
