import 'package:flutter/services.dart';

class AppUpdateProgress {
  const AppUpdateProgress({
    required this.percent,
    required this.receivedBytes,
    required this.totalBytes,
    required this.phase,
  });

  final int percent;
  final int receivedBytes;
  final int totalBytes;
  final String phase;
}

class AppUpdateResult {
  const AppUpdateResult({
    required this.ok,
    required this.status,
    this.message = '',
    this.error = '',
  });

  final bool ok;
  final String status;
  final String message;
  final String error;
}

class AppUpdaterBridge {
  AppUpdaterBridge([MethodChannel? ch])
      : _ch = ch ?? const MethodChannel('herdr_chat_mobile/app_updater');

  final MethodChannel _ch;

  void setProgressHandler(void Function(AppUpdateProgress p)? onProgress) {
    if (onProgress == null) {
      _ch.setMethodCallHandler(null);
      return;
    }
    _ch.setMethodCallHandler((call) async {
      if (call.method == 'onUpdateProgress' && call.arguments is Map) {
        final m = Map<String, dynamic>.from(call.arguments as Map);
        onProgress(AppUpdateProgress(
          percent: (m['percent'] as num?)?.toInt() ?? 0,
          receivedBytes: (m['receivedBytes'] as num?)?.toInt() ?? 0,
          totalBytes: (m['totalBytes'] as num?)?.toInt() ?? -1,
          phase: '${m['phase'] ?? 'downloading'}',
        ));
      }
    });
  }

  Future<AppUpdateResult> downloadAndInstall({
    required String url,
    String expectedSha256 = '',
  }) async {
    try {
      final raw = await _ch.invokeMethod<dynamic>('downloadAndInstall', {
        'url': url,
        'expectedSha256': expectedSha256,
      });
      if (raw is Map) {
        return AppUpdateResult(
          ok: raw['ok'] == true,
          status: '${raw['status'] ?? ''}',
          message: '${raw['message'] ?? ''}',
          error: '${raw['error'] ?? ''}',
        );
      }
      return const AppUpdateResult(ok: false, status: 'unsupported');
    } on MissingPluginException {
      return const AppUpdateResult(ok: false, status: 'unsupported');
    } catch (e) {
      return AppUpdateResult(ok: false, status: 'error', error: '$e');
    }
  }

  Future<AppUpdateResult> installPendingUpdate() async {
    try {
      final raw = await _ch.invokeMethod<dynamic>('installPendingUpdate');
      if (raw is Map) {
        return AppUpdateResult(
          ok: raw['ok'] == true,
          status: '${raw['status'] ?? ''}',
          message: '${raw['message'] ?? ''}',
          error: '${raw['error'] ?? ''}',
        );
      }
      return const AppUpdateResult(ok: false, status: 'no_pending');
    } catch (_) {
      return const AppUpdateResult(ok: false, status: 'no_pending');
    }
  }
}
