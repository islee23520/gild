sealed class MdBlock {
  const MdBlock();
}

class MdHeading extends MdBlock {
  const MdHeading(this.level, this.text);
  final int level;
  final String text;
}

class MdCode extends MdBlock {
  const MdCode(this.lang, this.code);
  final String lang;
  final String code;
}

class MdTable extends MdBlock {
  const MdTable(this.headers, this.rows);
  final List<String> headers;
  final List<List<String>> rows;
}

class MdList extends MdBlock {
  const MdList(this.items);
  final List<String> items;
}

class MdQuote extends MdBlock {
  const MdQuote(this.text);
  final String text;
}

class MdParagraph extends MdBlock {
  const MdParagraph(this.text);
  final String text;
}

List<String> _splitTableRow(String line) {
  var s = line.trim();
  if (s.startsWith('|')) s = s.substring(1);
  if (s.endsWith('|')) s = s.substring(0, s.length - 1);
  return s.split('|').map((c) => c.trim()).toList();
}

final _tableDivRe = RegExp(r'^\|?[\s:\-|]+\|?$');
final _headingRe = RegExp(r'^(#{1,6})\s+(.+)$');
final _quotePrefixRe = RegExp(r'^>\s?');
final _listStartRe = RegExp(r'^([-*•]|\d+\.)\s+');
final _mdLru = <String, List<MdBlock>>{};
const int _mdCacheCap = 128;
const int _mdMaxChars = 32000;
const int _mdMaxBlocks = 160;

bool _isTableDivider(String line) {
  final s = line.trim();
  return s.contains('|') && _tableDivRe.hasMatch(s) && s.contains('-');
}

String _safeTruncate(String raw, int limit) {
  if (raw.length <= limit) return raw;
  var end = limit;
  final last = raw.codeUnitAt(end - 1);
  if (last >= 0xD800 && last <= 0xDBFF) end -= 1;
  return '${raw.substring(0, end)}\n\n… (긴 메시지 축약됨)';
}

List<MdBlock> parseMarkdownBlocks(String raw) {
  if (raw.trim().isEmpty) return const [];
  final cacheable = raw.length <= 12000;
  if (cacheable) {
    final hit = _mdLru.remove(raw);
    if (hit != null) {
      _mdLru[raw] = hit;
      return hit;
    }
  }
  final source = _safeTruncate(raw, _mdMaxChars);
  final lines = source.replaceAll('\r\n', '\n').split('\n');
  final blocks = <MdBlock>[];
  var i = 0;
  while (i < lines.length && blocks.length < _mdMaxBlocks) {
    final startIdx = i;
    final line = lines[i], trimmed = line.trim();
    if (trimmed.isEmpty) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith('```')) {
      final lang = trimmed.substring(3).trim();
      final buf = <String>[];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        if (buf.length < 180) buf.add(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.add(MdCode(lang, buf.join('\n')));
      continue;
    }
    final hm = _headingRe.firstMatch(trimmed);
    if (hm != null) {
      blocks.add(MdHeading(hm.group(1)!.length, hm.group(2)!.trim()));
      i += 1;
      continue;
    }
    if (trimmed.contains('|') && i + 1 < lines.length && _isTableDivider(lines[i + 1])) {
      final headers = _splitTableRow(line);
      final rows = <List<String>>[];
      i += 2;
      while (i < lines.length && lines[i].trim().contains('|') && rows.length < 40) {
        rows.add(_splitTableRow(lines[i]));
        i += 1;
      }
      blocks.add(MdTable(headers, rows));
      continue;
    }
    if (trimmed.startsWith('>')) {
      final q = <String>[];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        q.add(lines[i].trim().replaceFirst(_quotePrefixRe, ''));
        i += 1;
      }
      blocks.add(MdQuote(q.join('\n')));
      continue;
    }
    if (_listStartRe.hasMatch(trimmed)) {
      final items = <String>[];
      while (i < lines.length && _listStartRe.hasMatch(lines[i].trim())) {
        if (items.length < 120) items.add(lines[i].trim().replaceFirst(_listStartRe, ''));
        i += 1;
      }
      blocks.add(MdList(items));
      continue;
    }
    final para = <String>[];
    while (i < lines.length) {
      final s = lines[i].trim();
      if (s.isEmpty || s.startsWith('```') || _headingRe.hasMatch(s) || s.startsWith('>') || _listStartRe.hasMatch(s)) break;
      if (s.contains('|') && i + 1 < lines.length && _isTableDivider(lines[i + 1])) break;
      para.add(lines[i]);
      i += 1;
    }
    if (para.isNotEmpty) {
      blocks.add(MdParagraph(para.join('\n')));
    } else if (i == startIdx) {
      blocks.add(MdParagraph(lines[i]));
      i += 1;
    }
  }
  if (i < lines.length) {
    blocks.add(const MdParagraph('… (이하 내용 생략)'));
  }
  if (cacheable) {
    _mdLru[raw] = blocks;
    if (_mdLru.length > _mdCacheCap) _mdLru.remove(_mdLru.keys.first);
  }
  return blocks;
}
