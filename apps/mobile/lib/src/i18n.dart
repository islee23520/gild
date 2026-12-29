import 'dart:ui' show Locale, PlatformDispatcher;

const List<String> kSupportedAppLocales = ['auto', 'en', 'ko', 'ja'];
const Map<String, String> kAppLocaleLabels = {
  'auto': 'Auto',
  'en': 'English',
  'ko': '한국어',
  'ja': '日本語',
};

String normalizeAppLocale(String? raw) {
  final s = (raw ?? '').trim().toLowerCase();
  if (s == 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  if (s == 'ko' || s.startsWith('ko-') || s.startsWith('ko_')) return 'ko';
  if (s == 'ja' || s.startsWith('ja-') || s.startsWith('ja_')) return 'ja';
  return 'auto';
}

String detectSystemLocaleCode([Locale? overrideLocale]) {
  final code = (overrideLocale ?? PlatformDispatcher.instance.locale).languageCode.toLowerCase();
  if (code == 'ko') return 'ko';
  if (code == 'ja') return 'ja';
  return 'en';
}

String resolveAppLocaleCode(String? pref, {Locale? systemLocale}) {
  final norm = normalizeAppLocale(pref);
  return norm == 'auto' ? detectSystemLocaleCode(systemLocale) : norm;
}

String resolveVoiceBcp47Locale(String? pref, {Locale? systemLocale}) {
  final norm = normalizeAppLocale(pref);
  if (norm == 'ko') return 'ko-KR';
  if (norm == 'en') return 'en-US';
  if (norm == 'ja') return 'ja-JP';
  if (systemLocale == null) return 'ko-KR';
  final sys = systemLocale.languageCode.toLowerCase();
  if (sys == 'en') return 'en-US';
  if (sys == 'ja') return 'ja-JP';
  return 'ko-KR';
}

class GildI18n {
  static const Map<String, Map<String, String>> catalog = {
    'en': {
      'settings.title': 'Settings',
      'settings.language': 'Language',
      'settings.languageHint': 'Follows device locale on Auto (EN · KO · JA)',
      'settings.appearance': 'Appearance',
      'settings.system': 'System',
      'settings.light': 'Light',
      'settings.dark': 'Dark',
      'settings.connection': 'Relay Connection',
      'settings.machineStatus': 'Host Status',
      'nav.chat': 'Chat',
      'nav.tools': 'Tools',
      'nav.settings': 'Settings',
      'tools.work': 'Work',
      'tools.git': 'Git',
      'tools.browser': 'Browser',
      'tools.artifacts': 'Artifacts',
      'tools.config': 'Config',
      'br.global': 'Global',
      'br.shared': 'Shared',
      'br.readOnly': 'Read-Only',
      'br.control': 'Control',
      'br.bookmarks': 'Bookmarks',
      'br.context': 'Context',
      'br.emptyTitle': '{scope} Isolated Browser',
      'br.emptyDesc': 'Enter a URL to browse in a fully isolated profile (zero external browser sync).',
      'br.ariaShow': 'ARIA Snapshot',
      'br.ariaHide': 'Hide ARIA',
      'sb.spaces': 'Spaces',
      'sb.priority': 'Priority',
      'sb.sessions': 'Sessions',
    },
    'ko': {
      'settings.title': '설정',
      'settings.language': '언어 / Language',
      'settings.languageHint': 'Auto 선택 시 기기 언어를 자동 감지합니다 (EN · KO · JA)',
      'settings.appearance': '화면 테마',
      'settings.system': '시스템',
      'settings.light': '라이트',
      'settings.dark': '다크',
      'settings.connection': '릴레이 연결',
      'settings.machineStatus': '호스트 상태',
      'nav.chat': '채팅',
      'nav.tools': '도구',
      'nav.settings': '설정',
      'tools.work': '작업',
      'tools.git': 'Git',
      'tools.browser': '브라우저',
      'tools.artifacts': '아티팩트',
      'tools.config': '설정',
      'br.global': '글로벌',
      'br.shared': '공용',
      'br.readOnly': '보기 전용',
      'br.control': '제어 허용',
      'br.bookmarks': '북마크',
      'br.context': '맥락',
      'br.emptyTitle': '{scope} 격리 브라우저',
      'br.emptyDesc': 'URL을 입력해 완전 격리 브라우저에서 여세요. (외부 브라우저 동기화 없음)',
      'br.ariaShow': 'ARIA 스냅샷',
      'br.ariaHide': 'ARIA 접기',
      'sb.spaces': '스페이스',
      'sb.priority': '우선순위',
      'sb.sessions': '세션',
    },
    'ja': {
      'settings.title': '設定',
      'settings.language': '言語 / Language',
      'settings.languageHint': 'Auto では端末の言語を自動判定します (EN · KO · JA)',
      'settings.appearance': '外観テーマ',
      'settings.system': 'システム',
      'settings.light': 'ライト',
      'settings.dark': 'ダーク',
      'settings.connection': 'リレー接続',
      'settings.machineStatus': 'ホスト状態',
      'nav.chat': 'チャット',
      'nav.tools': 'ツール',
      'nav.settings': '設定',
      'tools.work': '作業',
      'tools.git': 'Git',
      'tools.browser': 'ブラウザ',
      'tools.artifacts': '成果物',
      'tools.config': '設定',
      'br.global': 'グローバル',
      'br.shared': '共有',
      'br.readOnly': '閲覧専用',
      'br.control': '操作許可',
      'br.bookmarks': 'ブックマーク',
      'br.context': '文脈',
      'br.emptyTitle': '{scope} 分離ブラウザ',
      'br.emptyDesc': 'URLを入力して完全分離ブラウザで開いてください。（外部ブラウザ同期なし）',
      'br.ariaShow': 'ARIAスナップショット',
      'br.ariaHide': 'ARIAを閉じる',
      'sb.spaces': 'スペース',
      'sb.priority': '優先',
      'sb.sessions': 'セッション',
    },
  };

  static String t(String key, {String? localePref, Locale? systemLocale, Map<String, Object?>? vars}) {
    final lang = resolveAppLocaleCode(localePref, systemLocale: systemLocale);
    var out = catalog[lang]?[key] ?? catalog['en']?[key] ?? key;
    if (vars != null && vars.isNotEmpty) {
      vars.forEach((k, v) {
        out = out.replaceAll('{$k}', '${v ?? ''}');
      });
    }
    return out;
  }
}
