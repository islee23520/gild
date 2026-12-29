import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../github_auth_client.dart';
import '../models.dart';
import '../setup_guide_model.dart';
import '../theme.dart';
import 'connection_sheet.dart';
import 'github_auth_sheet.dart';
import 'main_agent_icon_badge.dart';
import 'voice_api_key_sheet.dart';

/// Opens the step-by-step Login & Server/Mesh Setup Guide as a full screen route
/// (callable anytime from Settings or Connection Sheet).
Future<void> openSetupGuideScreen(
  BuildContext context,
  HerdrAppController controller, {
  SetupScenario initialScenario = SetupScenario.hostedMesh,
}) async {
  await Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => SetupOnboardingScreen(
        controller: controller,
        isFirstLaunch: false,
        initialScenario: initialScenario,
      ),
    ),
  );
}

/// First-launch onboarding & reusable card-based Server/Mesh Setup Guide.
/// Guides users through either:
///  1. Signing into an existing/hosted relay + pairing & scaling their own hc mesh
///  2. Self-hosting their own zero-knowledge E2EE v2 Gild relay (Docker / Fly.io)
/// with ready-to-paste AI agent prompts at each step.
class SetupOnboardingScreen extends StatefulWidget {
  const SetupOnboardingScreen({
    super.key,
    required this.controller,
    this.isFirstLaunch = true,
    this.initialScenario = SetupScenario.hostedMesh,
  });

  final HerdrAppController controller;
  final bool isFirstLaunch;
  final SetupScenario initialScenario;

  @override
  State<SetupOnboardingScreen> createState() => _SetupOnboardingScreenState();
}

class _SetupOnboardingScreenState extends State<SetupOnboardingScreen> {
  late SetupScenario _scenario;
  SelfHostPlatform _platform = SelfHostPlatform.docker;
  HostOsChoice _hostOs = HostOsChoice.unix;
  int _stepIndex = 0;

  late final TextEditingController _hostedUrlCtrl;
  late final TextEditingController _selfDomainCtrl;
  late final TextEditingController _githubLoginCtrl;
  late final TextEditingController _geminiKeyCtrl;

  String _pairingCode = '';
  bool _issuingCode = false;
  String? _pairingError;

  bool _testingHealth = false;
  String? _healthMessage;
  bool _healthOk = false;

  String _copiedTag = '';

  @override
  void initState() {
    super.initState();
    _scenario = widget.initialScenario;
    _hostedUrlCtrl = TextEditingController(text: widget.controller.activeProfile.cleanBaseUrl);
    _selfDomainCtrl = TextEditingController();
    _githubLoginCtrl = TextEditingController(text: widget.controller.accountLogin);
    _geminiKeyCtrl = TextEditingController();
  }

  @override
  void dispose() {
    _hostedUrlCtrl.dispose();
    _selfDomainCtrl.dispose();
    _githubLoginCtrl.dispose();
    _geminiKeyCtrl.dispose();
    super.dispose();
  }

  SetupGuideConfig _buildConfig() => SetupGuideConfig(
        relayUrl: _hostedUrlCtrl.text.trim().isNotEmpty
            ? _hostedUrlCtrl.text.trim()
            : widget.controller.activeProfile.cleanBaseUrl,
        selfHostDomain: _selfDomainCtrl.text.trim(),
        githubLogin: _githubLoginCtrl.text.trim(),
        pairingCode: _pairingCode,
        selfHostPlatform: _platform,
        hostOs: _hostOs,
      );

  bool get _isAuthenticated {
    final c = widget.controller;
    return !c.demoMode && c.activeProfile.token.isNotEmpty && !c.hasAuthError;
  }

