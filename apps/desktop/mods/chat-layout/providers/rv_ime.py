import atexit, ctypes, glob, json, os, shutil, signal, socket, subprocess, sys, threading, time

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')
TAG = 0x47494C44
WM_IME_CONTROL, IMC_GETCONV, IMC_GETOPEN, IMC_SETOPEN, SMTO_ABORT = 0x0283, 0x0001, 0x0005, 0x0006, 0x0002

try:
    from remote_view_consent import host_ipc, load_consent
except Exception:
    def load_consent():
        p = os.environ.get('GILD_REMOTE_CONSENT_FILE', '').strip() or os.path.join(os.path.expanduser('~'), '.config', 'gild-remote', 'consent.json')
        try: return json.load(open(p, 'r', encoding='utf-8-sig'))
        except Exception: return {}
    def host_ipc(req, timeout=1.5):
        sp = os.environ.get('GILD_REMOTE_HOST_SOCK', '').strip() or os.path.join(os.path.expanduser('~'), '.config', 'gild-remote', 'host.sock')
        if not hasattr(socket, 'AF_UNIX') or not os.path.exists(sp): return None
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                s.settimeout(timeout); s.connect(sp); s.sendall((json.dumps(req, ensure_ascii=False) + '\n').encode())
                return json.loads(s.recv(65536).split(b'\n', 1)[0].decode('utf-8', 'replace') or 'null')
        except Exception: return None


def _consent_err(need_control=False):
    c = load_consent() or {}
    if not c.get('screenShareEnabled'): return 'consent_required'
    if need_control and not c.get('remoteControlEnabled'): return 'control_disabled'
    if need_control and int(c.get('pausedUntilMs') or 0) > int(time.time() * 1000): return 'paused'
    return ''

try:
    from remote_view_displays import _linux_env as _disp_env
except Exception:
    _disp_env = None


def _linux_env():
    env = _disp_env() if _disp_env else dict(os.environ)
    rt = env.get('XDG_RUNTIME_DIR') or f"/run/user/{os.getuid() if hasattr(os, 'getuid') else 1000}"
    if os.path.isdir(rt):
        env.setdefault('XDG_RUNTIME_DIR', rt)
        bus = os.path.join(rt, 'bus')
        if not env.get('DBUS_SESSION_BUS_ADDRESS') and os.path.exists(bus):
            env['DBUS_SESSION_BUS_ADDRESS'] = f'unix:path={bus}'
        if not env.get('WAYLAND_DISPLAY'):
            socks = sorted(p for p in glob.glob(os.path.join(rt, 'wayland-*')) if not p.endswith('.lock'))
            if socks: env['WAYLAND_DISPLAY'] = os.path.basename(socks[0])
    if not env.get('DISPLAY'):
        xs = sorted(glob.glob('/tmp/.X11-unix/X*'))
        if xs: env['DISPLAY'] = ':' + os.path.basename(xs[0])[1:]
    return env


def _run(cmd, timeout=1.5, env=None):
    try: return subprocess.run(cmd, capture_output=True, text=True, errors='replace', timeout=timeout, env=env)
    except Exception as exc: return subprocess.CompletedProcess(cmd, 1, '', str(exc))


def _ime_obj(ko, sid='', backend='none', ok=True, **extra):
    return {'ok': ok, 'lang': 'ko' if ko else 'en', 'mode': 'native' if ko else 'latin', 'label': '한' if ko else 'EN', 'sourceId': sid, 'backend': backend, **extra}


def _norm_lang(val):
    v = str(val or '').strip().lower()
    return 'ko' if v in ('ko', 'korean', 'hangul', 'native') else ('en' if v in ('en', 'latin', 'abc', 'us') else '')


_win_cache, _win_ko = {}, False


