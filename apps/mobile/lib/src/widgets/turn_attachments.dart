import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../media_e2ee_cache.dart';
import '../models.dart';
import '../theme.dart';
import 'artifact_preview_sheet.dart';
import 'media_studio_viewer.dart';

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
    final label = '${img['label'] ?? img['name'] ?? path.split(RegExp(r'[/\\]')).last}';
    final machine = img['machine'] == null ? controller.activeSession?.machine : '${img['machine']}';
    final url = _imageUrl(path, machine);
    return InkWell(
      key: ValueKey('turn-media-$path'),
      onTap: () => showImagePreviewDialog(context, controller, path: path, title: label, machine: machine),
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
                  : (controller.isE2eeMediaActive
                      ? E2eeMemoryImage(
                          key: ValueKey('turn-e2ee-img-$path'),
                          cache: controller.mediaCache,
                          profile: controller.activeProfile,
                          pathWithQuery: controller.buildImageApiPath(path, machine),
                          fetcher: controller.effectiveMediaFetcher,
                          fit: BoxFit.cover,
                          width: 148,
                          height: 92,
                          errorBuilder: (_, _) => Container(
                            key: const Key('e2ee-image-error-placeholder'),
                            color: p.raised,
                            padding: const EdgeInsets.all(8),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Icon(Icons.cloud_off_rounded, size: 18, color: p.dim),
                                const SizedBox(height: 4),
                                Text('암호화 이미지 로드 실패', textAlign: TextAlign.center, style: TextStyle(color: p.dim, fontSize: 9.5)),
                              ],
                            ),
                          ),
                        )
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
                        )),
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
    final mKind = mediaArtifactKind(doc);
    final isDoc = '${doc['kind'] ?? ''}' == 'doc' || path.endsWith('.md');
    final reqFb = doc['requestFeedback'] == true && controller.activeSession != null && !controller.activeSession!.isDori;
    final iconData = mKind.isNotEmpty
        ? mediaArtifactIcon(mKind)
        : (isDoc ? Icons.description_outlined : Icons.insert_drive_file_outlined);
    return InkWell(
      key: ValueKey('turn-artifact-$path'),
      onTap: () => showArtifactPreviewSheet(context, controller, p, title, path, machine, requestFeedback: reqFb),
      borderRadius: BorderRadius.circular(7),
      child: Container(
        constraints: const BoxConstraints(maxWidth: 280),
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
        decoration: BoxDecoration(
          color: reqFb ? p.accent.withValues(alpha: 0.12) : p.chrome,
          borderRadius: BorderRadius.circular(7),
          border: Border.all(color: reqFb ? p.accent : p.border),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(iconData, size: 14, color: (reqFb || mKind.isNotEmpty) ? p.accent : p.muted),
            const SizedBox(width: 5),
            Flexible(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600))),
            if (reqFb) ...[
              const SizedBox(width: 6),
              InkWell(
                onTap: () => _runQuickApprove(context, title, path),
                borderRadius: BorderRadius.circular(5),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(5)),
                  child: const Text('승인', style: TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Future<void> _runQuickApprove(BuildContext context, String title, String path) async {
    final ok = await controller.submitArtifactReview(action: 'approve', artifactName: title, artifactPath: path).catchError((_) => false);
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok ? '아티팩트 승인 전송됨: $title' : '승인 전송 실패')));
  }
}
