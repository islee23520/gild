import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'models.dart';

export 'demo_transport.dart';

abstract class HerdrTransport {
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery);
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body);
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''});
  Future<String?> refreshMediaTicket(GatewayProfile profile) async => null;
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine);
  void close() {}
}

class HttpHerdrTransport implements HerdrTransport {
  HttpHerdrTransport({Duration timeout = const Duration(seconds: 15)}) : _timeout = timeout;
  final Duration _timeout;
  HttpClient? _sharedClient;
  final Map<String, ({String ticket, int expiresAtMs})> _tickets = {};
  final Map<String, ({String etag, Map<String, dynamic> body})> _etagCache = {};

  HttpClient get _client => _sharedClient ??= (HttpClient()
    ..connectionTimeout = _timeout
    ..idleTimeout = const Duration(seconds: 30)
    ..maxConnectionsPerHost = 6);

  Uri _buildUri(GatewayProfile profile, String pathWithQuery) =>
      Uri.parse('${profile.cleanBaseUrl}$pathWithQuery');

  void _applyHeaders(HttpClientRequest req, GatewayProfile profile, {bool jsonBody = false, String deviceId = ''}) {
    if (profile.token.trim().isNotEmpty) {
      req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${profile.token.trim()}');
    }
    if (deviceId.trim().isNotEmpty) {
      req.headers.set('X-Gonow-Device-Id', deviceId.trim());
    }
    if (jsonBody) req.headers.contentType = ContentType.json;
  }

  void _resetClient() {
    _sharedClient?.close(force: true);
    _sharedClient = null;
  }

  bool _isStaleSocketError(Object err) {
    if (err is SocketException || err is HandshakeException || err is TimeoutException) return true;
    final msg = '$err';
    return err is HttpException && !msg.startsWith('HttpException: HTTP ');
  }

  Future<T> _withSocketRetry<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } catch (err) {
      if (!_isStaleSocketError(err)) rethrow;
      _resetClient();
      if (err is TimeoutException) rethrow;
      return await fn();
    }
  }

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) => _withSocketRetry(() async {
        final uri = _buildUri(profile, pathWithQuery);
        final cacheKey = '${profile.cleanBaseUrl}|$pathWithQuery';
        final cached = _etagCache[cacheKey];
        final req = await _client.getUrl(uri).timeout(_timeout);
        _applyHeaders(req, profile);
        if (cached != null) {
          req.headers.set(HttpHeaders.ifNoneMatchHeader, cached.etag);
        }
        final res = await req.close().timeout(_timeout);
        if (res.statusCode == HttpStatus.notModified && cached != null) {
          await res.drain<void>();
          return cached.body;
        }
        final raw = await utf8.decoder.bind(res).join().timeout(_timeout);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          throw HttpException('HTTP ${res.statusCode}: $raw');
        }
        final decoded = jsonDecode(raw);
        final map = decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'data': decoded};
        final etag = res.headers.value(HttpHeaders.etagHeader)?.trim() ?? '';
        if (etag.isNotEmpty) {
          _etagCache[cacheKey] = (etag: etag, body: map);
          if (_etagCache.length > 48) _etagCache.remove(_etagCache.keys.first);
        }
        return map;
      });

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) => _withSocketRetry(() async {
        final req = await _client.postUrl(_buildUri(profile, path)).timeout(_timeout);
        _applyHeaders(req, profile, jsonBody: true);
        req.add(utf8.encode(jsonEncode(body)));
        final res = await req.close().timeout(_timeout);
        final raw = await utf8.decoder.bind(res).join().timeout(_timeout);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          throw HttpException('HTTP ${res.statusCode}: $raw');
        }
        final decoded = jsonDecode(raw);
        return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'ok': true};
      });

  @override
  Future<String?> refreshMediaTicket(GatewayProfile profile) async {
    if (profile.token.trim().isEmpty) return null;
    final key = profile.cleanBaseUrl;
    final now = DateTime.now().millisecondsSinceEpoch;
    final cached = _tickets[key];
    if (cached != null && cached.expiresAtMs - now > 12_000) return cached.ticket;
    try {
      final res = await postJson(profile, '/api/auth/ticket', const {});
      final tkt = '${res['ticket'] ?? ''}'.trim();
      final exp = (res['expiresAt'] as num?)?.toInt() ?? (now + 55_000);
      if (tkt.isNotEmpty) {
        _tickets[key] = (ticket: tkt, expiresAtMs: exp);
        return tkt;
      }
    } catch (_) {}
    return cached != null && cached.expiresAtMs > now ? cached.ticket : null;
  }

  @override
  void close() {
    _sharedClient?.close(force: false);
    _sharedClient = null;
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) async* {
    final client = HttpClient();
    try {
      final path = deviceId.trim().isNotEmpty
          ? '/api/events?deviceId=${Uri.encodeQueryComponent(deviceId.trim())}'
          : '/api/events';
      final req = await client.getUrl(_buildUri(profile, path));
      _applyHeaders(req, profile, deviceId: deviceId);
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
    final now = DateTime.now().millisecondsSinceEpoch;
    final cached = _tickets[profile.cleanBaseUrl];
    final ticket = (cached != null && cached.expiresAtMs > now) ? cached.ticket : '';
    final qp = <String, String>{
      'path': filePath,
      if (machine != null && machine.isNotEmpty) 'machine': machine,
      if (ticket.isNotEmpty) 'ticket': ticket,
    };
    return Uri.parse('${profile.cleanBaseUrl}/api/image').replace(queryParameters: qp).toString();
  }
}
