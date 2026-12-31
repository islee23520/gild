import ctypes
import glob
import json
import os
import re
import shutil
import subprocess
import sys

from remote_view_consent import host_ipc

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')


def _linux_env():
    env = dict(os.environ)
    uid = os.getuid() if hasattr(os, 'getuid') else 1000
    rt = env.get('XDG_RUNTIME_DIR') or f'/run/user/{uid}'
    if os.path.isdir(rt):
        env.setdefault('XDG_RUNTIME_DIR', rt)
        bus = os.path.join(rt, 'bus')
        if not env.get('DBUS_SESSION_BUS_ADDRESS') and os.path.exists(bus):
            env['DBUS_SESSION_BUS_ADDRESS'] = f'unix:path={bus}'
        if not env.get('WAYLAND_DISPLAY'):
            socks = sorted(p for p in glob.glob(os.path.join(rt, 'wayland-*')) if not p.endswith('.lock'))
            if socks:
                env['WAYLAND_DISPLAY'] = os.path.basename(socks[0])
        if not env.get('HYPRLAND_INSTANCE_SIGNATURE'):
            for hd in sorted(glob.glob(os.path.join(rt, 'hypr', '*')), key=os.path.getmtime, reverse=True):
                if os.path.exists(os.path.join(hd, '.socket.sock')):
                    env['HYPRLAND_INSTANCE_SIGNATURE'] = os.path.basename(hd)
                    break
        if not env.get('YDOTOOL_SOCKET'):
            for sp in (os.path.join(rt, '.ydotool_socket'), '/tmp/.ydotool_socket'):
                if os.path.exists(sp):
                    env['YDOTOOL_SOCKET'] = sp
                    break
    if not env.get('DISPLAY'):
        xs = sorted(glob.glob('/tmp/.X11-unix/X*'))
        if xs:
            env['DISPLAY'] = ':' + os.path.basename(xs[0])[1:]
    return env


def _run(cmd, timeout=8, env=None):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, errors='replace', timeout=timeout, env=env)
    except Exception as exc:
        return subprocess.CompletedProcess(cmd, 1, '', str(exc))