def _win_api():
    if _win_cache: return _win_cache
    u32, imm = ctypes.WinDLL('user32'), ctypes.WinDLL('imm32')
    u32.GetForegroundWindow.restype = ctypes.c_void_p
    u32.GetWindowThreadProcessId.argtypes, u32.GetWindowThreadProcessId.restype = [ctypes.c_void_p, ctypes.c_void_p], ctypes.c_uint32
    u32.GetKeyboardLayout.argtypes, u32.GetKeyboardLayout.restype = [ctypes.c_uint32], ctypes.c_void_p
    u32.SendMessageTimeoutW.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_size_t, ctypes.c_ssize_t, ctypes.c_uint32, ctypes.c_uint32, ctypes.POINTER(ctypes.c_size_t)]
    u32.SendMessageTimeoutW.restype = ctypes.c_ssize_t
    imm.ImmGetDefaultIMEWnd.argtypes, imm.ImmGetDefaultIMEWnd.restype = [ctypes.c_void_p], ctypes.c_void_p

    class MI(ctypes.Structure): _fields_ = [('dx', ctypes.c_long), ('dy', ctypes.c_long), ('mouseData', ctypes.c_uint32), ('dwFlags', ctypes.c_uint32), ('time', ctypes.c_uint32), ('dwExtraInfo', ctypes.c_size_t)]
    class KI(ctypes.Structure): _fields_ = [('wVk', ctypes.c_uint16), ('wScan', ctypes.c_uint16), ('dwFlags', ctypes.c_uint32), ('time', ctypes.c_uint32), ('dwExtraInfo', ctypes.c_size_t)]
    class U(ctypes.Union): _fields_ = [('mi', MI), ('ki', KI)]
    class INP(ctypes.Structure): _fields_ = [('type', ctypes.c_uint32), ('u', U)]

    u32.SendInput.argtypes, u32.SendInput.restype = [ctypes.c_uint32, ctypes.POINTER(INP), ctypes.c_int], ctypes.c_uint32
    _win_cache.update(u32=u32, imm=imm, KI=KI, U=U, INP=INP)
    return _win_cache


def _win_ctx():
    api = _win_api()
    hwnd = api['u32'].GetForegroundWindow()
    tid = api['u32'].GetWindowThreadProcessId(hwnd, None) if hwnd else 0
    return api, int(api['u32'].GetKeyboardLayout(tid) or 0) & 0xFFFF, (api['imm'].ImmGetDefaultIMEWnd(hwnd) if hwnd else None)


def _win_msg(api, wnd, wp, lp=0):
    if not wnd: return False, 0
    res = ctypes.c_size_t(0)
    return bool(api['u32'].SendMessageTimeoutW(wnd, WM_IME_CONTROL, wp, lp, SMTO_ABORT, 200, ctypes.byref(res))), res.value


def _mac_source_id():
    try:
        cb = ctypes.CDLL('/System/Library/Frameworks/Carbon.framework/Carbon')
        cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        cb.TISCopyCurrentKeyboardInputSource.restype = ctypes.c_void_p
        cb.TISGetInputSourceProperty.argtypes, cb.TISGetInputSourceProperty.restype = [ctypes.c_void_p, ctypes.c_void_p], ctypes.c_void_p
        cf.CFStringGetCString.argtypes, cf.CFStringGetCString.restype = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32], ctypes.c_bool
        cf.CFRelease.argtypes = [ctypes.c_void_p]
        src = cb.TISCopyCurrentKeyboardInputSource()
        if not src: return ''
        try:
            prop = cb.TISGetInputSourceProperty(src, ctypes.c_void_p.in_dll(cb, 'kTISPropertyInputSourceID'))
            buf = ctypes.create_string_buffer(256)
            return buf.value.decode('utf-8', 'replace') if prop and cf.CFStringGetCString(prop, buf, 256, 0x08000100) else ''
        finally:
            cf.CFRelease(src)
    except Exception:
        return ''


def query_ime():
    if PLAT == 'linux':
        env = _linux_env()
        if shutil.which('fcitx5-remote'):
            rn, rs = _run(['fcitx5-remote', '-n'], 1.5, env), _run(['fcitx5-remote'], 1.5, env)
            name, code = (rn.stdout or '').strip(), (rs.stdout or '').strip()
            if rn.returncode == 0 or rs.returncode == 0:
                return _ime_obj(code == '2' or 'hangul' in name.lower(), name, 'fcitx5', True, state=code)
        if shutil.which('ibus'):
            r = _run(['ibus', 'engine'], 1.5, env)
            name = (r.stdout or '').strip()
            if r.returncode == 0 and name: return _ime_obj('hangul' in name.lower(), name, 'ibus', True)
        return _ime_obj(False)
    if PLAT == 'win32':
        try:
            api, lid, wnd = _win_ctx()
            ok, conv = _win_msg(api, wnd, IMC_GETCONV) if wnd else (False, 0)
            ko = (lid == 0x0412) and (bool(conv & 1) if (wnd and ok) else _win_ko)
            return _ime_obj(ko, f'0x{lid:04x}', 'imm32', True, imeWnd=bool(wnd))
        except Exception as exc:
            return _ime_obj(False, '', 'imm32', False, error=str(exc))
    if PLAT == 'darwin':
        ipc = host_ipc({'cmd': 'ime', 'action': 'get'}, 1.2)
        if isinstance(ipc, dict) and ipc.get('ok'): return ipc
        sid = _mac_source_id()
        return _ime_obj('korean' in sid.lower() or 'hangul' in sid.lower(), sid, 'tis-ctypes', bool(sid))
    return _ime_obj(False)


