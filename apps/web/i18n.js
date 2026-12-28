(() => {
  const STORAGE_KEY = 'gild.lang';
  const SUPPORTED = new Set(['en', 'ko']);

  const DICT = {
    en: {
      'meta.title': 'Gild — AI Agent Team Chat Workspace',
      'meta.description': 'Connect coding agent sessions across macOS, Linux, and Windows into one E2EE v2 team chat workspace on desktop, iPad, and mobile.',
      'nav.architecture': 'Architecture',
      'nav.preview': 'Preview',
      'nav.cast': 'Crew',
      'nav.security': 'E2EE',
      'nav.stack': 'Stack',
      'nav.selfhost': 'Self-Host',
      'nav.access': 'Access',
      'nav.githubAria': 'Gild GitHub repository (open source & self-hosting)',
      'nav.githubTitle': 'GitHub repository · Self-hosting',
      'nav.signIn': 'GitHub Sign In',
      'nav.requestAccess': 'Request Access',
      'nav.manageAccess': 'Manage Access',
      'nav.install': 'Install',
      'nav.adminPending': '@{login} · {count} pending',

      'hero.eyebrow': 'DESKTOP · IPAD · MOBILE · E2EE V2',
      'hero.titleHtml': 'Every machine\'s<br>agent sessions,<br>in one encrypted room.',
      'hero.leadHtml': 'Bring coding agents running across macOS, Linux, and Windows into <strong>Gild</strong> — one shared team-chat workspace. Chat, inspect tables and diffs, switch to a live terminal, and approve work from desktop, iPad, or mobile with end-to-end encrypted payloads (<strong>E2EE v2</strong>).',
      'install.copy': 'Copy',
      'install.copied': 'Copied',
      'install.selectCopy': 'Select & copy',
      'install.iosTitle': 'Gild iOS Public Beta (TestFlight)',
      'install.iosChecking': 'Checking relay health for the TestFlight beta link…',
      'install.iosBtn': 'Install via TestFlight ↗',
      'install.iosUnavailable': 'TestFlight public beta link coming soon',
      'install.iosOffline': 'Offline preview — loaded automatically from relay health',
      'install.iosVerUnavailable': '{ver} · TestFlight link coming soon',
      'install.iosVerBeta': '{ver} · TestFlight Public Beta',
      'install.iosDefaultBeta': 'TestFlight Public Beta · iPhone & iPad',
      'install.apkTitle': 'Gild Android APK',
      'install.apkMetaDefault': 'Signed Release · Android · E2EE v2',
      'install.apkMetaVer': '{ver} · Android · E2EE v2',
      'install.apkUnavailable': 'Android APK build not published yet',
      'install.apkBtn': 'Download APK',
      'install.footHtml': 'Works with your existing <code>hc</code> terminal mesh and installs the desktop chat layout across macOS, Linux, and Windows.',

      'stage.msg1': 'Finished verifying the Swarm × DAG layered graph and Markdown table renderer. Ready to merge?',
      'stage.msg2': 'Desktop, iPad, and mobile UI tests and chunked encrypted media transfers are all green.',
      'stage.msg3': 'Device session keys verified. Revoked hosts are removed from the trusted host list on disconnect.',

      'arch.1.title': 'Multi-Machine Team Chat',
      'arch.1.descHtml': 'Follow coding agents and <code>hc</code> terminal sessions across multiple computers in one room, and switch into a live terminal whenever you need direct control.',
      'arch.2.title': 'End-to-End Encryption (E2EE v2)',
      'arch.2.desc': 'X25519 key exchange and AES-256-GCM encrypt chat, terminal, and media payloads between paired hosts and client devices. The relay forwards ciphertext envelopes.',
      'arch.3.title': 'Omarchy Theme Sync',
      'arch.3.desc': 'Live theme tokens verified for WCAG AA 4.5:1 contrast stay consistent across desktop, iPad, and mobile clients.',
      'arch.4.title': 'One Workspace Across Devices',
      'arch.4.desc': 'Desktop chat layout, iPad split workspace, Android APK, and iOS TestFlight share the same sessions, diffs, artifacts, and crew roster.',

      'preview.title': 'Desktop and mobile, one workspace.',
      'preview.subtitle': 'The 3-pane desktop orchestration view and mobile messenger stay synced with the same sessions, Omarchy theme, and agent crew.',
      'preview.modeBoth': 'Side by Side',
      'preview.modeDesktop': 'Desktop',
      'preview.modeMobile': 'Mobile',
      'preview.themeLabel': 'Live Theme',
      'preview.iconLabel': 'Icon',
      'preview.autoCycle': 'Auto Cycle',

      'mock.tbTitle': 'Multi-Machine · E2EE v2 Sync',
      'mock.panelBtn': 'Panel',
      'mock.spacesTitle': 'Spaces',
      'mock.newSession': '+ New Session',
      'mock.directSub': 'Online · Direct Hub',
      'mock.machinesCount': '3 hosts',
      'mock.subTitle': 'E2EE media & Markdown table check',
      'mock.userMsg': 'Check encrypted media transfer and host revocation state.',
      'mock.soraReplyHtml': 'Host agent <code>E2EE v2</code> key exchange and session routing are healthy.',
      'mock.leoTyping': 'Leo is typing…',
      'mock.stop': 'Stop',
      'mock.composerPlaceholder': 'Message #workspace-core…',
      'mock.enterSend': 'Enter to send',
      'mock.tabWork': 'Work',
      'mock.tabGit': 'Git',
      'mock.tabArt': 'Artifacts',
      'mock.tabSlack': 'Slack',
      'mock.runtimeTitle': 'RUNTIME',
      'mock.gitWorktree': 'GIT · WORKTREES',
      'mock.gitChanges': 'GIT · CHANGES · GRAPH',
      'mock.pillGraph': 'Graph',
      'mock.pillWorktree': 'Worktrees',
      'mock.artTitle': 'ARTIFACTS',
      'mock.slackConnected': 'Connected',
      'mock.slackMsg1': 'Please review relay deploy',
      'mock.slackMsg2': 'Verified e2ee-v2 cutover',
      'mock.slackMsg3': 'Omarchy contrast check passed',
      'mock.slackReply': 'Reply in thread…',
      'mock.mChat': 'Chat',
      'mock.mTerm': 'Term',
      'mock.mUserMsg': 'Show encrypted relay and theme sync status on mobile.',
      'mock.mConnTitleHtml': 'Connected (<code>E2EE v2</code>)',
      'mock.mConnDesc': 'X25519 key exchange and encrypted media decryption run identically on mobile.',
      'mock.mTblCol1': 'Area',
      'mock.mTblCol2': 'Status',
      'mock.mTblRow1': 'Host Link',
      'mock.mTblRow2': 'Cipher',
      'mock.mTyping': 'Juno is typing…',
      'mock.mInput': 'Message Juno (@ files · / commands)',
      'mock.mAtFile': '@ files',
      'mock.mSlashCmd': '/ cmd',
      'mock.dockSessions': 'Sessions',
      'mock.dockChat': 'Chat',
      'mock.dockTools': 'Tools',
      'mock.dockSettings': 'Settings',

      'cast.title': 'Eight agent teammates instead of raw logs.',
      'cast.subtitle': 'Each session gets a distinct portrait by role and machine so you can scan multi-session work at a glance.',

      'sec.title': 'Encrypted payloads between your host and devices.',
      'sec.subtitle': 'Chat transcripts, terminal streams, and media chunks are encrypted with E2EE v2 between your Gild host and paired clients.',
      'sec.relayRole': 'CIPHERTEXT RELAY',
      'sec.relaySpec': 'Forwards encrypted RPC · PTY · media',
      'sec.relayNote': 'Invite Gate · Host Revocation',
      'sec.p1.title': 'End-to-End Encryption (E2EE v2)',
      'sec.p1.desc': 'X25519 key exchange, HKDF-SHA256, and AES-256-GCM encrypt session payloads between paired hosts and clients. Unencrypted legacy connections are rejected when E2EE is enforced.',
      'sec.p2.title': 'Invite-Gated GitHub Access',
      'sec.p2.desc': 'Sign in with GitHub Device Flow to request access. Only approved GitHub accounts can connect, and revoking a host or device drops its active tunnel.',
      'sec.p3.title': 'Per-Account Host Isolation',
      'sec.p3.desc': 'Each user pairs their own machines to their own account. In relay-only mode, hosts, terminals, and artifacts remain isolated per GitHub login.',

      'stack.eyebrow': 'BACKEND ARCHITECTURE · OPEN SOURCE',
      'stack.title': 'Built on Herdr, Rust, Node.js, and Flutter.',
      'stack.subtitle': 'Every layer of Gild is inspectable open-source software — from the Herdr native terminal shell and Doriterm mesh to the Rust host daemon, zero-dependency Node.js relay, and Flutter mobile clients.',
      'stack.c1.title': 'Herdr (herdr-app & herdr-core hc)',
      'stack.c1.descHtml': 'Gild\'s desktop client runs as a modular layout inside <strong>herdr-app</strong> (GPUI + QuickJS) directly over <strong>herdr-core (<code>hc</code>)</strong> persistent PTY sessions — keeping native terminals first-class.',
      'stack.c2.title': 'Doriterm (doriface-host)',
      'stack.c2.descHtml': 'Integrates cleanly with <strong>doriface-host</strong> so <code>hc</code> sessions across macOS, Linux, and Windows hosts appear together in one sidebar without dual daemons.',
      'stack.c3.title': 'gildd (Rust Host Agent)',
      'stack.c3.descHtml': 'Compiled Rust 2021 daemon using <code>tokio</code>, <code>axum</code>, <code>rustls</code> (zero OpenSSL), <code>x25519-dalek</code>, <code>aes-gcm</code>, and bundled <code>rusqlite</code> WAL for outbound E2EE v2 tunnels.',
      'stack.c4.title': 'gild-relay (Node.js 22+)',
      'stack.c4.descHtml': 'Zero external npm runtime dependencies — built strictly on Node.js HTTP/WebSocket, <code>node:crypto</code>, and built-in SQLite WAL with GitHub Device Flow and invite approval.',
      'stack.c5.title': 'Stdlib Probes & 3D / AV Studio',
      'stack.c5.descHtml': 'Stdlib-only Python 3 probes read agent transcripts, Git graphs/diffs, and Swarm × DAG runs. Media Studio uses <strong>Three.js</strong> for 3D mesh/rig inspection and optional host <code>ffmpeg</code>/<code>ffprobe</code> for video keyframes.',
      'stack.c6.title': 'Flutter Native Client',
      'stack.c6.descHtml': 'Single native codebase for iOS, iPadOS, and Android built with <strong>Flutter</strong>, <code>xterm</code> ANSI/VT terminal emulation, <code>cryptography</code> E2EE v2, and <code>webview_flutter</code>.',
      'oss.eyebrow': 'OPEN-SOURCE LICENSES & NOTICES',
      'oss.title': 'Third-Party Components & Attribution',
      'oss.licenseBtn': 'Gild LICENSE (Apache-2.0) ↗',
      'oss.noticesBtn': 'THIRD-PARTY-NOTICES ↗',
      'oss.r1': 'Desktop GPUI/QuickJS host & persistent PTY multiplexer',
      'oss.r2': 'Monochrome SVG icon set across desktop UI',
      'oss.r3': 'Interactive 3D mesh, material, and skeleton/bone viewer',
      'oss.r4': 'iOS, iPadOS, and Android client framework & plugins',
      'oss.r5': 'Mobile ANSI/VT terminal emulation & iOS iconography',
      'oss.r6': 'X25519 + HKDF-SHA256 + AES-256-GCM E2EE v2 in Dart',
      'oss.r7': 'Compiled host daemon networking, TLS, crypto, and SQLite',
      'oss.r8': 'Runtime brand marks via herdr-app & web typography',
      'oss.footnote': 'Compatibility and integration references to Herdr, Doriterm, GitHub, Apple, and other projects do not imply official endorsement or affiliation. Full license texts are included inside both the mobile and desktop apps and in THIRD-PARTY-NOTICES.',

      'sh.eyebrow': 'OPEN SOURCE · SELF-HOSTING',
      'sh.title': 'Run your own Gild relay server.',
      'sh.subtitle': 'Host your own isolated E2EE v2 relay on any VPS, home server, or Fly.io. Enable invite approval so only GitHub accounts you authorize can connect.',
      'sh.optA.title': 'VPS · Home Server Setup',
      'sh.optA.descHtml': 'Create a GitHub App with <strong>Device Flow</strong> enabled to get a Client ID, start the container, and put HTTPS (Caddy, Nginx, or Cloudflare Tunnel) in front of port <code>4178</code>.',
      'sh.optB.title': 'Fly.io Deploy · 3-Step Pairing',
      'sh.step1Html': 'In the <strong>Mobile / iPad app</strong>, open Settings → Connection, enter your relay URL (<code>https://gild.yourdomain.com</code>), and sign in with GitHub.',
      'sh.step2Html': 'Open <strong>Device Management</strong> to issue a 6-digit pairing code and pair your PC/Mac host.',
      'sh.step3Html': 'Verify the 12-char <strong>E2EE v2 Safety Code</strong> matches — with <code>HERDR_INVITE_APPROVAL=1</code>, unapproved accounts are held automatically.',
      'sh.readmeBtn': 'GitHub README Guide ↗',
      'sh.opsBtn': 'Security & Ops Docs ↗',

      'acc.eyebrow': '1-Click GitHub Access',
      'acc.title': 'Request Access with GitHub',
      'acc.desc': 'Authenticate once with GitHub Device Flow to submit your access request. Already-approved accounts and admins sign in immediately.',
      'acc.noteLabel': 'Short note for the admin (optional)',
      'acc.notePlaceholder': 'e.g. Desktop + mobile workspace access',
      'acc.oneClickBtn': 'Continue with GitHub (Request / Sign In)',

      'adm.eyebrow': 'GitHub Account · Admin',
      'adm.headingDefault': 'Auth Status & Admin Console',
      'adm.headingAdmin': '@{login} · Admin Console',
      'adm.headingUser': '@{login} · Approved Account',
      'adm.subtitleDefault': 'Sign in with GitHub to check your request status or open the admin approval queue automatically.',
      'adm.subtitleAdmin': 'Signed in as an admin. Review pending access requests or revoke existing access below.',
      'adm.subtitleUser': 'Your GitHub account is approved for Gild. Use the installer above or sign in from the mobile app.',
      'adm.refresh': 'Refresh',
      'adm.logout': 'Sign Out',
      'adm.loginBtn': 'Sign in with GitHub',
      'adm.deviceCodeLabel': 'Device Code',
      'adm.deviceOpen': 'Authorize on GitHub',
      'adm.cancel': 'Cancel',
      'adm.deviceHint': 'Once authorized on GitHub, this page completes automatically.',
      'adm.deviceHintActive': 'Once authorized on GitHub, your request or admin sign-in completes automatically.',
      'adm.tabPending': 'Pending',
      'adm.tabApproved': 'Approved',
      'adm.tabRevoked': 'Revoked',
      'adm.tabAll': 'All',
      'adm.emptyPending': 'No pending access requests right now.',
      'adm.emptyOther': 'No accounts in this state.',
      'adm.statusPending': 'Pending',
      'adm.statusApproved': 'Approved',
      'adm.statusRevoked': 'Revoked',
      'adm.noNote': 'No note',
      'adm.approve': 'Approve',
      'adm.revoke': 'Revoke',
      'adm.loadingUsers': 'Loading access requests…',
      'adm.authCheckFailed': 'Permission check failed ({status})',
      'adm.apiUnreachable': 'Could not reach the admin API.',
      'adm.userApproved': 'Approved @{login}',
      'adm.userRevoked': 'Revoked @{login}',
      'adm.actionFailed': 'Action failed',
      'adm.networkError': 'Network error while processing request.',
      'adm.startingDevice': 'Requesting GitHub device code…',
      'adm.startFailed': 'Could not start GitHub sign-in.',
      'adm.adminAuthed': 'Signed in as admin @{login}',
      'adm.userAuthed': 'Signed in as @{login} (approved)',
      'adm.userAuthedInvite': '@{login} is already approved. You can install and connect right away.',
      'adm.pendingOrCanceled': 'Pending admin approval or sign-in was canceled.',
      'adm.relayUnreachable': 'Could not connect to the relay server.',
      'adm.loggedOut': 'Signed out.',
      'adm.loginCanceled': 'Sign-in canceled.',

      'footer.stack': 'Stack & Licenses',
      'footer.selfhost': 'Self-Host',
      'footer.notices': 'Notices',
    },

    ko: {
      'meta.title': 'Gild — AI 에이전트 팀 채팅 워크스페이스',
      'meta.description': 'macOS · Linux · Windows의 코딩 에이전트 세션을 데스크톱·iPad·모바일에서 하나의 E2EE v2 팀 채팅으로 연결하는 워크스페이스, Gild.',
      'nav.architecture': '아키텍처',
      'nav.preview': '미리보기',
      'nav.cast': '크루',
      'nav.security': 'E2EE',
      'nav.stack': '기술 스택',
      'nav.selfhost': '셀프 호스팅',
      'nav.access': '접근 승인',
      'nav.githubAria': 'Gild GitHub 저장소 (오픈소스 · 셀프 호스팅)',
      'nav.githubTitle': 'GitHub 저장소 · 셀프 호스팅',
      'nav.signIn': 'GitHub 로그인',
      'nav.requestAccess': '초대 신청',
      'nav.manageAccess': '승인 관리',
      'nav.install': '설치하기',
      'nav.adminPending': '@{login} · 대기 {count}',

      'hero.eyebrow': 'DESKTOP · IPAD · MOBILE · E2EE V2',
      'hero.titleHtml': '모든 머신의<br>에이전트 세션,<br>암호화된 한 방에서.',
      'hero.leadHtml': 'macOS · Linux · Windows에서 실행 중인 코딩 에이전트들을 <strong>Gild</strong> 하나의 팀 채팅 워크스페이스로 연결합니다. 데스크톱·iPad·모바일 어디서든 종단간 암호화 페이로드(<strong>E2EE v2</strong>)로 대화하고, 표·Diff를 확인하고, 즉시 승인하세요.',
      'install.copy': '복사',
      'install.copied': '복사됨',
      'install.selectCopy': '선택 후 복사',
      'install.iosTitle': 'Gild iOS 공개 베타 (TestFlight)',
      'install.iosChecking': '릴레이 헬스 체크에서 베타 링크를 확인하는 중입니다',
      'install.iosBtn': 'TestFlight 설치 ↗',
      'install.iosUnavailable': 'TestFlight 공개 베타 링크 준비 중',
      'install.iosOffline': '오프라인 미리보기 — 릴레이 연결 시 자동 표시',
      'install.iosVerUnavailable': '{ver} · TestFlight 링크 준비 중',
      'install.iosVerBeta': '{ver} · TestFlight 공개 베타',
      'install.iosDefaultBeta': 'TestFlight 공개 베타 · iPhone & iPad',
      'install.apkTitle': 'Gild Android APK',
      'install.apkMetaDefault': 'Signed Release · Android · E2EE v2',
      'install.apkMetaVer': '{ver} · Android · E2EE v2',
      'install.apkUnavailable': 'APK 배포 준비 중 (릴레이 업로드 대기)',
      'install.apkBtn': 'APK 다운로드',
      'install.footHtml': '기존 <code>hc</code> 터미널 메시와 그대로 연동되며, macOS · Linux · Windows 데스크톱 채팅 레이아웃을 한 번에 설치합니다.',

      'stage.msg1': 'Swarm × DAG 계층 레이아웃과 마크다운 테이블 렌더러 검증을 마쳤습니다. 병합 진행할까요?',
      'stage.msg2': '데스크톱·iPad·모바일 UI 통합 테스트와 암호화 미디어 전송 검증이 모두 통과했습니다.',
      'stage.msg3': '기기 간 세션 키 검증 완료. 접근이 회수된 호스트는 신뢰 목록에서 제외됩니다.',

      'arch.1.title': '멀티 머신 팀 채팅',
      'arch.1.descHtml': '여러 컴퓨터의 코딩 에이전트와 <code>hc</code> 터미널 세션을 한 방에 모아 깔끔하게 대화하고, 필요할 때 즉시 터미널 모드로 전환합니다.',
      'arch.2.title': '종단간 암호화 (E2EE v2)',
      'arch.2.desc': 'X25519 키 교환과 AES-256-GCM 암호화로 페어링된 호스트와 클라이언트 간 대화·터미널·미디어 페이로드를 보호하며 릴레이는 암호문 봉투만 중계합니다.',
      'arch.3.title': 'Omarchy 테마 동기화',
      'arch.3.desc': 'WCAG AA 4.5:1 명도 대비가 검증된 실시간 테마 토큰을 데스크톱·iPad·모바일 전체에 일관되게 동기화합니다.',
      'arch.4.title': '전 기기 일관 경험',
      'arch.4.desc': '데스크톱 채팅 레이아웃, iPad 2단 워크스페이스, Android APK, iOS TestFlight 공개 베타가 같은 세션·표·아티팩트·크루를 공유합니다.',

      'preview.title': '데스크톱과 모바일, 하나의 워크스페이스.',
      'preview.subtitle': 'PC의 3단 오케스트레이션 화면과 모바일 메신저 UI가 같은 세션·같은 Omarchy 테마·같은 동료로 동기화됩니다.',
      'preview.modeBoth': '함께 보기',
      'preview.modeDesktop': 'Desktop',
      'preview.modeMobile': 'Mobile',
      'preview.themeLabel': '실시간 테마',
      'preview.iconLabel': '아이콘',
      'preview.autoCycle': '자동 순환',

      'mock.tbTitle': '멀티 머신 · E2EE v2 동기화',
      'mock.panelBtn': '패널',
      'mock.spacesTitle': '스페이스',
      'mock.newSession': '+ 새 세션',
      'mock.directSub': '온라인 · 다이렉트 허브',
      'mock.machinesCount': '머신 3',
      'mock.subTitle': 'E2EE 미디어 & 마크다운 표 검증',
      'mock.userMsg': '미디어 암호화 전송이랑 호스트 접근 회수 상태 확인해줘',
      'mock.soraReplyHtml': '호스트 에이전트와 <code>E2EE v2</code> 키 교환 연동이 정상 동작 중입니다.',
      'mock.leoTyping': 'Leo 응답 작성 중…',
      'mock.stop': '중단',
      'mock.composerPlaceholder': '#workspace-core에 메시지 보내기…',
      'mock.enterSend': 'Enter 전송',
      'mock.tabWork': '작업',
      'mock.tabGit': 'Git',
      'mock.tabArt': '아티팩트',
      'mock.tabSlack': 'Slack',
      'mock.runtimeTitle': '런타임 구성',
      'mock.gitWorktree': 'GIT · 워크트리',
      'mock.gitChanges': 'GIT · 변경 · 그래프',
      'mock.pillGraph': '그래프',
      'mock.pillWorktree': '워크트리',
      'mock.artTitle': '아티팩트',
      'mock.slackConnected': '연결됨',
      'mock.slackMsg1': '릴레이 배포 검토 부탁',
      'mock.slackMsg2': 'e2ee-v2 전환 확인',
      'mock.slackMsg3': 'Omarchy 대비 검증 통과',
      'mock.slackReply': '스레드 답장 입력…',
      'mock.mChat': '채팅',
      'mock.mTerm': '터미널',
      'mock.mUserMsg': '모바일에서 암호화 릴레이랑 테마 동기화 상태 보여줘',
      'mock.mConnTitleHtml': '연결됨 (<code>E2EE v2</code>)',
      'mock.mConnDesc': '기기 간 X25519 키 교환과 암호화 미디어 복호화가 모바일에서도 동일하게 동작합니다.',
      'mock.mTblCol1': '영역',
      'mock.mTblCol2': '상태',
      'mock.mTblRow1': '호스트 연결',
      'mock.mTblRow2': '보안 계층',
      'mock.mTyping': 'Juno 입력 중…',
      'mock.mInput': 'Juno에게 입력 (@ 파일 · / 명령)',
      'mock.mAtFile': '@ 파일',
      'mock.mSlashCmd': '/ 명령',
      'mock.dockSessions': '세션',
      'mock.dockChat': '채팅',
      'mock.dockTools': '도구',
      'mock.dockSettings': '설정',

      'cast.title': '기계적인 로그 대신, 8명의 에이전트 동료.',
      'cast.subtitle': '각 세션은 역할과 머신에 맞는 고유한 포트레이트로 구분되어 멀티세션 흐름을 한눈에 파악할 수 있습니다.',

      'sec.title': '호스트와 기기 사이에서만 복호화되는 E2EE v2.',
      'sec.subtitle': '대화·터미널 스트림·미디어 청크 페이로드는 내 컴퓨터의 Gild 호스트와 페어링된 클라이언트 사이에서만 복호화됩니다.',
      'sec.relayRole': 'CIPHERTEXT RELAY',
      'sec.relaySpec': '암호화된 RPC · PTY · 미디어 중계',
      'sec.relayNote': '초대 게이트 · 호스트 회수',
      'sec.p1.title': '종단간 암호화 (E2EE v2)',
      'sec.p1.desc': 'X25519 키 교환과 HKDF-SHA256, AES-256-GCM으로 호스트와 클라이언트 간 페이로드를 암호화합니다. E2EE 강제 모드에서는 구버전 비암호화 연결을 차단합니다.',
      'sec.p2.title': '초대 승인제 GitHub 게이트',
      'sec.p2.desc': 'GitHub 기기 인증으로 신청하면 대기 상태로 접수됩니다. 승인된 계정만 워크스페이스에 접속할 수 있으며, 회수된 호스트·기기 터널은 차단됩니다.',
      'sec.p3.title': '계정·호스트 격리',
      'sec.p3.desc': '각 사용자는 본인 컴퓨터의 세션을 본인 계정에만 연결합니다. 릴레이 전용 모드에서 머신·터미널·아티팩트는 계정 단위로 분리됩니다.',

      'stack.eyebrow': 'BACKEND ARCHITECTURE · OPEN SOURCE',
      'stack.title': 'Herdr, Rust, Node.js, Flutter로 구축된 오픈소스 스택.',
      'stack.subtitle': 'Gild는 Herdr 네이티브 터미널 셸과 Doriterm 메시 위에 Rust 호스트 데몬, 무의존성 Node.js 릴레이, Python 3 프로브, Flutter 모바일 클라이언트를 결합해 전 계층을 투명하게 공개합니다.',
      'stack.c1.title': 'Herdr (herdr-app · herdr-core hc)',
      'stack.c1.descHtml': '데스크톱 클라이언트는 <strong>herdr-app</strong>(GPUI + QuickJS) 위의 모듈형 채팅 레이아웃으로 동작하며, <strong>herdr-core(<code>hc</code>)</strong> 영구 PTY 세션을 그대로 1급 터미널로 다룹니다.',
      'stack.c2.title': 'Doriterm (doriface-host)',
      'stack.c2.descHtml': '<strong>doriface-host</strong> 메시와 호환되어 이중 데몬 없이 macOS · Linux · Windows의 <code>hc</code> 세션을 하나의 사이드바로 묶습니다.',
      'stack.c3.title': 'gildd (Rust 호스트 데몬)',
      'stack.c3.descHtml': '<code>tokio</code>, <code>axum</code>, <code>rustls</code>(OpenSSL 무의존), <code>x25519-dalek</code>, <code>aes-gcm</code>, 내장 <code>rusqlite</code> WAL 기반의 Rust 2021 데몬이 아웃바운드 E2EE v2 터널을 유지합니다.',
      'stack.c4.title': 'gild-relay (Node.js 22+)',
      'stack.c4.descHtml': '외부 npm 런타임 의존성 0개 — Node.js 내장 HTTP/WebSocket, <code>node:crypto</code>, SQLite WAL만으로 GitHub Device Flow와 초대 승인 게이트를 처리합니다.',
      'stack.c5.title': 'Python 3 프로브 & 3D·미디어 스튜디오',
      'stack.c5.descHtml': '표준 라이브러리 전용 Python 3 프로브가 에이전트 대화·Git 그래프·Swarm × DAG를 수집하고, 스튜디오는 <strong>Three.js</strong> 3D 리깅/본 뷰어와 호스트 <code>ffmpeg</code>/<code>ffprobe</code> 키프레임 추출을 지원합니다.',
      'stack.c6.title': 'Flutter 네이티브 모바일·iPad 앱',
      'stack.c6.descHtml': '<strong>Flutter</strong> 단일 코드베이스로 iOS·iPadOS·Android를 지원하며, <code>xterm</code> ANSI/VT 터미널, <code>cryptography</code> E2EE v2, <code>webview_flutter</code>를 탑재합니다.',
      'oss.eyebrow': 'OPEN-SOURCE LICENSES & NOTICES',
      'oss.title': '사용된 오픈소스 라이브러리 및 라이선스 고지',
      'oss.licenseBtn': 'Gild LICENSE (Apache-2.0) ↗',
      'oss.noticesBtn': 'THIRD-PARTY-NOTICES ↗',
      'oss.r1': '데스크톱 GPUI/QuickJS 호스트 및 영구 PTY 멀티플렉서',
      'oss.r2': '데스크톱 UI 전반의 모노크롬 SVG 아이콘 세트',
      'oss.r3': '3D 메쉬·재질·스켈레톤/본 리깅 인터랙티브 뷰어',
      'oss.r4': 'iOS · iPadOS · Android 클라이언트 프레임워크 및 플러그인',
      'oss.r5': '모바일 ANSI/VT 터미널 에뮬레이션 및 iOS 아이콘',
      'oss.r6': 'Dart 기반 X25519 + HKDF-SHA256 + AES-256-GCM E2EE v2',
      'oss.r7': '호스트 데몬 네트워크·TLS·암호화·SQLite WAL 크레이트',
      'oss.r8': 'herdr-app 런타임 브랜드 아이콘 및 웹 타이포그래피',
      'oss.footnote': 'Herdr, Doriterm, GitHub, Apple 등 서드파티 프로젝트 표기는 호환성 및 사용 사실 안내 목적이며 공식 제휴·보증을 의미하지 않습니다. 전체 라이선스 전문은 모바일·데스크톱 앱 내부 및 THIRD-PARTY-NOTICES에서 확인할 수 있습니다.',

      'sh.eyebrow': 'OPEN SOURCE · SELF-HOSTING',
      'sh.title': '내 서버에 직접 올리는 Gild 릴레이.',
      'sh.subtitle': '공용 서버를 쓰지 않고 VPS · 홈서버 · Fly.io에 나만의 독립 E2EE v2 릴레이를 직접 호스팅할 수 있습니다. 승인제 옵션을 켜면 내가 허락한 GitHub 계정만 접속합니다.',
      'sh.optA.title': 'VPS · 홈서버 1분 배포',
      'sh.optA.descHtml': 'GitHub App에서 <strong>Device Flow</strong>를 활성화해 발급받은 Client ID를 넣고 실행한 뒤, Caddy · Nginx · Cloudflare Tunnel로 HTTPS(포트 <code>4178</code>)만 연결하면 끝납니다.',
      'sh.optB.title': 'Fly.io 배포 · 앱 연결 3단계',
      'sh.step1Html': '<strong>모바일·iPad 앱</strong> 설정 → 연결 관리에서 내 릴레이 URL(<code>https://gild.yourdomain.com</code>)을 입력하고 GitHub 로그인',
      'sh.step2Html': '<strong>기기 관리</strong>에서 6자리 페어링 코드 발급 후, 내 PC/Mac 호스트와 페어링',
      'sh.step3Html': '12자리 <strong>E2EE v2 Safety Code</strong> 일치 확인 — 승인제(<code>HERDR_INVITE_APPROVAL=1</code>)로 미승인 계정은 자동 대기 처리',
      'sh.readmeBtn': 'GitHub README 가이드 ↗',
      'sh.opsBtn': '보안·운영 상세 문서 ↗',

      'acc.eyebrow': '1-Click GitHub Access',
      'acc.title': 'GitHub으로 1클릭 사용 신청',
      'acc.desc': '아이디를 따로 입력하지 않고 GitHub 계정 인증 한 번으로 신청이 접수됩니다. 이미 승인된 계정이나 운영자는 즉시 로그인됩니다.',
      'acc.noteLabel': '운영자에게 남길 한 줄 메모 (선택)',
      'acc.notePlaceholder': '예: 데스크톱 + 모바일 연동 신청',
      'acc.oneClickBtn': 'GitHub으로 1클릭 신청 · 로그인',

      'adm.eyebrow': 'GitHub Account · Admin',
      'adm.headingDefault': '인증 상태 & 운영자 콘솔',
      'adm.headingAdmin': '@{login} · 운영자 승인 콘솔',
      'adm.headingUser': '@{login} · 승인된 계정',
      'adm.subtitleDefault': 'GitHub 로그인 시 운영자 계정이면 승인 대기 목록이 자동으로 열리며, 신청자는 실시간 접수 상태를 확인할 수 있습니다.',
      'adm.subtitleAdmin': 'GitHub 운영자 계정으로 인증되었습니다. 대기 중인 신청을 바로 승인하거나 회수할 수 있습니다.',
      'adm.subtitleUser': 'Gild 접근 권한이 승인되어 있습니다. 위 설치 명령어나 모바일 앱에서 바로 연결하세요.',
      'adm.refresh': '새로고침',
      'adm.logout': '로그아웃',
      'adm.loginBtn': 'GitHub 계정으로 로그인',
      'adm.deviceCodeLabel': '인증 코드',
      'adm.deviceOpen': 'GitHub에서 바로 승인',
      'adm.cancel': '취소',
      'adm.deviceHint': 'GitHub에서 승인하면 이 화면이 자동으로 완료됩니다.',
      'adm.deviceHintActive': 'GitHub에서 승인하면 신청 접수 또는 운영자 로그인이 자동으로 완료됩니다.',
      'adm.tabPending': '대기',
      'adm.tabApproved': '승인됨',
      'adm.tabRevoked': '회수됨',
      'adm.tabAll': '전체',
      'adm.emptyPending': '현재 승인 대기 중인 신청이 없습니다.',
      'adm.emptyOther': '해당 상태의 계정이 없습니다.',
      'adm.statusPending': '대기',
      'adm.statusApproved': '승인됨',
      'adm.statusRevoked': '회수됨',
      'adm.noNote': '메모 없음',
      'adm.approve': '승인',
      'adm.revoke': '회수',
      'adm.loadingUsers': '신청 목록 불러오는 중...',
      'adm.authCheckFailed': '권한 확인 실패 ({status})',
      'adm.apiUnreachable': '관리자 API에 연결할 수 없습니다.',
      'adm.userApproved': '@{login} 승인 완료',
      'adm.userRevoked': '@{login} 접근 회수 완료',
      'adm.actionFailed': '처리 실패',
      'adm.networkError': '요청 처리 중 네트워크 오류가 발생했습니다.',
      'adm.startingDevice': 'GitHub 기기 인증 코드 발급 중...',
      'adm.startFailed': 'GitHub 로그인을 시작할 수 없습니다.',
      'adm.adminAuthed': '@{login} 운영자 자동 인증 완료',
      'adm.userAuthed': '@{login} 로그인 완료 (승인된 사용자)',
      'adm.userAuthedInvite': '@{login} 계정은 이미 승인되어 있습니다. 바로 설치·사용하실 수 있습니다.',
      'adm.pendingOrCanceled': '승인 대기 중이거나 인증이 취소되었습니다.',
      'adm.relayUnreachable': '릴레이 서버에 연결할 수 없습니다.',
      'adm.loggedOut': '로그아웃되었습니다.',
      'adm.loginCanceled': '로그인이 취소되었습니다.',

      'footer.stack': '기술 스택 · 라이선스',
      'footer.selfhost': '셀프 호스팅',
      'footer.notices': '라이선스 고지',
    },
  };

  const listeners = new Set();

  const resolveInitialLang = () => {
    try {
      const qs = new URLSearchParams(window.location.search).get('lang');
      if (qs && SUPPORTED.has(qs.toLowerCase())) {
        const picked = qs.toLowerCase();
        try { window.localStorage.setItem(STORAGE_KEY, picked); } catch {}
        return picked;
      }
    } catch {}
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved && SUPPORTED.has(saved)) return saved;
    } catch {}
    return 'en';
  };

  let currentLang = resolveInitialLang();

  const t = (key, vars = null) => {
    const pack = DICT[currentLang] || DICT.en;
    let out = pack[key] ?? DICT.en[key] ?? key;
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        out = out.replaceAll(`{${k}}`, String(v ?? ''));
      }
    }
    return out;
  };

  const apply = () => {
    document.documentElement.lang = currentLang;
    document.title = t('meta.title');
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.setAttribute('content', t('meta.description'));

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      const key = el.getAttribute('data-i18n-html');
      if (key) el.innerHTML = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key));
    });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      const key = el.getAttribute('data-i18n-aria');
      if (key) el.setAttribute('aria-label', t(key));
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', t(key));
    });
    document.querySelectorAll('.lang-btn[data-lang]').forEach((btn) => {
      const active = btn.dataset.lang === currentLang;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  };

  const setLang = (lang) => {
    const next = String(lang || '').toLowerCase();
    if (!SUPPORTED.has(next)) return;
    currentLang = next;
    try { window.localStorage.setItem(STORAGE_KEY, next); } catch {}
    apply();
    listeners.forEach((fn) => {
      try { fn(currentLang); } catch {}
    });
  };

  const bindSwitchers = () => {
    document.querySelectorAll('.lang-btn[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => setLang(btn.dataset.lang));
    });
  };

  window.GildI18n = {
    getLang: () => currentLang,
    setLang,
    t,
    apply,
    onChange: (fn) => { if (typeof fn === 'function') listeners.add(fn); },
    dict: DICT,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bindSwitchers(); apply(); });
  } else {
    bindSwitchers();
    apply();
  }
})();
