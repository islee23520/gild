import 'dart:convert';
import 'dart:io' show zlib;
import 'dart:typed_data';

enum TerminalImageProtocol { kitty, iterm2, sixel }

/// A single decoded (or host-referenced) inline terminal image.
class TerminalInlineImage {
  const TerminalInlineImage({
    required this.uid,
    required this.protocol,
    this.imageId,
    this.bytes,
    this.remotePath,
    this.label = '',
    this.cols = 0,
    this.rows = 0,
    this.pixelWidth = 0,
    this.pixelHeight = 0,
    this.anchorCol = 0,
    this.anchorRow = 0,
    required this.timestamp,
  });

  final String uid;
  final TerminalImageProtocol protocol;
  final int? imageId;
  final Uint8List? bytes;
  final String? remotePath;
  final String label;
  final int cols;
  final int rows;
  final int pixelWidth;
  final int pixelHeight;
  final int anchorCol;
  final int anchorRow;
  final DateTime timestamp;

  TerminalInlineImage withAnchor({required int col, required int row}) => TerminalInlineImage(
        uid: uid,
        protocol: protocol,
        imageId: imageId,
        bytes: bytes,
        remotePath: remotePath,
        label: label,
        cols: cols,
        rows: rows,
        pixelWidth: pixelWidth,
        pixelHeight: pixelHeight,
        anchorCol: col,
        anchorRow: row,
        timestamp: timestamp,
      );

  String get protocolLabel => switch (protocol) {
        TerminalImageProtocol.kitty => 'Kitty',
        TerminalImageProtocol.iterm2 => 'iTerm2',
        TerminalImageProtocol.sixel => 'Sixel',
      };
}

class TerminalGraphicsDelete {
  const TerminalGraphicsDelete({this.all = false, this.imageId});
  final bool all;
  final int? imageId;
}

class TerminalGraphicsFeedResult {
  const TerminalGraphicsFeedResult({
    required this.cleanText,
    this.images = const [],
    this.deletes = const [],
    this.queryReplies = const [],
    this.clearedScreen = false,
  });

  final String cleanText;
  final List<TerminalInlineImage> images;
  final List<TerminalGraphicsDelete> deletes;
  final List<String> queryReplies;
  final bool clearedScreen;
}

/// Pure-Dart streaming parser that intercepts Kitty Graphics (APC G),
/// iTerm2 Inline Images (OSC 1337), and Sixel (DCS q) before `xterm` receives
/// raw PTY text, preventing base64 garbage while extracting displayable PNGs.
class TerminalGraphicsParser {
  static const int maxPendingBuffer = 16 * 1024 * 1024;
  static const int maxDecodedBytes = 12 * 1024 * 1024;
  static const int maxStoredKitty = 24;

  String _carry = '';
  int _seq = 0;

  // Chunked Kitty accumulation state (m=1 ... m=0).
  Map<String, String>? _kittyChunkParams;
  final StringBuffer _kittyChunkPayload = StringBuffer();

  // Stored Kitty images (for a=t then a=p).
  final Map<int, TerminalInlineImage> _kittyStored = {};

  void reset() {
    _carry = '';
    _kittyChunkParams = null;
    _kittyChunkPayload.clear();
    _kittyStored.clear();
  }

