import 'dart:async';
import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Official Gemini 2.5 Flash Native Audio (Live API) paid-tier rates (USD per 1M tokens).
class GeminiLivePricing {
  static const double inputTextPerMillion = 0.50;
  static const double inputAudioPerMillion = 3.00;
  static const double outputTextPerMillion = 2.00;
  static const double outputAudioPerMillion = 12.00;

  static double calculateUsd({
    required int inputTextTokens,
    required int inputAudioTokens,
    required int outputTextTokens,
    required int outputAudioTokens,
  }) {
    return (inputTextTokens * inputTextPerMillion +
            inputAudioTokens * inputAudioPerMillion +
            outputTextTokens * outputTextPerMillion +
            outputAudioTokens * outputAudioPerMillion) /
        1000000.0;
  }
}

class GeminiTokenBreakdown {
  const GeminiTokenBreakdown({
    this.inputText = 0,
    this.inputAudio = 0,
    this.outputText = 0,
    this.outputAudio = 0,
  });

  final int inputText;
  final int inputAudio;
  final int outputText;
  final int outputAudio;

  int get totalTokens => inputText + inputAudio + outputText + outputAudio;

  double get costUsd => GeminiLivePricing.calculateUsd(
        inputTextTokens: inputText,
        inputAudioTokens: inputAudio,
        outputTextTokens: outputText,
        outputAudioTokens: outputAudio,
      );

  GeminiTokenBreakdown operator +(GeminiTokenBreakdown other) => GeminiTokenBreakdown(
        inputText: inputText + other.inputText,
        inputAudio: inputAudio + other.inputAudio,
        outputText: outputText + other.outputText,
        outputAudio: outputAudio + other.outputAudio,
      );

  Map<String, dynamic> toJson() => {
        'inText': inputText,
        'inAudio': inputAudio,
        'outText': outputText,
        'outAudio': outputAudio,
      };

  factory GeminiTokenBreakdown.fromJson(Map<String, dynamic> j) => GeminiTokenBreakdown(
        inputText: (j['inText'] as num?)?.toInt() ?? 0,
        inputAudio: (j['inAudio'] as num?)?.toInt() ?? 0,
        outputText: (j['outText'] as num?)?.toInt() ?? 0,
        outputAudio: (j['outAudio'] as num?)?.toInt() ?? 0,
      );

  /// Parses Google Gemini Live `usageMetadata` into modality-accurate token counts.
  factory GeminiTokenBreakdown.fromUsageMetadata(Map<String, dynamic> meta) {
    int inText = 0;
    int inAudio = 0;
    int outText = 0;
    int outAudio = 0;

    final pDetails = meta['promptTokensDetails'];
    if (pDetails is List && pDetails.isNotEmpty) {
      for (final item in pDetails) {
        if (item is! Map) continue;
        final mod = '${item['modality'] ?? ''}'.toUpperCase();
        final cnt = (item['tokenCount'] as num?)?.toInt() ?? 0;
        if (cnt <= 0) continue;
        if (mod.contains('AUDIO') || mod.contains('VIDEO')) {
          inAudio += cnt;
        } else {
          inText += cnt;
        }
      }
    } else {
      final promptTotal = (meta['promptTokenCount'] as num?)?.toInt() ?? 0;
      if (promptTotal > 0) inAudio = promptTotal;
    }

    final rDetails = meta['responseTokensDetails'];
    if (rDetails is List && rDetails.isNotEmpty) {
      for (final item in rDetails) {
        if (item is! Map) continue;
        final mod = '${item['modality'] ?? ''}'.toUpperCase();
        final cnt = (item['tokenCount'] as num?)?.toInt() ?? 0;
        if (cnt <= 0) continue;
        if (mod.contains('AUDIO')) {
          outAudio += cnt;
        } else {
          outText += cnt;
        }
      }
    } else {
      final respTotal = (meta['responseTokenCount'] as num?)?.toInt() ?? 0;
      if (respTotal > 0) outAudio = respTotal;
    }

    // Include thinking tokens as output text if reported separately.
    final thoughts = (meta['thoughtsTokenCount'] as num?)?.toInt() ?? 0;
    if (thoughts > 0 && outText == 0) {
      outText += thoughts;
    }

    return GeminiTokenBreakdown(
      inputText: inText,
      inputAudio: inAudio,
      outputText: outText,
      outputAudio: outAudio,
    );
  }
}

String formatUsdCost(double usd) {
  if (usd <= 0) return '\$0.0000';
  if (usd < 0.01) return '\$${usd.toStringAsFixed(4)}';
  if (usd < 1.0) return '\$${usd.toStringAsFixed(3)}';
  return '\$${usd.toStringAsFixed(2)}';
}

String formatCompactTokens(int tokens) {
  if (tokens < 1000) return '$tokens';
  if (tokens < 1000000) return '${(tokens / 1000.0).toStringAsFixed(1)}k';
  return '${(tokens / 1000000.0).toStringAsFixed(2)}M';
}

