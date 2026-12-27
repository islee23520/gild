import 'dart:async';
import 'dart:collection';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import 'e2ee_v2.dart';
import 'models.dart';

/// Result returned by a chunked media fetcher over an authenticated E2EE v2 channel.
class E2eeMediaFetchResult {
  const E2eeMediaFetchResult({
    this.cipher,
    this.chunks = const <E2eeEnvelope>[],
    this.directBytes,
    this.expectedSha256Hex,
  });

  final E2eeSessionCipher? cipher;
  final List<E2eeEnvelope> chunks;
  final Uint8List? directBytes;
  final String? expectedSha256Hex;
}

typedef MediaChunkFetcher = Future<E2eeMediaFetchResult> Function(
  GatewayProfile profile,
  String pathWithQuery,
);

/// Bounded in-memory LRU cache for decrypted `gonow-e2ee-v2` media bytes.
///
/// Guarantees:
/// - Zero disk writes of decrypted images (RAM only).
/// - Strict `openMediaChunk` AEAD + `chunkIndex`/`totalChunks`/`isFinal` validation.
/// - Enforces max 64 KiB per chunk and max 8 MiB per media object.
class MediaE2eeCache {
  MediaE2eeCache({
    this.maxEntries = 48,
    this.maxTotalBytes = 24 * 1024 * 1024,
    this.defaultFetcher,
  })  : assert(maxEntries > 0),
        assert(maxTotalBytes > 0);

  final int maxEntries;
  final int maxTotalBytes;
  final MediaChunkFetcher? defaultFetcher;

  final LinkedHashMap<String, Uint8List> _lru = LinkedHashMap<String, Uint8List>();
  final Map<String, Future<Uint8List>> _inFlight = <String, Future<Uint8List>>{};

  int _totalBytes = 0;
  int _hitCount = 0;
  int _missCount = 0;
  int _evictionCount = 0;

  int get entryCount => _lru.length;
  int get totalBytes => _totalBytes;
  int get hitCount => _hitCount;
  int get missCount => _missCount;
  int get evictionCount => _evictionCount;
  bool containsKey(String key) => _lru.containsKey(key);

  /// Builds a stable cache key for a media path without leaking credentials.
  static String buildCacheKey(GatewayProfile profile, String pathWithQuery) =>
      '${profile.cleanBaseUrl}|$pathWithQuery';

  /// Reads cached decrypted bytes and promotes [cacheKey] to most-recently-used.
  Uint8List? getCached(String cacheKey) {
    final existing = _lru.remove(cacheKey);
    if (existing == null) return null;
    _lru[cacheKey] = existing;
    _hitCount += 1;
    return existing;
  }

  /// Inserts [bytes] into the bounded in-memory LRU cache, evicting oldest entries as needed.
  void put(String cacheKey, Uint8List bytes) {
    if (bytes.length > kE2eeMaxMediaTotalBytes) {
      throw const E2eeV2Exception('media_limit_exceeded', 'Media exceeds 8 MiB limit');
    }
    final prev = _lru.remove(cacheKey);
    if (prev != null) {
      _totalBytes -= prev.length;
    }
    if (bytes.length <= maxTotalBytes) {
      _lru[cacheKey] = bytes;
      _totalBytes += bytes.length;
      _evictIfNeeded();
    }
  }

  void _evictIfNeeded() {
    while (_lru.length > maxEntries || _totalBytes > maxTotalBytes) {
      if (_lru.isEmpty) break;
      final oldestKey = _lru.keys.first;
      final removed = _lru.remove(oldestKey);
      if (removed != null) {
        _totalBytes -= removed.length;
        _evictionCount += 1;
      }
    }
  }

  void evict(String cacheKey, {bool zeroize = false}) {
    final removed = _lru.remove(cacheKey);
    if (removed != null) {
      _totalBytes -= removed.length;
      if (zeroize) zeroizeBytes(removed);
    }
  }

  void clear() {
    _lru.clear();
    _totalBytes = 0;
  }

  void zeroizeAndClear() {
    for (final buf in _lru.values) {
      zeroizeBytes(buf);
    }
    _lru.clear();
    _totalBytes = 0;
  }

