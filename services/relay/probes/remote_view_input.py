import ctypes
import re
import shutil
import subprocess
import sys

from remote_view_consent import host_ipc

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')


def _run_cmd(cmd, timeout=5, env=None):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, errors='replace', timeout=timeout, env=env)
    except Exception as exc:
        return subprocess.CompletedProcess(cmd, 1, '', str(exc))


def _input_linux(kind, ax, ay, btn, cnt, payload, mods, env):
    use_hypr = bool(shutil.which('hyprctl') and env.get('HYPRLAND_INSTANCE_SIGNATURE'))
    use_yd = bool(shutil.which('ydotool') and env.get('YDOTOOL_SOCKET'))
    use_wt = bool(shutil.which('wtype') and env.get('WAYLAND_DISPLAY'))
    use_xd = bool(shutil.which('xdotool') and env.get('DISPLAY'))
    if kind in ('move', 'click', 'scroll'):
        if use_hypr:
            r_mv = _run_cmd(['hyprctl', 'eval', f'hl.dispatch(hl.dsp.cursor.move({{x={ax},y={ay}}}))'], 3, env)
            if r_mv.returncode != 0 or not (r_mv.stdout or '').strip().startswith('ok'):
                _run_cmd(['hyprctl', 'dispatch', 'movecursor', str(ax), str(ay)], 3, env)
        elif use_xd and not env.get('WAYLAND_DISPLAY'):
            _run_cmd(['xdotool', 'mousemove', str(ax), str(ay)], 3, env)
        elif use_yd:
            _run_cmd(['ydotool', 'mousemove', '--absolute', '-x', str(ax), '-y', str(ay)], 3, env)
        if kind == 'click':
            if use_yd:
                code = {'left': '0xC0', 'right': '0xC1', 'middle': '0xC2'}.get(btn, '0xC0')
                r = _run_cmd(['ydotool', 'click', '--repeat', str(cnt), code], 4, env)
                return {'ok': r.returncode == 0, 'backend': 'hyprctl+ydotool' if use_hypr else 'ydotool', 'error': r.stderr.strip()}
            if use_xd:
                bnum = {'left': '1', 'middle': '2', 'right': '3'}.get(btn, '1')
                r = _run_cmd(['xdotool', 'click', '--repeat', str(cnt), bnum], 4, env)
                return {'ok': r.returncode == 0, 'backend': 'xdotool', 'error': r.stderr.strip()}
            return {'ok': False, 'error': '포인터 입력 도구(ydotool/xdotool)가 없습니다.'}
        if kind == 'scroll':
            dy = int(round(float(payload.get('dy', 0))))
            dx = int(round(float(payload.get('dx', 0))))
            if use_yd:
                r = _run_cmd(['ydotool', 'mousemove', '-w', '-x', str(dx), '-y', str(-dy)], 4, env)
                return {'ok': r.returncode == 0, 'backend': 'ydotool', 'error': r.stderr.strip()}
            if use_xd:
                bnum = '4' if dy < 0 else '5'
                r = _run_cmd(['xdotool', 'click', '--repeat', str(max(1, min(10, abs(dy) or 1))), bnum], 4, env)
                return {'ok': r.returncode == 0, 'backend': 'xdotool', 'error': r.stderr.strip()}
            return {'ok': False, 'error': '스크롤 입력 도구가 없습니다.'}
        return {'ok': use_hypr or use_yd or use_xd, 'backend': 'hyprctl' if use_hypr else ('ydotool' if use_yd else 'xdotool')}
    if kind == 'text':
        txt = str(payload.get('text') or '')[:400]
        if not txt:
            return {'ok': True}
        if use_wt:
            r = _run_cmd(['wtype', '--', txt], 5, env)
            return {'ok': r.returncode == 0, 'backend': 'wtype', 'error': r.stderr.strip()}
        if use_xd:
            r = _run_cmd(['xdotool', 'type', '--clearmodifiers', '--', txt], 5, env)
            return {'ok': r.returncode == 0, 'backend': 'xdotool', 'error': r.stderr.strip()}
        if use_yd:
            r = _run_cmd(['ydotool', 'type', '--', txt], 5, env)
            return {'ok': r.returncode == 0, 'backend': 'ydotool', 'error': r.stderr.strip()}
        return {'ok': False, 'error': '키보드 입력 도구(wtype/xdotool/ydotool)가 없습니다.'}
    if kind == 'key':
        k = str(payload.get('key') or '').lower()
        kmap = {
            'enter': 'Return', 'return': 'Return', 'escape': 'Escape', 'esc': 'Escape',
            'backspace': 'BackSpace', 'tab': 'Tab', 'space': 'space',
            'up': 'Up', 'down': 'Down', 'left': 'Left', 'right': 'Right',
            'home': 'Home', 'end': 'End', 'pageup': 'Page_Up', 'pagedown': 'Page_Down', 'delete': 'Delete',
        }
        sym = kmap.get(k, k.upper() if re.fullmatch(r'f\d{1,2}', k) else k)
        if use_wt:
            cmd = ['wtype']
            for m in mods:
                cmd += ['-M', {'cmd': 'logo', 'meta': 'logo', 'super': 'logo'}.get(m, m)]
            cmd += ['-k', sym]
            for m in reversed(mods):
                cmd += ['-m', {'cmd': 'logo', 'meta': 'logo', 'super': 'logo'}.get(m, m)]
            r = _run_cmd(cmd, 4, env)
            return {'ok': r.returncode == 0, 'backend': 'wtype', 'error': r.stderr.strip()}
        if use_xd:
            combo = '+'.join([{'cmd': 'super', 'meta': 'super'}.get(m, m) for m in mods] + [sym])
            r = _run_cmd(['xdotool', 'key', '--clearmodifiers', combo], 4, env)
            return {'ok': r.returncode == 0, 'backend': 'xdotool', 'error': r.stderr.strip()}
        return {'ok': False, 'error': '키 입력 도구(wtype/xdotool)가 없습니다.'}
    return {'ok': False, 'error': f'unknown input kind: {kind}'}


