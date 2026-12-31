import ctypes, glob, json, math, os, re, shutil, subprocess, sys, time

PLAT = 'win32' if sys.platform.startswith('win') else ('darwin' if sys.platform == 'darwin' else 'linux')
DM_BITSPERPEL, DM_PELSWIDTH, DM_PELSHEIGHT, DM_DISPLAYFREQUENCY = 0x00040000, 0x00080000, 0x00100000, 0x00400000
ENUM_CURRENT_SETTINGS, CDS_TEST = 0xFFFFFFFF, 0x00000002


def _state_path():
    custom = os.environ.get('GILD_REMOTE_CONSENT_FILE', '').strip()
    base = os.path.dirname(os.path.abspath(custom)) if custom else os.path.join(os.path.expanduser('~'), '.config', 'gild-remote')
    return os.path.join(base, '.rv-saved-display.json')


def pick_best_display_mode(modes, target_w, target_h, max_w=2560):
    tw, th = max(320, int(target_w or 1920)), max(200, int(target_h or 1080))
    cap_w, tar = max(1280, int(max_w or 2560)), max(0.5, min(3.5, tw / float(th)))
    usable = [m for m in (modes or []) if int(m.get('width') or 0) >= 1024 and int(m.get('height') or 0) >= 600]
    if not usable: return None
    pool = [m for m in usable if int(m.get('bpp') or 32) >= 32] or usable
    by_res = {}
    for m in pool:
        key = (int(m['width']), int(m['height']))
        freq, bpp = int(round(float(m.get('freq') or 60))), int(m.get('bpp') or 32)
        hi = 1 if int(m.get('pixelWidth') or key[0]) > key[0] else 0
        prev = by_res.get(key)
        if not prev or (hi, freq, bpp) > (prev['_hi'], prev['freq'], prev['bpp']):
            by_res[key] = {**m, 'width': key[0], 'height': key[1], 'freq': freq, 'bpp': bpp, '_hi': hi}
    ranked = [(abs(math.log((m['width'] / float(m['height'])) / tar)), m) for m in by_res.values()]
    min_err = min(r[0] for r in ranked)
    band = [r for r in ranked if r[0] <= min_err + 0.035]
    ideal_w, soft_max = max(1600, min(cap_w, tw)), max(1920, min(cap_w, int(round(tw * 1.5))))
    band.sort(key=lambda r: (1 if r[1]['width'] > soft_max else 0, round(r[0], 4), abs(r[1]['width'] - ideal_w), -r[1]['_hi'], -r[1]['freq'], -r[1]['width']))
    best = dict(band[0][1])
    best.pop('_hi', None)
    return best


def _load_saved():
    try: return json.load(open(_state_path(), 'r', encoding='utf-8'))
    except Exception: return None


def _save_original(dev, cur):
    p = _state_path(); os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    tmp = f'{p}.tmp.{os.getpid()}'
    open(tmp, 'w', encoding='utf-8').write(json.dumps({'pid': os.getpid(), 'device': str(dev or ''), 'current': cur, 'savedAt': int(time.time() * 1000)}))
    os.replace(tmp, p)


def _clear_saved():
    try: os.remove(_state_path())
    except OSError: pass