  TerminalGraphicsFeedResult feed(String rawChunk) {
    if (rawChunk.isEmpty && _carry.isEmpty) {
      return const TerminalGraphicsFeedResult(cleanText: '');
    }
    // Zero-allocation fast path: 99.9% of PTY chunks contain no inline image protocol sequences.
    if (_carry.isEmpty &&
        !rawChunk.endsWith('\x1b') &&
        !rawChunk.contains('\x1b_') &&
        !rawChunk.contains('\x1b]1337;') &&
        !rawChunk.contains('\x1bP')) {
      final cleared = rawChunk.contains('\x1b[2J') ||
          rawChunk.contains('\x1b[3J') ||
          rawChunk.contains('\x1b[?1049h') ||
          rawChunk.contains('\x1b[?1049l');
      return TerminalGraphicsFeedResult(cleanText: rawChunk, clearedScreen: cleared);
    }
    final data = _carry.isEmpty ? rawChunk : '$_carry$rawChunk';
    _carry = '';

    final out = StringBuffer();
    final images = <TerminalInlineImage>[];
    final deletes = <TerminalGraphicsDelete>[];
    final queryReplies = <String>[];
    var clearedScreen = false;

    var i = 0;
    final n = data.length;
    while (i < n) {
      final esc = data.indexOf('\x1b', i);
      if (esc < 0) {
        out.write(data.substring(i));
        break;
      }
      if (esc > i) {
        out.write(data.substring(i, esc));
      }
      if (esc + 1 >= n) {
        _carry = data.substring(esc);
        break;
      }

      final next = data.codeUnitAt(esc + 1);

      // 1. Kitty Graphics APC: ESC _ G ... ESC \
      if (next == 0x5F /* '_' */) {
        if (esc + 2 >= n) {
          _carry = data.substring(esc);
          break;
        }
        if (data.codeUnitAt(esc + 2) == 0x47 /* 'G' */) {
          final end = _findStOrBel(data, esc + 3, allowBel: true);
          if (end == null) {
            if (n - esc <= maxPendingBuffer) {
              _carry = data.substring(esc);
            }
            break;
          }
          _handleKitty(data.substring(esc + 3, end.contentEnd), images, deletes, queryReplies);
          i = end.nextIndex;
          continue;
        }
      }

      // 2. iTerm2 Inline Image OSC 1337: ESC ] 1337;File=... (BEL | ESC \)
      if (next == 0x5D /* ']' */) {
        final rem = n - (esc + 2);
        const prefix = '1337;File=';
        if (rem < prefix.length && prefix.startsWith(data.substring(esc + 2))) {
          _carry = data.substring(esc);
          break;
        }
        if (rem >= prefix.length && data.startsWith(prefix, esc + 2)) {
          final end = _findStOrBel(data, esc + 2 + prefix.length, allowBel: true);
          if (end == null) {
            if (n - esc <= maxPendingBuffer) {
              _carry = data.substring(esc);
            }
            break;
          }
          _handleIterm2(data.substring(esc + 2 + prefix.length, end.contentEnd), images);
          i = end.nextIndex;
          continue;
        }
      }

      // 3. Sixel DCS: ESC P [params] q <sixel> ESC \
      if (next == 0x50 /* 'P' */) {
        final qIdx = _findSixelHeaderEnd(data, esc + 2);
        if (qIdx == -2) {
          _carry = data.substring(esc);
          break;
        }
        if (qIdx >= 0) {
          final end = _findStOrBel(data, qIdx + 1, allowBel: false);
          if (end == null) {
            if (n - esc <= maxPendingBuffer) {
              _carry = data.substring(esc);
            }
            break;
          }
          _handleSixel(data.substring(qIdx + 1, end.contentEnd), images);
          i = end.nextIndex;
          continue;
        }
      }

      // 4. Detect clear-screen / alt-screen transitions (still pass through to xterm!)
      if (next == 0x5B /* '[' */) {
        if (data.startsWith('[2J', esc + 1) ||
            data.startsWith('[3J', esc + 1) ||
            data.startsWith('[?1049h', esc + 1) ||
            data.startsWith('[?1049l', esc + 1)) {
          clearedScreen = true;
        }
      }

      // Ordinary ESC sequence: pass through to xterm.
      out.writeCharCode(0x1B);
      i = esc + 1;
    }

    return TerminalGraphicsFeedResult(
      cleanText: out.toString(),
      images: images,
      deletes: deletes,
      queryReplies: queryReplies,
      clearedScreen: clearedScreen,
    );
  }

  _SeqEnd? _findStOrBel(String data, int start, {required bool allowBel}) {
    var i = start;
    final n = data.length;
    while (i < n) {
      final c = data.codeUnitAt(i);
      if (allowBel && c == 0x07) {
        return _SeqEnd(i, i + 1);
      }
      if (c == 0x1B) {
        if (i + 1 < n && data.codeUnitAt(i + 1) == 0x5C /* '\' */) {
          return _SeqEnd(i, i + 2);
        }
        if (i + 1 >= n) return null; // Trailing ESC might be start of ST
      }
      i++;
    }
    return null;
  }