  /// Decrypts and validates a complete sequence of `media_chunk` envelopes.
  static Future<Uint8List> decryptAndReassembleChunks({
    required E2eeSessionCipher cipher,
    required List<E2eeEnvelope> chunks,
    E2eeDirection expectedDir = E2eeDirection.h2c,
    String? expectedSha256Hex,
    bool Function()? isRevoked,
  }) async {
    if (chunks.isEmpty) {
      throw const E2eeV2Exception('invalid_media_chunk', 'Empty media chunk sequence');
    }
    final first = chunks.first;
    final totalChunks = first.totalChunks;
    if (totalChunks == null || totalChunks <= 0) {
      throw const E2eeV2Exception('invalid_media_chunk', 'Invalid totalChunks metadata');
    }
    final maxAllowedChunks =
        (kE2eeMaxMediaTotalBytes + kE2eeMaxMediaChunkBytes - 1) ~/ kE2eeMaxMediaChunkBytes;
    if (totalChunks > maxAllowedChunks) {
      throw const E2eeV2Exception('media_limit_exceeded', 'totalChunks exceeds 8 MiB limit');
    }
    if (chunks.length != totalChunks) {
      throw E2eeV2Exception(
        'invalid_media_chunk',
        'Truncated or extra media chunks: got ${chunks.length}, expected $totalChunks',
      );
    }

    final expectedStreamId = first.streamId;
    final parts = List<Uint8List?>.filled(totalChunks, null);
    var totalDecodedBytes = 0;
    var sawFinal = false;

    for (final env in chunks) {
      if (env.kind != E2eeFrameKind.mediaChunk) {
        throw E2eeV2Exception('invalid_media_chunk', 'Expected media_chunk, got ${env.kind.wireName}');
      }
      if (env.streamId != expectedStreamId) {
        throw const E2eeV2Exception('invalid_media_chunk', 'Mismatched streamId across media chunks');
      }
      if (env.totalChunks != totalChunks) {
        throw const E2eeV2Exception('invalid_media_chunk', 'Mismatched totalChunks across media chunks');
      }
      final idx = env.chunkIndex;
      if (idx == null || idx < 0 || idx >= totalChunks) {
        throw const E2eeV2Exception('invalid_media_chunk', 'Chunk index out of bounds');
      }
      if (parts[idx] != null) {
        throw E2eeV2Exception('invalid_media_chunk', 'Duplicate chunkIndex: $idx');
      }

      // Decrypt & authenticate chunk with full mediaAad (chunkIndex, totalChunks, isFinal).
      final plain = await cipher.openMediaChunk(
        expectedDir: expectedDir,
        envelope: env,
        isRevoked: isRevoked,
      );
      totalDecodedBytes += plain.length;
      if (totalDecodedBytes > kE2eeMaxMediaTotalBytes) {
        throw const E2eeV2Exception('media_limit_exceeded', 'Reassembled media exceeds 8 MiB limit');
      }
      if (env.isFinal == true) {
        sawFinal = true;
      }
      parts[idx] = plain;
    }

    if (!sawFinal) {
      throw const E2eeV2Exception('invalid_media_chunk', 'Missing final media chunk');
    }

    final assembled = Uint8List(totalDecodedBytes);
    var offset = 0;
    for (var i = 0; i < totalChunks; i++) {
      final chunk = parts[i];
      if (chunk == null) {
        throw E2eeV2Exception('invalid_media_chunk', 'Missing media chunk index $i');
      }
      assembled.setRange(offset, offset + chunk.length, chunk);
      offset += chunk.length;
    }

    if (expectedSha256Hex != null && expectedSha256Hex.trim().isNotEmpty) {
      final actual = await sha256Hex(assembled);
      if (actual != expectedSha256Hex.trim().toLowerCase()) {
        throw const E2eeV2Exception('auth_failed', 'Decrypted media SHA-256 mismatch');
      }
    }
    return assembled;
  }

  /// Fetches (or returns cached) decrypted media bytes strictly in memory.
  Future<Uint8List> loadMedia({
    required GatewayProfile profile,
    required String pathWithQuery,
    String? cacheKey,
    MediaChunkFetcher? fetcher,
    bool Function()? isRevoked,
  }) async {
    final key = cacheKey ?? buildCacheKey(profile, pathWithQuery);
    final cached = getCached(key);
    if (cached != null) return cached;

    final existingInFlight = _inFlight[key];
    if (existingInFlight != null) return existingInFlight;

    final effFetcher = fetcher ?? defaultFetcher;
    if (effFetcher == null) {
      throw const E2eeV2Exception('e2ee_required', 'No E2EE media chunk fetcher configured');
    }
    _missCount += 1;

    final future = () async {
      final result = await effFetcher(profile, pathWithQuery);
      final Uint8List bytes;
      if (result.chunks.isNotEmpty) {
        final cipher = result.cipher;
        if (cipher == null) {
          throw const E2eeV2Exception('e2ee_required', 'Missing E2EE cipher for media chunks');
        }
        bytes = await decryptAndReassembleChunks(
          cipher: cipher,
          chunks: result.chunks,
          expectedSha256Hex: result.expectedSha256Hex,
          isRevoked: isRevoked,
        );
      } else if (result.directBytes != null) {
        if (result.directBytes!.length > kE2eeMaxMediaTotalBytes) {
          throw const E2eeV2Exception('media_limit_exceeded', 'Media exceeds 8 MiB limit');
        }
        bytes = result.directBytes!;
      } else {
        throw const E2eeV2Exception('invalid_media_chunk', 'Empty media response');
      }
      put(key, bytes);
      return bytes;
    }();

    _inFlight[key] = future;
    try {
      return await future;
    } finally {
      if (identical(_inFlight[key], future)) {
        _inFlight.remove(key);
      }
    }
  }
}

