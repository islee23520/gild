import 'package:flutter/painting.dart' show TextAlign;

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

class MdStructure extends MdBlock {
  const MdStructure(this.text, {this.kind = 'tree'});
  final String text;
  final String kind;
}

class MdTable extends MdBlock {
  const MdTable(
    this.headers,
    this.rows, {
    this.alignments = const [],
    this.rawMarkdown = '',
  });
  final List<String> headers;
  final List<List<String>> rows;
  final List<TextAlign> alignments;
  final String rawMarkdown;
}

class MdListItem {
  const MdListItem({
    required this.text,
    this.indent = 0,
    this.ordered = false,
    this.ordinal,
    this.checked,
  });

  final String text;
  final int indent;
  final bool ordered;
  final int? ordinal;
  final bool? checked;
}

class MdList extends MdBlock {
  const MdList(this.entries);
  final List<MdListItem> entries;

  List<String> get items => [for (final e in entries) e.text];
}

class MdQuote extends MdBlock {
  const MdQuote(this.text);
  final String text;
}

class MdHorizontalRule extends MdBlock {
  const MdHorizontalRule();
}

class MdCallout extends MdBlock {
  const MdCallout(this.kind, this.body);
  final String kind;
  final String body;
}

class MdParagraph extends MdBlock {
  const MdParagraph(this.text);
  final String text;
}

final _headingRe = RegExp(r'^(#{1,6})\s+(.+)$');
final _quotePrefixRe = RegExp(r'^>\s?');
final _calloutHeaderRe = RegExp(
  r'^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$',
  caseSensitive: false,
);
final _hrRe = RegExp(r'^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$');
final _fenceOpenRe = RegExp(r'^(`{3,}|~{3,})\s*(.*)$');
final _tableAlignCellRe = RegExp(r'^:?-{1,}:?$');
final _listLineRe = RegExp(
  r'^([ \t\u00a0\u3000]*)(?:([-*•])|(\d+)\.)[ \t\u00a0\u3000]+(.*)$',
);
final _taskPrefixRe = RegExp(r'^\[([ xX])\](?:\s+(.*))?$');
final _boxTopBorderRe = RegExp(r'^[┌╭╔┏][─═━┬╦┳]+[┐╮╗┓]$');
final _boxMidBorderRe = RegExp(r'^[├╠┣][─═━┼╬╋┬╦┳┴╩┻]+[┤╣┫]$');
final _boxBottomBorderRe = RegExp(r'^[└╰╚┗][─═━┴╩┻]+[┘╯╝┛]$');
final _boxDataRowRe = RegExp(r'^[│║┃].*[│║┃]$');
final _boxCellSplitRe = RegExp(r'[│║┃]');
final _structureStartRe = RegExp(r'(├──|└──|┌─|╭─|│ |╔═|┏━|║ )');
final _structureContinueRe = RegExp(r'(├──|└──|├─|└─|┌─|╭─|╰─|│|╔═|╚═|╠═|║|┏━|┗━|┣━|┃)');

final _mdLru = <String, List<MdBlock>>{};
const int _mdCacheCap = 128;
const int _mdMaxChars = 32000;
const int _mdMaxBlocks = 160;
const int _mdMaxCodeLines = 180;
const int _mdMaxTableRows = 40;
const int _mdMaxListItems = 120;
const int _mdMaxStructureLines = 120;

({String char, int length, String lang})? _matchFenceOpen(String trimmed) {
  final m = _fenceOpenRe.firstMatch(trimmed);
  if (m == null) return null;
  final fence = m.group(1)!;
  final lang = m.group(2)!.trim();
  if (fence.startsWith('`') && lang.contains('`')) return null;
  return (char: fence[0], length: fence.length, lang: lang);
}

bool _isFenceClose(String trimmed, String fenceChar, int minLength) {
  if (trimmed.length < minLength) return false;
  final target = fenceChar.codeUnitAt(0);
  for (var i = 0; i < trimmed.length; i += 1) {
    if (trimmed.codeUnitAt(i) != target) return false;
  }
  return true;
}

List<String> _splitTableRow(String line) {
  final s = line.trim();
  if (s.isEmpty) return const [];
  var i = s.startsWith('|') ? 1 : 0;
  final cells = <String>[];
  final buf = StringBuffer();
  var inCode = false;
  var codeTicks = 0;
  var endedWithDelimiter = false;

  while (i < s.length) {
    final ch = s[i];
    if (ch == '\\' && i + 1 < s.length && s[i + 1] == '|') {
      buf.write('|');
      endedWithDelimiter = false;
      i += 2;
      continue;
    }
    if (ch == '`') {
      var run = 1;
      while (i + run < s.length && s[i + run] == '`') {
        run += 1;
      }
      buf.write(s.substring(i, i + run));
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run == codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      endedWithDelimiter = false;
      i += run;
      continue;
    }
    if (ch == '|' && !inCode) {
      cells.add(buf.toString().trim());
      buf.clear();
      endedWithDelimiter = true;
      i += 1;
      continue;
    }
    buf.write(ch);
    endedWithDelimiter = false;
    i += 1;
  }

  if (!endedWithDelimiter) {
    cells.add(buf.toString().trim());
  }
  return cells;
}