/// Tracks live session, daily, and cumulative Gemini API token usage & estimated USD cost.
class GeminiUsageTracker extends ChangeNotifier {
  static const String _kPrefsKey = 'gild.gemini.usage.v1';
  static const String kAiStudioUsageUrl = 'https://aistudio.google.com/usage';

  GeminiTokenBreakdown _currentCall = const GeminiTokenBreakdown();
  GeminiTokenBreakdown _lastUpstreamSnapshot = const GeminiTokenBreakdown();
  GeminiTokenBreakdown _today = const GeminiTokenBreakdown();
  GeminiTokenBreakdown _total = const GeminiTokenBreakdown();
  String _dayKey = _todayKey();
  bool _loaded = false;
  bool _disposed = false;

  GeminiTokenBreakdown get currentCall => _currentCall;
  GeminiTokenBreakdown get today {
    _rollDayIfNeeded();
    return _today;
  }

  GeminiTokenBreakdown get total => _total;
  double get currentCallCostUsd => _currentCall.costUsd;
  double get todayCostUsd => today.costUsd;
  double get totalCostUsd => _total.costUsd;
  int get currentCallTokens => _currentCall.totalTokens;
  int get todayTokens => today.totalTokens;
  int get totalTokens => _total.totalTokens;

  static String _todayKey([DateTime? now]) {
    final d = now ?? DateTime.now();
    return '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
  }

  void _rollDayIfNeeded() {
    final key = _todayKey();
    if (_dayKey != key) {
      _dayKey = key;
      _today = const GeminiTokenBreakdown();
    }
  }

  Future<void> load() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final sp = await SharedPreferences.getInstance();
      final raw = sp.getString(_kPrefsKey);
      if (raw != null && raw.isNotEmpty) {
        final j = Map<String, dynamic>.from(jsonDecode(raw) as Map);
        final savedDay = '${j['dayKey'] ?? ''}';
        _dayKey = _todayKey();
        if (savedDay == _dayKey && j['today'] is Map) {
          _today = GeminiTokenBreakdown.fromJson(Map<String, dynamic>.from(j['today'] as Map));
        } else {
          _today = const GeminiTokenBreakdown();
        }
        if (j['total'] is Map) {
          _total = GeminiTokenBreakdown.fromJson(Map<String, dynamic>.from(j['total'] as Map));
        }
        if (!_disposed) notifyListeners();
      }
    } catch (_) {}
  }

  Future<void> _persist() async {
    try {
      final sp = await SharedPreferences.getInstance();
      await sp.setString(
        _kPrefsKey,
        jsonEncode({
          'dayKey': _dayKey,
          'today': _today.toJson(),
          'total': _total.toJson(),
        }),
      );
    } catch (_) {}
  }

  void startNewCall() {
    _rollDayIfNeeded();
    _currentCall = const GeminiTokenBreakdown();
    _lastUpstreamSnapshot = const GeminiTokenBreakdown();
    if (!_disposed) notifyListeners();
  }

  /// Records a Gemini Live `usageMetadata` payload.
  /// Handles both cumulative-per-session reports (taking positive deltas) and incremental turn reports.
  void recordUsageMetadata(Map<String, dynamic> meta) {
    _rollDayIfNeeded();
    final snap = GeminiTokenBreakdown.fromUsageMetadata(meta);
    if (snap.totalTokens <= 0) return;

    final isCumulative = snap.inputText >= _lastUpstreamSnapshot.inputText &&
        snap.inputAudio >= _lastUpstreamSnapshot.inputAudio &&
        snap.outputText >= _lastUpstreamSnapshot.outputText &&
        snap.outputAudio >= _lastUpstreamSnapshot.outputAudio &&
        _lastUpstreamSnapshot.totalTokens > 0;

    final delta = isCumulative
        ? GeminiTokenBreakdown(
            inputText: snap.inputText - _lastUpstreamSnapshot.inputText,
            inputAudio: snap.inputAudio - _lastUpstreamSnapshot.inputAudio,
            outputText: snap.outputText - _lastUpstreamSnapshot.outputText,
            outputAudio: snap.outputAudio - _lastUpstreamSnapshot.outputAudio,
          )
        : snap;

    _lastUpstreamSnapshot = snap;
    if (delta.totalTokens <= 0) return;

    _currentCall = _currentCall + delta;
    _today = _today + delta;
    _total = _total + delta;
    unawaited(_persist());
    if (!_disposed) notifyListeners();
  }

  Future<void> resetAll() async {
    _dayKey = _todayKey();
    _currentCall = const GeminiTokenBreakdown();
    _lastUpstreamSnapshot = const GeminiTokenBreakdown();
    _today = const GeminiTokenBreakdown();
    _total = const GeminiTokenBreakdown();
    await _persist();
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
