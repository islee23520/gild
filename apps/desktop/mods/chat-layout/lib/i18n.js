export const LOCALE_KEY = 'chat-layout.locale';
export const SUPPORTED_LOCALES = ['auto', 'en', 'ko', 'ja'];
export const LOCALE_LABELS = { auto: 'Auto', en: 'English', ko: '한국어', ja: '日本語' };

const ROWS = {
  'sb.spaces': ['Spaces', 'Spaces', 'Spaces'],
  'sb.priority': ['Priority', 'Priority', 'Priority'],
  'sb.sessions': ['Sessions', 'Sessions', 'Sessions'],
  'sb.spacesHdr': ['Spaces', '스페이스', 'スペース'],
  'sb.priorityHdr': ['Priority Agents', '우선순위 에이전트', '優先エージェント'],
  'sb.newSpace': ['New space', '새 스페이스 열기', '新しいスペース'],
  'sb.machines': ['Machines · Mesh status', '머신 · 메시 연결 상태', 'マシン・メッシュ接続状態'],
  'sb.resume': ['Resume previous session', '이전 세션 이어가기 (Resume)', '以前のセッションを再開'],
  'sb.search': ['Search spaces & agents', '스페이스 · 에이전트 검색', 'スペース・エージェント検索'],
  'sb.quickAgent': ['Launch default agent', '기본 에이전트 즉시 실행', '既定エージェントを即時起動'],
  'sb.newAgent': ['New agent or resume session', '새 에이전트 실행 또는 이전 세션 이어가기', '新規エージェント / セッション再開'],
  'sb.hide': ['Hide sidebar', '사이드바 닫기', 'サイドバーを閉じる'],
  'sb.open': ['Show sidebar', '사이드바 열기', 'サイドバーを開く'],
  'sb.footerCompact': ['Hosts {m} · {a}', '머신 {m} · {a}', 'マシン {m} · {a}'],
  'sb.footerFull': ['Hosts {m} · Agents {a}', '머신 {m} · 에이전트 {a}', 'マシン {m} · エージェント {a}'],
  'sb.workingCompact': ['{n} active', '{n} 활성', '{n} 稼働'],
  'sb.workingFull': ['{n} working', '{n} 응답 중', '{n} 応答中'],
  'sb.blocked': ['{n} waiting', '{n} 대기', '{n} 待機'],
  'top.palette': ['Command palette ({hint})', '명령 팔레트 열기 ({hint})', 'コマンドパレット ({hint})'],
  'top.theme': ['Theme & Language ({theme})', '테마 · 언어 변경 ({theme})', 'テーマ・言語 ({theme})'],
  'top.keys': ['Keyboard shortcuts', '단축키 설정 (Keys)', 'ショートカット設定'],
  'top.layout': ['Switch layout ({layout})', '레이아웃 전환 ({layout})', 'レイアウト切替 ({layout})'],
  'top.rightOpen': ['Open right panel', '오른쪽 패널 열기 (Diff · Git · Todo · 아티팩트)', '右パネルを開く'],
  'top.rightClose': ['Close right panel', '오른쪽 패널 닫기', '右パネルを閉じる'],
  'top.language': ['LANGUAGE', '언어 / LANGUAGE', '言語 / LANGUAGE'],
  'rs.factory': ['Factory', '팩토리', 'ファクトリー'],
  'rs.work': ['Work', '작업', '作業'],
  'rs.git': ['Git', 'Git', 'Git'],
  'rs.browser': ['Browser', '브라우저', 'ブラウザ'],
  'rs.browserShort': ['Web', '웹', 'Web'],
  'rs.artifacts': ['Artifacts', '아티팩트', '成果物'],
  'rs.artifactsShort': ['Files', '파일', 'ファイル'],
  'rs.config': ['Config', '설정', '設定'],
  'rs.home': ['Home', '홈', 'ホーム'],
  'rs.threads': ['Threads', '스레드', 'スレッド'],
  'rs.rooms': ['Rooms', '룸', 'ルーム'],
  'rs.backWork': ['Back to work overview', '작업 요약으로 돌아가기', '作業サマリーへ戻る'],
  'rs.syncNow': ['Sync right panel now', '오른쪽 패널 지금 동기화', '右パネルを今すぐ同期'],
  'rs.searchOpen': ['Open panel search', '패널 내 검색 열기', 'パネル内検索を開く'],
  'rs.searchClose': ['Close panel search', '패널 검색 닫기', 'パネル内検索を閉じる'],
  'rs.close': ['Close right panel', '오른쪽 패널 닫기', '右パネルを閉じる'],
  'br.global': ['Global', '글로벌', 'グローバル'],
  'br.shared': ['Shared', '공용', '共有'],
  'br.readOnly': ['Read-Only', '보기 전용', '閲覧専用'],
  'br.control': ['Control', '제어 허용', '操作許可'],
  'br.bookmarks': ['Bookmarks', '북마크', 'ブックマーク'],
  'br.context': ['Context', '맥락', '文脈'],
  'br.back': ['Back', '뒤로', '戻る'],
  'br.forward': ['Forward', '앞으로', '進む'],
  'br.reload': ['Reload', '새로고침', '再読込'],
  'br.go': ['Go', '이동', '移動'],
  'br.pin': ['Bookmark page', '이 페이지 북마크', 'ブックマーク追加'],
  'br.unpin': ['Remove bookmark', '북마크 해제', 'ブックマーク解除'],
  'br.bmTitle': ['Bookmarks ({n})', '북마크 ({n})', 'ブックマーク ({n})'],
  'br.bmIso': ['Zero external sync · Isolated profile', '외부 동기화 없음 · 완전 격리', '外部同期なし・完全分離'],
  'br.bmEmpty': ['No saved bookmarks yet.', '저장된 북마크가 없습니다.', '保存されたブックマークはありません。'],
  'br.emptyTitle': ['{scope} Isolated Browser', '{scope} 격리 브라우저', '{scope} 分離ブラウザ'],
  'br.emptyDesc': [
    'Enter a URL to browse in a fully isolated profile (zero external browser sync).',
    'URL을 입력해 완전 격리 브라우저에서 여세요. (외부 브라우저 동기화 없음)',
    'URLを入力して完全分離ブラウザで開いてください。（外部ブラウザ同期なし）',
  ],
  'br.session': ['Session {name}', '세션 {name}', 'セッション {name}'],
  'br.ariaShow': ['ARIA Snapshot', 'ARIA 스냅샷', 'ARIAスナップショット'],
  'br.ariaHide': ['Hide ARIA', 'ARIA 접기', 'ARIAを閉じる'],
  'br.ctxTitle': ['Browser context added', '브라우저 맥락 전달', 'ブラウザ文脈を挿入'],
  'br.ctxBody': ['Inserted {name} context into composer.', '{name} 맥락을 입력창에 넣었습니다.', '{name} の文脈を入力欄に追加しました。'],
  'av.title': ['Choose Avatar', '아바타 선택', 'アバター選択'],
  'av.portrait': ['Portrait', '캐릭터 초상화', 'ポートレート'],
  'av.auto': ['Auto', '자동', '自動'],
  'av.colors': ['Background & Accent Color', '배경 · 액센트 컬러', '背景・アクセントカラー'],
  'av.defaultBg': ['Default', '기본 배경', '既定'],
  'av.reset': ['Reset', '초기화', 'リセット'],
  'av.cancel': ['Cancel', '취소', 'キャンセル'],
  'av.save': ['Save', '저장', '保存'],
  'av.saved': ['Avatar saved', '아바타 저장됨', 'アバターを保存しました'],
  'av.resetDone': ['Avatar reset to default.', '기본 아바타로 복원했습니다.', '既定アバターに戻しました。'],
  'fb.invite': ['Invite', '초대', '招待'],
  'fb.terminalOnly': ['Terminal only', '터미널 전용', 'ターミナル専用'],
  'fb.newTab': ['New agent / terminal', '새 에이전트 / 터미널 열기', '新規エージェント / ターミナル'],
  'fb.resume': ['Resume previous session', '이전 세션 이어가기 (Ctrl+Shift+R)', '以前のセッションを再開'],
  'fb.refresh': ['Refresh chat & status', '대화 및 상태 새로고침', '会話と状態を更新'],
};

