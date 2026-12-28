import 'package:flutter/foundation.dart';

class OssAttributionEntry {
  const OssAttributionEntry({
    required this.name,
    required this.category,
    required this.role,
    required this.license,
  });

  final String name;
  final String category;
  final String role;
  final String license;
}

const String kGildLicenseSummary = 'Apache-2.0';
const String kGildOssDisclaimer =
    'Herdr, Doriterm, GitHub, Apple 등 서드파티 프로젝트 표기는 호환성 및 사용 사실 고지 목적이며 공식 제휴·보증을 의미하지 않습니다.';

const List<OssAttributionEntry> kGildStackAndOssEntries = [
  OssAttributionEntry(
    name: 'Herdr (herdr-app · herdr-core hc)',
    category: '백엔드 · 터미널 기반',
    role: 'GPUI + QuickJS 데스크톱 창 호스트 및 영구 크로스플랫폼 PTY 멀티플렉서',
    license: 'Apache-2.0',
  ),
  OssAttributionEntry(
    name: 'Doriterm (doriface-host)',
    category: '백엔드 · 터미널 기반',
    role: 'macOS · Linux · Windows 간 hc 세션 연결을 위한 멀티 머신 메시 데몬 호환 연동',
    license: 'Mesh Interop',
  ),
  OssAttributionEntry(
    name: 'gildd (Rust 호스트 데몬)',
    category: '백엔드 · 터미널 기반',
    role: 'tokio · axum · rustls · x25519-dalek · aes-gcm · rusqlite 기반 아웃바운드 E2EE v2 데몬',
    license: 'MIT / Apache-2.0 / BSD-3',
  ),
  OssAttributionEntry(
    name: 'gild-relay (Node.js 22+ ESM)',
    category: '백엔드 · 터미널 기반',
    role: '외부 npm 런타임 의존성 없는 내장 HTTP/WebSocket · node:crypto · SQLite WAL 중계 서버',
    license: 'MIT',
  ),
  OssAttributionEntry(
    name: 'Python 3 표준 라이브러리 프로브',
    category: '백엔드 · 터미널 기반',
    role: '에이전트 대화·Git 그래프·Swarm × DAG 프로브 및 로컬 미디어 스튜디오 서버',
    license: 'PSF',
  ),
  OssAttributionEntry(
    name: 'Flutter SDK · webview_flutter · shared_preferences',
    category: '모바일 · UI 오픈소스',
    role: 'iOS · iPadOS · Android 네이티브 UI 프레임워크, 웹뷰 및 로컬 설정 저장',
    license: 'BSD-3-Clause',
  ),
  OssAttributionEntry(
    name: 'xterm (xterm.dart)',
    category: '모바일 · UI 오픈소스',
    role: '모바일 네이티브 ANSI/VT 라이브 터미널 에뮬레이션',
    license: 'MIT',
  ),
  OssAttributionEntry(
    name: 'cryptography & cryptography_flutter',
    category: '모바일 · UI 오픈소스',
    role: '클라이언트 X25519 키 교환 · HKDF-SHA256 · AES-256-GCM E2EE v2 암호화',
    license: 'Apache-2.0',
  ),
  OssAttributionEntry(
    name: 'cupertino_icons',
    category: '모바일 · UI 오픈소스',
    role: 'iOS / iPadOS 네이티브 스타일 아이콘 세트',
    license: 'MIT',
  ),
  OssAttributionEntry(
    name: 'Lucide Icons',
    category: '데스크톱 · 미디어 오픈소스',
    role: '데스크톱 UI 전반에 사용되는 모노크롬 SVG 아이콘 (Cole Bemis / Lucide Contributors)',
    license: 'ISC',
  ),
  OssAttributionEntry(
    name: 'Three.js (0.180.0)',
    category: '데스크톱 · 미디어 오픈소스',
    role: '미디어 스튜디오 3D 메쉬 · 재질 · 스켈레톤/본 리깅 인터랙티브 뷰어',
    license: 'MIT',
  ),
  OssAttributionEntry(
    name: 'Simple Icons · LobeHub Icons · IBM Plex · JetBrains Mono',
    category: '데스크톱 · 미디어 오픈소스',
    role: 'herdr-app 런타임 브랜드 아이콘 및 웹 타이포그래피',
    license: 'CC0 / MIT / OFL-1.1',
  ),
];

bool _extraLicensesRegistered = false;

void registerGildThirdPartyLicenses() {
  if (_extraLicensesRegistered) return;
  _extraLicensesRegistered = true;
  LicenseRegistry.addLicense(() async* {
    yield const LicenseEntryWithLineBreaks(
      ['Gild'],
      'Gild — Multi-Machine AI Agent Team Chat Workspace\n'
      'Licensed under the Apache License, Version 2.0.\n'
      'https://github.com/islee23520/gild/blob/main/LICENSE',
    );
    yield const LicenseEntryWithLineBreaks(
      ['Herdr (herdr-app & herdr-core / hc)'],
      'Desktop GPUI + QuickJS host and persistent cross-platform PTY multiplexer.\n'
      'Licensed under the Apache License, Version 2.0.\n'
      'Compatibility notice does not imply official endorsement.',
    );
    yield const LicenseEntryWithLineBreaks(
      ['Lucide Icons'],
      'Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT).\n'
      'All other copyright (c) for Lucide are held by Lucide Contributors 2022.\n\n'
      'ISC License (https://lucide.dev/license)\n\n'
      'Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee '
      'is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\n'
      'THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE.',
    );
    yield const LicenseEntryWithLineBreaks(
      ['Three.js'],
      'Copyright (c) 2010-2025 three.js authors\n'
      'MIT License (https://github.com/mrdoob/three.js/blob/dev/LICENSE)\n'
      'Used on demand in Media Studio for 3D mesh and skeleton/bone inspection.',
    );
    yield const LicenseEntryWithLineBreaks(
      ['gildd Rust Crates'],
      'gildd (Rust host daemon) uses open-source Rust crates including:\n'
      '- tokio, axum, tower, tracing, tracing-subscriber, rusqlite (MIT)\n'
      '- tokio-tungstenite, serde, serde_json, thiserror, base64, hex, toml, tempfile, '
      'rand_core, aes-gcm, hkdf, hmac, sha2, zeroize (MIT / Apache-2.0)\n'
      '- x25519-dalek (BSD-3-Clause)\n'
      '- rustls / webpki-roots (Apache-2.0 / ISC / MIT / MPL-2.0)\n'
      '- notify (CC0-1.0 / Artistic-2.0)',
    );
  });
}
