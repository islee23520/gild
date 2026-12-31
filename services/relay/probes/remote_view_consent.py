import ctypes
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import time

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')
TRANSPORT_V1 = 'e2ee-frame-v1'
NOTIFY_COOLDOWN_MS, TAKEOVER_WINDOW_MS, TAKEOVER_PAUSE_MS, TAKEOVER_DIST_PX = 60000, 12000, 15000, 48


def _macos_ver():
    if PLAT != 'darwin': return '', 0
    v = (platform.mac_ver()[0] or '').strip()
    try: maj = int(v.split('.')[0]) if v else 0
    except ValueError: maj = 0
    return v, maj


def _consent_dir():
    custom = os.environ.get('GILD_REMOTE_CONSENT_FILE', '').strip()
    return os.path.dirname(os.path.abspath(custom)) if custom else os.path.join(os.path.expanduser('~'), '.config', 'gild-remote')


def consent_path():
    return os.environ.get('GILD_REMOTE_CONSENT_FILE', '').strip() or os.path.join(_consent_dir(), 'consent.json')


def _default_host_kind():
    return 'macos-app' if PLAT == 'darwin' else ('windows-tray-session' if PLAT == 'win32' else 'omarchy-user-service')


def platform_setup_hint():
    if PLAT == 'darwin':
        ver, maj = _macos_ver()
        if maj >= 15:
            return f"macOS {ver}에서는 '화면 및 시스템 오디오 기록'·'손쉬운 사용'·'입력 모니터링'·'원격 데스크탑'·'로컬 네트워크'에서 'Gild Remote Host'를 허용해야 합니다(켜져 있는데 안 되면 껐다 다시 켜기)."
        return f"macOS {ver or ''} 메뉴바의 'Gild Remote Host'에서 화면 기록·손쉬운 사용·입력 모니터링 권한을 켜거나 `gildd remote-view enable`을 실행하세요.".strip()
    if PLAT == 'win32':
        return "Windows가 RDP 종료로 비활성(Disc) 세션 상태입니다. 'Windows 상시 서비스 설치 (RDP 불필요)'를 1회 실행하면 RDP 없이도 RTX/GPU 콘솔 화면에 상시 접속됩니다."
    return "Omarchy 사용자 서비스(install-remote-host.sh) 또는 `gild-remote-ctl enable` / `gildd remote-view enable`로 화면 공유를 허용하세요."


def host_sock_path():
    return os.environ.get('GILD_REMOTE_HOST_SOCK', '').strip() or os.path.join(_consent_dir(), 'host.sock')


def host_ipc(req, timeout=8.0):
    sock_p = host_sock_path()
    if (PLAT != 'darwin' and not os.environ.get('GILD_REMOTE_HOST_SOCK', '').strip()) or not hasattr(socket, 'AF_UNIX') or not os.path.exists(sock_p):
        return None
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(timeout); s.connect(sock_p)
            s.sendall((json.dumps(req, ensure_ascii=False) + '\n').encode('utf-8'))
            chunks = []
            while True:
                b = s.recv(65536)
                if not b: break
                chunks.append(b)
                if b'\n' in b: break
            raw = b''.join(chunks).split(b'\n', 1)[0].decode('utf-8', 'replace').strip()
            return json.loads(raw) if raw else None
    except Exception: return None


def _ensure_macos_host_app():
    if PLAT != 'darwin': return False
    if host_ipc({'cmd': 'ping'}, 0.6): return True
    app = next((p for p in (os.path.expanduser('~/Applications/GildHost.app'), '/Applications/GildHost.app') if os.path.isdir(p)), '')
    if app:
        try:
            subprocess.Popen(['open', '-g', '-a', app])
            for _ in range(8):
                time.sleep(0.15)
                if host_ipc({'cmd': 'ping'}, 0.5): return True
        except Exception: pass
    return False


def load_consent():
    base = {'version': 1, 'screenShareEnabled': False, 'remoteControlEnabled': False, 'notifyOnConnect': True, 'hostAppInstalled': False, 'hostAppKind': _default_host_kind(), 'pausedUntilMs': 0, 'pauseReason': '', 'updatedAt': 0}
    try:
        raw = json.load(open(consent_path(), 'r', encoding='utf-8-sig'))
        if isinstance(raw, dict): base.update(raw)
    except Exception: pass
    return base


def save_consent(data):
    p = consent_path(); os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    nxt = {**data, 'version': 1, 'updatedAt': int(time.time() * 1000)}
    tmp = f'{p}.tmp.{os.getpid()}'; open(tmp, 'w', encoding='utf-8').write(json.dumps(nxt, indent=2, ensure_ascii=False))
    if PLAT != 'win32':
        try: os.chmod(tmp, 0o600)
        except OSError: pass
    os.replace(tmp, p)
    return nxt


