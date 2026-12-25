import 'package:flutter/services.dart';

const String kDefaultMainAgentIcon = 'default';
const String kAppIconChannelName = 'herdr_chat_mobile/app_icon';

class MainAgentIconPresetInfo {
  const MainAgentIconPresetInfo({
    required this.id,
    required this.label,
    required this.shortLabel,
    required this.description,
    required this.accentColor,
    required this.surfaceColor,
    required this.androidAlias,
    this.iosIconName,
  });

  final String id;
  final String label;
  final String shortLabel;
  final String description;
  final Color accentColor;
  final Color surfaceColor;
  final String? iosIconName;
  final String androidAlias;
}

const List<MainAgentIconPresetInfo> kMainAgentIconPresets = [
  MainAgentIconPresetInfo(
    id: 'default',
    label: '기본',
    shortLabel: 'GN',
    description: '기본 GoNow 아이콘',
    accentColor: Color(0xFF7AA2F7),
    surfaceColor: Color(0xFF13192D),
    iosIconName: null,
    androidAlias: '.MainActivityDefault',
  ),
  MainAgentIconPresetInfo(
    id: 'agy',
    label: 'AGY',
    shortLabel: 'AG',
    description: 'Orbital prism 프리셋',
    accentColor: Color(0xFF5AC8FA),
    surfaceColor: Color(0xFF0F1D34),
    iosIconName: 'AppIconAgy',
    androidAlias: '.MainActivityAgy',
  ),
  MainAgentIconPresetInfo(
    id: 'codex',
    label: 'Codex',
    shortLabel: 'CX',
    description: 'Terminal prompt 프리셋',
    accentColor: Color(0xFF34D399),
    surfaceColor: Color(0xFF0C1F1A),
    iosIconName: 'AppIconCodex',
    androidAlias: '.MainActivityCodex',
  ),
  MainAgentIconPresetInfo(
    id: 'claude',
    label: 'Claude',
    shortLabel: 'CL',
    description: 'Warm starburst 프리셋',
    accentColor: Color(0xFFE87B4A),
    surfaceColor: Color(0xFF26130D),
    iosIconName: 'AppIconClaude',
    androidAlias: '.MainActivityClaude',
  ),
  MainAgentIconPresetInfo(
    id: 'omo',
    label: 'OmO',
    shortLabel: 'OM',
    description: 'Twin orbit 프리셋',
    accentColor: Color(0xFFA78BFA),
    surfaceColor: Color(0xFF1A1131),
    iosIconName: 'AppIconOmo',
    androidAlias: '.MainActivityOmo',
  ),
];

String normalizeMainAgentIconId(String? raw) {
  final key = (raw ?? '').trim().toLowerCase();
  for (final p in kMainAgentIconPresets) {
    if (p.id == key) return p.id;
  }
  return kDefaultMainAgentIcon;
}

MainAgentIconPresetInfo mainAgentIconPresetOf(String? raw) {
  final id = normalizeMainAgentIconId(raw);
  for (final p in kMainAgentIconPresets) {
    if (p.id == id) return p;
  }
  return kMainAgentIconPresets.first;
}

class AppIconSyncResult {
  const AppIconSyncResult({
    required this.ok,
    required this.supported,
    required this.applied,
    required this.deferred,
    required this.presetId,
    required this.message,
    this.error,
  });

  final bool ok;
  final bool supported;
  final bool applied;
  final bool deferred;
  final String presetId;
  final String message;
  final String? error;
}

class AppIconChannel {
  const AppIconChannel({MethodChannel? channel})
      : _channel = channel ?? const MethodChannel(kAppIconChannelName);

  final MethodChannel _channel;

  Future<bool> isSupported() async {
    try {
      return (await _channel.invokeMethod<bool>('isSupported')) ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  Future<String?> getCurrentIcon() async {
    try {
      final raw = await _channel.invokeMethod<String>('getCurrentIcon');
      return raw == null ? null : normalizeMainAgentIconId(raw);
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  Future<AppIconSyncResult> applyPreset(String presetId) async {
    final norm = normalizeMainAgentIconId(presetId);
    try {
      final res = await _channel.invokeMapMethod<String, dynamic>('setIcon', {'preset': norm});
      if (res == null) {
        return AppIconSyncResult(
          ok: true,
          supported: false,
          applied: false,
          deferred: false,
          presetId: norm,
          message: '앱 내 메인 에이전트 아이콘이 반영되었습니다.',
        );
      }
      final ok = res['ok'] == true;
      final supported = res['supported'] != false;
      final applied = res['applied'] == true;
      final deferred = res['deferred'] == true;
      final err = res['error']?.toString();
      final msg = !ok
          ? (err == 'unsupported' ? '이 기기는 홈 화면 앱 아이콘 변경을 지원하지 않습니다.' : '앱 아이콘 전환에 실패했습니다: ${err ?? 'unknown'}')
          : deferred
              ? '백그라운드로 전환되면 홈 화면 앱 아이콘이 안전하게 변경됩니다.'
              : '홈 화면 앱 아이콘이 즉시 반영되었습니다.';
      return AppIconSyncResult(
        ok: ok,
        supported: supported,
        applied: applied,
        deferred: deferred,
        presetId: normalizeMainAgentIconId(res['preset']?.toString() ?? norm),
        message: msg,
        error: err,
      );
    } on MissingPluginException {
      return AppIconSyncResult(
        ok: true,
        supported: false,
        applied: false,
        deferred: false,
        presetId: norm,
        message: '앱 내 메인 에이전트 아이콘이 반영되었습니다.',
      );
    } on PlatformException catch (e) {
      return AppIconSyncResult(
        ok: false,
        supported: false,
        applied: false,
        deferred: false,
        presetId: norm,
        message: '앱 아이콘 전환 오류: ${e.message ?? e.code}',
        error: e.message ?? e.code,
      );
    }
  }
}