  /// Returns index of `'q'` if ESC P ... q is a Sixel DCS header, `-2` if incomplete, `-1` if not Sixel.
  int _findSixelHeaderEnd(String data, int start) {
    final limit = (start + 24 < data.length) ? start + 24 : data.length;
    for (var i = start; i < limit; i++) {
      final c = data.codeUnitAt(i);
      if (c == 0x71 /* 'q' */) return i;
      if ((c >= 0x30 && c <= 0x39) || c == 0x3B /* ';' */) continue;
      return -1;
    }
    return (limit == data.length && data.length - start < 24) ? -2 : -1;
  }

  void _handleKitty(
    String body,
    List<TerminalInlineImage> images,
    List<TerminalGraphicsDelete> deletes,
    List<String> queryReplies,
  ) {
    final semi = body.indexOf(';');
    final head = semi >= 0 ? body.substring(0, semi) : body;
    final payload = semi >= 0 ? body.substring(semi + 1) : '';
    final params = <String, String>{};
    if (head.isNotEmpty) {
      for (final part in head.split(',')) {
        final eq = part.indexOf('=');
        if (eq > 0) {
          params[part.substring(0, eq).trim()] = part.substring(eq + 1).trim();
        }
      }
    }

    final action = params['a'] ?? (_kittyChunkParams != null ? (_kittyChunkParams!['a'] ?? 'T') : 'T');
    final id = int.tryParse(params['i'] ?? '');

    if (action == 'q') {
      final replyId = id ?? int.tryParse(params['I'] ?? '') ?? 1;
      queryReplies.add('\x1b_Gi=$replyId;OK\x1b\\');
      return;
    }

    if (action == 'd') {
      final d = params['d'] ?? 'a';
      if (d == 'a' || d == 'A' || d == 'c' || d == 'C') {
        deletes.add(const TerminalGraphicsDelete(all: true));
      } else if (id != null) {
        _kittyStored.remove(id);
        deletes.add(TerminalGraphicsDelete(imageId: id));
      }
      return;
    }

    if (action == 'p') {
      if (id != null && _kittyStored.containsKey(id)) {
        final stored = _kittyStored[id]!;
        images.add(TerminalInlineImage(
          uid: 'kitty-${++_seq}',
          protocol: TerminalImageProtocol.kitty,
          imageId: id,
          bytes: stored.bytes,
          remotePath: stored.remotePath,
          label: stored.label,
          cols: int.tryParse(params['c'] ?? '') ?? stored.cols,
          rows: int.tryParse(params['r'] ?? '') ?? stored.rows,
          pixelWidth: stored.pixelWidth,
          pixelHeight: stored.pixelHeight,
          timestamp: DateTime.now(),
        ));
      }
      return;
    }

    final more = params['m'] == '1';
    if (_kittyChunkParams == null) {
      if (more) {
        _kittyChunkParams = Map<String, String>.from(params);
        _kittyChunkPayload.clear();
        _kittyChunkPayload.write(payload);
        return;
      }
      _finalizeKitty(params, payload, images);
      return;
    }

    // Continuing a chunked Kitty sequence.
    if (_kittyChunkPayload.length + payload.length <= maxPendingBuffer) {
      _kittyChunkPayload.write(payload);
    }
    if (!more) {
      final merged = Map<String, String>.from(_kittyChunkParams!);
      for (final e in params.entries) {
        if (e.key != 'm') merged.putIfAbsent(e.key, () => e.value);
      }
      final fullPayload = _kittyChunkPayload.toString();
      _kittyChunkParams = null;
      _kittyChunkPayload.clear();
      _finalizeKitty(merged, fullPayload, images);
    }
  }

