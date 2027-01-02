import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/services.dart';
import 'desktop_platform.dart';

class SecureStoreChannel {
  const SecureStoreChannel([MethodChannel? ch, this.allowInTest = false])
      : _ch = ch ?? const MethodChannel('herdr_chat_mobile/secure_store');
  final MethodChannel _ch;
  final bool allowInTest;

  bool get _skipNative {
    if (allowInTest) return false;
    if (kIsWeb || isDesktopHost) return true;
    try {
      return Platform.environment.containsKey('FLUTTER_TEST');
    } catch (_) {
      return false;
    }
  }

  Future<String?> read(String key) async {
    if (_skipNative) return null;
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        return await _ch.invokeMethod<String>('read', {'key': key}).timeout(const Duration(seconds: 2));
      } on MissingPluginException {
        if (attempt < 2) await Future<void>.delayed(const Duration(milliseconds: 120));
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  Future<bool> write(String key, String value) async {
    if (_skipNative) return false;
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        return (await _ch.invokeMethod<bool>('write', {'key': key, 'value': value}).timeout(const Duration(seconds: 2))) ?? false;
      } on MissingPluginException {
        if (attempt < 2) await Future<void>.delayed(const Duration(milliseconds: 120));
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  Future<bool> delete(String key) async {
    if (_skipNative) return false;
    try {
      return (await _ch.invokeMethod<bool>('delete', {'key': key}).timeout(const Duration(seconds: 2))) ?? false;
    } catch (_) {
      return false;
    }
  }
}