def _win_api():
    class RECT(ctypes.Structure): _fields_ = [('left', ctypes.c_long), ('top', ctypes.c_long), ('right', ctypes.c_long), ('bottom', ctypes.c_long)]
    class MONEX(ctypes.Structure): _fields_ = [('cbSize', ctypes.c_uint32), ('rcMonitor', RECT), ('rcWork', RECT), ('dwFlags', ctypes.c_uint32), ('szDevice', ctypes.c_wchar * 32)]
    class DM(ctypes.Structure):
        _fields_ = [('dmDeviceName', ctypes.c_wchar * 32), ('dmSpecVersion', ctypes.c_uint16), ('dmDriverVersion', ctypes.c_uint16), ('dmSize', ctypes.c_uint16), ('dmDriverExtra', ctypes.c_uint16), ('dmFields', ctypes.c_uint32), ('dmPositionX', ctypes.c_long), ('dmPositionY', ctypes.c_long), ('dmDisplayOrientation', ctypes.c_uint32), ('dmDisplayFixedOutput', ctypes.c_uint32), ('dmColor', ctypes.c_short), ('dmDuplex', ctypes.c_short), ('dmYResolution', ctypes.c_short), ('dmTTOption', ctypes.c_short), ('dmCollate', ctypes.c_short), ('dmFormName', ctypes.c_wchar * 32), ('dmLogPixels', ctypes.c_uint16), ('dmBitsPerPel', ctypes.c_uint32), ('dmPelsWidth', ctypes.c_uint32), ('dmPelsHeight', ctypes.c_uint32), ('dmDisplayFlags', ctypes.c_uint32), ('dmDisplayFrequency', ctypes.c_uint32), ('dmICMMethod', ctypes.c_uint32), ('dmICMIntent', ctypes.c_uint32), ('dmMediaType', ctypes.c_uint32), ('dmDitherType', ctypes.c_uint32), ('dmReserved1', ctypes.c_uint32), ('dmReserved2', ctypes.c_uint32), ('dmPanningWidth', ctypes.c_uint32), ('dmPanningHeight', ctypes.c_uint32)]
    u32 = ctypes.WinDLL('user32')
    try: u32.SetProcessDPIAware()
    except Exception: pass
    u32.EnumDisplaySettingsW.argtypes, u32.EnumDisplaySettingsW.restype = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.POINTER(DM)], ctypes.c_int
    u32.ChangeDisplaySettingsExW.argtypes, u32.ChangeDisplaySettingsExW.restype = [ctypes.c_wchar_p, ctypes.POINTER(DM), ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p], ctypes.c_long
    u32.GetMonitorInfoW.argtypes, u32.GetMonitorInfoW.restype = [ctypes.c_void_p, ctypes.POINTER(MONEX)], ctypes.c_int
    return u32, RECT, MONEX, DM


def _win_info(idx):
    u32, RECT, MONEX, DM = _win_api(); devs = []
    cb_t = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(RECT), ctypes.c_double)
    def _cb(hm, _h, _r, _l):
        mi = MONEX(); mi.cbSize = ctypes.sizeof(MONEX)
        if u32.GetMonitorInfoW(hm, ctypes.byref(mi)): devs.append(mi.szDevice)
        return 1
    u32.EnumDisplayMonitors(None, None, cb_t(_cb), 0)
    dev = devs[idx] if 0 <= idx < len(devs) else (devs[0] if devs else None)
    dm = DM(); dm.dmSize = ctypes.sizeof(DM)
    cur = {'width': int(dm.dmPelsWidth), 'height': int(dm.dmPelsHeight), 'freq': int(dm.dmDisplayFrequency or 60), 'bpp': int(dm.dmBitsPerPel or 32)} if u32.EnumDisplaySettingsW(dev, ENUM_CURRENT_SETTINGS, ctypes.byref(dm)) else None
    modes, i = [], 0
    while u32.EnumDisplaySettingsW(dev, i, ctypes.byref(dm)) and i <= 2048:
        modes.append({'width': int(dm.dmPelsWidth), 'height': int(dm.dmPelsHeight), 'freq': int(dm.dmDisplayFrequency or 60), 'bpp': int(dm.dmBitsPerPel or 32)})
        i += 1
    return dev or '', cur, modes


def _win_apply(dev, mode):
    u32, _, _, DM = _win_api(); dm = DM(); dm.dmSize = ctypes.sizeof(DM)
    if not u32.EnumDisplaySettingsW(dev or None, ENUM_CURRENT_SETTINGS, ctypes.byref(dm)): return False, 'EnumDisplaySettingsW failed'
    dm.dmPelsWidth, dm.dmPelsHeight, dm.dmFields = int(mode['width']), int(mode['height']), DM_PELSWIDTH | DM_PELSHEIGHT
    if int(mode.get('bpp') or 0) >= 16: dm.dmBitsPerPel, dm.dmFields = int(mode['bpp']), dm.dmFields | DM_BITSPERPEL
    if int(mode.get('freq') or 0) >= 24: dm.dmDisplayFrequency, dm.dmFields = int(mode['freq']), dm.dmFields | DM_DISPLAYFREQUENCY
    if (rc := u32.ChangeDisplaySettingsExW(dev or None, ctypes.byref(dm), None, CDS_TEST, None)) != 0: return False, f'CDS_TEST failed ({rc})'
    if (rc := u32.ChangeDisplaySettingsExW(dev or None, ctypes.byref(dm), None, 0, None)) != 0: return False, f'ChangeDisplaySettingsExW failed ({rc})'
    time.sleep(0.18)
    return True, ''


