import 'package:flutter/services.dart';

const String kDefaultMainAgentIcon = 'default';
const String kAppIconChannelName = 'herdr_chat_mobile/app_icon';

class PickedAvatarImage {
  const PickedAvatarImage({required this.bytes, required this.mime});
  final Uint8List bytes;
  final String mime;
}

class MainAgentIconPresetInfo {
  const MainAgentIconPresetInfo({
    required this.id,
    required this.label,
    required this.shortLabel,
    required this.description,
    required this.assetPath,
    required this.accentColor,
    required this.surfaceColor,
    required this.androidAlias,
    this.iosIconName,
  });

  final String id;
  final String label;
  final String shortLabel;
  final String description;
  final String assetPath;
  final Color accentColor;
  final Color surfaceColor;
  final String? iosIconName;
  final String androidAlias;
}

const List<MainAgentIconPresetInfo> kMainAgentIconPresets = [
  MainAgentIconPresetInfo(
    id: 'default',
    label: 'Emerald',
    shortLabel: 'EM',
    description: '시그니처 3/4 맨눈 에메랄드',
    assetPath: 'assets/branding/gonow-icon-1024.png',
    accentColor: Color(0xFF22A06B),
    surfaceColor: Color(0xFFB7EAD3),
    iosIconName: null,
    androidAlias: '.MainActivityDefault',
  ),
  MainAgentIconPresetInfo(
    id: 'agy',
    label: 'Focus',
    shortLabel: 'FC',
    description: '얇은 안경 집중 3/4 에디션',
    assetPath: 'assets/branding/gonow-icon-agy-1024.png',
    accentColor: Color(0xFF1F7A58),
    surfaceColor: Color(0xFFC6E6D6),
    iosIconName: 'AppIconAgy',
    androidAlias: '.MainActivityAgy',
  ),
  MainAgentIconPresetInfo(
    id: 'codex',
    label: 'Off-Duty',
    shortLabel: 'OD',
    description: '옷깃 안경 좌측 3/4 에디션',
    assetPath: 'assets/branding/gonow-icon-codex-1024.png',
    accentColor: Color(0xFF475569),
    surfaceColor: Color(0xFFCBD5E1),
    iosIconName: 'AppIconCodex',
    androidAlias: '.MainActivityCodex',
  ),
  MainAgentIconPresetInfo(
    id: 'claude',
    label: 'Cobalt',
    shortLabel: 'CB',
    description: '네이비 재킷 3/4 에디션',
    assetPath: 'assets/branding/gonow-icon-claude-1024.png',
    accentColor: Color(0xFF2563EB),
    surfaceColor: Color(0xFFBFDBFE),
    iosIconName: 'AppIconClaude',
    androidAlias: '.MainActivityClaude',
  ),
  MainAgentIconPresetInfo(
    id: 'omo',
    label: 'Vermilion',
    shortLabel: 'VM',
    description: '시그널 레드 칼라 3/4 에디션',
    assetPath: 'assets/branding/gonow-icon-omo-1024.png',
    accentColor: Color(0xFFD94A38),
    surfaceColor: Color(0xFFFBC9C2),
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

  Future<PickedAvatarImage?> pickAvatarImage() async {
    try {
      final res = await _channel.invokeMapMethod<String, dynamic>('pickAvatarImage');
      final bytes = res?['bytes'];
      if (bytes is Uint8List && bytes.length >= 12) {
        return PickedAvatarImage(bytes: bytes, mime: '${res?['mime'] ?? 'image/png'}');
      }
      return null;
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