  void _finalizeKitty(
    Map<String, String> params,
    String b64Payload,
    List<TerminalInlineImage> images,
  ) {
    final action = params['a'] ?? 'T';
    final transmit = params['t'] ?? 'd';
    final format = int.tryParse(params['f'] ?? '') ?? 32;
    final id = int.tryParse(params['i'] ?? '');
    final cols = int.tryParse(params['c'] ?? '') ?? 0;
    final rows = int.tryParse(params['r'] ?? '') ?? 0;
    final srcW = int.tryParse(params['s'] ?? '') ?? 0;
    final srcH = int.tryParse(params['v'] ?? '') ?? 0;
    final cleanB64 = b64Payload.replaceAll(RegExp(r'\s+'), '');
    if (cleanB64.isEmpty) return;

    Uint8List decoded;
    try {
      decoded = base64Decode(cleanB64);
    } catch (_) {
      return;
    }
    if (decoded.isEmpty || decoded.length > maxDecodedBytes) return;

    if (transmit == 'f' || transmit == 't') {
      final remotePath = utf8.decode(decoded, allowMalformed: true).trim();
      if (remotePath.isEmpty) return;
      final img = TerminalInlineImage(
        uid: 'kitty-${++_seq}',
        protocol: TerminalImageProtocol.kitty,
        imageId: id,
        remotePath: remotePath,
        label: remotePath.split('/').last,
        cols: cols,
        rows: rows,
        pixelWidth: srcW,
        pixelHeight: srcH,
        timestamp: DateTime.now(),
      );
      _rememberKitty(id, img);
      if (action != 't') images.add(img);
      return;
    }

    if (params['o'] == 'z') {
      try {
        decoded = Uint8List.fromList(zlib.decode(decoded));
      } catch (_) {
        return;
      }
      if (decoded.isEmpty || decoded.length > maxDecodedBytes) return;
    }

    Uint8List? imageBytes;
    var pw = srcW;
    var ph = srcH;
    if (format == 100 || _looksLikeEncodedImage(decoded)) {
      imageBytes = decoded;
      final dims = readPngDimensions(decoded);
      if (dims != null) {
        pw = dims.$1;
        ph = dims.$2;
      }
    } else if (format == 32 && srcW > 0 && srcH > 0 && decoded.length >= srcW * srcH * 4) {
      imageBytes = encodeRgbaToPng(decoded, srcW, srcH);
    } else if (format == 24 && srcW > 0 && srcH > 0 && decoded.length >= srcW * srcH * 3) {
      final rgba = Uint8List(srcW * srcH * 4);
      var si = 0, di = 0;
      final px = srcW * srcH;
      for (var k = 0; k < px; k++) {
        rgba[di++] = decoded[si++];
        rgba[di++] = decoded[si++];
        rgba[di++] = decoded[si++];
        rgba[di++] = 255;
      }
      imageBytes = encodeRgbaToPng(rgba, srcW, srcH);
    }

    if (imageBytes == null) return;
    final img = TerminalInlineImage(
      uid: 'kitty-${++_seq}',
      protocol: TerminalImageProtocol.kitty,
      imageId: id,
      bytes: imageBytes,
      label: id != null ? 'kitty #$id' : 'kitty image',
      cols: cols,
      rows: rows,
      pixelWidth: pw,
      pixelHeight: ph,
      timestamp: DateTime.now(),
    );
    _rememberKitty(id, img);
    if (action != 't') images.add(img);
  }

  void _rememberKitty(int? id, TerminalInlineImage img) {
    if (id == null) return;
    _kittyStored[id] = img;
    while (_kittyStored.length > maxStoredKitty) {
      _kittyStored.remove(_kittyStored.keys.first);
    }
  }

  void _handleIterm2(String body, List<TerminalInlineImage> images) {
    final colon = body.indexOf(':');
    if (colon < 0) return;
    final argStr = body.substring(0, colon);
    final b64 = body.substring(colon + 1).replaceAll(RegExp(r'\s+'), '');
    if (b64.isEmpty) return;

    final args = <String, String>{};
    for (final part in argStr.split(';')) {
      final eq = part.indexOf('=');
      if (eq > 0) {
        args[part.substring(0, eq).trim()] = part.substring(eq + 1).trim();
      }
    }
    if (args['inline'] == '0') return;

    Uint8List bytes;
    try {
      bytes = base64Decode(b64);
    } catch (_) {
      return;
    }
    if (bytes.isEmpty || bytes.length > maxDecodedBytes) return;

    var name = 'image';
    if ((args['name'] ?? '').isNotEmpty) {
      try {
        name = utf8.decode(base64Decode(args['name']!), allowMalformed: true).trim();
      } catch (_) {
        name = args['name']!;
      }
    }
    final dims = readPngDimensions(bytes);
    final cols = _parseItermCells(args['width']);
    final rows = _parseItermCells(args['height']);

    images.add(TerminalInlineImage(
      uid: 'iterm2-${++_seq}',
      protocol: TerminalImageProtocol.iterm2,
      bytes: bytes,
      label: name,
      cols: cols,
      rows: rows,
      pixelWidth: dims?.$1 ?? 0,
      pixelHeight: dims?.$2 ?? 0,
      timestamp: DateTime.now(),
    ));
  }