def _mac_api():
    cg = ctypes.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    cg.CGGetActiveDisplayList.argtypes = [ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint32)]
    cg.CGMainDisplayID.restype = ctypes.c_uint32
    cg.CGDisplayCopyDisplayMode.argtypes, cg.CGDisplayCopyDisplayMode.restype = [ctypes.c_uint32], ctypes.c_void_p
    cg.CGDisplayCopyAllDisplayModes.argtypes, cg.CGDisplayCopyAllDisplayModes.restype = [ctypes.c_uint32, ctypes.c_void_p], ctypes.c_void_p
    for fn in ('CGDisplayModeGetWidth', 'CGDisplayModeGetHeight', 'CGDisplayModeGetPixelWidth', 'CGDisplayModeGetPixelHeight'):
        getattr(cg, fn).argtypes, getattr(cg, fn).restype = [ctypes.c_void_p], ctypes.c_size_t
    cg.CGDisplayModeGetRefreshRate.argtypes, cg.CGDisplayModeGetRefreshRate.restype = [ctypes.c_void_p], ctypes.c_double
    cg.CGDisplayModeIsUsableForDesktopGUI.argtypes, cg.CGDisplayModeIsUsableForDesktopGUI.restype = [ctypes.c_void_p], ctypes.c_bool
    cg.CGBeginDisplayConfiguration.argtypes, cg.CGBeginDisplayConfiguration.restype = [ctypes.POINTER(ctypes.c_void_p)], ctypes.c_int32
    cg.CGConfigureDisplayWithDisplayMode.argtypes, cg.CGConfigureDisplayWithDisplayMode.restype = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p], ctypes.c_int32
    cg.CGCompleteDisplayConfiguration.argtypes, cg.CGCompleteDisplayConfiguration.restype = [ctypes.c_void_p, ctypes.c_uint32], ctypes.c_int32
    cg.CGCancelDisplayConfiguration.argtypes = [ctypes.c_void_p]
    cf.CFArrayGetCount.argtypes, cf.CFArrayGetCount.restype = [ctypes.c_void_p], ctypes.c_long
    cf.CFArrayGetValueAtIndex.argtypes, cf.CFArrayGetValueAtIndex.restype = [ctypes.c_void_p, ctypes.c_long], ctypes.c_void_p
    cf.CFDictionaryCreate.argtypes, cf.CFDictionaryCreate.restype = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p), ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p], ctypes.c_void_p
    cf.CFStringCreateWithCString.argtypes, cf.CFStringCreateWithCString.restype = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32], ctypes.c_void_p
    cf.CFRelease.argtypes = [ctypes.c_void_p]
    return cg, cf


def _mac_mode_dict(cg, m):
    return {'width': int(cg.CGDisplayModeGetWidth(m)), 'height': int(cg.CGDisplayModeGetHeight(m)), 'pixelWidth': int(cg.CGDisplayModeGetPixelWidth(m)), 'pixelHeight': int(cg.CGDisplayModeGetPixelHeight(m)), 'freq': int(round(cg.CGDisplayModeGetRefreshRate(m) or 60)), 'bpp': 32}


def _mac_did(cg, idx):
    ids, cnt = (ctypes.c_uint32 * 16)(), ctypes.c_uint32(0)
    if cg.CGGetActiveDisplayList(16, ids, ctypes.byref(cnt)) == 0 and cnt.value > 0:
        return int(ids[idx]) if 0 <= idx < cnt.value else int(ids[0])
    return int(cg.CGMainDisplayID())


def _mac_copy_modes(cg, cf, did):
    k = cf.CFStringCreateWithCString(None, b'kCGDisplayShowDuplicateLowResolutionModes', 0x08000100)
    v = ctypes.c_void_p.in_dll(cf, 'kCFBooleanTrue')
    ka, va = (ctypes.c_void_p * 1)(k), (ctypes.c_void_p * 1)(v.value)
    opts = cf.CFDictionaryCreate(None, ka, va, 1, ctypes.byref(ctypes.c_void_p.in_dll(cf, 'kCFTypeDictionaryKeyCallBacks')), ctypes.byref(ctypes.c_void_p.in_dll(cf, 'kCFTypeDictionaryValueCallBacks')))
    arr = cg.CGDisplayCopyAllDisplayModes(did, opts)
    cf.CFRelease(opts); cf.CFRelease(k)
    return arr


def _mac_info(idx):
    cg, cf = _mac_api(); did = _mac_did(cg, idx)
    cur_m = cg.CGDisplayCopyDisplayMode(did)
    cur = _mac_mode_dict(cg, cur_m) if cur_m else None
    if cur_m: cf.CFRelease(cur_m)
    arr = _mac_copy_modes(cg, cf, did); modes = []
    if arr:
        for i in range(cf.CFArrayGetCount(arr)):
            m = cf.CFArrayGetValueAtIndex(arr, i)
            if cg.CGDisplayModeIsUsableForDesktopGUI(m): modes.append(_mac_mode_dict(cg, m))
        cf.CFRelease(arr)
    return str(did), cur, modes


