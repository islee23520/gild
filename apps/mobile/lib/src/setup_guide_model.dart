enum SetupScenario { hostedMesh, selfHost }

enum SelfHostPlatform { docker, flyIo }

enum HostOsChoice { unix, windows }

enum SetupStepAction {
  none,
  githubLogin,
  issuePairingCode,
  selfHostInputs,
  openGithubAppNew,
  testAndConnectSelfHost,
  geminiVoiceKey,
  finishAndEnter,
}

class SetupGuideConfig {
  const SetupGuideConfig({
    required this.relayUrl,
    this.selfHostDomain = '',
    this.githubLogin = '',
    this.pairingCode = '',
    this.selfHostPlatform = SelfHostPlatform.docker,
    this.hostOs = HostOsChoice.unix,
  });

  final String relayUrl;
  final String selfHostDomain;
  final String githubLogin;
  final String pairingCode;
  final SelfHostPlatform selfHostPlatform;
  final HostOsChoice hostOs;

  String get effectiveRelayUrl {
    final clean = relayUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (clean.isEmpty || clean.contains('127.0.0.1')) return 'https://gild.example';
    return clean;
  }

  String get relayOrigin {
    final uri = Uri.tryParse(effectiveRelayUrl);
    if (uri == null || !uri.hasScheme || uri.host.isEmpty) return 'https://gild.example';
    final portPart = uri.hasPort && uri.port != 80 && uri.port != 443 ? ':${uri.port}' : '';
    return '${uri.scheme}://${uri.host}$portPart';
  }

  String get effectiveSelfHostUrl {
    final raw = selfHostDomain.trim().replaceAll(RegExp(r'/+$'), '');
    if (raw.isEmpty) {
      return selfHostPlatform == SelfHostPlatform.flyIo
          ? 'https://your-gild-relay.fly.dev'
          : 'https://gild.yourdomain.com';
    }
    if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
    return 'https://$raw';
  }

  String get effectiveSelfHostHost {
    final uri = Uri.tryParse(effectiveSelfHostUrl);
    if (uri != null && uri.host.isNotEmpty) return uri.host;
    return 'gild.yourdomain.com';
  }

  String get effectiveGithubLogin {
    final clean = githubLogin.trim().replaceFirst(RegExp(r'^@'), '');
    return clean.isEmpty ? 'your-github-login' : clean;
  }

  String get effectivePairingCode {
    final clean = pairingCode.trim();
    return clean.isEmpty ? '<6자리-페어링-코드>' : clean;
  }
}

class SetupStepCardData {
  const SetupStepCardData({
    required this.stepNumber,
    required this.totalSteps,
    required this.badge,
    required this.title,
    required this.subtitle,
    this.checklist = const [],
    this.agentPrompt = '',
    this.agentPromptTitle = '코딩 에이전트에 붙여넣을 프롬프트',
    this.shellCommand = '',
    this.shellLabel = '직접 실행 명령',
    this.action = SetupStepAction.none,
    this.showOsToggle = false,
  });

  final int stepNumber;
  final int totalSteps;
  final String badge;
  final String title;
  final String subtitle;
  final List<String> checklist;
  final String agentPrompt;
  final String agentPromptTitle;
  final String shellCommand;
  final String shellLabel;
  final SetupStepAction action;
  final bool showOsToggle;
}

List<SetupStepCardData> buildSetupSteps(SetupScenario scenario, SetupGuideConfig cfg) {
  return switch (scenario) {
    SetupScenario.hostedMesh => buildHostedMeshSteps(cfg),
    SetupScenario.selfHost => buildSelfHostSteps(cfg),
  };
}