  Future<void> _copyText(String tag, String text, String toast) async {
    await Clipboard.setData(ClipboardData(text: text));
    HapticFeedback.lightImpact();
    if (!mounted) return;
    setState(() => _copiedTag = tag);
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(toast), duration: const Duration(seconds: 2)),
    );
    Future<void>.delayed(const Duration(seconds: 2), () {
      if (mounted && _copiedTag == tag) setState(() => _copiedTag = '');
    });
  }

  Future<void> _loginWithProfile(String rawUrl, String name) async {
    final clean = rawUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (clean.isEmpty) return;
    final prof = GatewayProfile(name: name, baseUrl: clean);
    final ok = await showGithubAuthSheet(context, widget.controller, profile: prof);
    if (!mounted) return;
    if (ok) {
      if (_githubLoginCtrl.text.trim().isEmpty && widget.controller.accountLogin.isNotEmpty) {
        _githubLoginCtrl.text = widget.controller.accountLogin;
      }
      setState(() {});
    }
  }

  Future<void> _issuePairingCode() async {
    if (_issuingCode) return;
    setState(() {
      _issuingCode = true;
      _pairingError = null;
    });
    try {
      final res = await widget.controller.liveTransport
          .postJson(widget.controller.activeProfile, '/api/hosts/pairing-code', const {});
      final code = '${res['code'] ?? ''}'.trim();
      if (!mounted) return;
      if (code.isNotEmpty) {
        setState(() => _pairingCode = code);
        await _copyText('pair-code', code, '6자리 페어링 코드($code)를 발급·복사했습니다.');
      } else {
        setState(() => _pairingError = '${res['error'] ?? '페어링 코드를 발급하지 못했습니다. 로그인 상태를 확인해 주세요.'}');
      }
    } catch (e) {
      if (!mounted) return;
      setState(() => _pairingError = '페어링 코드 발급 실패: $e');
    } finally {
      if (mounted) setState(() => _issuingCode = false);
    }
  }

  Future<void> _runSelfHostHealthCheck() async {
    if (_testingHealth) return;
    final url = _buildConfig().effectiveSelfHostUrl;
    setState(() {
      _testingHealth = true;
      _healthMessage = null;
      _healthOk = false;
    });
    final res = await widget.controller.testRelayHealth(url);
    if (!mounted) return;
    setState(() {
      _testingHealth = false;
      _healthOk = res['ok'] == true;
      if (_healthOk) {
        final ver = '${res['version'] ?? ''}'.trim();
        final e2ee = res['e2eeSupported'] == true ? ' · E2EE v2' : '';
        _healthMessage = '연결 확인됨${ver.isNotEmpty ? ' (v$ver)' : ''}$e2ee';
      } else {
        _healthMessage = '${res['error'] ?? '서버 /api/health 응답을 확인하지 못했습니다.'}';
      }
    });
  }

  Future<void> _enterDemo() async {
    await widget.controller.completeOnboarding(enterDemo: true);
    if (!widget.isFirstLaunch && mounted) Navigator.of(context).pop();
  }

  Future<void> _finishGuide() async {
    if (widget.isFirstLaunch) {
      await widget.controller.completeOnboarding(enterDemo: !_isAuthenticated);
    } else if (mounted) {
      Navigator.of(context).pop();
    }
  }

  void _selectScenario(SetupScenario next) {
    if (_scenario == next) return;
    setState(() {
      _scenario = next;
      _stepIndex = 0;
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;

    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        final cfg = _buildConfig();
        final steps = buildSetupSteps(_scenario, cfg);
        final idx = _stepIndex.clamp(0, steps.length - 1);
        final step = steps[idx];

        return Scaffold(
          key: const Key('setup-onboarding-screen'),
          backgroundColor: p.bg,
          body: SafeArea(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 680),
                child: Column(
                  children: [
                    _buildTopBar(p),
                    Expanded(
                      child: SingleChildScrollView(
                        padding: const EdgeInsets.fromLTRB(16, 4, 16, 18),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            _buildHeroHeader(p),
                            const SizedBox(height: 14),
                            _buildScenarioCards(p),
                            const SizedBox(height: 14),
                            _buildStepPills(p, steps, idx),
                            const SizedBox(height: 12),
                            AnimatedSwitcher(
                              duration: const Duration(milliseconds: 200),
                              child: KeyedSubtree(
                                key: ValueKey('${_scenario.name}-$idx-${_platform.name}-${_hostOs.name}'),
                                child: _buildStepCard(p, step, cfg),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    _buildBottomBar(p, idx, steps.length),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildTopBar(HerdrPalette p) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 12, 4),
      child: Row(
        children: [
          MainAgentIconBadge(presetId: widget.controller.mainAgentIcon, size: 28),
          const SizedBox(width: 9),
          Text(
            'Gild',
            style: TextStyle(color: p.fg, fontSize: 17, fontWeight: FontWeight.w800, letterSpacing: -0.3),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2.5),
            decoration: BoxDecoration(
              color: p.raised,
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: p.border),
            ),
            child: Text(
              widget.isFirstLaunch ? '초기 설정' : '설정 가이드',
              style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600),
            ),
          ),
          const Spacer(),
          if (widget.isFirstLaunch)
            TextButton(
              key: const Key('onboarding-try-demo-btn'),
              onPressed: _enterDemo,
              style: TextButton.styleFrom(
                foregroundColor: p.muted,
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              ),
              child: const Text('먼저 데모 둘러보기', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
            )
          else
            IconButton(
              key: const Key('setup-guide-close-btn'),
              onPressed: () => Navigator.of(context).pop(),
              icon: Icon(Icons.close_rounded, color: p.muted),
            ),
        ],
      ),
    );
  }

  Widget _buildHeroHeader(HerdrPalette p) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          widget.isFirstLaunch ? '어떻게 Gild를 시작할까요?' : '서버 · 머신 메시 연결 가이드',
          style: TextStyle(color: p.fg, fontSize: 21, fontWeight: FontWeight.w800, letterSpacing: -0.5),
        ),
        const SizedBox(height: 5),
        Text(
          '사용 시나리오를 고르면 로그인부터 코딩 에이전트에 복사해 넣을 세팅 프롬프트까지 단계별 카드로 안내합니다.',
          style: TextStyle(color: p.muted, fontSize: 13, height: 1.45),
        ),
      ],
    );
  }

  Widget _buildScenarioCards(HerdrPalette p) {
    Widget card({
      required Key key,
      required SetupScenario value,
      required IconData icon,
      required String tag,
      required String title,
      required String desc,
    }) {
      final active = _scenario == value;
      return Expanded(
        child: InkWell(
          key: key,
          onTap: () => _selectScenario(value),
          borderRadius: BorderRadius.circular(14),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 160),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: active ? p.accent.withValues(alpha: 0.12) : p.chrome,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: active ? p.accent : p.border, width: active ? 1.6 : 1.0),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(icon, size: 17, color: active ? p.accent : p.muted),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        tag,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: active ? p.accent : p.dim,
                          fontSize: 10.5,
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.2,
                        ),
                      ),
                    ),
                    if (active) Icon(Icons.check_circle_rounded, size: 15, color: p.accent),
                  ],
                ),
                const SizedBox(height: 7),
                Text(
                  title,
                  style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700, height: 1.25),
                ),
                const SizedBox(height: 4),
                Text(
                  desc,
                  style: TextStyle(color: p.muted, fontSize: 11.5, height: 1.38),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        card(
          key: const Key('scenario-hosted-mesh-card'),
          value: SetupScenario.hostedMesh,
          icon: Icons.hub_outlined,
          tag: '빠른 시작 · 추천',
          title: '릴레이 연동 +\n내 머신 메시 구축',
          desc: '기존/초대 서버에 로그인하고 내 PC·맥끼리 독립 메시 연결',
        ),
        const SizedBox(width: 10),
        card(
          key: const Key('scenario-self-host-card'),
          value: SetupScenario.selfHost,
          icon: Icons.dns_outlined,
          tag: '완전 독립 운영',
          title: '내 서버 직접\n셀프 호스팅',
          desc: 'Docker / Fly.io에 내 E2EE v2 릴레이를 직접 구축',
        ),
      ],
    );
  }

  Widget _buildStepPills(HerdrPalette p, List<SetupStepCardData> steps, int activeIdx) {
    return Row(
      children: [
        for (var i = 0; i < steps.length; i++) ...[
          if (i > 0) const SizedBox(width: 6),
          Expanded(
            child: InkWell(
              key: Key('setup-step-pill-${i + 1}'),
              onTap: () => setState(() => _stepIndex = i),
              borderRadius: BorderRadius.circular(10),
              child: Container(
                padding: const EdgeInsets.symmetric(vertical: 8, horizontal: 6),
                decoration: BoxDecoration(
                  color: i == activeIdx ? p.fg : p.chrome,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: i == activeIdx ? p.fg : p.border),
                ),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(
                      '${i + 1}',
                      style: TextStyle(
                        color: i == activeIdx ? p.bg : p.muted,
                        fontSize: 12,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    if (_isStepDone(i)) ...[
                      const SizedBox(width: 3),
                      Icon(Icons.check_rounded, size: 13, color: i == activeIdx ? p.bg : p.green),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ],
      ],
    );
  }

  bool _isStepDone(int idx) {
    if (_scenario == SetupScenario.hostedMesh) {
      if (idx == 0) return _isAuthenticated;
      if (idx == 1) return _pairingCode.isNotEmpty;
    } else {
      if (idx == 3) return _healthOk && _isAuthenticated;
    }
    return false;
  }

  Widget _buildStepCard(HerdrPalette p, SetupStepCardData step, SetupGuideConfig cfg) {
    return Container(
      key: Key('setup-step-card-${step.stepNumber}'),
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: p.accent.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  'STEP ${step.stepNumber}/${step.totalSteps} · ${step.badge}',
                  style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w800, letterSpacing: 0.3),
                ),
              ),
              const Spacer(),
              if (step.showOsToggle) _buildOsToggle(p),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            step.title,
            style: TextStyle(color: p.fg, fontSize: 16.5, fontWeight: FontWeight.w800, letterSpacing: -0.3),
          ),
          const SizedBox(height: 5),
          Text(
            step.subtitle,
            style: TextStyle(color: p.muted, fontSize: 12.8, height: 1.48),
          ),
          if (step.checklist.isNotEmpty) ...[
            const SizedBox(height: 12),
            ...step.checklist.map(
              (item) => Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(top: 3),
                      child: Icon(Icons.check_circle_outline_rounded, size: 14, color: p.green),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(item, style: TextStyle(color: p.fg, fontSize: 12.3, height: 1.4)),
                    ),
                  ],
                ),
              ),
            ),
          ],
          ..._buildActionWidgets(p, step, cfg),
          if (step.agentPrompt.isNotEmpty) ...[
            const SizedBox(height: 14),
            _buildPromptCard(
              p,
              keyPrefix: 'agent-prompt-${step.stepNumber}',
              title: step.agentPromptTitle,
              text: step.agentPrompt,
              primaryLabel: '에이전트 프롬프트 복사',
              isPrimary: true,
            ),
          ],
          if (step.shellCommand.isNotEmpty) ...[
            const SizedBox(height: 10),
            _buildPromptCard(
              p,
              keyPrefix: 'shell-cmd-${step.stepNumber}',
              title: step.shellLabel,
              text: step.shellCommand,
              primaryLabel: '명령어 복사',
              isPrimary: false,
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildOsToggle(HerdrPalette p) {
    Widget chip(HostOsChoice choice, String label) {
      final active = _hostOs == choice;
      return InkWell(
        key: Key('setup-os-${choice.name}'),
        onTap: () => setState(() => _hostOs = choice),
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: active ? p.fg : p.bg,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: active ? p.fg : p.border),
          ),
          child: Text(
            label,
            style: TextStyle(color: active ? p.bg : p.muted, fontSize: 11, fontWeight: FontWeight.w700),
          ),
        ),
      );
    }

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        chip(HostOsChoice.unix, 'macOS/Linux'),
        const SizedBox(width: 4),
        chip(HostOsChoice.windows, 'Windows'),
      ],
    );
  }

  List<Widget> _buildActionWidgets(HerdrPalette p, SetupStepCardData step, SetupGuideConfig cfg) {
    switch (step.action) {
      case SetupStepAction.githubLogin:
        return [
          const SizedBox(height: 12),
          TextField(
            key: const Key('setup-hosted-url-input'),
            controller: _hostedUrlCtrl,
            keyboardType: TextInputType.url,
            onChanged: (_) => setState(() {}),
            style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace'),
            decoration: const InputDecoration(
              labelText: '릴레이 서버 주소',
              isDense: true,
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          if (_isAuthenticated)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                color: p.green.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(11),
                border: Border.all(color: p.green.withValues(alpha: 0.45)),
              ),
              child: Row(
                children: [
                  Icon(Icons.verified_user_rounded, size: 18, color: p.green),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      widget.controller.accountLogin.isNotEmpty
                          ? '@${widget.controller.accountLogin} 로그인 완료 · 다음 단계로 이동하세요'
                          : '릴레이 인증 완료 · 다음 단계로 이동하세요',
                      style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                    ),
                  ),
                ],
              ),
            ),
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            height: 46,
            child: FilledButton.icon(
              key: const Key('setup-github-login-btn'),
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
              ),
              onPressed: () => _loginWithProfile(cfg.effectiveRelayUrl, 'Gild Relay'),
              icon: const Icon(Icons.verified_user_outlined, size: 18),
              label: Text(
                _isAuthenticated ? '다른 GitHub 계정으로 다시 로그인' : 'GitHub 계정으로 로그인',
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
              ),
            ),
          ),
          const SizedBox(height: 6),
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: () => showConnectionSheet(context, widget.controller),
              child: const Text('토큰 직접 입력 · 고급 연결', style: TextStyle(fontSize: 12)),
            ),
          ),
        ];

      case SetupStepAction.issuePairingCode:
        return [
          const SizedBox(height: 12),
          if (!_isAuthenticated)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: p.yellow.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: p.yellow.withValues(alpha: 0.4)),
              ),
              child: Text(
                '먼저 Step 1에서 GitHub 로그인을 완료하면 6자리 페어링 코드를 바로 발급할 수 있습니다.',
                style: TextStyle(color: p.fg, fontSize: 12),
              ),
            ),
          if (_pairingCode.isNotEmpty) ...[
            const SizedBox(height: 10),
            Container(
              key: const Key('setup-pairing-code-box'),
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: p.bg,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: p.accent),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('발급된 6자리 페어링 코드 (5분 유효)', style: TextStyle(color: p.muted, fontSize: 11)),
                        const SizedBox(height: 3),
                        SelectableText(
                          _pairingCode,
                          style: TextStyle(
                            color: p.fg,
                            fontSize: 22,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 4,
                            fontFamily: 'monospace',
                          ),
                        ),
                      ],
                    ),
                  ),
                  FilledButton.tonal(
                    onPressed: () => _copyText('pair-code', _pairingCode, '페어링 코드를 복사했습니다.'),
                    child: Text(_copiedTag == 'pair-code' ? '복사됨' : '복사'),
                  ),
                ],
              ),
            ),
          ],
          if (_pairingError != null) ...[
            const SizedBox(height: 8),
            Text(_pairingError!, style: TextStyle(color: p.red, fontSize: 12)),
          ],
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            height: 44,
            child: FilledButton.icon(
              key: const Key('setup-issue-pairing-btn'),
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
              ),
              onPressed: (!_isAuthenticated || _issuingCode) ? null : _issuePairingCode,
              icon: const Icon(Icons.key_rounded, size: 17),
              label: Text(
                _issuingCode ? '코드 발급 중...' : (_pairingCode.isEmpty ? '6자리 페어링 코드 발급' : '새 코드 다시 발급'),
                style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ];

      case SetupStepAction.selfHostInputs:
        return [
          const SizedBox(height: 12),
          Row(
            children: [
              _platformBtn(p, SelfHostPlatform.docker, Icons.view_in_ar_outlined, 'Docker Compose', 'VPS · 홈서버'),
              const SizedBox(width: 8),
              _platformBtn(p, SelfHostPlatform.flyIo, Icons.bolt_rounded, 'Fly.io', '약 2분 클라우드'),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('setup-self-domain-input'),
            controller: _selfDomainCtrl,
            keyboardType: TextInputType.url,
            onChanged: (_) => setState(() {}),
            style: TextStyle(color: p.fg, fontSize: 13, fontFamily: 'monospace'),
            decoration: InputDecoration(
              labelText: _platform == SelfHostPlatform.flyIo
                  ? '내 Fly.io 앱 주소 (예: https://my-gild.fly.dev)'
                  : '내 서버 도메인 (예: https://gild.yourdomain.com)',
              isDense: true,
              border: const OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            key: const Key('setup-self-login-input'),
            controller: _githubLoginCtrl,
            onChanged: (_) => setState(() {}),
            style: TextStyle(color: p.fg, fontSize: 13, fontFamily: 'monospace'),
            decoration: const InputDecoration(
              labelText: '관리자 GitHub 아이디 (예: your-github-login)',
              isDense: true,
              border: OutlineInputBorder(),
            ),
          ),
        ];

      case SetupStepAction.openGithubAppNew:
        return [
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            height: 44,
            child: OutlinedButton.icon(
              key: const Key('setup-open-github-apps-btn'),
              style: OutlinedButton.styleFrom(
                foregroundColor: p.fg,
                side: BorderSide(color: p.border),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
              ),
              onPressed: () async {
                final opened = await GithubAuthClient(widget.controller.liveTransport)
                    .openExternalUrl('https://github.com/settings/apps/new');
                if (!mounted || opened) return;
                await _copyText('gh-apps-url', 'https://github.com/settings/apps/new', 'GitHub App 생성 URL을 복사했습니다.');
              },
              icon: const Icon(Icons.open_in_new_rounded, size: 16),
              label: const Text('GitHub App 생성 페이지 열기', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
            ),
          ),
        ];

      case SetupStepAction.testAndConnectSelfHost:
        return [
          const SizedBox(height: 12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
            decoration: BoxDecoration(
              color: p.bg,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: p.border),
            ),
            child: Row(
              children: [
                Icon(Icons.link_rounded, size: 15, color: p.accent),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    cfg.effectiveSelfHostUrl,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12, fontFamily: 'monospace'),
                  ),
                ),
                TextButton(
                  key: const Key('setup-test-health-btn'),
                  onPressed: _testingHealth ? null : _runSelfHostHealthCheck,
                  child: Text(_testingHealth ? '확인 중...' : '연결 테스트', style: const TextStyle(fontSize: 12)),
                ),
              ],
            ),
          ),
          if (_healthMessage != null) ...[
            const SizedBox(height: 8),
            Text(
              _healthMessage!,
              key: const Key('setup-health-result'),
              style: TextStyle(color: _healthOk ? p.green : p.red, fontSize: 12, fontWeight: FontWeight.w600),
            ),
          ],
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            height: 46,
            child: FilledButton.icon(
              key: const Key('setup-selfhost-login-btn'),
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
              ),
              onPressed: () => _loginWithProfile(cfg.effectiveSelfHostUrl, 'My Gild Relay'),
              icon: const Icon(Icons.verified_user_outlined, size: 18),
              label: const Text('내 서버로 GitHub 로그인', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
            ),
          ),
        ];

      case SetupStepAction.geminiVoiceKey:
        final hasKey = widget.controller.hasGeminiApiKey;
        return [
          const SizedBox(height: 12),
          Text(
            hasKey
                ? '기기 보안 저장소에 등록됨 (${widget.controller.geminiApiKeyMasked})'
                : '아직 미등록 (나중에 설정에서도 언제든 등록할 수 있습니다)',
            key: const Key('setup-gemini-key-status'),
            style: TextStyle(
              color: hasKey ? p.green : p.yellow,
              fontSize: 12,
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 8),
          TextField(
            key: const Key('setup-gemini-key-input'),
            controller: _geminiKeyCtrl,
            obscureText: true,
            autocorrect: false,
            enableSuggestions: false,
            style: TextStyle(color: p.fg, fontSize: 13),
            decoration: InputDecoration(
              isDense: true,
              hintText: 'Gemini API 키 입력 (AIza...)',
              hintStyle: TextStyle(color: p.dim, fontSize: 12),
              filled: true,
              fillColor: p.bg,
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(10),
                borderSide: BorderSide(color: p.border),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton.tonalIcon(
                key: const Key('setup-gemini-key-save-btn'),
                onPressed: () async {
                  final raw = _geminiKeyCtrl.text.trim();
                  if (raw.isEmpty) return;
                  await widget.controller.setGeminiApiKey(raw);
                  _geminiKeyCtrl.clear();
                  if (mounted) setState(() {});
                },
                icon: const Icon(Icons.lock_outline_rounded, size: 16),
                label: const Text('기기에 안전하게 저장', style: TextStyle(fontSize: 12.5)),
              ),
              OutlinedButton.icon(
                key: const Key('setup-open-aistudio-btn'),
                onPressed: () => GithubAuthClient(widget.controller.liveTransport).openExternalUrl(kGeminiApiKeyGuideUrl),
                icon: const Icon(Icons.open_in_new_rounded, size: 15),
                label: const Text('Google AI Studio 열기', style: TextStyle(fontSize: 12.5)),
              ),
            ],
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            height: 44,
            child: FilledButton.icon(
              key: const Key('setup-finish-enter-btn'),
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
              ),
              onPressed: _finishGuide,
              icon: const Icon(Icons.rocket_launch_outlined, size: 17),
              label: Text(
                _isAuthenticated ? '설정 완료하고 Gild 시작하기' : '가이드 완료 (나중에 로그인)',
                style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ];

      case SetupStepAction.finishAndEnter:
        return [
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            height: 44,
            child: FilledButton.icon(
              key: const Key('setup-finish-enter-btn'),
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
              ),
              onPressed: _finishGuide,
              icon: const Icon(Icons.rocket_launch_outlined, size: 17),
              label: Text(
                _isAuthenticated ? '연결 확인하고 Gild 시작하기' : '가이드 완료 (나중에 로그인)',
                style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ];

      case SetupStepAction.none:
        return const [];
    }
  }

  Widget _platformBtn(HerdrPalette p, SelfHostPlatform value, IconData icon, String title, String sub) {
    final active = _platform == value;
    return Expanded(
      child: InkWell(
        key: Key('setup-platform-${value.name}'),
        onTap: () => setState(() => _platform = value),
        borderRadius: BorderRadius.circular(11),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
          decoration: BoxDecoration(
            color: active ? p.accent.withValues(alpha: 0.14) : p.bg,
            borderRadius: BorderRadius.circular(11),
            border: Border.all(color: active ? p.accent : p.border),
          ),
          child: Row(
            children: [
              Icon(icon, size: 17, color: active ? p.accent : p.muted),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700)),
                    Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 10.5)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildPromptCard(
    HerdrPalette p, {
    required String keyPrefix,
    required String title,
    required String text,
    required String primaryLabel,
    required bool isPrimary,
  }) {
    final copied = _copiedTag == keyPrefix;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: p.bg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: isPrimary ? p.accent.withValues(alpha: 0.45) : p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                isPrimary ? Icons.auto_awesome_outlined : Icons.terminal_rounded,
                size: 15,
                color: isPrimary ? p.accent : p.muted,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  title,
                  style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          SelectableText(
            text,
            key: Key('$keyPrefix-text'),
            style: TextStyle(
              color: p.fg.withValues(alpha: 0.92),
              fontSize: 11.5,
              height: 1.45,
              fontFamily: isPrimary ? null : 'monospace',
            ),
          ),
          const SizedBox(height: 10),
          SizedBox(
            width: double.infinity,
            height: 38,
            child: isPrimary
                ? FilledButton.icon(
                    key: Key('$keyPrefix-copy-btn'),
                    style: FilledButton.styleFrom(
                      backgroundColor: copied ? p.green : p.fg,
                      foregroundColor: p.bg,
                      elevation: 0,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
                    ),
                    onPressed: () => _copyText(keyPrefix, text, '에이전트 프롬프트를 클립보드에 복사했습니다.'),
                    icon: Icon(copied ? Icons.check_rounded : Icons.copy_rounded, size: 15),
                    label: Text(copied ? '복사 완료 — 에이전트에 붙여넣으세요' : primaryLabel, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700)),
                  )
                : OutlinedButton.icon(
                    key: Key('$keyPrefix-copy-btn'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: copied ? p.green : p.muted,
                      side: BorderSide(color: copied ? p.green : p.border),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
                    ),
                    onPressed: () => _copyText(keyPrefix, text, '명령어를 클립보드에 복사했습니다.'),
                    icon: Icon(copied ? Icons.check_rounded : Icons.copy_rounded, size: 14),
                    label: Text(copied ? '명령어 복사됨' : primaryLabel, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                  ),
          ),
        ],
      ),
    );
  }

  Widget _buildBottomBar(HerdrPalette p, int idx, int total) {
    final isFirst = idx <= 0;
    final isLast = idx >= total - 1;
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
      decoration: BoxDecoration(
        color: p.chrome,
        border: Border(top: BorderSide(color: p.border)),
      ),
      child: Row(
        children: [
          if (!isFirst)
            OutlinedButton.icon(
              key: const Key('setup-prev-step-btn'),
              onPressed: () => setState(() => _stepIndex = (idx - 1).clamp(0, total - 1)),
              style: OutlinedButton.styleFrom(
                foregroundColor: p.muted,
                side: BorderSide(color: p.border),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
              ),
              icon: const Icon(Icons.arrow_back_rounded, size: 16),
              label: const Text('이전'),
            )
          else
            Text(
              'STEP ${idx + 1} / $total',
              style: TextStyle(color: p.dim, fontSize: 12, fontWeight: FontWeight.w700, fontFamily: 'monospace'),
            ),
          const Spacer(),
          if (!isLast)
            FilledButton.icon(
              key: const Key('setup-next-step-btn'),
              onPressed: () => setState(() => _stepIndex = (idx + 1).clamp(0, total - 1)),
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
              ),
              icon: const Icon(Icons.arrow_forward_rounded, size: 16),
              label: Text('다음 단계 (${idx + 2}/$total)', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
            )
          else
            FilledButton.icon(
              key: const Key('setup-bottom-finish-btn'),
              onPressed: _finishGuide,
              style: FilledButton.styleFrom(
                backgroundColor: p.fg,
                foregroundColor: p.bg,
                elevation: 0,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
              ),
              icon: const Icon(Icons.check_rounded, size: 16),
              label: Text(widget.isFirstLaunch ? 'Gild 시작하기' : '가이드 닫기', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
            ),
        ],
      ),
    );
  }
}
