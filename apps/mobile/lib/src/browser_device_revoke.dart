enum AuthDeviceClientType {
  browser,
  mobile,
  desktop,
  host,
  unknown,
}

final RegExp _hostDeviceNameRe = RegExp(
  r'\b(?:gild-host|gildd|gonowd|herdr-host|hc-host|host|daemon|cli|agent)\b',
  caseSensitive: false,
);

final RegExp _mobileAppNameRe = RegExp(
  r'\b(?:gild\s+(?:ios|ipados|android|mobile)|herdr\s+(?:ios|android|mobile)|iphone|ipad|android\s+app|ios\s+app)\b',
  caseSensitive: false,
);

final RegExp _desktopAppNameRe = RegExp(
  r'\b(?:gild\s+desktop|herdr[- ]app|herdr\s+desktop|desktop\s+app|electron)\b',
  caseSensitive: false,
);

final RegExp _ambiguousEmbeddedNameRe = RegExp(
  r'\b(?:mobile\s+device|my\s+laptop|device|laptop|workstation|native\s+app|desktop|personal\s+pc)\b',
  caseSensitive: false,
);

const String _browserQual =
    r'(?:macos|os\s+x|windows(?:\s+\d+)?|linux|ubuntu|fedora|arch|chrome\s*os|ios|ipados|android|web|chrome|google\s+chrome|safari|mobile\s+safari|firefox|mozilla\s+firefox|edge|microsoft\s+edge|brave|arc|opera|vivaldi|chromium|samsung\s+internet|whale)';

final List<RegExp> _strictBrowserNameRes = <RegExp>[
  RegExp('^gild\\s+web\\s+console(?:\\s*\\($_browserQual(?:\\s*/\\s*$_browserQual)?\\))?\$', caseSensitive: false),
  RegExp('^web\\s+console(?:\\s*\\($_browserQual(?:\\s*/\\s*$_browserQual)?\\))?\$', caseSensitive: false),
  RegExp(
    '^(?:chrome|google\\s+chrome|safari|mobile\\s+safari|firefox|mozilla\\s+firefox|edge|microsoft\\s+edge|brave|arc|opera|vivaldi|chromium|samsung\\s+internet|whale)(?:\\s+(?:browser|web))?(?:\\s+on\\s+$_browserQual|\\s*\\($_browserQual\\))?\$',
    caseSensitive: false,
  ),
];

AuthDeviceClientType classifyDeviceClient(Map<String, dynamic> device) {
  final kind = '${device['kind'] ?? ''}'.trim().toLowerCase();
  if (kind == 'host') return AuthDeviceClientType.host;
  if (kind != 'client') return AuthDeviceClientType.unknown;

  final declaredType = '${device['clientType'] ?? ''}'.trim().toLowerCase();
  if (declaredType.isNotEmpty && declaredType != 'browser') {
    switch (declaredType) {
      case 'mobile':
        return AuthDeviceClientType.mobile;
      case 'desktop':
        return AuthDeviceClientType.desktop;
      case 'host':
        return AuthDeviceClientType.host;
      default:
        return AuthDeviceClientType.unknown;
    }
  }
  final rawIsBrowser = device['isBrowser'];
  if (rawIsBrowser == true) return AuthDeviceClientType.browser;
  if (rawIsBrowser != null) return AuthDeviceClientType.unknown;

  final name = '${device['deviceName'] ?? ''}'.trim();
  if (name.isEmpty) return AuthDeviceClientType.unknown;
  if (_hostDeviceNameRe.hasMatch(name)) return AuthDeviceClientType.host;
  if (_mobileAppNameRe.hasMatch(name)) return AuthDeviceClientType.mobile;
  if (_desktopAppNameRe.hasMatch(name)) return AuthDeviceClientType.desktop;
  if (_ambiguousEmbeddedNameRe.hasMatch(name)) return AuthDeviceClientType.unknown;
  for (final re in _strictBrowserNameRes) {
    if (re.hasMatch(name)) return AuthDeviceClientType.browser;
  }
  return AuthDeviceClientType.unknown;
}

bool isOwnedByAccount(Map<String, dynamic> device, {String? ownerLogin}) {
  final wantOwner = (ownerLogin ?? '').trim().toLowerCase();
  if (wantOwner.isEmpty || wantOwner == '__local__') return false;
  final devLogin = '${device['login'] ?? ''}'.trim().toLowerCase();
  return devLogin.isNotEmpty && devLogin == wantOwner;
}

