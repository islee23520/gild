import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import time

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')
TRANSPORT_V1 = 'e2ee-frame-v1'
NOTIFY_COOLDOWN_MS = 60000
TAKEOVER_WINDOW_MS = 12000
TAKEOVER_PAUSE_MS = 15000
TAKEOVER_DIST_PX = 48


def _consent_dir():
    custom = os.environ.get('GILD_REMOTE_CONSENT_FILE', '').strip()
    if custom:
        return os.path.dirname(os.path.abspath(custom))
    return os.path.join(os.path.expanduser('~'), '.config', 'gild-remote')


def consent_path():
    custom = os.environ.get('GILD_REMOTE_CONSENT_FILE', '').strip()
    return custom if custom else os.path.join(_consent_dir(), 'consent.json')


def _default_host_kind():
    return 'macos-app' if PLAT == 'darwin' else ('windows-tray-session' if PLAT == 'win32' else 'omarchy-user-service')


def platform_setup_hint():
    if PLAT == 'darwin':
        return "GildHost.app 메뉴바에서 '이 Mac 화면 공유 허용' 및 화면 기록/손쉬운 사용 권한을 켜거나 `gildd remote-view enable`을 실행하세요."
    if PLAT == 'win32':
        return "로그인 세션 트레이(install-remote-host.ps1)에서 '이 PC 화면 공유 허용'을 켜거나 `gildd remote-view enable`을 실행하세요."
    return "Omarchy 사용자 서비스(install-remote-host.sh) 또는 `gild-remote-ctl enable` / `gildd remote-view enable`로 화면 공유를 허용하세요."


def load_consent():
    base = {
        'version': 1, 'screenShareEnabled': False, 'remoteControlEnabled': False,
        'notifyOnConnect': True, 'hostAppInstalled': False, 'hostAppKind': _default_host_kind(),
        'pausedUntilMs': 0, 'pauseReason': '', 'updatedAt': 0,
    }
    try:
        raw = json.load(open(consent_path(), 'r', encoding='utf-8'))
        if isinstance(raw, dict):
            base.update(raw)
    except Exception:
        pass
    return base


def save_consent(data):
    p = consent_path()
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    nxt = dict(data)
    nxt['version'] = 1
    nxt['updatedAt'] = int(time.time() * 1000)
    tmp = f'{p}.tmp.{os.getpid()}'
    open(tmp, 'w', encoding='utf-8').write(json.dumps(nxt, indent=2, ensure_ascii=False))
    if PLAT != 'win32':
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
    os.replace(tmp, p)
    return nxt


def _query_cursor_pos(env):
    if PLAT == 'linux' and shutil.which('hyprctl') and (env or {}).get('HYPRLAND_INSTANCE_SIGNATURE'):
        try:
            r = subprocess.run(['hyprctl', 'cursorpos'], capture_output=True, text=True, errors='replace', timeout=2, env=env)
            m = re.match(r'\s*(-?\d+)\s*,\s*(-?\d+)', r.stdout or '')
            if r.returncode == 0 and m:
                return int(m.group(1)), int(m.group(2))
        except Exception:
            pass
    elif PLAT == 'darwin':
        try:
            cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
            cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')

            class CGPoint(ctypes.Structure):
                _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]

            cg.CGEventCreate.argtypes = [ctypes.c_void_p]
            cg.CGEventCreate.restype = ctypes.c_void_p
            cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
            cg.CGEventGetLocation.restype = CGPoint
            cf.CFRelease.argtypes = [ctypes.c_void_p]
            ev = cg.CGEventCreate(None)
            if ev:
                pt = cg.CGEventGetLocation(ev)
                cf.CFRelease(ev)
                return int(round(pt.x)), int(round(pt.y))
        except Exception:
            pass
    elif PLAT == 'win32':
        try:
            class POINT(ctypes.Structure):
                _fields_ = [('x', ctypes.c_long), ('y', ctypes.c_long)]

            pt = POINT()
            if ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
                return int(pt.x), int(pt.y)
        except Exception:
            pass
    return None


def record_remote_cursor(ax, ay):
    try:
        os.makedirs(_consent_dir(), exist_ok=True)
        fp = os.path.join(_consent_dir(), '.remote-cursor.json')
        open(fp, 'w', encoding='utf-8').write(json.dumps({'x': int(ax), 'y': int(ay), 'at': int(time.time() * 1000)}))
    except Exception:
        pass


def check_human_takeover(consent, env):
    now_ms = int(time.time() * 1000)
    paused_until = int(consent.get('pausedUntilMs') or 0)
    if paused_until > now_ms:
        return True, str(consent.get('pauseReason') or 'human_takeover'), paused_until
    try:
        fp = os.path.join(_consent_dir(), '.remote-cursor.json')
        rec = json.load(open(fp, 'r', encoding='utf-8'))
        if now_ms - int(rec.get('at') or 0) <= TAKEOVER_WINDOW_MS:
            cur = _query_cursor_pos(env)
            if cur is not None:
                dx, dy = cur[0] - int(rec.get('x') or 0), cur[1] - int(rec.get('y') or 0)
                if (dx * dx + dy * dy) > (TAKEOVER_DIST_PX * TAKEOVER_DIST_PX):
                    until = now_ms + TAKEOVER_PAUSE_MS
                    consent['pausedUntilMs'] = until
                    consent['pauseReason'] = 'physical_mouse_takeover'
                    save_consent(consent)
                    maybe_notify_connect(consent, env, '로컬 마우스 움직임이 감지되어 원격 제어를 15초간 일시중단했습니다.')
                    return True, 'physical_mouse_takeover', until
    except Exception:
        pass
    return False, '', 0


