const int kMobileSlimComposerMaxLen = 42;

bool shouldUseSlimMobileComposer({
  required String text,
  required bool expandedEditor,
  required bool callActive,
  required bool menuOpen,
  required bool isCover,
}) {
  if (isCover || expandedEditor || callActive || menuOpen) return false;
  return !text.contains('\n') && text.length < kMobileSlimComposerMaxLen;
}

int resolveMobileComposerMaxLines({
  required bool isCover,
  required bool isCompactLandscape,
  required bool keyboardVisible,
  required bool expandedEditor,
}) {
  if (isCover) return 2;
  if (expandedEditor) return keyboardVisible ? 6 : 9;
  if (isCompactLandscape || keyboardVisible) return 3;
  return 4;
}