def _input_darwin(kind, ax, ay, btn, cnt, payload, mods, disp):
    ipc = host_ipc({'cmd': 'input', 'payload': payload, 'display': disp}, 4.0)
    if isinstance(ipc, dict) and ipc.get('ok'):
        return ipc
    if isinstance(ipc, dict) and ipc.get('code') == 'permission_missing':
        try:
            asvc = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
            asvc.AXIsProcessTrusted.restype = ctypes.c_bool
            if not asvc.AXIsProcessTrusted():
                return ipc
        except Exception:
            return ipc
    asvc = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
    asvc.AXIsProcessTrusted.restype = ctypes.c_bool
    if not asvc.AXIsProcessTrusted():
        return {'ok': False, 'code': 'permission_missing', 'error': '대상 Mac의 손쉬운 사용(Accessibility) 권한에서 Gild Remote Host를 허용해 주세요.'}
    cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')

    class CGPoint(ctypes.Structure):
        _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]

    cg.CGWarpMouseCursorPosition.argtypes = [CGPoint]
    cg.CGWarpMouseCursorPosition.restype = ctypes.c_int32

    cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_uint32]
    cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
    cg.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
    cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
    cg.CGEventCreateScrollWheelEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32, ctypes.c_int32]
    cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
    cg.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
    cg.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
    cg.CGEventKeyboardSetUnicodeString.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_uint16)]
    cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
    cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    cf.CFRelease.argtypes = [ctypes.c_void_p]

    def post(ev):
        if ev:
            cg.CGEventPost(0, ev)
            cf.CFRelease(ev)

    pt = CGPoint(float(ax), float(ay))
    if kind == 'move':
        cg.CGWarpMouseCursorPosition(pt)
        post(cg.CGEventCreateMouseEvent(None, 5, pt, 0))
        return {'ok': True, 'backend': 'quartz-cgevent'}
    if kind == 'click':
        cg.CGWarpMouseCursorPosition(pt)
        dn, up, mb = {'left': (1, 2, 0), 'right': (3, 4, 1), 'middle': (25, 26, 2)}.get(btn, (1, 2, 0))
        for i in range(1, cnt + 1):
            e1 = cg.CGEventCreateMouseEvent(None, dn, pt, mb)
            cg.CGEventSetIntegerValueField(e1, 1, i)
            post(e1)
            e2 = cg.CGEventCreateMouseEvent(None, up, pt, mb)
            cg.CGEventSetIntegerValueField(e2, 1, i)
            post(e2)
        return {'ok': True, 'backend': 'quartz-cgevent'}
    if kind == 'scroll':
        post(cg.CGEventCreateMouseEvent(None, 5, pt, 0))
        dy, dx = int(round(float(payload.get('dy', 0)))), int(round(float(payload.get('dx', 0))))
        post(cg.CGEventCreateScrollWheelEvent(None, 0, 2, -dy, -dx))
        return {'ok': True, 'backend': 'quartz-cgevent'}
    if kind == 'text':
        for ch in str(payload.get('text') or '')[:400]:
            u16 = ch.encode('utf-16-le')
            arr = (ctypes.c_uint16 * (len(u16) // 2)).from_buffer_copy(u16)
            for down in (True, False):
                ev = cg.CGEventCreateKeyboardEvent(None, 0, down)
                cg.CGEventKeyboardSetUnicodeString(ev, len(arr), arr)
                post(ev)
        return {'ok': True, 'backend': 'quartz-cgevent'}
    if kind == 'key':
        kmap = {
            'enter': 36, 'return': 36, 'tab': 48, 'space': 49, 'backspace': 51, 'escape': 53, 'esc': 53,
            'delete': 117, 'left': 123, 'right': 124, 'down': 125, 'up': 126, 'home': 115, 'end': 119,
            'pageup': 116, 'pagedown': 121,
            'a': 0, 's': 1, 'd': 2, 'f': 3, 'h': 4, 'g': 5, 'z': 6, 'x': 7, 'c': 8, 'v': 9, 'b': 11, 'q': 12,
            'w': 13, 'e': 14, 'r': 15, 'y': 16, 't': 17, '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23,
            '9': 25, '7': 26, '8': 28, '0': 29, 'o': 31, 'u': 32, 'i': 34, 'p': 35, 'l': 37, 'j': 38, 'k': 40,
            'n': 45, 'm': 46,
        }
        kc = kmap.get(str(payload.get('key') or '').lower())
        if kc is None:
            return {'ok': False, 'error': 'unsupported key on macOS'}
        fl = 0
        for m in mods:
            fl |= {'shift': 0x20000, 'ctrl': 0x40000, 'alt': 0x80000, 'cmd': 0x100000, 'meta': 0x100000}.get(m, 0)
        for down in (True, False):
            ev = cg.CGEventCreateKeyboardEvent(None, kc, down)
            if fl:
                cg.CGEventSetFlags(ev, fl)
            post(ev)
        return {'ok': True, 'backend': 'quartz-cgevent'}
    return {'ok': False, 'error': f'unknown input kind: {kind}'}


def _input_win32(kind, ax, ay, btn, cnt, payload, mods):
    u32 = ctypes.windll.user32
    if kind in ('move', 'click', 'scroll'):
        u32.SetCursorPos(ax, ay)
        if kind == 'click':
            dn, up = {'left': (0x0002, 0x0004), 'right': (0x0008, 0x0010), 'middle': (0x0020, 0x0040)}.get(btn, (0x0002, 0x0004))
            for _ in range(cnt):
                u32.mouse_event(dn, 0, 0, 0, 0)
                u32.mouse_event(up, 0, 0, 0, 0)
        elif kind == 'scroll':
            dy = int(round(float(payload.get('dy', 0))))
            u32.mouse_event(0x0800, 0, 0, -dy * 120, 0)
        return {'ok': True, 'backend': 'win32-sendinput'}
    if kind == 'text':
        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [('wVk', ctypes.c_uint16), ('wScan', ctypes.c_uint16), ('dwFlags', ctypes.c_uint32), ('time', ctypes.c_uint32), ('dwExtraInfo', ctypes.c_size_t)]

        class INPUT(ctypes.Structure):
            _fields_ = [('type', ctypes.c_uint32), ('ki', KEYBDINPUT), ('_pad', ctypes.c_byte * 8)]

        for ch in str(payload.get('text') or '')[:400]:
            code = ord(ch)
            for flag in (0x0004, 0x0006):
                inp = INPUT(1, KEYBDINPUT(0, code, flag, 0, 0))
                u32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))
        return {'ok': True, 'backend': 'win32-sendinput'}
    if kind == 'key':
        vk_map = {
            'enter': 0x0D, 'return': 0x0D, 'escape': 0x1B, 'esc': 0x1B, 'backspace': 0x08, 'tab': 0x09,
            'space': 0x20, 'left': 0x25, 'up': 0x26, 'right': 0x27, 'down': 0x28, 'home': 0x24,
            'end': 0x23, 'pageup': 0x21, 'pagedown': 0x22, 'delete': 0x2E,
        }
        k = str(payload.get('key') or '').lower()
        vk = vk_map.get(k, ord(k.upper()) if len(k) == 1 and k.isalnum() else None)
        if vk is None:
            return {'ok': False, 'error': 'unsupported key on Windows'}
        m_vks = [v for v in ({'ctrl': 0x11, 'shift': 0x10, 'alt': 0x12, 'cmd': 0x5B, 'meta': 0x5B}.get(m) for m in mods) if v]
        for mv in m_vks:
            u32.keybd_event(mv, 0, 0, 0)
        u32.keybd_event(vk, 0, 0, 0)
        u32.keybd_event(vk, 0, 2, 0)
        for mv in reversed(m_vks):
            u32.keybd_event(mv, 0, 2, 0)
        return {'ok': True, 'backend': 'win32-sendinput'}
    return {'ok': False, 'error': f'unknown input kind: {kind}'}


def apply_remote_input(payload, disp, env):
    kind = str(payload.get('kind') or '').lower()
    x = max(0.0, min(1.0, float(payload.get('x', 0.5))))
    y = max(0.0, min(1.0, float(payload.get('y', 0.5))))
    ax = int(round((disp.get('x') or 0) + x * max(1, disp.get('width') or 1920)))
    ay = int(round((disp.get('y') or 0) + y * max(1, disp.get('height') or 1080)))
    btn = str(payload.get('button') or 'left').lower()
    cnt = max(1, min(3, int(payload.get('count') or 1)))
    mods = [str(m).lower() for m in (payload.get('modifiers') or [])]
    if PLAT == 'linux':
        return _input_linux(kind, ax, ay, btn, cnt, payload, mods, env or {})
    if PLAT == 'darwin':
        return _input_darwin(kind, ax, ay, btn, cnt, payload, mods, disp)
    if PLAT == 'win32':
        return _input_win32(kind, ax, ay, btn, cnt, payload, mods)
    return {'ok': False, 'error': f'unsupported platform: {PLAT}'}
