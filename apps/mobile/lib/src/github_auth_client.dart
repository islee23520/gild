import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'api_client.dart';
import 'desktop_platform.dart';
import 'models.dart';

const MethodChannel _launcherChannel = MethodChannel('herdr_chat_mobile/launcher');

bool isTransientNetworkError(Object err) {
  if (err is SocketException || err is HandshakeException || err is TimeoutException || err is TlsException) {
    return true;
  }
  final msg = '$err'.toLowerCase();
  return msg.contains('socketexception') ||
      msg.contains('connection abort') ||
      msg.contains('connection closed') ||
      msg.contains('broken pipe') ||
      msg.contains('failed host lookup') ||
      msg.contains('timed out');
}

Map<String, dynamic> _extractErrorMap(Object err) {
  final transient = isTransientNetworkError(err);
  final msg = '$err';
  final idx = msg.indexOf('{');
  if (idx >= 0) {
    try {
      final parsed = jsonDecode(msg.substring(idx));
      if (parsed is Map<String, dynamic>) return {'ok': false, 'transient': transient, ...parsed};
    } catch (_) {}
  }
  return {'ok': false, 'transient': transient, 'error': msg};
}

String buildDeviceVerificationUri(String verificationUri, String? userCode, {String? verificationUriComplete}) {
  final complete = (verificationUriComplete ?? '').trim();
  if (complete.startsWith('https://') || complete.startsWith('http://')) return complete;
  final base = verificationUri.trim().isEmpty ? 'https://github.com/login/device' : verificationUri.trim();
  final code = (userCode ?? '').trim();
  if (code.isEmpty) return base;
  final parsed = Uri.tryParse(base);
  if (parsed == null) return '$base?user_code=${Uri.encodeQueryComponent(code)}';
  final qp = Map<String, String>.from(parsed.queryParameters);
  qp['user_code'] = code;
  return parsed.replace(queryParameters: qp).toString();
}

Future<String?> verifyGatewayAccess(HerdrTransport transport, GatewayProfile profile) async {
  final health = await transport.getJson(profile, '/api/health');
  if (health['authRequired'] == true && health['authorized'] != true) {
    return health['githubAuthEnabled'] == true
        ? 'GitHub 로그인이 필요합니다. 아래 "GitHub 로그인" 버튼을 눌러 인증하세요.'
        : 'Bearer Token 인증이 필요합니다 (401).';
  }
  return null;
}

class GithubAuthClient {
  GithubAuthClient(this.transport, {Future<bool> Function(String url)? urlOpener})
      : _urlOpener = urlOpener ?? _defaultOpenUrl;

  final HerdrTransport transport;
  final Future<bool> Function(String url) _urlOpener;

  static Future<bool> _defaultOpenUrl(String url) async {
    if (isDesktopHost) {
      return openExternalDesktopUrl(url);
    }
    try {
      final ok = await _launcherChannel.invokeMethod<bool>('openUrl', <String, dynamic>{'url': url});
      return ok == true;
    } catch (_) {
      return false;
    }
  }

  static String defaultDeviceName() {
    if (isDesktopHost) return desktopDeviceLabel();
    if (Platform.isAndroid) return 'Gild Android';
    if (Platform.isIOS) return 'Gild iOS';
    return 'Gild Mobile';
  }

  Future<bool> openExternalUrl(String url) => _urlOpener(url);

  Future<Map<String, dynamic>> getAuthInfo(GatewayProfile profile) async {
    try {
      return await transport.getJson(profile, '/api/auth/info');
    } catch (err) {
      return _extractErrorMap(err);
    }
  }

  Future<Map<String, dynamic>> startDeviceFlow(GatewayProfile profile, {String? deviceName}) async {
    try {
      return await transport.postJson(profile, '/api/auth/github/start', <String, dynamic>{
        'deviceName': (deviceName == null || deviceName.trim().isEmpty) ? defaultDeviceName() : deviceName.trim(),
      });
    } catch (err) {
      return _extractErrorMap(err);
    }
  }

  Future<Map<String, dynamic>> pollDeviceFlow(
    GatewayProfile profile, {
    required String flowId,
    required String verifier,
    String? deviceName,
  }) async {
    try {
      return await transport.postJson(profile, '/api/auth/github/poll', <String, dynamic>{
        'flowId': flowId,
        'verifier': verifier,
        'deviceName': (deviceName == null || deviceName.trim().isEmpty) ? defaultDeviceName() : deviceName.trim(),
      });
    } catch (err) {
      return _extractErrorMap(err);
    }
  }

  Future<AuthDevicesSnapshot> listDevicesSnapshot(GatewayProfile profile) async {
    final res = await transport.getJson(profile, '/api/auth/devices');
    return AuthDevicesSnapshot(
      devices: asListVal(res['devices']),
      accountLogin: '${res['accountLogin'] ?? ''}'.trim().toLowerCase(),
    );
  }

  Future<List<Map<String, dynamic>>> listDevices(GatewayProfile profile) async {
    final snap = await listDevicesSnapshot(profile);
    return snap.devices;
  }

  Future<bool> revokeDevice(GatewayProfile profile, String id, {String? scope}) async {
    final body = <String, dynamic>{'id': id};
    if (scope != null && scope.trim().isNotEmpty) body['scope'] = scope.trim();
    final res = await transport.postJson(profile, '/api/auth/devices/revoke', body);
    return res['ok'] == true;
  }

  Future<bool> logout(GatewayProfile profile) async {
    final res = await transport.postJson(profile, '/api/auth/logout', const <String, dynamic>{});
    return res['ok'] == true;
  }
}

class AuthDevicesSnapshot {
  const AuthDevicesSnapshot({
    required this.devices,
    required this.accountLogin,
  });

  final List<Map<String, dynamic>> devices;
  final String accountLogin;
}
