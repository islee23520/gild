import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'models.dart';

export 'demo_transport.dart';

abstract class HerdrTransport {
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery);
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body);
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile);
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine);
}

class HttpHerdrTransport implements HerdrTransport {
  HttpHerdrTransport({Duration timeout = const Duration(seconds: 15)}) : _timeout = timeout;
  final Duration _timeout;

  Uri _buildUri(GatewayProfile profile, String pathWithQuery) =>
      Uri.parse('${profile.cleanBaseUrl}$pathWithQuery');

  void _applyHeaders(HttpClientRequest req, GatewayProfile profile, {bool jsonBody = false}) {
    if (profile.token.trim().isNotEmpty) {
      req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${profile.token.trim()}');
    }
    if (jsonBody) req.headers.contentType = ContentType.json;
  }

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final client = HttpClient()..connectionTimeout = _timeout;
    try {
      final req = await client.getUrl(_buildUri(profile, pathWithQuery)).timeout(_timeout);
      _applyHeaders(req, profile);
      final res = await req.close().timeout(_timeout);
      final raw = await utf8.decoder.bind(res).join();
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw HttpException('HTTP ${res.statusCode}: $raw');
      }
      final decoded = jsonDecode(raw);
      return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'data': decoded};
    } finally {
      client.close(force: false);
    }
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    final client = HttpClient()..connectionTimeout = _timeout;
    try {
      final req = await client.postUrl(_buildUri(profile, path)).timeout(_timeout);
      _applyHeaders(req, profile, jsonBody: true);
      req.add(utf8.encode(jsonEncode(body)));
      final res = await req.close().timeout(_timeout);
      final raw = await utf8.decoder.bind(res).join();
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw HttpException('HTTP ${res.statusCode}: $raw');
      }
      final decoded = jsonDecode(raw);
      return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'ok': true};
    } finally {
      client.close(force: false);
    }
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile) async* {
    final client = HttpClient();
    try {
      final req = await client.getUrl(_buildUri(profile, '/api/events'));
      _applyHeaders(req, profile);
      final res = await req.close();
      if (res.statusCode != 200) return;
      await for (final line in utf8.decoder.bind(res).transform(const LineSplitter())) {
        if (line.startsWith('data:')) {
          final payload = line.substring(5).trim();
          if (payload.isNotEmpty) {
            final parsed = jsonDecode(payload);
            if (parsed is Map<String, dynamic>) yield parsed;
          }
        }
      }
    } catch (_) {
      return;
    } finally {
      client.close(force: true);
    }
  }

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) {
    final qp = <String, String>{
      'path': filePath,
      if (machine != null && machine.isNotEmpty) 'machine': machine,
      if (profile.token.trim().isNotEmpty) 'token': profile.token.trim(),
    };
    return Uri.parse('${profile.cleanBaseUrl}/api/image').replace(queryParameters: qp).toString();
  }
}