bool isStrictBrowserDevice(Map<String, dynamic> device, {String? ownerLogin}) {
  if (device['isBrowser'] == false) return false;
  if (!isOwnedByAccount(device, ownerLogin: ownerLogin)) return false;
  return classifyDeviceClient(device) == AuthDeviceClientType.browser;
}

String deviceClientTypeLabel(AuthDeviceClientType type) {
  switch (type) {
    case AuthDeviceClientType.browser:
      return '웹 브라우저';
    case AuthDeviceClientType.mobile:
      return '모바일 앱';
    case AuthDeviceClientType.desktop:
      return '데스크톱 앱';
    case AuthDeviceClientType.host:
      return '호스트';
    case AuthDeviceClientType.unknown:
      return '식별 불명 기기';
  }
}

String formatDeviceLastUsed(String? iso, {DateTime? now}) {
  final raw = (iso ?? '').trim();
  if (raw.isEmpty) return '기록 없음';
  final parsed = DateTime.tryParse(raw)?.toLocal();
  if (parsed == null) return '기록 없음';
  final ref = (now ?? DateTime.now()).toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  final stamp = '${parsed.year}-${two(parsed.month)}-${two(parsed.day)} ${two(parsed.hour)}:${two(parsed.minute)}';
  final diff = ref.difference(parsed);
  if (diff.isNegative || diff.inSeconds < 60) return '방금 전 ($stamp)';
  if (diff.inMinutes < 60) return '${diff.inMinutes}분 전 ($stamp)';
  if (diff.inHours < 24) return '${diff.inHours}시간 전 ($stamp)';
  if (diff.inDays < 7) return '${diff.inDays}일 전 ($stamp)';
  return stamp;
}

class BrowserRevokeFailure {
  const BrowserRevokeFailure({
    required this.id,
    required this.deviceName,
    required this.error,
  });

  final String id;
  final String deviceName;
  final String error;
}

class BrowserRevokeBatchResult {
  const BrowserRevokeBatchResult({
    required this.attemptedCount,
    required this.succeededIds,
    required this.failed,
    required this.revokedCurrent,
  });

  final int attemptedCount;
  final List<String> succeededIds;
  final List<BrowserRevokeFailure> failed;
  final bool revokedCurrent;

  bool get hasFailures => failed.isNotEmpty;
  bool get allSucceeded => attemptedCount > 0 && failed.isEmpty;
  bool get isPartialFailure => succeededIds.isNotEmpty && failed.isNotEmpty;
}

Future<BrowserRevokeBatchResult> revokeBrowserDevicesBatch({
  required List<Map<String, dynamic>> targets,
  required Future<bool> Function(String id) revokeFn,
  String? ownerLogin,
}) async {
  final eligible = targets.where((d) => isStrictBrowserDevice(d, ownerLogin: ownerLogin)).toList();
  // Always revoke non-current browsers first and defer current device to last so self-revocation
  // cannot invalidate auth mid-batch and fail remaining targets.
  final ordered = <Map<String, dynamic>>[
    ...eligible.where((d) => d['current'] != true),
    ...eligible.where((d) => d['current'] == true),
  ];
  final succeededIds = <String>[];
  final failed = <BrowserRevokeFailure>[];
  var revokedCurrent = false;

  for (final dev in ordered) {
    final id = '${dev['id'] ?? ''}'.trim();
    final name = '${dev['deviceName'] ?? 'Web Console'}'.trim();
    if (id.isEmpty) {
      failed.add(BrowserRevokeFailure(id: id, deviceName: name, error: 'missing_device_id'));
      continue;
    }
    try {
      final ok = await revokeFn(id);
      if (ok) {
        succeededIds.add(id);
        if (dev['current'] == true) revokedCurrent = true;
      } else {
        failed.add(BrowserRevokeFailure(id: id, deviceName: name, error: 'revoke_rejected'));
      }
    } catch (err) {
      failed.add(BrowserRevokeFailure(id: id, deviceName: name, error: '$err'));
    }
  }

  return BrowserRevokeBatchResult(
    attemptedCount: ordered.length,
    succeededIds: succeededIds,
    failed: failed,
    revokedCurrent: revokedCurrent,
  );
}