def _list_displays(env):
    if PLAT == 'linux':
        if shutil.which('hyprctl') and env.get('HYPRLAND_INSTANCE_SIGNATURE'):
            r = _run(['hyprctl', 'monitors', '-j'], 3, env)
            if r.returncode == 0 and r.stdout.strip():
                try:
                    out = []
                    for idx, m in enumerate(json.loads(r.stdout)):
                        sc = float(m.get('scale') or 1.0) or 1.0
                        out.append({'id': str(m.get('name') or idx), 'name': str(m.get('name') or f'Monitor {idx + 1}'), 'x': int(m.get('x') or 0), 'y': int(m.get('y') or 0), 'width': int(round((m.get('width') or 0) / sc)), 'height': int(round((m.get('height') or 0) / sc)), 'primary': bool(m.get('focused') or idx == 0)})
                    if out:
                        return out
                except Exception:
                    pass
        if shutil.which('wlr-randr') and env.get('WAYLAND_DISPLAY'):
            r = _run(['wlr-randr', '--json'], 3, env)
            if r.returncode == 0 and r.stdout.strip():
                try:
                    out = []
                    for idx, m in enumerate(json.loads(r.stdout)):
                        if not m.get('enabled', True):
                            continue
                        mode = next((md for md in (m.get('modes') or []) if md.get('current')), (m.get('modes') or [{}])[0])
                        pos, sc = m.get('position') or {}, float(m.get('scale') or 1.0) or 1.0
                        out.append({'id': str(m.get('name') or idx), 'name': str(m.get('name') or f'Output {idx + 1}'), 'x': int(pos.get('x') or 0), 'y': int(pos.get('y') or 0), 'width': int(round((mode.get('width') or 0) / sc)), 'height': int(round((mode.get('height') or 0) / sc)), 'primary': idx == 0})
                    if out:
                        return out
                except Exception:
                    pass
        if shutil.which('xrandr') and env.get('DISPLAY'):
            r = _run(['xrandr', '--listmonitors'], 3, env)
            if r.returncode == 0:
                out = []
                for line in r.stdout.splitlines():
                    m = re.search(r'(\d+):\s+\+(\*?)(\S+)\s+(\d+)/\d+x(\d+)/\d+\+(\-?\d+)\+(\-?\d+)', line)
                    if m:
                        out.append({'id': m.group(3), 'name': m.group(3), 'x': int(m.group(6)), 'y': int(m.group(7)), 'width': int(m.group(4)), 'height': int(m.group(5)), 'primary': bool(m.group(2)) or not out})
                if out:
                    return out
    elif PLAT == 'darwin':
        ipc = host_ipc({'cmd': 'displays'}, 1.5)
        if isinstance(ipc, dict) and ipc.get('ok') and ipc.get('displays'):
            return ipc['displays']
        try:
            cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')

            class CGPoint(ctypes.Structure):
                _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]

            class CGSize(ctypes.Structure):
                _fields_ = [('width', ctypes.c_double), ('height', ctypes.c_double)]

            class CGRect(ctypes.Structure):
                _fields_ = [('origin', CGPoint), ('size', CGSize)]

            cg.CGGetActiveDisplayList.argtypes = [ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint32)]
            cg.CGDisplayBounds.argtypes = [ctypes.c_uint32]
            cg.CGDisplayBounds.restype = CGRect
            cg.CGMainDisplayID.restype = ctypes.c_uint32
            ids, cnt = (ctypes.c_uint32 * 16)(), ctypes.c_uint32(0)
            if cg.CGGetActiveDisplayList(16, ids, ctypes.byref(cnt)) == 0 and cnt.value > 0:
                main_id = cg.CGMainDisplayID()
                return [{'id': str(i + 1), 'name': f'Display {i + 1}', 'x': int(round(b.origin.x)), 'y': int(round(b.origin.y)), 'width': int(round(b.size.width)), 'height': int(round(b.size.height)), 'primary': ids[i] == main_id} for i in range(cnt.value) for b in [cg.CGDisplayBounds(ids[i])]]
        except Exception:
            pass
    elif PLAT == 'win32':
        try:
            u32, out = ctypes.windll.user32, []
            try:
                u32.SetProcessDPIAware()
            except Exception:
                pass

            class RECT(ctypes.Structure):
                _fields_ = [('left', ctypes.c_long), ('top', ctypes.c_long), ('right', ctypes.c_long), ('bottom', ctypes.c_long)]

            cb_t = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(RECT), ctypes.c_double)

            def _cb(_hm, _hdc, rc, _l):
                r, idx = rc.contents, len(out)
                out.append({'id': str(idx), 'name': f'Display {idx + 1}', 'x': int(r.left), 'y': int(r.top), 'width': int(r.right - r.left), 'height': int(r.bottom - r.top), 'primary': r.left == 0 and r.top == 0})
                return 1

            u32.EnumDisplayMonitors(None, None, cb_t(_cb), 0)
            if out:
                if not any(d['primary'] for d in out):
                    out[0]['primary'] = True
                return out
        except Exception:
            pass
    return [{'id': '0', 'name': 'Primary', 'x': 0, 'y': 0, 'width': 0, 'height': 0, 'primary': True}]


def _has_pil_grab():
    try:
        from PIL import ImageGrab  # noqa: F401
        return True
    except Exception:
        return False


def _detect_backends(env):
    if PLAT == 'darwin':
        if host_ipc({'cmd': 'ping'}, 0.6):
            return 'gildhost-screencapture', 'gildhost-cgevent'
        return ('screencapture' if shutil.which('screencapture') else 'none'), 'quartz-cgevent'
    if PLAT == 'win32':
        return ('pil-imagegrab' if _has_pil_grab() else ('ffmpeg-gdigrab' if shutil.which('ffmpeg') else 'none')), 'win32-sendinput'
    cap = next((c for c, ok in (('grim', env.get('WAYLAND_DISPLAY')), ('scrot', env.get('DISPLAY')), ('import', env.get('DISPLAY')), ('ffmpeg', env.get('DISPLAY'))) if ok and shutil.which(c)), 'none')
    if env.get('WAYLAND_DISPLAY'):
        parts = [p for p, ok in (('hyprctl', shutil.which('hyprctl') and env.get('HYPRLAND_INSTANCE_SIGNATURE')), ('ydotool', shutil.which('ydotool') and env.get('YDOTOOL_SOCKET')), ('wtype', shutil.which('wtype'))) if ok]
        inp = '+'.join(parts) if parts else ('xdotool' if shutil.which('xdotool') and env.get('DISPLAY') else 'none')
    else:
        inp = 'xdotool' if shutil.which('xdotool') and env.get('DISPLAY') else 'none'
    return cap, inp


def _pick_display(displays, display_id):
    if display_id:
        for d in displays:
            if str(d.get('id')) == str(display_id) or str(d.get('name')) == str(display_id):
                return d
    return next((d for d in displays if d.get('primary')), displays[0])
