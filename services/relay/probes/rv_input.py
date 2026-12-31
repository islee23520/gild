import atexit, ctypes, glob, json, os, shutil, signal, socket, subprocess, sys, time

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')
TAG = 0x47494C44

try: from remote_view_consent import host_ipc
except Exception:
    def host_ipc(req, timeout=1.5):
        sp = os.environ.get('GILD_REMOTE_HOST_SOCK', '').strip() or os.path.join(os.path.expanduser('~'), '.config', 'gild-remote', 'host.sock')
        if not hasattr(socket, 'AF_UNIX') or not os.path.exists(sp): return None
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s: s.settimeout(timeout); s.connect(sp); s.sendall((json.dumps(req, ensure_ascii=False) + '\n').encode()); return json.loads(s.recv(65536).split(b'\n', 1)[0].decode('utf-8', 'replace') or 'null')
        except Exception: return None
try: from remote_view_displays import _linux_env as _disp_env
except Exception: _disp_env = None
_MOD_BITS = {0xE0: 0x01, 0xE1: 0x02, 0xE2: 0x04, 0xE3: 0x08, 0xE4: 0x10, 0xE5: 0x20, 0xE6: 0x40, 0xE7: 0x80}
_MOD_SYNTH = ((0x01, 0xE0, 0xE4), (0x02, 0xE1, 0xE5), (0x04, 0xE2, 0xE6), (0x08, 0xE3, 0xE7))
_HIDS = [*range(0x04, 0x66), *range(0xE0, 0xE8)]
_MAC_KEY = dict(zip(_HIDS, [0,11,8,2,14,3,5,4,34,38,40,37,46,45,31,35,12,15,1,17,32,9,13,7,16,6,18,19,20,21,23,22,26,28,25,29,36,53,51,48,49,27,24,33,30,42,42,41,39,50,43,47,44,57,122,120,99,118,96,97,98,100,101,109,103,111,105,107,113,114,115,116,117,119,121,124,123,125,126,71,75,67,78,69,76,83,84,85,86,87,88,89,91,92,82,65,10,110,59,56,58,55,62,60,61,54]))
_WIN_SC = dict(zip(_HIDS, [0x1E,0x30,0x2E,0x20,0x12,0x21,0x22,0x23,0x17,0x24,0x25,0x26,0x32,0x31,0x18,0x19,0x10,0x13,0x1F,0x14,0x16,0x2F,0x11,0x2D,0x15,0x2C,*range(0x02,0x0C),0x1C,0x01,0x0E,0x0F,0x39,0x0C,0x0D,0x1A,0x1B,0x2B,0x2B,0x27,0x28,0x29,0x33,0x34,0x35,0x3A,*range(0x3B,0x45),0x57,0x58,0x137,0x46,0x45,0x152,0x147,0x149,0x153,0x14F,0x151,0x14D,0x14B,0x150,0x148,0x145,0x135,0x37,0x4A,0x4E,0x11C,0x4F,0x50,0x51,0x4B,0x4C,0x4D,0x47,0x48,0x49,0x52,0x53,0x56,0x15D,0x1D,0x2A,0x38,0x15B,0x11D,0x36,0x138,0x15C]))
_WIN_VK = {0x90: 0x15, 0x91: 0x19}
_EVDEV = {**dict(zip(_HIDS, [30,48,46,32,18,33,34,35,23,36,37,38,50,49,24,25,16,19,31,20,22,47,17,45,21,44,*range(2,12),28,1,14,15,57,12,13,26,27,43,43,39,40,41,51,52,53,58,*range(59,69),87,88,99,70,119,110,102,104,111,107,109,106,105,108,103,69,98,55,74,78,96,79,80,81,75,76,77,71,72,73,82,83,86,127,29,42,56,125,97,54,100,126])), 0x90: 122, 0x91: 123}