List<TextAlign>? _parseTableAlignments(String line) {
  final s = line.trim();
  if (!s.contains('|') || !s.contains('-')) return null;
  final cells = _splitTableRow(s);
  if (cells.isEmpty) return null;
  final alignments = <TextAlign>[];
  for (final cell in cells) {
    if (!_tableAlignCellRe.hasMatch(cell)) return null;
    final left = cell.startsWith(':');
    final right = cell.endsWith(':');
    if (left && right) {
      alignments.add(TextAlign.center);
    } else if (right) {
      alignments.add(TextAlign.right);
    } else {
      alignments.add(TextAlign.left);
    }
  }
  return alignments;
}

List<String> _normalizeRow(List<String> cells, int colCount) {
  if (cells.length == colCount) return cells;
  if (cells.length > colCount) return cells.sublist(0, colCount);
  return [...cells, ...List<String>.filled(colCount - cells.length, '')];
}

List<TextAlign> _normalizeAlignments(List<TextAlign> alignments, int colCount) {
  if (alignments.length == colCount) return alignments;
  if (alignments.length > colCount) return alignments.sublist(0, colCount);
  return [
    ...alignments,
    ...List<TextAlign>.filled(colCount - alignments.length, TextAlign.left),
  ];
}

String _escapeGfmCell(String cell) {
  final singleLine = cell.replaceAll('\n', '<br>');
  final buf = StringBuffer();
  var inCode = false;
  var codeTicks = 0;
  var i = 0;
  while (i < singleLine.length) {
    final ch = singleLine[i];
    if (ch == '`') {
      var run = 1;
      while (i + run < singleLine.length && singleLine[i + run] == '`') {
        run += 1;
      }
      buf.write(singleLine.substring(i, i + run));
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run == codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      i += run;
      continue;
    }
    if (ch == '|' && !inCode) {
      buf.write(r'\|');
      i += 1;
      continue;
    }
    buf.write(ch);
    i += 1;
  }
  return buf.toString();
}

String _buildGfmTableMarkdown(
  List<String> headers,
  List<TextAlign> alignments,
  List<List<String>> rows,
) {
  if (headers.isEmpty) return '';
  final colCount = headers.length;
  final normAlign = _normalizeAlignments(alignments, colCount);
  final out = <String>[
    '| ${headers.map(_escapeGfmCell).join(' | ')} |',
    '| ${normAlign.map((a) => switch (a) {
          TextAlign.center => ':---:',
          TextAlign.right => '---:',
          _ => '---',
        }).join(' | ')} |',
  ];
  for (final row in rows) {
    final normRow = _normalizeRow(row, colCount);
    out.add('| ${normRow.map(_escapeGfmCell).join(' | ')} |');
  }
  return out.join('\n');
}

List<String> _splitBoxRow(String trimmed) {
  final inner = trimmed.substring(1, trimmed.length - 1);
  return inner.split(_boxCellSplitRe).map((c) => c.trim()).toList();
}

