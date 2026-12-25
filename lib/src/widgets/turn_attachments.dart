import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import 'markdown_view.dart';

/// Inline image thumbnails and file/doc artifact chips rendered directly on both
/// Direct Bot and regular agent chat turns with Bearer auth and offline fallbacks.
class TurnAttachmentsStrip extends StatelessWidget {
  const TurnAttachmentsStrip({super.key, required this.controller, required this.turn});
  final HerdrAppController controller;
  final ChatTurn turn;

  Map<String, String> _authHeaders() {
    final tok = controller.activeProfile.token.trim();
    return tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const {};
  }

  String _imageUrl(String path, String? machine) {
    final qp = Uri(queryParameters: {'path': path, if (machine != null && machine.isNotEmpty) 'machine': machine}).query;
    return '${controller.activeProfile.cleanBaseUrl}/api/image?$qp';
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final seenImg = <String>{};
    final images = <Map<String, dynamic>>[];
    for (final m in turn.media) {
      final path = '${m['path'] ?? ''}'.trim();
      final key = '${m['machine'] ?? ''}|$path';
      if (path.isNotEmpty && seenImg.add(key)) images.add(m);
    }
    final seenDoc = <String>{};
    final docs = <Map<String, dynamic>>[];
    for (final a in turn.artifacts) {
      final path = '${a['path'] ?? ''}'.trim();
      final kind = '${a['kind'] ?? 'file'}';
      final key = '${a['machine'] ?? ''}|$path';
      if (path.isEmpty || kind == 'image' || seenImg.contains(key) || !seenDoc.add(key)) continue;
      docs.add(a);
    }
    if (images.isEmpty && docs.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (images.isNotEmpty)
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [for (final img in images) _buildImageCard(context, p, img)],
            ),
          if (docs.isNotEmpty) ...[
            if (images.isNotEmpty) const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [for (final doc in docs) _buildArtifactChip(context, p, doc)],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildImageCard(BuildContext context, HerdrPalette p, Map<String, dynamic> img) {
    final path = '${img['path'] ?? ''}';
    final label = '${img['label'] ?? img['name'] ?? path.split('/').last}';
    final machine = img['machine'] == null ? controller.activeSession?.machine : '${img['machine']}';
    final url = _imageUrl(path, machine);
    return InkWell(
      key: ValueKey('turn-media-$path'),
      onTap: () => _openImagePreview(context, p, url, label),
      borderRadius: BorderRadius.circular(8),
      child: Container(
        width: 148,
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              height: 92,
              width: 148,
              child: controller.demoMode
                  ? Center(child: Icon(Icons.image_outlined, color: p.muted, size: 28))
                  : Image.network(
                      url,
                      headers: _authHeaders(),
                      fit: BoxFit.cover,
                      errorBuilder: (_, _, _) => Container(
                        color: p.raised,
                        padding: const EdgeInsets.all(8),
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(Icons.cloud_off_rounded, size: 18, color: p.dim),
                            const SizedBox(height: 4),
                            Text('이미지 로드 실패 (오프라인·인증 확인)', textAlign: TextAlign.center, style: TextStyle(color: p.dim, fontSize: 9.5)),
                          ],
                        ),
                      ),
                    ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
              child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 10.5)),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildArtifactChip(BuildContext context, HerdrPalette p, Map<String, dynamic> doc) {
    final path = '${doc['path'] ?? ''}';
    final title = '${doc['name'] ?? doc['title'] ?? path.split('/').last}';
    final machine = doc['machine'] == null ? controller.activeSession?.machine : '${doc['machine']}';
    final isDoc = '${doc['kind'] ?? ''}' == 'doc' || path.endsWith('.md');
    return InkWell(
      key: ValueKey('turn-artifact-$path'),
      onTap: () => _openArtifactPreview(context, p, title, path, machine),
      borderRadius: BorderRadius.circular(7),
      child: Container(
        constraints: const BoxConstraints(maxWidth: 240),
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
        decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(7), border: Border.all(color: p.border)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(isDoc ? Icons.description_outlined : Icons.insert_drive_file_outlined, size: 14, color: p.muted),
            const SizedBox(width: 5),
            Flexible(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600))),
          ],
        ),
      ),
    );
  }

  void _openImagePreview(BuildContext context, HerdrPalette p, String url, String label) {
    showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        backgroundColor: p.chrome,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 6, 4),
              child: Row(children: [
                Expanded(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                IconButton(onPressed: () => Navigator.of(ctx).pop(), icon: Icon(Icons.close_rounded, color: p.muted, size: 18)),
              ]),
            ),
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 460),
              child: InteractiveViewer(
                child: controller.demoMode
                    ? Padding(padding: const EdgeInsets.all(24), child: Icon(Icons.image_outlined, size: 64, color: p.muted))
                    : Image.network(url, headers: _authHeaders(), errorBuilder: (_, _, _) => Padding(
                        padding: const EdgeInsets.all(20),
                        child: Text('이미지를 불러오지 못했습니다. 네트워크·인증 상태를 확인하세요.', style: TextStyle(color: p.red, fontSize: 12)),
                      )),
              ),
            ),
          ],
        ),
      ),
    );
  }

  void _openArtifactPreview(BuildContext context, HerdrPalette p, String title, String path, String? machine) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: p.chrome,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
      builder: (ctx) => FractionallySizedBox(
        heightFactor: 0.78,
        child: FutureBuilder<String>(
          future: controller.readArtifactPreview(path, machine: machine),
          builder: (_, snap) => Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 8),
                child: Row(children: [
                  Icon(Icons.description_outlined, size: 16, color: p.muted),
                  const SizedBox(width: 6),
                  Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700))),
                  IconButton(onPressed: () => Navigator.of(ctx).pop(), icon: Icon(Icons.close_rounded, color: p.muted, size: 18)),
                ]),
              ),
              Divider(height: 1, color: p.border),
              Expanded(
                child: snap.connectionState == ConnectionState.waiting
                    ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
                    : snap.hasError
                        ? Padding(padding: const EdgeInsets.all(16), child: Text('아티팩트를 불러오지 못했습니다 (오프라인 또는 권한 확인 필요): ${snap.error}', style: TextStyle(color: p.red, fontSize: 12.5)))
                        : SingleChildScrollView(padding: const EdgeInsets.all(14), child: MarkdownBlockView(text: snap.data ?? '')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