List<SetupStepCardData> buildHostedMeshSteps(SetupGuideConfig cfg) {
  final origin = cfg.relayOrigin;
  final code = cfg.effectivePairingCode;
  final isWin = cfg.hostOs == HostOsChoice.windows;
  final installCmd = isWin
      ? 'irm $origin/install.ps1 | iex'
      : 'curl -fsSL $origin/install.sh | bash';
  final pairCmd = 'gild-host start --pair $code';
  final fullShell = '$installCmd\n$pairCmd';

  final hostSetupPrompt = '''내 PC/맥을 Gild 릴레이($origin)에 안전하게 연동해줘. (E2EE v2 + 내 전용 hc 메시)

1. 현재 OS(${isWin ? 'Windows PowerShell' : 'macOS/Linux'})에서 `hc`(herdr-core) 및 `doriface-host` 설치 상태를 확인하고, 없으면 먼저 안내하거나 설치해줘.
2. 아래 공식 설치 스크립트로 `gild-host`와 데스크톱 레이아웃을 설치해줘:
   $installCmd
3. 아래 명령으로 릴레이에 호스트를 페어링하고 실행해줘:
   $pairCmd
4. 연결 완료 후 출력되는 12자리 E2EE Safety Code와 `hc ls` 연결 상태를 내게 보고해줘.''';

  final meshExpandPrompt = '''내 다른 PC/맥/리눅스 머신들도 내 독립 `hc` 메시로 묶어서 Gild 앱에서 한꺼번에 제어하고 싶어.

1. 현재 메인 머신에서 `doriface-host mesh status`로 기존 메시 상태를 확인해줘.
2. 추가할 머신을 초대하기 위해 `doriface-host mesh invite` 명령(파일 저장 또는 안전한 채널 전달)으로 초대 절차를 진행하고, 초대 링크는 로그나 git에 남기지 말아줘.
3. 추가 머신에서는 `doriface-host mesh join`으로 내 메시에 합류시키고, 데스크톱 `herdr-app`을 쓰는 머신이라면 Gild 데스크톱 레이아웃(`https://github.com/islee23520/gild`)도 함께 설치해줘.
4. 모든 머신이 `doriface-host mesh status`에서 connected 상태인지 확인하고 요약해줘.''';

  return [
    SetupStepCardData(
      stepNumber: 1,
      totalSteps: 5,
      badge: 'LOGIN',
      title: '릴레이 서버에 GitHub 로그인',
      subtitle: '공용/초대 릴레이 서버는 제로-트러스트 E2EE v2 브로커로만 동작하며, 로그인한 본인 계정의 머신 메시만 접근할 수 있습니다.',
      checklist: const [
        'GitHub Device Flow 1탭으로 안전하게 로그인 (비밀번호 저장 없음)',
        '초대 승인제 서버인 경우 운영자 승인 후 바로 연결 가능',
        '다른 릴레이 주소를 쓰려면 아래 URL을 직접 수정하세요',
      ],
      action: SetupStepAction.githubLogin,
    ),
    const SetupStepCardData(
      stepNumber: 2,
      totalSteps: 5,
      badge: 'PAIR CODE',
      title: '6자리 호스트 페어링 코드 발급',
      subtitle: '내 PC/맥이 내 계정과 E2EE v2 키를 안전하게 교환할 수 있도록 일회용 6자리 코드를 발급합니다. (5분 유효)',
      checklist: [
        '코드를 발급하면 다음 단계의 에이전트 프롬프트에 자동 삽입됩니다',
        '페어링 후 앱과 PC의 12자리 Safety Code가 일치하는지 확인하세요',
      ],
      action: SetupStepAction.issuePairingCode,
    ),
    SetupStepCardData(
      stepNumber: 3,
      totalSteps: 5,
      badge: 'AGENT PROMPT',
      title: '내 PC/맥에 호스트 설치 & 연결',
      subtitle: 'Claude Code · Codex · Antigravity · OmO 같은 코딩 에이전트에 아래 프롬프트를 그대로 복사해 붙여넣으면 설치부터 페어링까지 자동으로 진행합니다.',
      agentPromptTitle: 'PC/맥 에이전트에 복사할 호스트 연결 프롬프트',
      agentPrompt: hostSetupPrompt,
      shellLabel: isWin ? 'PowerShell 직접 실행 명령' : '터미널 직접 실행 명령',
      shellCommand: fullShell,
      showOsToggle: true,
    ),
    SetupStepCardData(
      stepNumber: 4,
      totalSteps: 5,
      badge: 'MESH SCALE',
      title: '내 머신 메시 확장 (선택)',
      subtitle: '맥북·데스크톱·리눅스 서버 등 여러 대의 장비를 내 독립 `hc` 메시로 묶으면, 추가 서버 없이 모든 머신의 세션을 한 앱에서 이어서 제어할 수 있습니다.',
      agentPromptTitle: '멀티 머신 메시 확장 에이전트 프롬프트 (선택)',
      agentPrompt: meshExpandPrompt,
      shellLabel: '메시 상태 확인 명령',
      shellCommand: 'doriface-host mesh status\nhc ls',
    ),
    const SetupStepCardData(
      stepNumber: 5,
      totalSteps: 5,
      badge: 'VOICE KEY',
      title: '모바일 실시간 음성 통화 활성화 (Gemini API 키)',
      subtitle: '모바일 실시간 음성 통화(Gemini Live)를 사용하려면 본인 Gemini API 키를 이 기기에 등록해야 합니다. 키가 없으면 통화 모드는 안전하게 비활성화됩니다.',
      checklist: [
        'Google AI Studio (aistudio.google.com/apikey)에서 본인 Gemini API 키 발급',
        '아래 입력창 또는 설정 → 실시간 음성 통화(Gemini API 키)에서 기기 보안 저장소(Keychain/Keystore)에 저장',
        'API 키는 기기 밖 릴레이 서버에 영구 저장되거나 URL 쿼리에 노출되지 않습니다',
      ],
      action: SetupStepAction.geminiVoiceKey,
    ),
  ];
}