def _mac_apply(dev, mode):
    cg, cf = _mac_api(); did = int(dev) if str(dev).isdigit() else int(cg.CGMainDisplayID())
    arr = _mac_copy_modes(cg, cf, did)
    if not arr: return False, 'CGDisplayCopyAllDisplayModes failed'
    try:
        pick, best_sc = None, None
        tw, th, tf = int(mode['width']), int(mode['height']), int(mode.get('freq') or 60)
        tpw = int(mode.get('pixelWidth') or 0)
        for i in range(cf.CFArrayGetCount(arr)):
            m = cf.CFArrayGetValueAtIndex(arr, i)
            if not cg.CGDisplayModeIsUsableForDesktopGUI(m): continue
            d = _mac_mode_dict(cg, m)
            if d['width'] != tw or d['height'] != th: continue
            sc = (0 if (tpw and d['pixelWidth'] == tpw) else (0 if d['pixelWidth'] > d['width'] else 1), abs(d['freq'] - tf), -d['freq'])
            if best_sc is None or sc < best_sc: best_sc, pick = sc, m
        if not pick: return False, 'matching CGDisplayMode not found'
        cfg = ctypes.c_void_p()
        if cg.CGBeginDisplayConfiguration(ctypes.byref(cfg)) != 0: return False, 'CGBeginDisplayConfiguration failed'
        if cg.CGConfigureDisplayWithDisplayMode(cfg, did, pick, None) != 0:
            cg.CGCancelDisplayConfiguration(cfg); return False, 'CGConfigureDisplayWithDisplayMode failed'
        rc = cg.CGCompleteDisplayConfiguration(cfg, 1)
        if rc != 0: return False, f'CGCompleteDisplayConfiguration failed ({rc})'
        time.sleep(0.18)
        return True, ''
    finally:
        cf.CFRelease(arr)


def _linux_env():
    env = dict(os.environ); rt = env.get('XDG_RUNTIME_DIR') or f"/run/user/{os.getuid() if hasattr(os, 'getuid') else 1000}"
    if os.path.isdir(rt):
        env.setdefault('XDG_RUNTIME_DIR', rt)
        if not env.get('WAYLAND_DISPLAY'):
            socks = sorted(p for p in glob.glob(os.path.join(rt, 'wayland-*')) if not p.endswith('.lock'))
            if socks: env['WAYLAND_DISPLAY'] = os.path.basename(socks[0])
        if not env.get('HYPRLAND_INSTANCE_SIGNATURE'):
            for hd in sorted(glob.glob(os.path.join(rt, 'hypr', '*')), key=os.path.getmtime, reverse=True):
                if os.path.exists(os.path.join(hd, '.socket.sock')): env['HYPRLAND_INSTANCE_SIGNATURE'] = os.path.basename(hd); break
    if not env.get('DISPLAY'):
        xs = sorted(glob.glob('/tmp/.X11-unix/X*'))
        if xs: env['DISPLAY'] = ':' + os.path.basename(xs[0])[1:]
    return env


def _linux_info(idx):
    env = _linux_env()
    if shutil.which('hyprctl') and env.get('HYPRLAND_INSTANCE_SIGNATURE'):
        r = subprocess.run(['hyprctl', 'monitors', '-j'], capture_output=True, text=True, timeout=3, env=env)
        if r.returncode == 0 and r.stdout.strip():
            mons = json.loads(r.stdout)
            m = mons[idx] if 0 <= idx < len(mons) else (next((x for x in mons if x.get('focused')), mons[0]) if mons else None)
            if m:
                cur = {'width': int(m.get('width') or 0), 'height': int(m.get('height') or 0), 'freq': int(round(float(m.get('refreshRate') or 60))), 'bpp': 32, 'x': int(m.get('x') or 0), 'y': int(m.get('y') or 0), 'scale': float(m.get('scale') or 1.0), 'backend': 'hypr'}
                modes = []
                for s in (m.get('availableModes') or []):
                    mm = re.match(r'(\d+)x(\d+)@([\d.]+)', str(s))
                    if mm: modes.append({'width': int(mm.group(1)), 'height': int(mm.group(2)), 'freq': int(round(float(mm.group(3)))), 'bpp': 32, 'x': cur['x'], 'y': cur['y'], 'scale': cur['scale'], 'backend': 'hypr'})
                return str(m.get('name') or ''), cur, modes or [cur]
    if shutil.which('wlr-randr') and env.get('WAYLAND_DISPLAY'):
        r = subprocess.run(['wlr-randr', '--json'], capture_output=True, text=True, timeout=3, env=env)
        if r.returncode == 0 and r.stdout.strip():
            mons = [x for x in json.loads(r.stdout) if x.get('enabled', True)]
            m = mons[idx] if 0 <= idx < len(mons) else (mons[0] if mons else None)
            if m:
                modes = [{'width': int(md['width']), 'height': int(md['height']), 'freq': int(round(float(md.get('refresh') or 60))), 'bpp': 32, 'backend': 'wlr'} for md in (m.get('modes') or [])]
                cur_m = next((md for md in (m.get('modes') or []) if md.get('current')), None)
                cur = {'width': int(cur_m['width']), 'height': int(cur_m['height']), 'freq': int(round(float(cur_m.get('refresh') or 60))), 'bpp': 32, 'backend': 'wlr'} if cur_m else (modes[0] if modes else None)
                return str(m.get('name') or ''), cur, modes
    return '', None, []