def _query_cursor_pos(env):
    try:
        if PLAT == 'linux' and shutil.which('hyprctl') and (env or {}).get('HYPRLAND_INSTANCE_SIGNATURE'):
            r = subprocess.run(['hyprctl', 'cursorpos'], capture_output=True, text=True, errors='replace', timeout=2, env=env)
            m = re.match(r'\s*(-?\d+)\s*,\s*(-?\d+)', r.stdout or '')
            return (int(m.group(1)), int(m.group(2))) if (r.returncode == 0 and m) else None
        if PLAT == 'darwin':
            cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
            cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
            class CGPoint(ctypes.Structure): _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]
            cg.CGEventCreate.argtypes, cg.CGEventCreate.restype = [ctypes.c_void_p], ctypes.c_void_p
            cg.CGEventGetLocation.argtypes, cg.CGEventGetLocation.restype = [ctypes.c_void_p], CGPoint
            cf.CFRelease.argtypes = [ctypes.c_void_p]
            ev = cg.CGEventCreate(None)
            if ev:
                pt = cg.CGEventGetLocation(ev)
                cf.CFRelease(ev)
                return int(round(pt.x)), int(round(pt.y))
        elif PLAT == 'win32':
            class POINT(ctypes.Structure): _fields_ = [('x', ctypes.c_long), ('y', ctypes.c_long)]
            pt = POINT()
            if ctypes.windll.user32.GetCursorPos(ctypes.byref(pt)):
                return int(pt.x), int(pt.y)
    except Exception:
        pass
    return None


def record_remote_cursor(ax, ay):
    try:
        os.makedirs(_consent_dir(), exist_ok=True)
        open(os.path.join(_consent_dir(), '.remote-cursor.json'), 'w', encoding='utf-8').write(json.dumps({'x': int(ax), 'y': int(ay), 'at': int(time.time() * 1000)}))
    except Exception:
        pass


def check_human_takeover(consent, env):
    now_ms = int(time.time() * 1000)
    paused_until = int(consent.get('pausedUntilMs') or 0)
    if paused_until > now_ms:
        return True, str(consent.get('pauseReason') or 'human_takeover'), paused_until
    try:
        rec = json.load(open(os.path.join(_consent_dir(), '.remote-cursor.json'), 'r', encoding='utf-8'))
        if now_ms - int(rec.get('at') or 0) <= TAKEOVER_WINDOW_MS:
            cur = _query_cursor_pos(env)
            if cur is not None:
                dx, dy = cur[0] - int(rec.get('x') or 0), cur[1] - int(rec.get('y') or 0)
                if (dx * dx + dy * dy) > (TAKEOVER_DIST_PX * TAKEOVER_DIST_PX):
                    until = now_ms + TAKEOVER_PAUSE_MS
                    consent['pausedUntilMs'], consent['pauseReason'] = until, 'physical_mouse_takeover'
                    save_consent(consent)
                    maybe_notify_connect(consent, env, '로컬 마우스 움직임이 감지되어 원격 제어를 15초간 일시중단했습니다.')
                    return True, 'physical_mouse_takeover', until
    except Exception:
        pass
    return False, '', 0


def maybe_notify_connect(consent, env, custom_msg=''):
    if not consent.get('notifyOnConnect', True): return
    stamp, now_ms = os.path.join(_consent_dir(), '.last-notify'), int(time.time() * 1000)
    if not custom_msg:
        try:
            if now_ms - int(open(stamp, 'r', encoding='utf-8').read().strip()) < NOTIFY_COOLDOWN_MS: return
        except Exception: pass
    try: os.makedirs(_consent_dir(), exist_ok=True); open(stamp, 'w', encoding='utf-8').write(str(now_ms))
    except Exception: pass
    msg = custom_msg or '인증된 원격 기기가 이 머신의 화면을 보고 있습니다.'
    try:
        if PLAT == 'linux' and shutil.which('notify-send'): subprocess.Popen(['notify-send', 'Gild Remote View', msg], env=env)
        elif PLAT == 'darwin' and shutil.which('osascript'): subprocess.Popen(['osascript', '-e', f'display notification "{msg}" with title "Gild Remote View"'])
    except Exception: pass