({MdTable table, int nextIndex})? _tryParseBoxTable(List<String> lines, int start) {
  final first = lines[start].trim();
  if (!_boxTopBorderRe.hasMatch(first)) return null;

  final sections = <List<List<String>>>[[]];
  var midBorderCount = 0;
  var i = start + 1;

  while (i < lines.length && (i - start) <= _mdMaxTableRows * 3 + 4) {
    final t = lines[i].trim();
    if (_boxDataRowRe.hasMatch(t)) {
      sections.last.add(_splitBoxRow(t));
      i += 1;
      continue;
    }
    if (_boxMidBorderRe.hasMatch(t)) {
      midBorderCount += 1;
      sections.add(<List<String>>[]);
      i += 1;
      continue;
    }
    if (_boxBottomBorderRe.hasMatch(t)) {
      i += 1;
      break;
    }
    break;
  }

  final nonEmptySections = [for (final s in sections) if (s.isNotEmpty) s];
  if (nonEmptySections.isEmpty) return null;

  final totalDataLines = nonEmptySections.fold<int>(0, (acc, s) => acc + s.length);
  final maxCols = nonEmptySections
      .expand((s) => s)
      .fold<int>(0, (acc, r) => r.length > acc ? r.length : acc);
  if (maxCols == 0) return null;

  // Distinguish a real table from a 1-cell box diagram (`┌───┐ / │ x │ / └───┘`).
  final isTable = (maxCols >= 2 && (totalDataLines >= 2 || midBorderCount >= 1)) ||
      (midBorderCount >= 1 && nonEmptySections.length >= 2);
  if (!isTable) {
    return null;
  }

  List<String> mergeSectionLines(List<List<String>> section, String sep) {
    final merged = List<String>.filled(maxCols, '');
    for (final row in section) {
      final norm = _normalizeRow(row, maxCols);
      for (var c = 0; c < maxCols; c += 1) {
        if (norm[c].isEmpty) continue;
        merged[c] = merged[c].isEmpty ? norm[c] : '${merged[c]}$sep${norm[c]}';
      }
    }
    return merged;
  }

  late final List<String> headers;
  final rows = <List<String>>[];

  if (midBorderCount >= 1) {
    headers = mergeSectionLines(nonEmptySections.first, ' ');
    final bodySections = nonEmptySections.sublist(1);
    if (bodySections.length == 1 && midBorderCount == 1) {
      for (final lineCells in bodySections.first) {
        if (rows.length >= _mdMaxTableRows) break;
        rows.add(_normalizeRow(lineCells, maxCols));
      }
    } else {
      for (final sec in bodySections) {
        if (rows.length >= _mdMaxTableRows) break;
        rows.add(mergeSectionLines(sec, '\n'));
      }
    }
  } else {
    final allRows = nonEmptySections.first;
    headers = _normalizeRow(allRows.first, maxCols);
    for (var r = 1; r < allRows.length && rows.length < _mdMaxTableRows; r += 1) {
      rows.add(_normalizeRow(allRows[r], maxCols));
    }
  }

  final alignments = List<TextAlign>.filled(maxCols, TextAlign.left);
  final rawMarkdown = _buildGfmTableMarkdown(headers, alignments, rows);
  return (
    table: MdTable(headers, rows, alignments: alignments, rawMarkdown: rawMarkdown),
    nextIndex: i,
  );
}

({MdStructure block, int nextIndex})? _tryParseStructure(List<String> lines, int start) {
  if (!_structureStartRe.hasMatch(lines[start])) return null;
  final collected = <String>[lines[start]];
  var i = start + 1;
  while (i < lines.length && collected.length < _mdMaxStructureLines) {
    final line = lines[i];
    if (line.trim().isEmpty || !_structureContinueRe.hasMatch(line)) break;
    collected.add(line);
    i += 1;
  }
  if (collected.length < 2) return null;
  final text = collected.join('\n');
  final hasBoxTop = text.contains('┌─') ||
      text.contains('╭─') ||
      text.contains('╔═') ||
      text.contains('┏━');
  final hasTreeBranch = text.contains('├──') || text.contains('└──');
  final kind = (hasTreeBranch && !hasBoxTop) ? 'tree' : 'diagram';
  return (block: MdStructure(text, kind: kind), nextIndex: i);
}

