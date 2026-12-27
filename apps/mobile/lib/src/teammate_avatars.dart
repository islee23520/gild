import 'package:flutter/material.dart';
import 'models.dart';
import 'ui_regions.dart';

class TeammateProfile {
  const TeammateProfile({
    required this.id,
    required this.name,
    required this.koName,
    required this.role,
    required this.vibe,
    required this.assetPath,
    required this.accentColor,
    required this.bgColor,
  });

  final String id;
  final String name;
  final String koName;
  final String role;
  final String vibe;
  final String assetPath;
  final Color accentColor;
  final Color bgColor;
}

const List<TeammateProfile> kTeammateCast = [
  TeammateProfile(
    id: 'sora',
    name: 'Sora',
    koName: '소라',
    role: 'Sharp Architect',
    vibe: '차분한 구조 설계자',
    assetPath: 'assets/avatars/teammate-sora.png',
    accentColor: Color(0xFFCE6C56),
    bgColor: Color(0xFFF4C8B4),
  ),
  TeammateProfile(
    id: 'mina',
    name: 'Mina',
    koName: '미나',
    role: 'Fast Builder',
    vibe: '속도전 실행가',
    assetPath: 'assets/avatars/teammate-mina.png',
    accentColor: Color(0xFF709880),
    bgColor: Color(0xFFBFE0CD),
  ),
  TeammateProfile(
    id: 'yuna',
    name: 'Yuna',
    koName: '유나',
    role: 'Deep Debugger',
    vibe: '정밀 추적 분석가',
    assetPath: 'assets/avatars/teammate-yuna.png',
    accentColor: Color(0xFF3E68B8),
    bgColor: Color(0xFFBFD4F6),
  ),
  TeammateProfile(
    id: 'haeun',
    name: 'Haeun',
    koName: '하은',
    role: 'Visual Craft',
    vibe: '디테일 UI 장인',
    assetPath: 'assets/avatars/teammate-haeun.png',
    accentColor: Color(0xFFC49434),
    bgColor: Color(0xFFF5DD9D),
  ),
  TeammateProfile(
    id: 'taemin',
    name: 'Taemin',
    koName: '태민',
    role: 'Systems Guard',
    vibe: '안정성 수호자',
    assetPath: 'assets/avatars/teammate-taemin.png',
    accentColor: Color(0xFF52728A),
    bgColor: Color(0xFFBED3E4),
  ),
  TeammateProfile(
    id: 'sion',
    name: 'Sion',
    koName: '시온',
    role: 'Creative Strategist',
    vibe: '발상 전환 전략가',
    assetPath: 'assets/avatars/teammate-sion.png',
    accentColor: Color(0xFF842E3E),
    bgColor: Color(0xFFE9BFC9),
  ),
  TeammateProfile(
    id: 'juno',
    name: 'Juno',
    koName: '주노',
    role: 'Pragmatic Fixer',
    vibe: '유쾌한 실용 해결사',
    assetPath: 'assets/avatars/teammate-juno.png',
    accentColor: Color(0xFF546270),
    bgColor: Color(0xFFC4D7CF),
  ),
  TeammateProfile(
    id: 'leo',
    name: 'Leo',
    koName: '레오',
    role: 'Steady Ops',
    vibe: '든든한 백엔드 파트너',
    assetPath: 'assets/avatars/teammate-leo.png',
    accentColor: Color(0xFF2E5294),
    bgColor: Color(0xFFBDD0F2),
  ),
];

/// Exact 32-bit unsigned multiply matching JavaScript `Math.imul(a, b) >>> 0`.
int _imul32(int a, int b) {
  final ah = (a >> 16) & 0xffff;
  final al = a & 0xffff;
  final bh = (b >> 16) & 0xffff;
  final bl = b & 0xffff;
  return (al * bl + (((ah * bl + al * bh) & 0xffff) << 16)) & 0xffffffff;
}

/// FNV-1a 32-bit hash matching Desktop `mods/chat-layout/lib/teammate-avatars.js` 1:1.
int fnv1a32(String input) {
  var hash = 0x811c9dc5;
  for (var i = 0; i < input.length; i++) {
    hash ^= input.codeUnitAt(i);
    hash = _imul32(hash, 0x01000193);
  }
  return hash & 0xffffffff;
}

