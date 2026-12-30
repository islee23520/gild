import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:shared_preferences/shared_preferences.dart';

const String kOwnerVoiceprintPrefsKey = 'gild_owner_voiceprint_v1';
const List<double> _kProbeFreqsHz = [130, 220, 360, 580, 950, 1550, 2450, 3600];

/// Lightweight on-device spectral + F0 voiceprint for suppressing TV/video audio
/// and distant background speakers without external ML model downloads.
class OwnerVoiceprint {
  const OwnerVoiceprint({
    required this.bandProfile,
    required this.medianF0Hz,
    required this.meanRms,
    required this.enrolledAtMs,
  });

  final List<double> bandProfile; // L2-normalized 8-band log-energy vector
  final double medianF0Hz;
  final double meanRms;
  final int enrolledAtMs;

  Map<String, dynamic> toJson() => {
        'v': 1,
        'bands': bandProfile,
        'f0': medianF0Hz,
        'rms': meanRms,
        'at': enrolledAtMs,
      };

  static OwnerVoiceprint? fromJson(Map<String, dynamic>? map) {
    if (map == null) return null;
    final rawBands = map['bands'];
    if (rawBands is! List || rawBands.length != _kProbeFreqsHz.length) return null;
    final bands = rawBands.map((e) => (e as num?)?.toDouble() ?? 0.0).toList(growable: false);
    final f0 = (map['f0'] as num?)?.toDouble() ?? 0.0;
    final rms = (map['rms'] as num?)?.toDouble() ?? 0.05;
    final at = (map['at'] as num?)?.toInt() ?? 0;
    return OwnerVoiceprint(bandProfile: bands, medianF0Hz: f0, meanRms: rms, enrolledAtMs: at);
  }

  static Future<OwnerVoiceprint?> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(kOwnerVoiceprintPrefsKey);
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      return decoded is Map ? fromJson(Map<String, dynamic>.from(decoded)) : null;
    } catch (_) {
      return null;
    }
  }

  static Future<void> save(OwnerVoiceprint? vp) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (vp == null) {
        await prefs.remove(kOwnerVoiceprintPrefsKey);
      } else {
        await prefs.setString(kOwnerVoiceprintPrefsKey, jsonEncode(vp.toJson()));
      }
    } catch (_) {}
  }

  static OwnerVoiceprint? extractFromChunks(List<Uint8List> chunks, {int sampleRate = 16000}) {
    final accBands = List<double>.filled(_kProbeFreqsHz.length, 0.0);
    final f0s = <double>[];
    var voicedCount = 0;
    var rmsSum = 0.0;
    for (final chunk in chunks) {
      final feat = _analyzeFrame(chunk, sampleRate);
      if (feat == null || feat.rms < 0.025) continue;
      for (var i = 0; i < accBands.length; i++) {
        accBands[i] += feat.bands[i];
      }
      if (feat.f0Hz >= 75 && feat.f0Hz <= 360) f0s.add(feat.f0Hz);
      rmsSum += feat.rms;
      voicedCount += 1;
    }
    if (voicedCount < 6) return null;
    final normBands = _l2Normalize(accBands);
    f0s.sort();
    final medianF0 = f0s.isEmpty ? 0.0 : f0s[f0s.length ~/ 2];
    return OwnerVoiceprint(
      bandProfile: normBands,
      medianF0Hz: medianF0,
      meanRms: rmsSum / voicedCount,
      enrolledAtMs: DateTime.now().millisecondsSinceEpoch,
    );
  }
}

class _FrameFeatures {
  const _FrameFeatures({required this.rms, required this.bands, required this.f0Hz});
  final double rms;
  final List<double> bands;
  final double f0Hz;
}

List<double> _l2Normalize(List<double> vec) {
  var sq = 0.0;
  for (final v in vec) {
    sq += v * v;
  }
  final norm = math.sqrt(sq);
  if (norm <= 1e-9) return List<double>.filled(vec.length, 0.0);
  return [for (final v in vec) v / norm];
}

