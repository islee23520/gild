import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/services.dart';

class SecureStoreChannel {
  const SecureStoreChannel([MethodChannel? ch, this.allowInTest = false])
      : _ch = ch ?? const MethodChannel('herdr_chat_mobile/secure_store');
  final MethodChannel _ch;
  final bool allowInTest;

  bool get _skipNative {
    if (allowInTest) return false;
    if (kIsWeb) return true;
    try {
      return Platform.environment.containsKey('FLUTTER_TEST');
    } catch (_) {
      return false;
    }
  }

  Future<String?> read(String key) async {
    if (_skipNative) return null;
    try {
      return await _ch.invokeMethod<String>('read', {'key': key}).timeout(const Duration(seconds: 2));
    } catch (_) {
      return null;
    }
  }

  Future<bool> write(String key, String value) async {
    if (_skipNative) return false;
    try {
      return (await _ch.invokeMethod<bool>('write', {'key': key, 'value': value}).timeout(const Duration(seconds: 2))) ?? false;
    } catch (_) {
      return false;
    }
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