def check_os_permissions():
    if PLAT != 'darwin': return {'screenRecording': True, 'accessibility': True, 'postEvent': True, 'inputMonitoring': True}
    ver, maj = _macos_ver()
    ipc = host_ipc({'cmd': 'permissions'}, 1.2)
    ip = ipc.get('permissions') if isinstance(ipc, dict) and isinstance(ipc.get('permissions'), dict) else {}
    sr, ax, pe, im = None, None, None, None
    try:
        cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
        cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool; sr = bool(cg.CGPreflightScreenCaptureAccess())
        try: cg.CGPreflightPostEventAccess.restype = ctypes.c_bool; pe = bool(cg.CGPreflightPostEventAccess())
        except Exception: pass
        try: cg.CGPreflightListenEventAccess.restype = ctypes.c_bool; im = bool(cg.CGPreflightListenEventAccess())
        except Exception: pass
    except Exception: pass
    try:
        asvc = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
        asvc.AXIsProcessTrusted.restype = ctypes.c_bool; ax = bool(asvc.AXIsProcessTrusted())
    except Exception: pass
    return {
        'screenRecording': bool(ip.get('screenRecording') or sr),
        'accessibility': bool(ip.get('accessibility') or ax),
        'postEvent': bool(ip.get('postEvent') or pe or ax),
        'inputMonitoring': bool(ip.get('inputMonitoring') or im),
        'macosVersion': str(ip.get('macosVersion') or ver),
        'macosMajor': int(ip.get('macosMajor') or maj or 0),
        'needsLocalNetwork': bool(ip.get('needsLocalNetwork') if 'needsLocalNetwork' in ip else (maj >= 15)),
    }


def trigger_os_permission_setup(scope='all', env=None):
    opened, msg = [], ''
    sc = str(scope or 'all').strip().lower()
    if PLAT == 'darwin':
        ver, maj = _macos_ver()
        if _ensure_macos_host_app():
            ipc = host_ipc({'cmd': 'request-permissions', 'scope': sc}, 2.5)
            if isinstance(ipc, dict) and ipc.get('ok'):
                return {'ok': True, 'opened': ipc.get('opened') or [sc], 'message': ipc.get('message') or platform_setup_hint(), 'permissions': ipc.get('permissions') or check_os_permissions()}
        def _open_anchor(anchor):
            pane = f'com.apple.settings.PrivacySecurity.extension?{anchor}' if maj >= 13 else f'com.apple.preference.security?{anchor}'
            subprocess.Popen(['open', f'x-apple.systempreferences:{pane}']); opened.append(anchor)
        def _cg_req(fn_name):
            try: cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics'); fn = getattr(cg, fn_name); fn.restype = ctypes.c_bool; fn()
            except Exception: pass
        if sc in ('screen', 'screen-recording'): _cg_req('CGRequestScreenCaptureAccess'); _open_anchor('Privacy_ScreenCapture')
        elif sc in ('accessibility', 'post-event'): _cg_req('CGRequestPostEventAccess'); _open_anchor('Privacy_Accessibility')
        elif sc in ('input-monitoring', 'listen', 'input'): _cg_req('CGRequestListenEventAccess'); _open_anchor('Privacy_ListenEvent')
        elif sc == 'remote-desktop': _open_anchor('Privacy_RemoteDesktop')
        elif sc in ('local-network', 'network'): _open_anchor('Privacy_LocalNetwork')
        elif sc in ('sharing', 'vnc'): subprocess.Popen(['open', 'x-apple.systempreferences:com.apple.Sharing-Settings.extension']); opened.append('Sharing')
        else:
            p_cur = check_os_permissions()
            if not p_cur.get('screenRecording'): _cg_req('CGRequestScreenCaptureAccess'); _open_anchor('Privacy_ScreenCapture')
            elif not p_cur.get('accessibility') or not p_cur.get('postEvent'): _cg_req('CGRequestPostEventAccess'); _open_anchor('Privacy_Accessibility')
            elif not p_cur.get('inputMonitoring'): _cg_req('CGRequestListenEventAccess'); _open_anchor('Privacy_ListenEvent')
            else: _open_anchor('Privacy_RemoteDesktop' if maj >= 15 else 'Privacy_Accessibility')
        msg = platform_setup_hint()
    elif PLAT == 'win32':
        svc_ps1 = os.path.join(os.path.expanduser('~'), '.local', 'share', 'gild-remote', 'install-remote-service.ps1')
        if sc == 'console':
            r = subprocess.run(['schtasks', '/Run', '/TN', 'GildRemoteHostService'], capture_output=True, text=True, errors='replace', timeout=5)
            if r.returncode == 0:
                time.sleep(0.8); opened.append('GildRemoteHostService')
                msg = 'GildRemoteHostService를 실행하여 콘솔 세션을 복구했습니다.'
            else:
                msg = "GildRemoteHostService가 아직 설치되지 않았습니다. 'Windows 상시 서비스 설치' 버튼을 1회 실행해 주세요."
        elif sc == 'service':
            if os.path.isfile(svc_ps1):
                subprocess.Popen(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', svc_ps1])
                opened.append('install-remote-service.ps1')
                msg = 'Windows 상시 서비스(GildRemoteHostService) 설치를 시작했습니다. 관리자 권한(UAC) 1회 승인 후 RDP 없이 상시 접속됩니다.'
            else:
                msg = f'서비스 설치 스크립트를 찾을 수 없습니다: {svc_ps1}'
        elif sc in ('rdp', 'sharing'):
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