const DICT = { en: {}, ko: {}, ja: {} };
for (const [k, [en, ko, ja]] of Object.entries(ROWS)) {
  DICT.en[k] = en;
  DICT.ko[k] = ko;
  DICT.ja[k] = ja;
}

export const normalizeLocale = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en';
  if (s === 'ko' || s.startsWith('ko-') || s.startsWith('ko_')) return 'ko';
  if (s === 'ja' || s.startsWith('ja-') || s.startsWith('ja_')) return 'ja';
  return 'auto';
};

export const detectSystemLocale = (hint = '') => {
  const raw = String(hint || (() => {
    try { return Intl?.DateTimeFormat?.().resolvedOptions?.().locale || ''; } catch { return ''; }
  })()).trim().toLowerCase();
  if (raw.startsWith('ko')) return 'ko';
  if (raw.startsWith('ja')) return 'ja';
  return 'en';
};

export const resolveActiveLocale = (pref = 'auto', systemHint = '') => {
  const norm = normalizeLocale(pref);
  return norm === 'auto' ? detectSystemLocale(systemHint) : norm;
};

export const tr = (key, vars = null, pref = 'auto', systemHint = '') => {
  const lang = resolveActiveLocale(pref, systemHint);
  let out = DICT[lang]?.[key] ?? DICT.en[key] ?? String(key || '');
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v ?? ''));
  }
  return out;
};

export const getI18nCatalog = () => DICT;
