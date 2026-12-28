import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import '../input_keys.dart';
import '../theme.dart';
export 'terminal_ime_bar.dart';

TerminalTheme buildOvisTerminalTheme(HerdrPalette p) => TerminalTheme(
      cursor: p.fg, selection: p.accent.withValues(alpha: 0.30), foreground: p.fg, background: p.bg,
      black: const Color(0xFF09090B), red: const Color(0xFFF87171), green: const Color(0xFF4ADE80), yellow: const Color(0xFFFACC15),
      blue: const Color(0xFF60A5FA), magenta: const Color(0xFFC084FC), cyan: const Color(0xFF38BDF8), white: const Color(0xFFE4E4E7),
      brightBlack: const Color(0xFF71717A), brightRed: const Color(0xFFFCA5A5), brightGreen: const Color(0xFF86EFAC), brightYellow: const Color(0xFFFDE047),
      brightBlue: const Color(0xFF93C5FD), brightMagenta: const Color(0xFFD8B4FE), brightCyan: const Color(0xFF7DD3FC), brightWhite: const Color(0xFFFFFFFF),
      searchHitBackground: p.yellow.withValues(alpha: 0.35), searchHitBackgroundCurrent: p.accent.withValues(alpha: 0.55), searchHitForeground: p.fg,
    );

class TerminalStatusPill extends StatelessWidget {
  const TerminalStatusPill({
    super.key,
    required this.dotColor,
    required this.fitWidth,
    this.cols = 0,
    this.rows = 0,
    required this.fontSize,
    required this.showReconnect,
    required this.onToggleFit,
    required this.onStepZoom,
    required this.onReconnect,
    this.selectionMode = false,
    this.onToggleSelectionMode,
    this.imageCount = 0,
    this.onOpenGallery,
  });
  final Color dotColor;
  final bool fitWidth, showReconnect, selectionMode;
  final int cols, rows, imageCount;
  final double fontSize;
  final VoidCallback onToggleFit, onReconnect;
  final VoidCallback? onToggleSelectionMode, onOpenGallery;
  final ValueChanged<double> onStepZoom;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final sizeTag = cols > 0 && rows > 0 ? ' $cols×$rows' : '';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(color: p.chrome.withValues(alpha: 0.92), borderRadius: BorderRadius.circular(999), border: Border.all(color: p.border)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Container(width: 6, height: 6, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
        const SizedBox(width: 5),
        InkWell(key: const Key('terminal-fit-toggle'), onTap: onToggleFit, child: Text(fitWidth ? '화면 축소' : '자동 폭$sizeTag', style: TextStyle(color: p.fg, fontSize: 10.5, fontFamily: 'monospace', fontWeight: FontWeight.w700))),
        if (onToggleSelectionMode != null) ...[
          const SizedBox(width: 6),
          InkWell(
            key: const Key('terminal-select-mode-toggle'),
            onTap: onToggleSelectionMode,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
              decoration: BoxDecoration(
                color: selectionMode ? p.accent.withValues(alpha: 0.22) : Colors.transparent,
                borderRadius: BorderRadius.circular(6),
                border: selectionMode ? Border.all(color: p.accent.withValues(alpha: 0.65)) : null,
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.text_fields_rounded, size: 11.5, color: selectionMode ? p.accent : p.muted),
                const SizedBox(width: 2),
                Text('선택', style: TextStyle(color: selectionMode ? p.accent : p.muted, fontSize: 10, fontWeight: FontWeight.w700)),
              ]),
            ),
          ),
        ],
        if (imageCount > 0 && onOpenGallery != null) ...[
          const SizedBox(width: 6),
          InkWell(
            key: const Key('terminal-images-badge'),
            onTap: onOpenGallery,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
              decoration: BoxDecoration(
                color: p.accent.withValues(alpha: 0.18),
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: p.accent.withValues(alpha: 0.55)),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.image_rounded, size: 11, color: p.accent),
                const SizedBox(width: 3),
                Text('$imageCount', style: TextStyle(color: p.accent, fontSize: 10, fontFamily: 'monospace', fontWeight: FontWeight.w800)),
              ]),
            ),
          ),
        ],
        const SizedBox(width: 6),
        InkWell(onTap: () => onStepZoom(-1.0), child: Text('A-', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w700))),
        const SizedBox(width: 6),
        InkWell(onTap: () => onStepZoom(1.0), child: Text('A+', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w700))),
        if (showReconnect) ...[const SizedBox(width: 6), InkWell(onTap: onReconnect, child: Icon(Icons.refresh_rounded, size: 13, color: p.accent))],
      ]),
    );
  }
}

/// Ovis-parity touch terminal key bar: sticky Ctrl/Alt (tap to arm, double-tap to lock),
/// repeatable arrow keys, Clipboard Paste, soft keyboard toggle, and right-pinned Send (`⏎`).
class OvisTerminalKeyBar extends StatelessWidget {
  const OvisTerminalKeyBar({
    super.key,
    required this.ctrlArmed,
    required this.ctrlLocked,
    required this.altArmed,
    this.directInputOpen = false,
    required this.keyboardOpen,
    required this.onToggleCtrl,
    required this.onLockCtrl,
    required this.onToggleAlt,
    required this.onKey,
    required this.onPaste,
    this.onToggleDirectInput,
    required this.onToggleKeyboard,
    this.auxKeyIds = kDefaultAuxKeyIds,
    this.onOpenKeySettings,
    this.selectionMode = false,
    this.onToggleSelectionMode,
    this.compact = false,
  });

