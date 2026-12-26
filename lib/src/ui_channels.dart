import 'package:flutter/foundation.dart';

/// Fine-grained revision channels so each UI region rebuilds only when its own
/// slice of controller state changes.
class UiChannels {
  final ValueNotifier<int> theme = ValueNotifier<int>(0);
  final ValueNotifier<int> chrome = ValueNotifier<int>(0);
  final ValueNotifier<int> feed = ValueNotifier<int>(0);
  final ValueNotifier<int> status = ValueNotifier<int>(0);
  final ValueNotifier<int> composer = ValueNotifier<int>(0);
  final ValueNotifier<int> inspector = ValueNotifier<int>(0);
  final ValueNotifier<int> scrollBottom = ValueNotifier<int>(0);
  bool _disposed = false;

  void bump(ValueNotifier<int> ch) {
    if (!_disposed) ch.value++;
  }

  void bumpAll() {
    bump(chrome);
    bump(feed);
    bump(status);
    bump(composer);
    bump(inspector);
  }

  void onState() {
    bump(chrome);
    bump(feed);
    bump(status);
  }

  void onChat({bool threadsChanged = false}) {
    bump(feed);
    bump(status);
    bump(inspector);
    if (threadsChanged) bump(composer);
  }

  void onSide({bool composerChanged = false}) {
    bump(inspector);
    bump(status);
    if (composerChanged) bump(composer);
  }

  void onViewMode() {
    bump(chrome);
    bump(feed);
  }

  void onTheme() {
    bump(theme);
    bump(chrome);
  }

  void onDoriThread() {
    bump(feed);
    bump(composer);
    bump(inspector);
  }

  void onMainAgentIcon() {
    bump(chrome);
    bump(feed);
    bump(composer);
    bump(inspector);
  }

  void dispose() {
    _disposed = true;
    theme.dispose();
    chrome.dispose();
    feed.dispose();
    status.dispose();
    composer.dispose();
    inspector.dispose();
    scrollBottom.dispose();
  }
}
