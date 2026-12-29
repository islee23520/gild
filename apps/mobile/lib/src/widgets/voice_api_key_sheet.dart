import 'package:flutter/material.dart';
import '../theme.dart';

const String kGeminiApiKeyGuideUrl = 'https://aistudio.google.com/apikey';

/// Bottom sheet shown whenever the user attempts to activate mobile live voice
/// call while no on-device Gemini API key is configured.
Future<void> showVoiceApiKeyRequiredSheet(
  BuildContext context, {
  required VoidCallback onOpenSettings,
  VoidCallback? onOpenGuide,
}) async {
  final p = HerdrPalette.of(context);
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    backgroundColor: p.raised,
    constraints: const BoxConstraints(maxWidth: 520),
    builder: (sheetCtx) => Padding(
      key: const Key('voice-api-key-required-sheet'),
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: p.yellow.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(11),
                ),
                child: Icon(Icons.key_off_rounded, color: p.yellow, size: 20),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '음성 통화 비활성화 (Gemini API 키 필요)',
                      style: TextStyle(color: p.fg, fontSize: 15, fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '기기에 Gemini API 키가 등록되지 않아 통화 모드를 시작할 수 없습니다.',
                      style: TextStyle(color: p.muted, fontSize: 12),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: p.bg,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: p.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '모바일 실시간 음성 통화 활성화 방법',
                  style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 6),
                Text(
                  '1. Google AI Studio (aistudio.google.com/apikey)에서 본인 Gemini API 키를 발급합니다.\n'
                  '2. 앱 설정 → 실시간 음성 통화(Gemini API 키)에 키를 입력해 저장합니다.\n'
                  '3. 키는 이 기기의 OS 보안 저장소(Keychain / Keystore)에만 암호화 저장되며 릴레이 서버에 영구 저장되지 않습니다.',
                  style: TextStyle(color: p.muted, fontSize: 12, height: 1.45),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          Row(
            children: [
              if (onOpenGuide != null) ...[
                Expanded(
                  child: OutlinedButton.icon(
                    key: const Key('voice-key-gate-open-guide-btn'),
                    onPressed: () {
                      Navigator.of(sheetCtx).pop();
                      onOpenGuide();
                    },
                    icon: const Icon(Icons.menu_book_outlined, size: 16),
                    label: const Text('가이드 보기', style: TextStyle(fontSize: 12.5)),
                  ),
                ),
                const SizedBox(width: 10),
              ],
              Expanded(
                flex: 2,
                child: FilledButton.icon(
                  key: const Key('voice-key-gate-open-settings-btn'),
                  onPressed: () {
                    Navigator.of(sheetCtx).pop();
                    onOpenSettings();
                  },
                  icon: const Icon(Icons.settings_outlined, size: 16),
                  label: const Text('설정으로 이동', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                ),
              ),
            ],
          ),
        ],
      ),
    ),
  );
}
