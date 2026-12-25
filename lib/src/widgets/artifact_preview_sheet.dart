import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'markdown_view.dart';

void showImagePreviewDialog(
  BuildContext context,
  HerdrAppController controller, {
  required String path,
  required String title,
  String? machine,
}) {
  final p = HerdrPalette.of(context);
  final qp = Uri(queryParameters: {'path': path, if (machine != null && machine.isNotEmpty) 'machine': machine}).query;
  final url = '${controller.activeProfile.cleanBaseUrl}/api/image?$qp';
  final tok = controller.activeProfile.token.trim();
  final headers = tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
  showDialog<void>(
    context: context,
    builder: (ctx) => Dialog.fullscreen(
      backgroundColor: Colors.black,
      child: SafeArea(
        child: Column(
          children: [
            Row(
              children: [
                const SizedBox(width: 14),
                Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 13.5, fontWeight: FontWeight.w600))),
                IconButton(
                  tooltip: '주소 복사',
                  onPressed: () {
                    Clipboard.setData(ClipboardData(text: path));
                    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('주소 복사됨: $path'), duration: const Duration(seconds: 2)));
                  },
                  icon: const Icon(Icons.content_copy_rounded, color: Colors.white70, size: 18),
                ),
                IconButton(onPressed: () => Navigator.of(ctx).pop(), icon: const Icon(Icons.close_rounded, color: Colors.white)),
              ],
            ),
            Expanded(
              child: controller.demoMode
                  ? Center(child: Text(title, style: TextStyle(color: p.muted)))
                  : InteractiveViewer(
                      minScale: 0.5,
                      maxScale: 5.0,
                      child: Center(
                        child: Image.network(
                          url,
                          headers: headers,
                          errorBuilder: (_, _, _) => Text('이미지를 불러올 수 없습니다 (오프라인 또는 권한 확인)', style: TextStyle(color: p.red, fontSize: 12.5)),
                        ),
                      ),
                    ),
            ),
          ],
        ),
      ),
    ),
  );
}

void showArtifactPreviewSheet(
  BuildContext context,
  HerdrAppController controller,
  HerdrPalette p,
  String title,
  String path,
  String? machine, {
  bool requestFeedback = false,
}) {
  final canReview = controller.activeSession != null && !controller.activeSession!.isDori;
  final commentCtrl = TextEditingController();
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: p.chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
    builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
      child: FractionallySizedBox(
        heightFactor: 0.8,
        child: FutureBuilder<String>(
          future: controller.readArtifactPreview(path, machine: machine),
          builder: (_, snap) => Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 8),
                child: Row(children: [
                  Icon(Icons.description_outlined, size: 16, color: requestFeedback ? p.accent : p.muted),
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
              if (canReview) ...[
                Divider(height: 1, color: p.border),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                  child: Row(children: [
                    Expanded(
                      child: TextField(
                        controller: commentCtrl,
                        style: TextStyle(color: p.fg, fontSize: 12),
                        decoration: InputDecoration(
                          hintText: '리뷰 코멘트 입력 (선택)…',
                          hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                          isDense: true,
                          filled: true,
                          fillColor: p.bg,
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    FilledButton(
                      onPressed: () async {
                        final ok = await controller.submitArtifactReview(action: 'approve', artifactName: title, artifactPath: path, comment: commentCtrl.text).catchError((_) => false);
                        if (!ctx.mounted) return;
                        Navigator.of(ctx).pop();
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok ? '승인 전송됨: $title' : '승인 전송 실패')));
                      },
                      child: const Text('승인', style: TextStyle(fontSize: 12)),
                    ),
                    const SizedBox(width: 4),
                    OutlinedButton(
                      onPressed: () async {
                        final cmt = commentCtrl.text.trim();
                        final ok = await controller.submitArtifactReview(action: cmt.isEmpty ? 'reject' : 'comment', artifactName: title, artifactPath: path, comment: cmt).catchError((_) => false);
                        if (!ctx.mounted) return;
                        Navigator.of(ctx).pop();
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok ? (cmt.isEmpty ? '수정 요청 전송됨' : '리뷰 의견 전송됨') : '전송 실패')));
                      },
                      child: const Text('리뷰', style: TextStyle(fontSize: 12)),
                    ),
                  ]),
                ),
              ],
            ],
          ),
        ),
      ),
    ),
  ).whenComplete(commentCtrl.dispose);
}