def _linux_env():
    env = _disp_env() if _disp_env else dict(os.environ)
    rt = env.get('XDG_RUNTIME_DIR') or f"/run/user/{os.getuid() if hasattr(os, 'getuid') else 1000}"
    if os.path.isdir(rt):
        env.setdefault('XDG_RUNTIME_DIR', rt)
        if not env.get('YDOTOOL_SOCKET'):
            for sp in (os.path.join(rt, '.ydotool_socket'), '/tmp/.ydotool_socket'):
                if os.path.exists(sp): env['YDOTOOL_SOCKET'] = sp; break
        if not env.get('HYPRLAND_INSTANCE_SIGNATURE'):
            for hd in sorted(glob.glob(os.path.join(rt, 'hypr', '*')), key=os.path.getmtime, reverse=True):
                if os.path.exists(os.path.join(hd, '.socket.sock')): env['HYPRLAND_INSTANCE_SIGNATURE'] = os.path.basename(hd); break
    return env


def _mac_flags(m):
    return (0x20000 if m & 0x22 else 0) | (0x40000 if m & 0x11 else 0) | (0x80000 if m & 0x44 else 0) | (0x100000 if m & 0x88 else 0)


class _InputWorker:
    def __init__(self):
        self.hids, self.btns, self._synth_mods, self.pos = set(), set(), set(), [0, 0]
        self.env = _linux_env() if PLAT == 'linux' else {}
        self._mac, self._mac_ipc, self._win, self._hypr, self._clk = None, {'at': 0.0, 'ok': False}, None, ('', '', 'lua'), (0.0, '', 0, 0, 0)

    def _run(self, cmd, timeout=2.0):
        try: return subprocess.run(cmd, capture_output=True, text=True, errors='replace', timeout=timeout, env=self.env)
        except Exception as exc: return subprocess.CompletedProcess(cmd, 1, '', str(exc))

    def _coords(self, msg):
        d = msg.get('disp')
        if isinstance(d, dict) and ('x' in msg or 'y' in msg):
            ax = int(round((d.get('x') or 0) + max(0.0, min(1.0, float(msg.get('x', 0.5)))) * max(1, d.get('width') or 1920)))
            ay = int(round((d.get('y') or 0) + max(0.0, min(1.0, float(msg.get('y', 0.5)))) * max(1, d.get('height') or 1080)))
            self.pos = [ax, ay]; return ax, ay, True
        return self.pos[0], self.pos[1], False

    def _hypr_move(self, ax, ay):
        sig = self.env.get('HYPRLAND_INSTANCE_SIGNATURE') or ''
        if not sig or not hasattr(socket, 'AF_UNIX'): return False
        if self._hypr[0] != sig:
            rt = self.env.get('XDG_RUNTIME_DIR') or f"/run/user/{os.getuid() if hasattr(os, 'getuid') else 1000}"
            self._hypr = (sig, os.path.join(rt, 'hypr', sig, '.socket.sock'), 'lua')
        if not os.path.exists(self._hypr[1]): return False
        for mode in (('lua', 'legacy') if self._hypr[2] == 'lua' else ('legacy', 'lua')):
            cmd = f'eval hl.dispatch(hl.dsp.cursor.move({{x={ax},y={ay}}}))' if mode == 'lua' else f'dispatch movecursor {ax} {ay}'
            try:
                with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                    s.settimeout(0.25); s.connect(self._hypr[1]); s.sendall(cmd.encode())
                    if s.recv(128).startswith(b'ok'): self._hypr = (sig, self._hypr[1], mode); return True
            except Exception: pass
        return False

    def _mac_init(self):
        if self._mac: return self._mac
        cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
        cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        asvc = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
        class CGPoint(ctypes.Structure): _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]
        cg.CGEventCreateMouseEvent.argtypes, cg.CGEventCreateMouseEvent.restype = [ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_uint32], ctypes.c_void_p
        cg.CGEventCreateKeyboardEvent.argtypes, cg.CGEventCreateKeyboardEvent.restype = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool], ctypes.c_void_p
        cg.CGEventCreateScrollWheelEvent.argtypes, cg.CGEventCreateScrollWheelEvent.restype = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32, ctypes.c_int32], ctypes.c_void_p
        cg.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
        cg.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
        cg.CGEventKeyboardSetUnicodeString.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_uint16)]
        cg.CGWarpMouseCursorPosition.argtypes, cg.CGWarpMouseCursorPosition.restype = [CGPoint], ctypes.c_int32
        cg.CGEventSourceCreate.argtypes, cg.CGEventSourceCreate.restype = [ctypes.c_int32], ctypes.c_void_p
        cg.CGEventPost.argtypes, cf.CFRelease.argtypes, asvc.AXIsProcessTrusted.restype = [ctypes.c_uint32, ctypes.c_void_p], [ctypes.c_void_p], ctypes.c_bool
        self._mac = (cg, cf, asvc, CGPoint, cg.CGEventSourceCreate(1)); return self._mac

    def _mac_use_ipc(self):
        ttl = 15.0 if self._mac_ipc['ok'] else 2.0
        if (now := time.monotonic()) - self._mac_ipc['at'] > ttl:
            r = host_ipc({'cmd': 'permissions'}, 1.2)
            if isinstance(r, dict) and r.get('ok'): self._mac_ipc = {'at': now, 'ok': bool((r.get('permissions') or {}).get('accessibility'))}
            elif not self._mac_ipc['ok']: self._mac_ipc = {'at': now, 'ok': False}
        return self._mac_ipc['ok']

    def _mac_do(self, req):
        if self._mac_use_ipc():
            r = host_ipc({'cmd': 'raw_input', **req}, 1.5)
            if isinstance(r, dict) and r.get('ok'): return r
            if r is None: return {'ok': True, 'backend': 'gildhost-retry'}
            if r.get('code') == 'permission_missing' and not self._mac_init()[2].AXIsProcessTrusted(): return r
        cg, cf, asvc, Pt, src = self._mac_init()
        if not asvc.AXIsProcessTrusted():
            return {'ok': False, 'code': 'permission_missing', 'error': '대상 Mac의 손쉬운 사용(Accessibility) 권한에서 Gild Remote Host를 허용해 주세요.'}
        post = lambda ev: (cg.CGEventSetIntegerValueField(ev, 42, TAG), cg.CGEventPost(0, ev), cf.CFRelease(ev)) if ev else None
        t = req['t']
        if t == 'move':
            btn = next((b for b in ('left', 'right', 'middle') if b in self.btns), '')
            mt, mb = {'left': (6, 0), 'right': (7, 1), 'middle': (27, 2)}.get(btn, (5, 0))
            if not btn: cg.CGWarpMouseCursorPosition(Pt(float(req['ax']), float(req['ay'])))
            post(cg.CGEventCreateMouseEvent(None, mt, Pt(float(req['ax']), float(req['ay'])), mb))
        elif t == 'mouse':
            pt, (dn, up, mb), act, cnt = Pt(float(req['ax']), float(req['ay'])), {'left': (1, 2, 0), 'right': (3, 4, 1), 'middle': (25, 26, 2)}[req['btn']], req['action'], req['count']
            cg.CGWarpMouseCursorPosition(pt)
            for mt, cs in ([(dn, cnt)] if act == 'down' else ([(up, cnt)] if act == 'up' else [p for i in range(1, cnt + 1) for p in ((dn, i), (up, i))])):
                ev = cg.CGEventCreateMouseEvent(None, mt, pt, mb); cg.CGEventSetIntegerValueField(ev, 1, cs); post(ev)
        elif t == 'wheel':
            if req.get('hasPos'): post(cg.CGEventCreateMouseEvent(None, 5, Pt(float(req['ax']), float(req['ay'])), 0))
            post(cg.CGEventCreateScrollWheelEvent(None, 0, 2, -req['dy'], -req['dx']))
        elif t == 'key':
            ev = cg.CGEventCreateKeyboardEvent(src, req['cgKeyCode'], req['action'] == 'down'); cg.CGEventSetFlags(ev, int(req['flags'] or 0) | 0x100); post(ev)
        elif t == 'text':
            for ch in req['text']:
                u16 = ch.encode('utf-16-le'); arr = (ctypes.c_uint16 * (len(u16) // 2)).from_buffer_copy(u16)
                for dn in (True, False): ev = cg.CGEventCreateKeyboardEvent(None, 0, dn); cg.CGEventKeyboardSetUnicodeString(ev, len(arr), arr); post(ev)
        return {'ok': True, 'backend': 'quartz-cgevent'}

    def _win_init(self):
        if self._win: return self._win
        u32 = ctypes.WinDLL('user32')
        try: u32.SetProcessDPIAware()
        except Exception: pass
        class MI(ctypes.Structure): _fields_ = [('dx', ctypes.c_long), ('dy', ctypes.c_long), ('mouseData', ctypes.c_uint32), ('dwFlags', ctypes.c_uint32), ('time', ctypes.c_uint32), ('dwExtraInfo', ctypes.c_size_t)]
        class KI(ctypes.Structure): _fields_ = [('wVk', ctypes.c_uint16), ('wScan', ctypes.c_uint16), ('dwFlags', ctypes.c_uint32), ('time', ctypes.c_uint32), ('dwExtraInfo', ctypes.c_size_t)]
        class U(ctypes.Union): _fields_ = [('mi', MI), ('ki', KI)]
        class INP(ctypes.Structure): _fields_ = [('type', ctypes.c_uint32), ('u', U)]
        u32.SendInput.argtypes, u32.SendInput.restype = [ctypes.c_uint32, ctypes.POINTER(INP), ctypes.c_int], ctypes.c_uint32
        self._win = (u32, MI, KI, U, INP); return self._win

    def _win_send(self, inp):
        u32, _, _, _, INP = self._win; u32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INP))

    def _win_key(self, hid, dn):
        _, _, KI, U, INP = self._win_init()
        if hid in _WIN_VK: self._win_send(INP(1, U(ki=KI(_WIN_VK[hid], 0, 0 if dn else 2, 0, TAG)))); return True
        if (sc := _WIN_SC.get(hid)) is None: return False
        self._win_send(INP(1, U(ki=KI(0, sc & 0xFF, 0x0008 | (0x0001 if sc & 0x100 else 0) | (0 if dn else 2), 0, TAG)))); return True

    def _mod_sync_plan(self, hid, mods, dn):
        if hid in _MOD_BITS:
            if dn: self._synth_mods.discard(hid)
            return [], []
        pre = [lh for bit, lh, rh in _MOD_SYNTH if dn and (mods & bit) and lh not in self.hids and rh not in self.hids and lh not in self._synth_mods]; self._synth_mods.update(pre)
        post = list(self._synth_mods) if (not dn) and self._synth_mods and not any(h not in _MOD_BITS for h in self.hids) else []
        if post: self._synth_mods.clear()
        return pre, post

    def _win_move(self, ax, ay):
        u32, MI, _, U, INP = self._win
        vx, vy, vw, vh = u32.GetSystemMetrics(76), u32.GetSystemMetrics(77), max(1, u32.GetSystemMetrics(78) - 1), max(1, u32.GetSystemMetrics(79) - 1)
        self._win_send(INP(0, U(mi=MI(int(round((ax - vx) * 65535.0 / vw)), int(round((ay - vy) * 65535.0 / vh)), 0, 0xC001, 0, TAG))))

    def _linux_move(self, ax, ay):
        if self._hypr_move(ax, ay): return {'ok': True, 'backend': 'hypr-sock'}
        if shutil.which('ydotool') and self.env.get('YDOTOOL_SOCKET'): return {'ok': self._run(['ydotool', 'mousemove', '--absolute', '-x', str(ax), '-y', str(ay)]).returncode == 0, 'backend': 'ydotool'}
        if shutil.which('xdotool') and self.env.get('DISPLAY'): return {'ok': self._run(['xdotool', 'mousemove', str(ax), str(ay)]).returncode == 0, 'backend': 'xdotool'}
        return {'ok': False, 'error': 'no linux move backend'}

    def handle(self, msg):
        t = str(msg.get('t') or '').lower()
        if t == 'release_all': return self.release_all()
        ax, ay, has_pos = self._coords(msg)
        if t == 'move':
            if PLAT == 'darwin': return self._mac_do({'t': 'move', 'ax': ax, 'ay': ay})
            if PLAT == 'win32': self._win_init(); self._win_move(ax, ay); return {'ok': True, 'backend': 'win32-sendinput'}
            return self._linux_move(ax, ay)
        if t == 'mouse':
            act, btn, cnt = str(msg.get('action') or 'click').lower(), str(msg.get('btn') or msg.get('button') or 'left').lower(), max(1, min(3, int(msg.get('count') or 1)))
            btn = btn if btn in ('left', 'right', 'middle') else 'left'
            if act == 'down':
                self.btns.add(btn); now = time.monotonic(); lt, lb, lx, ly, lc = self._clk
                cnt = min(3, lc + 1) if (now - lt) < 0.45 and lb == btn and abs(ax - lx) <= 8 and abs(ay - ly) <= 8 else 1
                self._clk = (now, btn, ax, ay, cnt)
            elif act == 'up':
                self.btns.discard(btn); cnt = max(1, self._clk[4]) if self._clk[1] == btn else 1
            if PLAT == 'darwin': return self._mac_do({'t': 'mouse', 'action': act, 'btn': btn, 'count': cnt, 'ax': ax, 'ay': ay})
            if PLAT == 'win32':
                _, MI, _, U, INP = self._win_init()
                if has_pos: self._win_move(ax, ay)
                dn, up = {'left': (0x0002, 0x0004), 'right': (0x0008, 0x0010), 'middle': (0x0020, 0x0040)}[btn]
                for f in ([dn] if act == 'down' else ([up] if act == 'up' else [dn, up] * cnt)): self._win_send(INP(0, U(mi=MI(0, 0, 0, f, 0, TAG))))
                return {'ok': True, 'backend': 'win32-sendinput'}
            if has_pos: self._linux_move(ax, ay)
            if shutil.which('ydotool') and self.env.get('YDOTOOL_SOCKET'):
                code = hex((0x40 if act == 'down' else (0x80 if act == 'up' else 0xC0)) | {'left': 0, 'right': 1, 'middle': 2}[btn])
                return {'ok': self._run(['ydotool', 'click', *(['--repeat', str(cnt)] if act == 'click' else []), code]).returncode == 0, 'backend': 'ydotool'}
            if shutil.which('xdotool') and self.env.get('DISPLAY'):
                sub = 'mousedown' if act == 'down' else ('mouseup' if act == 'up' else 'click')
                return {'ok': self._run(['xdotool', sub, *(['--repeat', str(cnt)] if act == 'click' else []), {'left': '1', 'middle': '2', 'right': '3'}[btn]]).returncode == 0, 'backend': 'xdotool'}
            return {'ok': False, 'error': 'no linux mouse backend'}
        if t == 'wheel':
            dx, dy = int(round(float(msg.get('dx') or 0))), int(round(float(msg.get('dy') or 0)))
            if PLAT == 'darwin': return self._mac_do({'t': 'wheel', 'dx': dx, 'dy': dy, 'ax': ax, 'ay': ay, 'hasPos': has_pos})
            if PLAT == 'win32':
                _, MI, _, U, INP = self._win_init()
                if has_pos: self._win_move(ax, ay)
                if dy: self._win_send(INP(0, U(mi=MI(0, 0, ctypes.c_uint32((-dy * 120) & 0xFFFFFFFF).value, 0x0800, 0, TAG))))
                if dx: self._win_send(INP(0, U(mi=MI(0, 0, ctypes.c_uint32((dx * 120) & 0xFFFFFFFF).value, 0x1000, 0, TAG))))
                return {'ok': True, 'backend': 'win32-sendinput'}
            if shutil.which('ydotool') and self.env.get('YDOTOOL_SOCKET'):
                return {'ok': self._run(['ydotool', 'mousemove', '-w', '-x', str(dx), '-y', str(-dy)]).returncode == 0, 'backend': 'ydotool'}
            return {'ok': False, 'error': 'no linux wheel backend'}
        if t == 'key':
            hid, dn, mods = int(msg.get('hid') if msg.get('hid') is not None else -1), str(msg.get('action') or 'down').lower() != 'up', int(msg.get('mods') or 0)
            self.hids.add(hid) if dn else self.hids.discard(hid)
            if PLAT == 'darwin':
                if (kc := _MAC_KEY.get(hid)) is None: return {'ok': False, 'error': f'unmapped hid {hid}'}
                for h in self.hids: mods |= _MOD_BITS.get(h, 0)
                return self._mac_do({'t': 'key', 'action': 'down' if dn else 'up', 'cgKeyCode': kc, 'flags': _mac_flags(mods)})
            if PLAT == 'win32':
                if hid not in _WIN_VK and hid not in _WIN_SC: return {'ok': False, 'error': f'unmapped hid {hid}'}
                pre, post = self._mod_sync_plan(hid, mods, dn)
                for mh in pre: self._win_key(mh, True)
                self._win_key(hid, dn)
                for mh in post: self._win_key(mh, False)
                return {'ok': True, 'backend': 'win32-sendinput'}
            if (evc := _EVDEV.get(hid)) is None: return {'ok': False, 'error': f'unmapped hid {hid}'}
            if shutil.which('ydotool') and self.env.get('YDOTOOL_SOCKET'):
                pre, post = self._mod_sync_plan(hid, mods, dn)
                seq = [*[f'{_EVDEV[mh]}:1' for mh in pre], f'{evc}:{1 if dn else 0}', *[f'{_EVDEV[mh]}:0' for mh in post]]
                return {'ok': self._run(['ydotool', 'key', *seq]).returncode == 0, 'backend': 'ydotool'}
            return {'ok': False, 'error': 'ydotool unavailable'}
        if t == 'text':
            if not (txt := str(msg.get('text') or '')[:400]): return {'ok': True}
            if PLAT == 'darwin': return self._mac_do({'t': 'text', 'text': txt})
            if PLAT == 'win32':
                _, _, KI, U, INP = self._win_init(); raw = txt.encode('utf-16-le')
                for i in range(0, len(raw), 2):
                    for fl in (0x0004, 0x0006): self._win_send(INP(1, U(ki=KI(0, int.from_bytes(raw[i:i + 2], 'little'), fl, 0, TAG))))
                return {'ok': True, 'backend': 'win32-sendinput'}
            for tool, args in (('wtype', ['wtype', '--', txt]), ('ydotool', ['ydotool', 'type', '--', txt]), ('xdotool', ['xdotool', 'type', '--clearmodifiers', '--', txt])):
                if shutil.which(tool) and (tool != 'ydotool' or self.env.get('YDOTOOL_SOCKET')): return {'ok': self._run(args, 4.0).returncode == 0, 'backend': tool}
            return {'ok': False, 'error': 'no linux text backend'}
        return {'ok': False, 'error': f'unknown input type: {t}'}

    def release_all(self):
        hids, btns = list(self.hids | self._synth_mods), list(self.btns)
        self.hids.clear(); self._synth_mods.clear(); self.btns.clear()
        if PLAT == 'darwin' and self._mac_use_ipc() and isinstance(r := host_ipc({'cmd': 'raw_input', 't': 'release_all'}, 1.0), dict) and r.get('ok'):
            return {'ok': True, 'releasedKeys': max(len(hids), int(r.get('releasedKeys') or 0)), 'releasedButtons': max(len(btns), int(r.get('releasedButtons') or 0))}
        for h in hids: self.handle({'t': 'key', 'action': 'up', 'hid': h, 'mods': 0})
        for b in btns: self.handle({'t': 'mouse', 'action': 'up', 'btn': b})
        return {'ok': True, 'releasedKeys': len(hids), 'releasedButtons': len(btns)}


def main():
    w = _InputWorker()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0)); signal.signal(signal.SIGINT, lambda *_: sys.exit(0)); atexit.register(w.release_all)
    sys.stdout.write(json.dumps({'t': 'ready', 'platform': PLAT}) + '\n'); sys.stdout.flush()
    try:
        for raw in sys.stdin:
            if not (line := raw.strip()): continue
            try: msg = json.loads(line)
            except Exception: sys.stdout.write('{"ok":false,"error":"invalid json"}\n'); sys.stdout.flush(); continue
            res = w.handle(msg); (res.__setitem__('id', msg['id']) if 'id' in msg else None); sys.stdout.write(json.dumps(res, ensure_ascii=False) + '\n'); sys.stdout.flush()
    finally: w.release_all()

if __name__ == '__main__': main()