def set_ime(action, target_lang='', source_id='', local_client=False):
    global _win_ko
    act, lang = str(action or 'get').strip().lower(), _norm_lang(target_lang)
    if act == 'get': return query_ime()
    if not local_client and (cerr := _consent_err(True)): return _ime_obj(False, '', 'consent', False, code=cerr, error=cerr)
    sid = str(source_id or '').strip()
    if sid.startswith('-'): sid = ''
    if PLAT == 'linux':
        env = _linux_env()
        if shutil.which('fcitx5-remote', path=env.get('PATH')):
            if sid:
                _run(['fcitx5-remote', '-s', sid], 1.5, env)
                if 'hangul' in sid.lower(): _run(['fcitx5-remote', '-o'], 1.5, env)
            elif act == 'toggle': _run(['fcitx5-remote', '-t'], 1.5, env)
            elif lang == 'ko': _run(['fcitx5-remote', '-s', 'hangul'], 1.5, env); _run(['fcitx5-remote', '-o'], 1.5, env)
            elif lang == 'en' and _run(['fcitx5-remote', '-s', 'keyboard-us'], 1.5, env).returncode != 0:
                _run(['fcitx5-remote', '-c'], 1.5, env)
            return query_ime()
        if shutil.which('ibus', path=env.get('PATH')):
            want = sid or ('hangul' if (act == 'toggle' and query_ime().get('lang') != 'ko') or lang == 'ko' else 'xkb:us::eng')
            _run(['ibus', 'engine', want], 1.5, env)
            return query_ime()
        return _ime_obj(False, '', 'none', False, error='no linux IME tool found')
    if PLAT == 'win32':
        cur = query_ime()
        if act == 'set' and lang and cur.get('lang') == lang: return cur
        api = _win_api()
        for fl in (0, 2):
            inp = api['INP'](1, api['U'](ki=api['KI'](0x15, 0, fl, 0, TAG)))
            api['u32'].SendInput(1, ctypes.byref(inp), ctypes.sizeof(api['INP']))
        _win_ko = (lang == 'ko') if (act == 'set' and lang) else (cur.get('lang') != 'ko')
        time.sleep(0.035)
        return query_ime()
    if PLAT == 'darwin':
        req = {'cmd': 'ime', 'action': act, **({'lang': lang} if lang else {}), **({'sourceId': source_id} if source_id else {})}
        ipc = host_ipc(req, 1.5)
        if isinstance(ipc, dict) and ipc.get('ok'): return ipc
        return {**query_ime(), 'ok': False, 'error': (ipc or {}).get('error') or 'GildHost.app host.sock unavailable'}
    return _ime_obj(False)


