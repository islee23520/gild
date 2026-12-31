export const detectMacOsCodename = (major) => {
  const m = Number(major) || 0;
  if (m >= 27) return `macOS ${m}`;
  if (m === 26) return 'Tahoe';
  if (m === 15) return 'Sequoia';
  if (m === 14) return 'Sonoma';
  if (m === 13) return 'Ventura';
  if (m === 12) return 'Monterey';
  return m > 0 ? `macOS ${m}` : 'macOS';
};

export const resolveMacOsPermProfile = (perms = {}) => {
  const rawVer = String(perms?.macosVersion || '').trim();
  const parsedMaj = rawVer ? Number(rawVer.split('.')[0]) : 0;
  const major = Number(perms?.macosMajor) || (Number.isFinite(parsedMaj) ? parsedMaj : 0);
  const codename = detectMacOsCodename(major);
  const verShort = rawVer || (major > 0 ? `${major}` : '');
  const headerLabel = verShort
    ? (codename.startsWith('macOS ') ? `macOS ${verShort}` : `macOS ${verShort} (${codename})`)
    : 'macOS';
  const settingsRoot = major > 0 && major < 13
    ? '시스템 환경설정 > 보안 및 개인 정보 보호 > 개인 정보 보호'
    : '시스템 설정 > 개인정보 보호 및 보안';
  const isSequoiaPlus = major === 0 ? Boolean(perms?.needsLocalNetwork) : major >= 15;
  const isTahoePlus = major >= 26;

  const screenLabel = isSequoiaPlus ? '화면 및 시스템 오디오 기록' : '화면 기록';
  const screenOk = typeof perms?.screenRecording === 'boolean' ? perms.screenRecording : null;
  const axOk = typeof perms?.accessibility === 'boolean'
    ? (perms.accessibility && perms?.postEvent !== false)
    : null;
  const inputMonOk = typeof perms?.inputMonitoring === 'boolean' ? perms.inputMonitoring : null;

  const items = [
    {
      id: 'screen',
      scope: 'screen',
      label: screenLabel,
      shortLabel: isSequoiaPlus ? '화면·오디오 기록' : '화면 기록',
      icon: 'eye',
      menuPath: `${settingsRoot} > ${screenLabel}`,
      status: screenOk,
      required: true,
    },
    {
      id: 'accessibility',
      scope: 'accessibility',
      label: '손쉬운 사용',
      shortLabel: '손쉬운 사용',
      icon: 'wrench',
      menuPath: `${settingsRoot} > 손쉬운 사용`,
      status: axOk,
      required: true,
    },
    {
      id: 'input-monitoring',
      scope: 'input-monitoring',
      label: '입력 모니터링',
      shortLabel: '입력 모니터링',
      icon: 'wrench',
      menuPath: `${settingsRoot} > 입력 모니터링`,
      status: inputMonOk,
      required: true,
    },
  ];

  if (isSequoiaPlus) {
    items.push(
      {
        id: 'remote-desktop',
        scope: 'remote-desktop',
        label: '원격 데스크탑',
        shortLabel: '원격 데스크탑',
        icon: 'eye',
        menuPath: `${settingsRoot} > 원격 데스크탑`,
        status: null,
        required: true,
      },
      {
        id: 'local-network',
        scope: 'local-network',
        label: '로컬 네트워크',
        shortLabel: '로컬 네트워크',
        icon: 'globe',
        menuPath: `${settingsRoot} > 로컬 네트워크`,
        status: null,
        required: true,
      },
    );
  }

  const missingItems = items.filter((it) => it.status === false);
  const nextItem = missingItems[0] || (isSequoiaPlus ? items[3] : items[0]);
  const allCoreGranted = screenOk === true && axOk === true && inputMonOk === true;
  const missingNames = missingItems.map((it) => `'${it.label}'`).join(' · ');

  let guideText = '';
  if (allCoreGranted) {
    guideText = isSequoiaPlus
      ? `${headerLabel}: 핵심 권한이 허용됨. 직접 스트림/화면 공유가 안 되면 '${settingsRoot} > 원격 데스크탑 / 로컬 네트워크'를 확인하세요.`
      : `${headerLabel}: 필요한 macOS 권한이 모두 허용되어 있습니다.`;
  } else if (missingNames) {
    const extra = isSequoiaPlus ? " (+ '원격 데스크탑'·'로컬 네트워크' 확인)" : '';
    guideText = `${headerLabel}: ${settingsRoot}에서 ${missingNames}${extra} 항목의 'Gild Remote Host'를 켜 주세요.`;
  } else {
    const allNames = items.map((it) => `'${it.label}'`).join(' · ');
    guideText = `${headerLabel}: ${settingsRoot}에서 ${allNames}의 'Gild Remote Host'를 허용하세요.`;
  }

  const recoveryNote = isTahoePlus
    ? `${headerLabel} 팁: 스위치가 이미 켜져 있는데도 '필요'로 뜨면 '-'로 제거 후 '+'로 ~/Applications/GildHost.app을 재추가하고 메뉴바에서 GildHost를 재실행하세요.`
    : (major === 15
      ? "macOS 15 Sequoia 팁: 월간 화면 기록 재허용 팝업이 뜰 수 있으며, 켜져 있는데 미인식 시 '-' 제거 후 '+' 재추가 + GildHost 재실행하세요."
      : '');

  return {
    version: rawVer,
    major,
    codename,
    headerLabel,
    settingsRoot,
    isSequoiaPlus,
    isTahoePlus,
    items,
    missingItems,
    nextScope: nextItem?.scope || 'all',
    nextLabel: nextItem ? `${nextItem.shortLabel} 바로 열기` : '다음 필수 권한 열기',
    guideText,
    recoveryNote,
    allCoreGranted,
  };
};