def _linux_apply(dev, mode):
    env, bk = _linux_env(), str(mode.get('backend') or '')
    if bk == 'hypr' and shutil.which('hyprctl') and dev:
        spec = f"{dev},{int(mode['width'])}x{int(mode['height'])}@{int(mode.get('freq') or 60)},{int(mode.get('x') or 0)}x{int(mode.get('y') or 0)},{mode.get('scale') or 1}"
        r = subprocess.run(['hyprctl', 'keyword', 'monitor', spec], capture_output=True, text=True, timeout=3, env=env)
        if r.returncode == 0: time.sleep(0.18); return True, ''
        return False, (r.stderr or r.stdout or 'hyprctl failed').strip()
    if bk == 'wlr' and shutil.which('wlr-randr') and dev:
        r = subprocess.run(['wlr-randr', '--output', dev, '--mode', f"{int(mode['width'])}x{int(mode['height'])}"], capture_output=True, text=True, timeout=3, env=env)
        if r.returncode == 0: time.sleep(0.18); return True, ''
        return False, (r.stderr or 'wlr-randr failed').strip()
    return False, 'no linux display backend'


def _plat_info(idx):
    return _win_info(idx) if PLAT == 'win32' else (_mac_info(idx) if PLAT == 'darwin' else _linux_info(idx))


def _plat_apply(dev, mode):
    return _win_apply(dev, mode) if PLAT == 'win32' else (_mac_apply(dev, mode) if PLAT == 'darwin' else _linux_apply(dev, mode))


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'list'
    idx = int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 0
    dev, cur, modes = _plat_info(idx)
    if cmd == 'list':
        out = {'ok': bool(cur), 'platform': PLAT, 'device': dev, 'current': cur, 'modes': modes}
    elif cmd == 'fit':
        tw = int(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3].isdigit() else 1920
        th = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4].isdigit() else 1080
        mw = int(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5].isdigit() else 2560
        best = pick_best_display_mode(modes, tw, th, mw)
        if not cur or not best:
            out = {'ok': False, 'error': 'no matching display mode', 'platform': PLAT}
        else:
            saved = _load_saved()
            same_dev = isinstance(saved, dict) and isinstance(saved.get('current'), dict) and str(saved.get('device') or '') == str(dev)
            orig = saved['current'] if same_dev else cur
            if cur['width'] == best['width'] and cur['height'] == best['height']:
                out = {'ok': True, 'changed': False, 'applied': cur, 'original': orig, 'device': dev, 'platform': PLAT}
            else:
                if not same_dev: _save_original(dev, cur)
                ok, err = _plat_apply(dev, best)
                out = {'ok': ok, 'changed': ok, 'applied': best if ok else cur, 'original': orig, 'device': dev, 'platform': PLAT, **({'error': err} if err else {})}
    elif cmd == 'restore':
        saved = _load_saved()
        if not (isinstance(saved, dict) and isinstance(saved.get('current'), dict)):
            out = {'ok': True, 'changed': False, 'restored': cur, 'platform': PLAT}
        else:
            sdev, orig = str(saved.get('device') or dev), saved['current']
            if cur and cur['width'] == orig['width'] and cur['height'] == orig['height']:
                _clear_saved(); out = {'ok': True, 'changed': False, 'restored': orig, 'platform': PLAT}
            else:
                ok, err = _plat_apply(sdev, orig)
                if ok: _clear_saved()
                out = {'ok': ok, 'changed': ok, 'restored': orig, 'platform': PLAT, **({'error': err} if err else {})}
    else:
        out = {'ok': False, 'error': f'unknown command: {cmd}'}
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


if __name__ == '__main__':
    main()