def _worker():
    elock, slock, stop = threading.Lock(), threading.Lock(), threading.Event()
    st = {'susp': False, 'prev': None, 'open': 1, 'hb': 0.0, 'iv': 0.0, 'w_on': False, 'dm_on': False}
    def emit(o):
        with elock:
            try: sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n'); sys.stdout.flush()
            except BrokenPipeError: pass

    def susp_raw():
        if PLAT != 'win32': return bool(set_ime('set', 'en', local_client=True).get('ok'))
        try: api, _, wnd = _win_ctx(); return _win_msg(api, wnd, IMC_SETOPEN, 0)[0]
        except Exception: return False

    def restore():
        with slock:
            if not st['susp']: return None
            prev, open_v = st['prev'] or {}, st['open']
            st['susp'], st['prev'] = False, None
        if PLAT != 'win32': return set_ime('set', prev.get('lang') or 'en', prev.get('sourceId') or '', local_client=True)
        try: api, _, wnd = _win_ctx(); _win_msg(api, wnd, IMC_SETOPEN, open_v)
        except Exception: pass
        return query_ime()

    def dm_loop():
        while not stop.wait(0.2):
            with slock: susp, exp = st['susp'], st['susp'] and (time.monotonic() - st['hb'] > 4.0)
            if susp and not exp and PLAT == 'linux' and ((cur := query_ime()).get('lang') == 'ko' or cur.get('state') == '2'):
                susp_raw(); emit({'t': 'local_ime_intercepted', 'ime': cur})
            if exp and (res := restore()) is not None: emit({'t': 'client_restored', 'reason': 'deadman', 'ok': bool(res.get('ok')), 'ime': res})

    def watch_loop():
        last = None
        while not stop.is_set():
            with slock: iv = st['iv']
            if iv <= 0: stop.wait(0.2); continue
            cur = query_ime()
            key = (cur.get('lang'), cur.get('sourceId'), cur.get('mode'))
            if key != last: last = key; emit({'t': 'ime', **cur})
            stop.wait(iv)

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
    atexit.register(restore)
    emit({'t': 'ready', 'platform': PLAT, 'ime': query_ime()})
    try:
        for raw in sys.stdin:
            if not (line := raw.strip()): continue
            try: msg = json.loads(line)
            except Exception: emit({'t': 'error', 'error': 'invalid json'}); continue
            cmd = str(msg.get('cmd') or '').lower()
            if cmd == 'get': emit({'t': 'ime', **query_ime()})
            elif cmd == 'set': emit({'t': 'ime', **set_ime(msg.get('action') or 'set', msg.get('lang') or '', msg.get('sourceId') or '')})
            elif cmd == 'client_suspend':
                with slock:
                    if not st['susp']:
                        st['prev'] = query_ime()
                        if PLAT == 'win32':
                            try: ok_o, val = _win_msg(*(_win_ctx()[::2]), IMC_GETOPEN); st['open'] = int(val) if ok_o else int(st['prev'].get('lang') == 'ko')
                            except Exception: st['open'] = 0
                        st['susp'] = True
                    st['hb'] = time.monotonic()
                    need_dm, st['dm_on'], prev = not st['dm_on'], True, st['prev']
                ok = susp_raw()
                if need_dm: threading.Thread(target=dm_loop, daemon=True).start()
                emit({'t': 'client_suspended', 'ok': ok, 'prev': prev})
            elif cmd == 'client_heartbeat':
                with slock: st['hb'], susp = time.monotonic(), st['susp']
                if susp and PLAT == 'linux' and ((cur := query_ime()).get('lang') == 'ko' or cur.get('state') == '2'):
                    susp_raw(); emit({'t': 'local_ime_intercepted', 'ime': cur})
            elif cmd == 'client_restore':
                res = restore(); emit({'t': 'client_restored', 'ok': True if res is None else bool(res.get('ok')), 'ime': res or query_ime()})
            elif cmd == 'watch':
                iv_ms = float(msg.get('intervalMs') if msg.get('intervalMs') is not None else 350)
                with slock:
                    st['iv'] = 0.0 if iv_ms <= 0 else max(0.1, min(5.0, iv_ms / 1000.0))
                    need_w = st['iv'] > 0 and not st['w_on']
                    st['w_on'] = st['w_on'] or need_w
                emit({'t': 'watch', 'intervalMs': 0 if iv_ms <= 0 else int(max(100, min(5000, iv_ms)))})
                if need_w: threading.Thread(target=watch_loop, daemon=True).start()
            else: emit({'t': 'error', 'error': f'unknown cmd: {cmd}'})
    finally:
        stop.set(); restore()


def main(argv):
    if '--worker' in argv: _worker(); return 0
    act = argv[0].lower() if argv else 'get'
    if act == 'get': res = query_ime()
    elif act == 'toggle': res = set_ime('toggle')
    elif act == 'set' and len(argv) >= 2: res = set_ime('set', argv[1], argv[2] if len(argv) >= 3 else '')
    else: print(json.dumps({'ok': False, 'error': 'usage: rv_ime.py [get|toggle|set ko|en|--worker]'})); return 1
    print(json.dumps(res, ensure_ascii=False)); return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