  int _parseItermCells(String? raw) {
    if (raw == null || raw.isEmpty || raw == 'auto') return 0;
    if (raw.endsWith('px') || raw.endsWith('%')) return 0;
    return int.tryParse(raw) ?? 0;
  }

  void _handleSixel(String data, List<TerminalInlineImage> images) {
    final decoded = decodeSixelToPng(data);
    if (decoded == null) return;
    images.add(TerminalInlineImage(
      uid: 'sixel-${++_seq}',
      protocol: TerminalImageProtocol.sixel,
      bytes: decoded.$1,
      label: 'sixel ${decoded.$2}×${decoded.$3}',
      pixelWidth: decoded.$2,
      pixelHeight: decoded.$3,
      timestamp: DateTime.now(),
    ));
  }
}

class _SeqEnd {
  const _SeqEnd(this.contentEnd, this.nextIndex);
  final int contentEnd;
  final int nextIndex;
}

bool _looksLikeEncodedImage(Uint8List b) {
  if (b.length < 4) return false;
  // PNG
  if (b.length >= 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47) return true;
  // JPEG
  if (b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return true;
  // GIF
  if (b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46) return true;
  // WebP
  if (b.length >= 12 && b[0] == 0x52 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x46 && b[8] == 0x57 && b[9] == 0x45) return true;
  return false;
}

(int, int)? readPngDimensions(Uint8List b) {
  if (b.length < 24) return null;
  if (b[0] != 0x89 || b[1] != 0x50 || b[2] != 0x4E || b[3] != 0x47) return null;
  final bd = ByteData.sublistView(b);
  final w = bd.getUint32(16, Endian.big);
  final h = bd.getUint32(20, Endian.big);
  if (w <= 0 || h <= 0 || w > 16384 || h > 16384) return null;
  return (w, h);
}

/// Decodes basic/standard Sixel graphics into `(pngBytes, width, height)`.
(Uint8List, int, int)? decodeSixelToPng(String sixel) {
  const maxW = 1600;
  const maxH = 1200;
  final palette = <int, int>{
    0: 0xFF1A1B26,
    1: 0xFF7AA2F7,
    2: 0xFFF7768E,
    3: 0xFF9ECE6A,
    4: 0xFFBB9AF7,
    5: 0xFF7DCFFF,
    6: 0xFFE0AF68,
    7: 0xFFC0CAF5,
  };
  final pixels = <int, int>{}; // (y << 12) | x -> ARGB
  var x = 0, y = 0, maxX = 0, maxY = 0;
  var colorIdx = 7;

  var i = 0;
  final n = sixel.length;
  int readInt() {
    var v = 0;
    while (i < n) {
      final c = sixel.codeUnitAt(i);
      if (c >= 0x30 && c <= 0x39) {
        v = v * 10 + (c - 0x30);
        i++;
      } else {
        break;
      }
    }
    return v;
  }

  void plot(int bits, int repeat) {
    final argb = palette[colorIdx] ?? 0xFFC0CAF5;
    for (var r = 0; r < repeat; r++) {
      if (x < maxW) {
        for (var bit = 0; bit < 6; bit++) {
          if ((bits & (1 << bit)) != 0) {
            final py = y + bit;
            if (py < maxH) {
              pixels[(py << 12) | x] = argb;
              if (x + 1 > maxX) maxX = x + 1;
              if (py + 1 > maxY) maxY = py + 1;
            }
          }
        }
      }
      x++;
    }
  }

  while (i < n) {
    final ch = sixel.codeUnitAt(i);
    if (ch == 0x24 /* '$' */) {
      x = 0;
      i++;
    } else if (ch == 0x2D /* '-' */) {
      x = 0;
      y += 6;
      i++;
    } else if (ch == 0x21 /* '!' */) {
      i++;
      final count = readInt();
      if (i < n) {
        final sc = sixel.codeUnitAt(i++);
        if (sc >= 0x3F && sc <= 0x7E) {
          plot(sc - 0x3F, count > 0 ? count : 1);
        }
      }
    } else if (ch == 0x23 /* '#' */) {
      i++;
      final idx = readInt();
      colorIdx = idx;
      if (i < n && sixel.codeUnitAt(i) == 0x3B /* ';' */) {
        i++;
        final mode = readInt();
        if (i < n && sixel.codeUnitAt(i) == 0x3B) i++;
        final p1 = readInt();
        if (i < n && sixel.codeUnitAt(i) == 0x3B) i++;
        final p2 = readInt();
        if (i < n && sixel.codeUnitAt(i) == 0x3B) i++;
        final p3 = readInt();
        if (mode == 2) {
          final r = ((p1 * 255) / 100).round().clamp(0, 255);
          final g = ((p2 * 255) / 100).round().clamp(0, 255);
          final b = ((p3 * 255) / 100).round().clamp(0, 255);
          palette[idx] = 0xFF000000 | (r << 16) | (g << 8) | b;
        }
      }
    } else if (ch == 0x22 /* '"' raster attrs */) {
      i++;
      while (i < n) {
        final c = sixel.codeUnitAt(i);
        if ((c >= 0x30 && c <= 0x39) || c == 0x3B) {
          i++;
        } else {
          break;
        }
      }
    } else if (ch >= 0x3F && ch <= 0x7E) {
      plot(ch - 0x3F, 1);
      i++;
    } else {
      i++;
    }
  }

  if (maxX <= 0 || maxY <= 0) return null;
  final rgba = Uint8List(maxX * maxY * 4);
  for (final e in pixels.entries) {
    final px = e.key & 0xFFF;
    final py = e.key >> 12;
    if (px >= maxX || py >= maxY) continue;
    final off = (py * maxX + px) * 4;
    final argb = e.value;
    rgba[off] = (argb >> 16) & 0xFF;
    rgba[off + 1] = (argb >> 8) & 0xFF;
    rgba[off + 2] = argb & 0xFF;
    rgba[off + 3] = (argb >> 24) & 0xFF;
  }
  return (encodeRgbaToPng(rgba, maxX, maxY), maxX, maxY);
}

final Uint32List _crcTable = (() {
  final t = Uint32List(256);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) {
      c = ((c & 1) != 0) ? (0xEDB88320 ^ (c >> 1)) : (c >> 1);
    }
    t[n] = c;
  }
  return t;
})();