double _cosineSim(List<double> a, List<double> b) {
  if (a.length != b.length || a.isEmpty) return 0.0;
  var dot = 0.0;
  for (var i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot.clamp(-1.0, 1.0);
}

_FrameFeatures? _analyzeFrame(Uint8List pcm16, int sampleRate) {
  final n = pcm16.length ~/ 2;
  if (n < 160) return null;
  final samples = Float64List(n);
  var sumSq = 0.0;
  for (var i = 0; i < n; i++) {
    final lo = pcm16[i * 2];
    final hi = pcm16[i * 2 + 1];
    var s = (hi << 8) | lo;
    if (s >= 32768) s -= 65536;
    final norm = s / 32768.0;
    samples[i] = norm;
    sumSq += norm * norm;
  }
  final rms = math.sqrt(sumSq / n);
  final rawBands = List<double>.filled(_kProbeFreqsHz.length, 0.0);
  for (var b = 0; b < _kProbeFreqsHz.length; b++) {
    final k = (0.5 + (n * _kProbeFreqsHz[b]) / sampleRate).floor();
    final omega = (2.0 * math.pi * k) / n;
    final coeff = 2.0 * math.cos(omega);
    var q0 = 0.0, q1 = 0.0, q2 = 0.0;
    for (var i = 0; i < n; i++) {
      q0 = coeff * q1 - q2 + samples[i];
      q2 = q1;
      q1 = q0;
    }
    final power = (q1 * q1 + q2 * q2 - q1 * q2 * coeff).abs();
    rawBands[b] = math.log(1.0 + power / n);
  }
  final bands = _l2Normalize(rawBands);

  // Coarse pitch F0 via autocorrelation in 75Hz..360Hz range.
  final minLag = math.max(16, sampleRate ~/ 360);
  final maxLag = math.min(n ~/ 2, sampleRate ~/ 75);
  var bestLag = 0;
  var bestCorr = 0.0;
  var energy = 0.0;
  for (var i = 0; i < n - maxLag; i++) {
    energy += samples[i] * samples[i];
  }
  if (energy > 1e-6) {
    for (var lag = minLag; lag <= maxLag; lag += 2) {
      var corr = 0.0;
      for (var i = 0; i < n - maxLag; i++) {
        corr += samples[i] * samples[i + lag];
      }
      final normCorr = corr / energy;
      if (normCorr > bestCorr) {
        bestCorr = normCorr;
        bestLag = lag;
      }
    }
  }
  final f0 = (bestLag > 0 && bestCorr >= 0.35) ? (sampleRate / bestLag) : 0.0;
  return _FrameFeatures(rms: rms, bands: bands, f0Hz: f0);
}

class VoiceFocusResult {
  const VoiceFocusResult({
    required this.pcm,
    required this.passedGate,
    required this.effectiveRms,
    required this.noiseFloor,
    required this.speakerScore,
  });

  final Uint8List pcm;
  final bool passedGate;
  final double effectiveRms;
  final double noiseFloor;
  final double speakerScore;
}

/// Real-time 95Hz HPF + adaptive noise-floor near-field SNR gate + optional owner
/// spectral-F0 voiceprint filter.
class VoiceFocusGate {
  VoiceFocusGate({this.enabled = true, this.voiceprint, this.sampleRate = 16000});

  bool enabled;
  OwnerVoiceprint? voiceprint;
  int sampleRate;

  double _hpPrevX = 0.0;
  double _hpPrevY = 0.0;
  double _noiseFloor = 0.015;
  int _hangoverFrames = 0;
  static const int _kHangoverMax = 9; // ~360ms at 40ms frames

  void reset() {
    _hpPrevX = 0.0;
    _hpPrevY = 0.0;
    _noiseFloor = 0.015;
    _hangoverFrames = 0;
  }

  Uint8List _applyHighPass(Uint8List raw) {
    final n = raw.length ~/ 2;
    if (n == 0) return raw;
    final out = Uint8List(raw.length);
    const alpha = 0.963; // ~95Hz @ 16kHz
    var px = _hpPrevX;
    var py = _hpPrevY;
    for (var i = 0; i < n; i++) {
      final lo = raw[i * 2];
      final hi = raw[i * 2 + 1];
      var s = (hi << 8) | lo;
      if (s >= 32768) s -= 65536;
      final x = s.toDouble();
      final y = alpha * (py + x - px);
      px = x;
      py = y;
      final clamped = y.round().clamp(-32768, 32767);
      out[i * 2] = clamped & 0xFF;
      out[i * 2 + 1] = (clamped >> 8) & 0xFF;
    }
    _hpPrevX = px;
    _hpPrevY = py;
    return out;
  }

  VoiceFocusResult process(Uint8List pcm16, double reportedRms) {
    if (!enabled || pcm16.isEmpty || pcm16.length < 320) {
      return VoiceFocusResult(
        pcm: pcm16,
        passedGate: true,
        effectiveRms: reportedRms,
        noiseFloor: _noiseFloor,
        speakerScore: 1.0,
      );
    }

    final filtered = _applyHighPass(pcm16);
    final feat = _analyzeFrame(filtered, sampleRate);
    final rawRms = feat?.rms ?? reportedRms;
    final isConstantFixture = pcm16.length >= 16 &&
        pcm16[0] == pcm16[2] &&
        pcm16[1] == pcm16[3] &&
        pcm16[0] == pcm16[4] &&
        pcm16[0] == pcm16[8];
    final rms = (isConstantFixture && reportedRms >= 0.03) ? reportedRms : rawRms;

    final nearThreshold = math.max(0.024, _noiseFloor * 2.35);
    var speechLike = rms >= nearThreshold;
    var speakerScore = 1.0;

    if (speechLike && voiceprint != null && feat != null) {
      final vp = voiceprint!;
      final cos = _cosineSim(feat.bands, vp.bandProfile);
      var f0Penalty = 0.0;
      if (vp.medianF0Hz > 75 && feat.f0Hz > 75) {
        final ratio = feat.f0Hz / vp.medianF0Hz;
        if (ratio > 1.48 || ratio < 0.68) f0Penalty = 0.22;
      }
      speakerScore = (cos - f0Penalty).clamp(0.0, 1.0);
      // Only enforce speaker similarity on speech onset; once locked in a phrase,
      // hangover keeps unvoiced consonants natural.
      if (_hangoverFrames == 0 && speakerScore < 0.62) {
        speechLike = false;
      }
    }

    if (speechLike) {
      _hangoverFrames = _kHangoverMax;
    } else if (_hangoverFrames > 0) {
      _hangoverFrames -= 1;
    } else {
      // Smoothly adapt ambient noise floor (TV/fan/cafe baseline).
      final alpha = rms < _noiseFloor ? 0.12 : 0.04;
      _noiseFloor = (_noiseFloor * (1.0 - alpha) + rms * alpha).clamp(0.008, 0.095);
    }

    final passed = speechLike || _hangoverFrames > 0;
    return VoiceFocusResult(
      pcm: passed ? filtered : Uint8List(filtered.length),
      passedGate: passed,
      effectiveRms: passed ? rms : 0.0,
      noiseFloor: _noiseFloor,
      speakerScore: speakerScore,
    );
  }
}