/// Safe widget that decrypts chunked `gonow-e2ee-v2` media into RAM via [MediaE2eeCache]
/// and displays it exclusively with [Image.memory], catching tampered/corrupt chunks cleanly.
class E2eeMemoryImage extends StatefulWidget {
  const E2eeMemoryImage({
    super.key,
    required this.cache,
    required this.profile,
    required this.pathWithQuery,
    this.cacheKey,
    this.fetcher,
    this.fit = BoxFit.contain,
    this.width,
    this.height,
    this.gaplessPlayback = true,
    this.loadingBuilder,
    this.errorBuilder,
  });

  final MediaE2eeCache cache;
  final GatewayProfile profile;
  final String pathWithQuery;
  final String? cacheKey;
  final MediaChunkFetcher? fetcher;
  final BoxFit fit;
  final double? width;
  final double? height;
  final bool gaplessPlayback;
  final Widget Function(BuildContext context)? loadingBuilder;
  final Widget Function(BuildContext context, Object error)? errorBuilder;

  @override
  State<E2eeMemoryImage> createState() => _E2eeMemoryImageState();
}

class _E2eeMemoryImageState extends State<E2eeMemoryImage> {
  Uint8List? _bytes;
  Object? _error;
  bool _loading = false;
  int _loadSeq = 0;

  String get _effectiveKey =>
      widget.cacheKey ?? MediaE2eeCache.buildCacheKey(widget.profile, widget.pathWithQuery);

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant E2eeMemoryImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    final oldKey = oldWidget.cacheKey ??
        MediaE2eeCache.buildCacheKey(oldWidget.profile, oldWidget.pathWithQuery);
    if (oldKey != _effectiveKey ||
        oldWidget.cache != widget.cache ||
        oldWidget.fetcher != widget.fetcher) {
      _load();
    }
  }

  void _load() {
    final seq = ++_loadSeq;
    final cached = widget.cache.getCached(_effectiveKey);
    if (cached != null) {
      _bytes = cached;
      _error = null;
      _loading = false;
      return;
    }
    _bytes = null;
    _error = null;
    _loading = true;
    widget.cache
        .loadMedia(
          profile: widget.profile,
          pathWithQuery: widget.pathWithQuery,
          cacheKey: _effectiveKey,
          fetcher: widget.fetcher,
        )
        .then((decoded) {
      if (!mounted || seq != _loadSeq) return;
      setState(() {
        _bytes = decoded;
        _error = null;
        _loading = false;
      });
    }).catchError((Object err, StackTrace _) {
      if (!mounted || seq != _loadSeq) return;
      setState(() {
        _bytes = null;
        _error = err;
        _loading = false;
      });
    });
  }

  Widget _buildErrorPlaceholder(BuildContext context, Object error) {
    if (widget.errorBuilder != null) {
      return widget.errorBuilder!(context, error);
    }
    return Container(
      key: const Key('e2ee-image-error-placeholder'),
      width: widget.width,
      height: widget.height,
      alignment: Alignment.center,
      padding: const EdgeInsets.all(8),
      child: const Column(
        mainAxisSize: MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Icon(Icons.broken_image_outlined, size: 20),
          SizedBox(height: 4),
          Text(
            '암호화 이미지 검증 실패',
            textAlign: TextAlign.center,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 10),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final err = _error;
    if (err != null) {
      return _buildErrorPlaceholder(context, err);
    }
    final data = _bytes;
    if (data != null && data.isNotEmpty) {
      return Image.memory(
        data,
        width: widget.width,
        height: widget.height,
        fit: widget.fit,
        gaplessPlayback: widget.gaplessPlayback,
        errorBuilder: (ctx, decodeErr, _) => _buildErrorPlaceholder(ctx, decodeErr),
      );
    }
    if (_loading) {
      if (widget.loadingBuilder != null) {
        return widget.loadingBuilder!(context);
      }
      return SizedBox(
        width: widget.width,
        height: widget.height,
        child: const Center(
          child: SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(strokeWidth: 2),
          ),
        ),
      );
    }
    return _buildErrorPlaceholder(context, const E2eeV2Exception('invalid_media_chunk', 'Empty image'));
  }
}
