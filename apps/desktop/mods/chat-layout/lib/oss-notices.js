export const GILD_APP_LICENSE = 'Apache-2.0';
export const GILD_NOTICES_URL = 'https://github.com/islee23520/gild/blob/main/THIRD-PARTY-NOTICES';
export const GILD_OSS_DISCLAIMER =
  'Herdr, Doriterm, GitHub, Apple 등 서드파티 표기는 호환성 및 사용 사실 안내 목적이며 공식 제휴를 의미하지 않습니다.';

export const GILD_STACK_NOTICES = Object.freeze([
  Object.freeze({
    name: 'Herdr (herdr-app · herdr-core hc)',
    license: 'Apache-2.0',
    role: 'GPUI + QuickJS 데스크톱 창 호스트 및 영구 크로스플랫폼 PTY 멀티플렉서',
  }),
  Object.freeze({
    name: 'Doriterm (doriface-host)',
    license: 'Mesh Interop',
    role: 'macOS · Linux · Windows 간 hc 세션 연결을 위한 멀티 머신 메시 데몬 호환 연동',
  }),
  Object.freeze({
    name: 'Lucide Icons',
    license: 'ISC',
    role: '데스크톱 UI 모노크롬 SVG 아이콘 (Cole Bemis / Lucide Contributors)',
  }),
  Object.freeze({
    name: 'Three.js (0.180.0)',
    license: 'MIT',
    role: '미디어 스튜디오 3D 메쉬 · 재질 · 스켈레톤/본 리깅 인터랙티브 뷰어',
  }),
  Object.freeze({
    name: 'gildd (Rust Crates)',
    license: 'MIT / Apache-2.0 / BSD-3',
    role: 'tokio · axum · rustls · x25519-dalek · aes-gcm · rusqlite 아웃바운드 E2EE v2 데몬',
  }),
  Object.freeze({
    name: 'gild-relay (Node.js 22+ ESM) & Python 3 Probes',
    license: 'MIT / PSF',
    role: '외부 의존성 없는 Node.js SQLite WAL 릴레이 및 Python 3 표준 라이브러리 프로브',
  }),
  Object.freeze({
    name: 'Flutter · xterm.dart · cryptography · webview_flutter',
    license: 'BSD-3 / MIT / Apache-2.0',
    role: 'iOS · iPadOS · Android 네이티브 클라이언트, ANSI/VT 터미널 및 E2EE v2',
  }),
  Object.freeze({
    name: 'Simple Icons · LobeHub Icons · IBM Plex · JetBrains Mono',
    license: 'CC0 / MIT / OFL-1.1',
    role: 'herdr-app 런타임 브랜드 아이콘 및 웹 타이포그래피',
  }),
]);