int _crc32(List<int> data) {
  var c = 0xFFFFFFFF;
  for (final b in data) {
    c = _crcTable[(c ^ b) & 0xFF] ^ (c >> 8);
  }
  return (c ^ 0xFFFFFFFF) & 0xFFFFFFFF;
}

/// Encodes raw RGBA pixels into a valid PNG byte buffer using `dart:io` zlib.
Uint8List encodeRgbaToPng(Uint8List rgba, int width, int height) {
  final raw = Uint8List(height * (1 + width * 4));
  final rowBytes = width * 4;
  for (var y = 0; y < height; y++) {
    final dst = y * (1 + rowBytes);
    raw[dst] = 0; // Filter type None
    raw.setRange(dst + 1, dst + 1 + rowBytes, rgba, y * rowBytes);
  }
  final compressed = zlib.encode(raw);

  final out = BytesBuilder(copy: false);
  out.add(const [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

  void writeChunk(String type, List<int> data) {
    final len = ByteData(4)..setUint32(0, data.length, Endian.big);
    final typeBytes = ascii.encode(type);
    final crcInput = Uint8List(4 + data.length)
      ..setRange(0, 4, typeBytes)
      ..setRange(4, 4 + data.length, data);
    final crc = ByteData(4)..setUint32(0, _crc32(crcInput), Endian.big);
    out.add(len.buffer.asUint8List());
    out.add(typeBytes);
    out.add(data);
    out.add(crc.buffer.asUint8List());
  }

  final ihdr = ByteData(13)
    ..setUint32(0, width, Endian.big)
    ..setUint32(4, height, Endian.big)
    ..setUint8(8, 8) // bit depth
    ..setUint8(9, 6) // RGBA
    ..setUint8(10, 0)
    ..setUint8(11, 0)
    ..setUint8(12, 0);
  writeChunk('IHDR', ihdr.buffer.asUint8List());
  writeChunk('IDAT', compressed);
  writeChunk('IEND', const []);
  return out.toBytes();
}