List<SetupStepCardData> buildSelfHostSteps(SetupGuideConfig cfg) {
  final targetUrl = cfg.effectiveSelfHostUrl;
  final targetHost = cfg.effectiveSelfHostHost;
  final login = cfg.effectiveGithubLogin;
  final isFly = cfg.selfHostPlatform == SelfHostPlatform.flyIo;
  final isWin = cfg.hostOs == HostOsChoice.windows;

  final deployShell = isFly
      ? '''git clone https://github.com/islee23520/gild.git
cd gild/services/relay
fly launch --copy-config --no-deploy
fly volumes create gild_relay_data --region nrt --size 1
fly secrets set \\
  HERDR_SAAS_RELAY_ONLY=1 \\
  HERDR_REQUIRE_E2EE=1 \\
  HERDR_MULTI_TENANT=1 \\
  HERDR_INVITE_APPROVAL=1 \\
  HERDR_ADMIN_LOGINS="$login" \\
  HERDR_GITHUB_ALLOWED_USERS="$login" \\
  HERDR_GITHUB_CLIENT_ID="Iv23li..."
fly deploy
curl -fsS $targetUrl/api/health'''
      : '''git clone https://github.com/islee23520/gild.git
cd gild/services/relay
HERDR_SAAS_RELAY_ONLY=1 \\
HERDR_REQUIRE_E2EE=1 \\
HERDR_MULTI_TENANT=1 \\
HERDR_INVITE_APPROVAL=1 \\
HERDR_ADMIN_LOGINS="$login" \\
HERDR_GITHUB_ALLOWED_USERS="$login" \\
HERDR_GITHUB_CLIENT_ID="Iv23li..." \\
docker compose up -d --build
curl -fsS $targetUrl/api/health''';

  final deployPrompt = isFly
      ? '''내 전용 Gild 릴레이 서버를 Fly.io에 zero-knowledge E2EE v2 모드로 직접 구축해줘.

- 저장소: https://github.com/islee23520/gild.git (`services/relay`)
- 대상 URL: $targetUrl
- 관리자/허용 GitHub 계정: $login

단계:
1. 저장소를 클론하고 `services/relay`로 이동해줘.
2. `fly launch --copy-config --no-deploy`와 `fly volumes create gild_relay_data --region nrt --size 1`을 준비해줘.
3. 내가 발급받은 GitHub App Client ID(`Iv23li...`)를 물어본 뒤 아래 필수 보안 시크릿을 설정해줘:
   - `HERDR_SAAS_RELAY_ONLY=1`
   - `HERDR_REQUIRE_E2EE=1`
   - `HERDR_MULTI_TENANT=1`
   - `HERDR_INVITE_APPROVAL=1`
   - `HERDR_ADMIN_LOGINS=$login`
   - `HERDR_GITHUB_ALLOWED_USERS=$login`
   - `HERDR_GITHUB_CLIENT_ID=<내 Client ID>`
4. `fly deploy` 실행 후 `curl -fsS $targetUrl/api/health`로 `ok: true`, `requireE2ee: true` 상태를 검증해서 보고해줘.'''
      : '''내 VPS/홈서버에 전용 Gild 릴레이 서버를 Docker Compose + HTTPS 리버스 프록시(Caddy/Nginx/Cloudflare Tunnel)로 직접 구축해줘.

- 저장소: https://github.com/islee23520/gild.git (`services/relay`)
- 도메인: $targetHost ($targetUrl)
- 관리자/허용 GitHub 계정: $login

단계:
1. 저장소를 클론하고 `services/relay`로 이동해줘.
2. 내가 발급받은 GitHub App Client ID(`Iv23li...`)를 물어본 뒤 `.env` (git 미추적)에 아래 보안 옵션을 설정해줘:
   - `HERDR_SAAS_RELAY_ONLY=1`
   - `HERDR_REQUIRE_E2EE=1`
   - `HERDR_MULTI_TENANT=1`
   - `HERDR_INVITE_APPROVAL=1`
   - `HERDR_ADMIN_LOGINS=$login`
   - `HERDR_GITHUB_ALLOWED_USERS=$login`
   - `HERDR_GITHUB_CLIENT_ID=<내 Client ID>`
3. `docker compose up -d --build`로 포트 `127.0.0.1:4178`에 띄우고, `$targetHost`로 HTTPS + WebSocket 업그레이드 리버스 프록시를 연결해줘.
4. `curl -fsS $targetUrl/api/health` 응답에서 `ok: true`, `e2eeSupported: true`를 확인하고 보고해줘.''';

  final selfHostPairCmd = isWin
      ? 'irm $targetUrl/install.ps1 | iex'
      : 'curl -fsSL $targetUrl/install.sh | bash';

  final selfHostPairPrompt = '''방금 구축한 내 Gild 서버($targetUrl)에 내 PC/맥 호스트를 연결해줘.

1. 아래 명령으로 내 서버 기준 `gild-host`와 데스크톱 레이아웃을 설치해줘:
   $selfHostPairCmd
2. 모바일 Gild 앱(기기 관리)에서 발급받은 6자리 코드로 `gild-host start --pair <6자리-코드>`를 실행해줘.
3. 12자리 E2EE Safety Code 일치 여부와 `hc ls` 상태를 확인해줘.''';

  return [
    const SetupStepCardData(
      stepNumber: 1,
      totalSteps: 5,
      badge: 'SERVER SPEC',
      title: '호스팅 방식 & 내 서버 정보 설정',
      subtitle: 'VPS/홈서버(Docker) 또는 Fly.io 중 원하는 방식을 선택하고 도메인과 GitHub 아이디를 입력하면, 아래 모든 에이전트 프롬프트에 자동 반영됩니다.',
      checklist: [
        '완전 독립 zero-knowledge E2EE v2 릴레이 서버 운영',
        '초대 승인제(`HERDR_INVITE_APPROVAL=1`)로 허락한 계정만 접속 허용',
      ],
      action: SetupStepAction.selfHostInputs,
    ),
    const SetupStepCardData(
      stepNumber: 2,
      totalSteps: 5,
      badge: 'GITHUB APP',
      title: 'GitHub App (Device Flow) 생성',
      subtitle: '모바일 앱에서 비밀번호 없이 안전하게 로그인하려면 본인 GitHub 계정에 Device Flow용 GitHub App을 1개 만들어 Client ID를 얻어야 합니다.',
      checklist: [
        'GitHub → Settings → Developer settings → GitHub Apps → New GitHub App',
        'Homepage URL에 내 서버 주소 입력, Webhook은 Active 체크 해제',
        '생성 후 General 화면에서 "Enable Device Flow" 옵션을 반드시 활성화',
        '상단의 Client ID (Iv23li... 형태)를 복사해 다음 단계 에이전트에게 전달',
      ],
      action: SetupStepAction.openGithubAppNew,
    ),
    SetupStepCardData(
      stepNumber: 3,
      totalSteps: 5,
      badge: 'AGENT PROMPT',
      title: isFly ? 'Fly.io 서버 자동 배포 프롬프트' : 'Docker 서버 자동 구축 프롬프트',
      subtitle: '서버에 접속된 코딩 에이전트(Claude Code · Codex · Antigravity · OmO)에 아래 프롬프트를 붙여넣으면 환경설정·배포·헬스체크까지 자동으로 처리합니다.',
      agentPromptTitle: isFly ? 'Fly.io 구축 에이전트 프롬프트' : 'Docker Compose 구축 에이전트 프롬프트',
      agentPrompt: deployPrompt,
      shellLabel: isFly ? 'Fly.io 직접 실행 명령' : 'Docker Compose 직접 실행 명령',
      shellCommand: deployShell,
    ),
    SetupStepCardData(
      stepNumber: 4,
      totalSteps: 5,
      badge: 'CONNECT',
      title: '내 서버 연결 테스트 · 로그인 · PC 페어링',
      subtitle: '서버가 올라왔다면 아래에서 `/api/health` 연결을 확인하고 GitHub 로그인 후, 내 PC 호스트를 연결해 바로 시작하세요.',
      agentPromptTitle: '내 서버에 PC/맥 호스트 붙이기 프롬프트',
      agentPrompt: selfHostPairPrompt,
      shellLabel: isWin ? 'Windows 호스트 설치 명령' : 'macOS/Linux 호스트 설치 명령',
      shellCommand: selfHostPairCmd,
      action: SetupStepAction.testAndConnectSelfHost,
      showOsToggle: true,
    ),
    const SetupStepCardData(
      stepNumber: 5,
      totalSteps: 5,
      badge: 'VOICE KEY',
      title: '모바일 실시간 음성 통화 활성화 (Gemini API 키)',
      subtitle: '모바일 실시간 음성 통화(Gemini Live)를 사용하려면 본인 Gemini API 키를 기기 설정에 등록해야 합니다. 키는 기기 보안 저장소에만 저장됩니다.',
      checklist: [
        'Google AI Studio (aistudio.google.com/apikey)에서 본인 Gemini API 키 발급',
        '아래 입력창 또는 설정 → 실시간 음성 통화(Gemini API 키)에 키를 등록',
        '키가 미설정된 동안 통화 모드는 비활성화되며 언제든 설정에서 등록·삭제 가능',
      ],
      action: SetupStepAction.geminiVoiceKey,
    ),
  ];
}
