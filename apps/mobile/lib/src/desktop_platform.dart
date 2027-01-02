import 'dart:io' show Platform, Process;
import 'package:flutter/foundation.dart' show kIsWeb, visibleForTesting;

@visibleForTesting
bool? debugOverrideDesktopHost;

@visibleForTesting
bool? debugOverrideEmbeddedWebViewSupported;

bool get _isFlutterTest {
  if (kIsWeb) return false;
  try {
    return Platform.environment.containsKey('FLUTTER_TEST');
  } catch (_) {
    return false;
  }
}

/// True when running as a native Desktop app on macOS, Linux, or Windows.
/// Returns false under `flutter test` unless explicitly overridden via
/// [debugOverrideDesktopHost] so existing mobile widget tests keep mobile defaults.
bool get isDesktopHost {
  if (debugOverrideDesktopHost != null) return debugOverrideDesktopHost!;
  if (kIsWeb || _isFlutterTest) return false;
  try {
    return Platform.isMacOS || Platform.isLinux || Platform.isWindows;
  } catch (_) {
    return false;
  }
}

/// True when the current OS provides a native `webview_flutter` implementation.
/// iOS, Android, and macOS (`webview_flutter_wkwebview`) support embedded WebViews;
/// Linux and Windows fall back cleanly to native Flutter views / OS browser.
bool get isEmbeddedWebViewSupported {
  if (debugOverrideEmbeddedWebViewSupported != null) {
    return debugOverrideEmbeddedWebViewSupported!;
  }
  if (kIsWeb) return false;
  try {
    return Platform.isIOS || Platform.isAndroid || Platform.isMacOS;
  } catch (_) {
    return false;
  }
}

String desktopDeviceLabel() {
  if (kIsWeb) return 'Gild Web';
  try {
    if (Platform.isMacOS) return 'Gild macOS';
    if (Platform.isLinux) return 'Gild Linux';
    if (Platform.isWindows) return 'Gild Windows';
    if (Platform.isAndroid) return 'Gild Android';
    if (Platform.isIOS) return 'Gild iOS';
  } catch (_) {}
  return 'Gild';
}

bool isSafeExternalHttpUrl(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return false;
  if (trimmed.contains(RegExp(r'[\r\n\x00]'))) return false;
  final uri = Uri.tryParse(trimmed);
  if (uri == null || !uri.hasScheme || uri.host.isEmpty) return false;
  final scheme = uri.scheme.toLowerCase();
  return scheme == 'http' || scheme == 'https';
}

/// Opens an `http(s)` URL in the host OS default browser on Desktop.
Future<bool> openExternalDesktopUrl(
  String url, {
  Future<int> Function(String executable, List<String> args)? runner,
}) async {
  if (!isSafeExternalHttpUrl(url)) return false;
  final run = runner ??
      (String exe, List<String> args) async {
        final res = await Process.run(exe, args);
        return res.exitCode;
      };
  try {
    if (Platform.isMacOS) {
      return (await run('open', [url])) == 0;
    }
    if (Platform.isLinux) {
      return (await run('xdg-open', [url])) == 0;
    }
    if (Platform.isWindows) {
      return (await run('cmd', ['/c', 'start', '', url])) == 0;
    }
  } catch (_) {}
  return false;
}