/// Murmur3 32-bit avalanche finalizer matching Desktop `fmix32` 1:1.
int fmix32(int input) {
  var h = input & 0xffffffff;
  h = (h ^ (h >> 16)) & 0xffffffff;
  h = _imul32(h, 0x85ebca6b);
  h = (h ^ (h >> 13)) & 0xffffffff;
  h = _imul32(h, 0xc2b2ae35);
  h = (h ^ (h >> 16)) & 0xffffffff;
  return h;
}

int hashTeammateSeed(String rawKey) => fmix32(fnv1a32(rawKey.trim().toLowerCase()));

TeammateProfile teammateForKey(String rawKey) {
  final key = rawKey.trim().toLowerCase();
  if (key.isEmpty) return kTeammateCast.first;
  return kTeammateCast[hashTeammateSeed(key) % kTeammateCast.length];
}

TeammateProfile teammateForSession(TerminalSession? session) {
  if (session == null) return kTeammateCast.first;
  final bare = bareAddress(session.address);
  final seed = bare.isNotEmpty ? bare : (session.workspace.isNotEmpty ? session.workspace : session.name);
  return teammateForKey(seed);
}

class DoriSummonMatch {
  const DoriSummonMatch({required this.handle, required this.prompt});
  final String handle;
  final String prompt;
}

/// Detects `@dori`, `@도리`, `@Direct Bot`, or `@<doriLabel>` at the start of a message
/// so the user can summon Direct Bot inline into any coding agent session.
DoriSummonMatch? parseDoriSummonCommand(String rawText, {String? doriLabel}) {
  final text = rawText.trim();
  if (!text.startsWith('@')) return null;
  final m = RegExp(r'^@([^\s@]+)(?:\s+([\s\S]+))?$').firstMatch(text);
  if (m == null) return null;
  final handle = (m.group(1) ?? '').trim();
  final body = (m.group(2) ?? '').trim();
  if (handle.isEmpty || body.isEmpty) return null;
  final low = handle.toLowerCase();
  final custom = (doriLabel ?? '').trim().toLowerCase().replaceAll(RegExp(r'\s+'), '');
  final matches = low == 'dori' ||
      low == '도리' ||
      low == 'Direct Bot' ||
      low == 'gonow' ||
      low == 'direct' ||
      (custom.isNotEmpty && low == custom);
  if (!matches) return null;
  return DoriSummonMatch(handle: handle, prompt: body);
}

class TeammateAvatarBadge extends StatelessWidget {
  const TeammateAvatarBadge({
    super.key,
    required this.teammate,
    this.size = 34,
    this.status,
    this.showRing = true,
  });

  final TeammateProfile teammate;
  final double size;
  final String? status;
  final bool showRing;

  @override
  Widget build(BuildContext context) {
    final ringColor = showRing ? teammate.accentColor.withValues(alpha: 0.78) : Colors.transparent;
    final avatar = Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: teammate.bgColor,
        shape: BoxShape.circle,
        border: showRing ? Border.all(color: ringColor, width: size >= 36 ? 1.8 : 1.3) : null,
      ),
      child: ClipOval(
        child: Image.asset(
          teammate.assetPath,
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => Center(
            child: Text(
              teammate.name.substring(0, 1),
              style: TextStyle(color: teammate.accentColor, fontSize: size * 0.44, fontWeight: FontWeight.w800),
            ),
          ),
        ),
      ),
    );

    if (status == null || status!.isEmpty) return avatar;
    final dotColor = switch (status) {
      'working' => const Color(0xFFF59E0B),
      'blocked' => const Color(0xFFEF4444),
      'done' || 'idle' || 'live' => const Color(0xFF22C55E),
      _ => const Color(0xFF64748B),
    };
    final dotSz = (size * 0.30).clamp(7.0, 11.0);
    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          avatar,
          Positioned(
            right: -1,
            bottom: -1,
            child: Container(
              width: dotSz,
              height: dotSz,
              decoration: BoxDecoration(
                color: dotColor,
                shape: BoxShape.circle,
                border: Border.all(color: Theme.of(context).scaffoldBackgroundColor, width: 1.6),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