def maybe_notify_connect(consent, env, custom_msg=''):
    if not consent.get('notifyOnConnect', True):
        return
    stamp = os.path.join(_consent_dir(), '.last-notify')
    now_ms = int(time.time() * 1000)
    if not custom_msg:
        try:
            prev = int(open(stamp, 'r', encoding='utf-8').read().strip())
            if now_ms - prev < NOTIFY_COOLDOWN_MS:
                return
        except Exception:
            pass
    try:
        os.makedirs(_consent_dir(), exist_ok=True)
        open(stamp, 'w', encoding='utf-8').write(str(now_ms))
    except Exception:
        pass
    msg = custom_msg or '인증된 원격 기기가 이 머신의 화면을 보고 있습니다.'
    try:
        if PLAT == 'linux' and shutil.which('notify-send'):
            subprocess.Popen(['notify-send', 'Gild Remote View', msg], env=env)
        elif PLAT == 'darwin' and shutil.which('osascript'):
            subprocess.Popen(['osascript', '-e', f'display notification "{msg}" with title "Gild Remote View"'])
    except Exception:
        pass


def check_os_permissions():
    if PLAT == 'darwin':
        sr, ax = None, None
        try:
            cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
            cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
            sr = bool(cg.CGPreflightScreenCaptureAccess())
        except Exception:
            pass
        try:
            asvc = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
            asvc.AXIsProcessTrusted.restype = ctypes.c_bool
            ax = bool(asvc.AXIsProcessTrusted())
        except Exception:
            pass
        return {'screenRecording': sr, 'accessibility': ax}
    return {'screenRecording': True, 'accessibility': True}


def trigger_os_permission_setup(scope='all', env=None):
    opened, msg = [], ''
    sc = str(scope or 'all').strip().lower()
    if PLAT == 'darwin':
        if sc in ('all', 'screen', 'screen-recording'):
            try:
                cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
                cg.CGRequestScreenCaptureAccess.restype = ctypes.c_bool
                cg.CGRequestScreenCaptureAccess()
            except Exception:
                pass
            subprocess.Popen(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'])
            opened.append('Privacy_ScreenCapture')
        if sc in ('all', 'accessibility', 'input'):
            subprocess.Popen(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'])
            opened.append('Privacy_Accessibility')
        if sc in ('sharing', 'vnc'):
            subprocess.Popen(['open', 'x-apple.systempreferences:com.apple.Sharing-Settings.extension'])
            opened.append('Sharing')
        msg = '대상 Mac에서 시스템 설정 권한 창을 열었습니다. 스위치를 켠 뒤 다시 확인을 누르세요.'
    elif PLAT == 'win32':
        if sc in ('rdp', 'sharing'):
            subprocess.Popen(['cmd', '/c', 'start', '', 'ms-settings:remotedesktop'])
            opened.append('ms-settings:remotedesktop')
            msg = '대상 Windows PC에서 원격 데스크톱 설정을 열었습니다.'
        else:
            msg = 'Windows 화면 공유 동의가 활성화되었습니다.'
    else:
        if shutil.which('systemctl'):
            subprocess.run(['systemctl', '--user', 'start', 'ydotool'], capture_output=True, timeout=3, env=env)
        if shutil.which('notify-send'):
            subprocess.Popen(['notify-send', 'Gild Remote View', '원격 화면 권한/설정이 요청되었습니다.'], env=env)
        opened.append('linux-session')
        msg = '대상 Linux 세션에서 원격 입력 서비스(ydotool) 시작 및 알림을 전송했습니다.'
    return {'ok': True, 'opened': opened, 'message': msg, 'permissions': check_os_permissions()}


def consent_meta(consent):
    now_ms = int(time.time() * 1000)
    paused = int(consent.get('pausedUntilMs') or 0) > now_ms
    state = 'consent_required' if not consent.get('screenShareEnabled') else ('user_intervened' if paused else 'ready')
    return {
        'state': state, 'code': state, 'consent': consent, 'takeoverPaused': paused,
        'permissions': check_os_permissions(),
        'transport': TRANSPORT_V1, 'supportedTransports': [TRANSPORT_V1], 'signalingReady': False,
        'setupHint': platform_setup_hint(),
        'setupCmd': 'gild-remote-ctl enable' if PLAT == 'linux' else 'gildd remote-view enable',
        'controlCmd': 'gild-remote-ctl control on' if PLAT == 'linux' else 'gildd remote-view control on',
    }