int _leadingIndentWidth(String ws) {
  var width = 0;
  for (var i = 0; i < ws.length; i += 1) {
    final code = ws.codeUnitAt(i);
    if (code == 0x09 || code == 0x3000) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

({int col, bool ordered, int? ordinal, bool? checked, String text})? _matchListLine(String rawLine) {
  if (_hrRe.hasMatch(rawLine.trim())) return null;
  final m = _listLineRe.firstMatch(rawLine);
  if (m == null) return null;
  final rest = m.group(4)!.trimRight();
  if (rest.trim().isEmpty) return null;

  final indentCols = _leadingIndentWidth(m.group(1)!);
  final ordinalStr = m.group(3);
  final ordered = ordinalStr != null;
  final ordinal = ordered ? int.tryParse(ordinalStr) : null;

  bool? checked;
  var text = rest;
  final tm = _taskPrefixRe.firstMatch(rest);
  if (tm != null) {
    final mark = tm.group(1)!;
    checked = mark == 'x' || mark == 'X';
    text = (tm.group(2) ?? '').trim();
  }
  return (col: indentCols, ordered: ordered, ordinal: ordinal, checked: checked, text: text);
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
    final line = lines[i];
    final trimmed = line.trim();
    if (trimmed.isEmpty) {
      i += 1;
      continue;
    }

    final fence = _matchFenceOpen(trimmed);
    if (fence != null) {
      final buf = <String>[];
      i += 1;
      while (i < lines.length && !_isFenceClose(lines[i].trim(), fence.char, fence.length)) {
        if (buf.length < _mdMaxCodeLines) buf.add(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.add(MdCode(fence.lang, buf.join('\n')));
      continue;
    }

    final hm = _headingRe.firstMatch(trimmed);
    if (hm != null) {
      blocks.add(MdHeading(hm.group(1)!.length, hm.group(2)!.trim()));
      i += 1;
      continue;
    }

    if (_hrRe.hasMatch(trimmed)) {
      blocks.add(const MdHorizontalRule());
      i += 1;
      continue;
    }

    if (trimmed.contains('|') && i + 1 < lines.length) {
      final aligns = _parseTableAlignments(lines[i + 1]);
      if (aligns != null) {
        final headers = _splitTableRow(line);
        if (headers.isNotEmpty) {
          final colCount = headers.length;
          final normAligns = _normalizeAlignments(aligns, colCount);
          final rows = <List<String>>[];
          i += 2;
          while (i < lines.length && rows.length < _mdMaxTableRows) {
            final t = lines[i].trim();
            if (t.isEmpty ||
                !t.contains('|') ||
                _matchFenceOpen(t) != null ||
                _headingRe.hasMatch(t) ||
                _hrRe.hasMatch(t) ||
                t.startsWith('>')) {
              break;
            }
            rows.add(_normalizeRow(_splitTableRow(lines[i]), colCount));
            i += 1;
          }
          final rawMd = _buildGfmTableMarkdown(headers, normAligns, rows);
          blocks.add(MdTable(headers, rows, alignments: normAligns, rawMarkdown: rawMd));
          continue;
        }
      }
    }

    final boxTable = _tryParseBoxTable(lines, i);
    if (boxTable != null) {
      blocks.add(boxTable.table);
      i = boxTable.nextIndex;
      continue;
    }

    final structure = _tryParseStructure(lines, i);
    if (structure != null) {
      blocks.add(structure.block);
      i = structure.nextIndex;
      continue;
    }

    if (trimmed.startsWith('>')) {
      final q = <String>[];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        final stripped = lines[i].trim().replaceFirst(_quotePrefixRe, '');
        if (q.isNotEmpty && _calloutHeaderRe.hasMatch(stripped.trim())) {
          break;
        }
        q.add(stripped);
        i += 1;
      }
      final cm = q.isNotEmpty ? _calloutHeaderRe.firstMatch(q.first.trim()) : null;
      if (cm != null) {
        final kind = cm.group(1)!.toUpperCase();
        final firstRest = (cm.group(2) ?? '').trim();
        final bodyLines = <String>[
          if (firstRest.isNotEmpty) firstRest,
          ...q.sublist(1),
        ];
        blocks.add(MdCallout(kind, bodyLines.join('\n').trim()));
      } else {
        blocks.add(MdQuote(q.join('\n')));
      }
      continue;
    }

    if (_matchListLine(line) != null) {
      final rawItems = <({int col, bool ordered, int? ordinal, bool? checked, String text})>[];
      while (i < lines.length) {
        final item = _matchListLine(lines[i]);
        if (item == null) break;
        if (rawItems.length < _mdMaxListItems) rawItems.add(item);
        i += 1;
      }
      final stack = <int>[];
      final entries = <MdListItem>[];
      for (final rawItem in rawItems) {
        if (stack.isEmpty || rawItem.col > stack.last) {
          stack.add(rawItem.col);
        } else {
          while (stack.length > 1 && rawItem.col < stack.last) {
            stack.removeLast();
          }
          if (rawItem.col < stack.last) {
            stack[stack.length - 1] = rawItem.col;
          }
        }
        final indent = (stack.length - 1).clamp(0, 6);
        entries.add(MdListItem(
          text: rawItem.text,
          indent: indent,
          ordered: rawItem.ordered,
          ordinal: rawItem.ordinal,
          checked: rawItem.checked,
        ));
      }
      blocks.add(MdList(entries));
      continue;
    }

    final para = <String>[];
    while (i < lines.length) {
      final rawLine = lines[i];
      final s = rawLine.trim();
      if (s.isEmpty ||
          _matchFenceOpen(s) != null ||
          _headingRe.hasMatch(s) ||
          _hrRe.hasMatch(s) ||
          s.startsWith('>') ||
          _matchListLine(rawLine) != null) {
        break;
      }
      if (s.contains('|') && i + 1 < lines.length && _parseTableAlignments(lines[i + 1]) != null) {
        break;
      }
      if (_tryParseBoxTable(lines, i) != null || _tryParseStructure(lines, i) != null) {
        break;
      }
      para.add(rawLine);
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