  final bool ctrlArmed;
  final bool ctrlLocked;
  final bool altArmed;
  final bool directInputOpen;
  final bool keyboardOpen;
  final bool selectionMode;
  final bool compact;
  final VoidCallback onToggleCtrl;
  final VoidCallback onLockCtrl;
  final VoidCallback onToggleAlt;
  final ValueChanged<String> onKey;
  final VoidCallback onPaste;
  final VoidCallback? onToggleDirectInput;
  final VoidCallback onToggleKeyboard;
  final List<String> auxKeyIds;
  final VoidCallback? onOpenKeySettings;
  final VoidCallback? onToggleSelectionMode;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final keys = resolveAuxKeys(auxKeyIds);
    return Container(
      key: const Key('ovis-terminal-keybar'),
      width: double.infinity,
      padding: compact ? const EdgeInsets.fromLTRB(6, 3, 6, 4) : const EdgeInsets.fromLTRB(8, 5, 8, 6),
      decoration: BoxDecoration(color: p.chrome, border: Border(top: BorderSide(color: p.border))),
      child: Row(
        children: [
          Expanded(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: GestureDetector(
                      onDoubleTap: () { HapticFeedback.mediumImpact(); onLockCtrl(); },
                      child: _KeyChip(
                        label: ctrlLocked ? 'Ctrl•' : 'Ctrl',
                        active: ctrlArmed || ctrlLocked,
                        onTap: onToggleCtrl,
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: _KeyChip(label: 'Alt', active: altArmed, onTap: onToggleAlt),
                  ),
                  if (onToggleSelectionMode != null)
                    Padding(
                      padding: const EdgeInsets.only(right: 5),
                      child: _KeyChip(
                        key: const Key('terminal-select-mode-toggle'),
                        label: compact ? '' : '선택',
                        icon: Icons.text_fields_rounded,
                        active: selectionMode,
                        onTap: onToggleSelectionMode!,
                      ),
                    ),
                  for (final def in keys)
                    Padding(
                      padding: const EdgeInsets.only(right: 5),
                      child: _KeyChip(
                        key: Key('aux-key-${def.id}'),
                        label: def.label,
                        icon: def.isPaste ? Icons.content_paste_rounded : null,
                        repeatable: def.repeatable,
                        onTap: def.isPaste ? onPaste : () => onKey(def.seq),
                      ),
                    ),
                  if (onOpenKeySettings != null)
                    Padding(
                      padding: const EdgeInsets.only(right: 5),
                      child: _KeyChip(
                        key: const Key('terminal-aux-settings-btn'),
                        label: '',
                        icon: Icons.tune_rounded,
                        onTap: onOpenKeySettings!,
                      ),
                    ),
                ],
              ),
            ),
          ),
          const SizedBox(width: 5),
          if (onToggleDirectInput != null) ...[
            _KeyChip(
              key: const Key('terminal-direct-kbd-toggle'),
              label: compact ? '' : '직접',
              icon: Icons.keyboard_rounded,
              active: directInputOpen,
              onTap: onToggleDirectInput!,
            ),
            const SizedBox(width: 4),
          ],
          _KeyChip(
            key: const Key('terminal-kbd-toggle'),
            label: compact ? '' : '입력창',
            icon: keyboardOpen ? Icons.keyboard_hide_rounded : Icons.edit_note_rounded,
            active: keyboardOpen,
            onTap: onToggleKeyboard,
          ),
          const SizedBox(width: 4),
          _KeyChip(
            key: const Key('terminal-send-enter'),
            label: '⏎',
            accent: true,
            onTap: () => onKey('\r'),
          ),
        ],
      ),
    );
  }
}

class _KeyChip extends StatefulWidget {
  const _KeyChip({super.key, required this.label, this.icon, this.active = false, this.accent = false, this.repeatable = false, required this.onTap});
  final String label;
  final IconData? icon;
  final bool active;
  final bool accent;
  final bool repeatable;
  final VoidCallback onTap;

  @override
  State<_KeyChip> createState() => _KeyChipState();
}

class _KeyChipState extends State<_KeyChip> {
  Timer? _repeat;

  void _stopRepeat() { _repeat?.cancel(); _repeat = null; }

  @override
  void dispose() { _stopRepeat(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final bg = widget.accent ? p.accent : (widget.active ? p.fg : p.raised);
    final fg = widget.accent ? Colors.white : (widget.active ? p.bg : p.fg);
    final border = widget.accent ? p.accent : (widget.active ? p.fg : p.border);
    return GestureDetector(
      onLongPressStart: widget.repeatable
          ? (_) {
              HapticFeedback.selectionClick();
              widget.onTap();
              _repeat?.cancel();
              _repeat = Timer.periodic(const Duration(milliseconds: 85), (_) => widget.onTap());
            }
          : null,
      onLongPressEnd: widget.repeatable ? (_) => _stopRepeat() : null,
      onLongPressCancel: widget.repeatable ? _stopRepeat : null,
      child: InkWell(
        onTap: () { HapticFeedback.selectionClick(); widget.onTap(); },
        borderRadius: BorderRadius.circular(8),
        child: Container(
          constraints: const BoxConstraints(minWidth: 38, minHeight: 34),
          alignment: Alignment.center,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(8), border: Border.all(color: border)),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (widget.icon != null) Icon(widget.icon, size: 15, color: fg),
              if (widget.icon != null && widget.label.isNotEmpty) const SizedBox(width: 4),
              if (widget.label.isNotEmpty)
                Text(widget.label, style: TextStyle(color: fg, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
            ],
          ),
        ),
      ),
    );
  }
}
