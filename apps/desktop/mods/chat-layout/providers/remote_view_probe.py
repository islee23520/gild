import base64
import hashlib
import json
import os
import shutil
import struct
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from remote_view_consent import check_human_takeover, consent_meta, host_ipc, load_consent, maybe_notify_connect, record_remote_cursor, save_consent, trigger_os_permission_setup
from remote_view_displays import PLAT, _detect_backends, _linux_env, _list_displays, _pick_display, _run
from remote_view_input import apply_remote_input


def _jpeg_size(data):
    i, n = 2, len(data)
    if n < 4 or data[0:2] != b'\xff\xd8':
        return 0, 0
    while i + 9 < n:
        if data[i] != 0xff:
            i += 1
            continue
        while i < n and data[i] == 0xff:
            i += 1
        if i >= n:
            break
        mk, i = data[i], i + 1
        if mk in (0xd8, 0xd9):
            continue
        if i + 2 > n:
            break
        seg = struct.unpack('>H', data[i:i + 2])[0]
        if mk in (0xc0, 0xc1, 0xc2) and i + 7 <= n:
            h, w = struct.unpack('>HH', data[i + 3:i + 7])
            return w, h
        i += max(2, seg)
    return 0, 0


def _resize_jpeg(src_path, dst_path, max_w, quality, env):
    try:
        w, _ = _jpeg_size(open(src_path, 'rb').read())
    except OSError:
        return src_path
    if w <= 0 or w <= max_w:
        return src_path
    if PLAT == 'darwin' and shutil.which('sips'):
        r = _run(['sips', '-Z', str(max_w), '-s', 'format', 'jpeg', '-s', 'formatOptions', str(quality), src_path, '--out', dst_path], 8)
        if r.returncode == 0 and os.path.isfile(dst_path) and os.path.getsize(dst_path) > 0:
            return dst_path
    if shutil.which('ffmpeg'):
        qscale = max(2, min(28, int(round((100 - quality) * 0.28 + 2))))
        r = _run(['ffmpeg', '-y', '-loglevel', 'error', '-i', src_path, '-vf', f'scale={max_w}:-2', '-q:v', str(qscale), dst_path], 8, env)
        if r.returncode == 0 and os.path.isfile(dst_path) and os.path.getsize(dst_path) > 0:
            return dst_path
    return src_path


def _capture_frame(display_id, max_w, quality, since_hash, out_file):
    t0 = time.monotonic()
    env = _linux_env() if PLAT == 'linux' else None
    displays = _list_displays(env or {})
    disp = _pick_display(displays, display_id)
    cap, inp = _detect_backends(env or {})
    consent = load_consent()
    meta = consent_meta(consent)
    if not consent.get('screenShareEnabled'):
        return {**meta, 'ok': False, 'code': 'consent_required', 'state': 'consent_required', 'error': '호스트 머신에서 화면 공유가 비활성화되어 있습니다.', 'platform': PLAT, 'displays': displays, 'captureBackend': cap, 'inputAvailable': inp != 'none', 'inputBackend': inp}
    if cap == 'none':
        return {'ok': False, 'code': 'permission_missing', 'state': 'permission_missing', 'error': f'화면 캡처 도구를 찾을 수 없습니다 ({PLAT})', 'platform': PLAT, 'displays': displays, 'captureBackend': cap, 'inputAvailable': inp != 'none', 'inputBackend': inp, 'consent': consent, 'transport': meta['transport'], 'supportedTransports': meta['supportedTransports'], 'setupHint': meta['setupHint'], 'setupCmd': meta['setupCmd']}
    maybe_notify_connect(consent, env)
    td = tempfile.mkdtemp(prefix='gild-rv-')
    raw_jpg, scaled_jpg = os.path.join(td, 'raw.jpg'), os.path.join(td, 'scaled.jpg')
    try:
        err = ''
        if cap == 'grim':
            cmd = ['grim', '-t', 'jpeg', '-q', str(quality)] + (['-o', str(disp['name'])] if disp.get('name') and disp['name'] != 'Primary' else []) + [raw_jpg]
            r = _run(cmd, 8, env)
            err = '' if r.returncode == 0 else (r.stderr.strip() or 'grim capture failed')
        elif cap == 'scrot':
            r = _run(['scrot', '-q', str(quality), raw_jpg], 8, env)
            err = '' if r.returncode == 0 else (r.stderr.strip() or 'scrot failed')
        elif cap == 'import':
            r = _run(['import', '-window', 'root', '-quality', str(quality), raw_jpg], 8, env)
            err = '' if r.returncode == 0 else (r.stderr.strip() or 'import failed')
        elif cap == 'ffmpeg':
            r = _run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'x11grab', '-i', env.get('DISPLAY', ':0'), '-frames:v', '1', '-q:v', '5', raw_jpg], 8, env)
            err = '' if r.returncode == 0 else (r.stderr.strip() or 'ffmpeg x11grab failed')
        elif cap in ('gildhost-screencapture', 'screencapture'):
            did = str(disp.get('id', ''))
            ipc_err = ''
            if cap == 'gildhost-screencapture':
                ipc = host_ipc({'cmd': 'frame', 'displayId': did if (did.isdigit() and int(did) > 0) else '', 'maxWidth': max_w, 'quality': quality, 'outPath': raw_jpg}, 10.0)
                if isinstance(ipc, dict) and ipc.get('ok') and os.path.isfile(raw_jpg) and os.path.getsize(raw_jpg) > 0:
                    if ipc.get('displays'):
                        displays = ipc['displays']
                        disp = _pick_display(displays, display_id)
                else:
                    ipc_err = (ipc.get('error') if isinstance(ipc, dict) else '') or ''
            if not (os.path.isfile(raw_jpg) and os.path.getsize(raw_jpg) > 0):
                cmd = ['screencapture', '-x', '-t', 'jpg'] + (['-D', did] if did.isdigit() and int(did) > 0 else []) + [raw_jpg]
                r = _run(cmd, 8)
                if (r.returncode != 0 or not os.path.isfile(raw_jpg)) and 'could not create image' in (r.stderr or '').lower() and shutil.which('caffeinate'):
                    _run(['caffeinate', '-u', '-t', '2'], 2)
                    time.sleep(0.18)
                    r = _run(cmd, 8)
                err = '' if (r.returncode == 0 and os.path.isfile(raw_jpg) and os.path.getsize(raw_jpg) > 0) else (ipc_err or r.stderr.strip() or "macOS 화면 기록 권한에서 'Gild Remote Host'를 켜 주세요.")
        elif cap == 'pil-imagegrab':
            try:
                from PIL import Image, ImageGrab
                x0, y0, dw, dh = int(disp.get('x') or 0), int(disp.get('y') or 0), int(disp.get('width') or 0), int(disp.get('height') or 0)
                bbox = (x0, y0, x0 + dw, y0 + dh) if dw > 0 and dh > 0 else None
                img = ImageGrab.grab(bbox=bbox, all_screens=True).convert('RGB')
                if img.width > max_w:
                    img = img.resize((max_w, max(1, int(round(img.height * max_w / img.width)))), Image.Resampling.BILINEAR)
                img.save(raw_jpg, format='JPEG', quality=quality)
            except Exception as exc:
                msg = str(exc) or 'screen grab failed'
                err = f'Windows 화면이 잠겨 있거나 비활성 세션입니다 ({msg})' if 'grab failed' in msg.lower() else msg
        elif cap == 'ffmpeg-gdigrab':
            x0, y0, dw, dh = int(disp.get('x') or 0), int(disp.get('y') or 0), int(disp.get('width') or 0), int(disp.get('height') or 0)
            cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'gdigrab', '-offset_x', str(x0), '-offset_y', str(y0)]
            if dw > 0 and dh > 0:
                cmd += ['-video_size', f'{dw}x{dh}']
            cmd += ['-i', 'desktop', '-frames:v', '1', '-vf', f'scale=min({max_w}\\,iw):-2', '-q:v', '5', raw_jpg]
            r = _run(cmd, 10)
            err = '' if (r.returncode == 0 and os.path.isfile(raw_jpg)) else (r.stderr.strip() or 'ffmpeg gdigrab failed')
        if err:
            return {'ok': False, 'code': 'permission_missing', 'state': 'permission_missing', 'error': err[:240], 'platform': PLAT, 'displays': displays, 'captureBackend': cap, 'inputAvailable': inp != 'none', 'inputBackend': inp, 'consent': consent, 'transport': meta['transport'], 'supportedTransports': meta['supportedTransports'], 'setupHint': meta['setupHint'], 'setupCmd': meta['setupCmd']}
        final_path = raw_jpg if cap in ('pil-imagegrab', 'ffmpeg-gdigrab') else _resize_jpeg(raw_jpg, scaled_jpg, max_w, quality, env)
        data = open(final_path, 'rb').read()
        w, h = _jpeg_size(data)
        fhash = hashlib.md5(data).hexdigest()[:16]
        res = {'ok': True, 'changed': not (since_hash and since_hash == fhash), 'hash': fhash, 'mime': 'image/jpeg', 'width': w, 'height': h, 'bytes': len(data), 'displayId': str(disp.get('id') or '0'), 'displays': displays, 'platform': PLAT, 'captureBackend': cap, 'inputAvailable': inp != 'none', 'inputBackend': inp, 'capturedAt': int(time.time() * 1000), 'latencyMs': int((time.monotonic() - t0) * 1000), **meta}
        if res['changed']:
            if out_file:
                os.makedirs(os.path.dirname(os.path.abspath(out_file)), exist_ok=True)
                tmp_out = out_file + f'.tmp.{os.getpid()}'
                open(tmp_out, 'wb').write(data)
                os.replace(tmp_out, out_file)
                res['outFile'] = out_file
            else:
                res['dataBase64'] = base64.b64encode(data).decode('ascii')
        return res
    finally:
        shutil.rmtree(td, ignore_errors=True)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'info'
    env = _linux_env() if PLAT == 'linux' else {}
    if cmd == 'info':
        cap, inp = _detect_backends(env)
        consent = load_consent()
        out = {'ok': True, 'platform': PLAT, 'displays': _list_displays(env), 'captureBackend': cap, 'inputAvailable': inp != 'none', 'inputBackend': inp, **consent_meta(consent)}
    elif cmd == 'frame':
        did = sys.argv[2] if len(sys.argv) > 2 else ''
        mw = max(360, min(1920, int(sys.argv[3]))) if len(sys.argv) > 3 and sys.argv[3].isdigit() else 1280
        ql = max(30, min(95, int(sys.argv[4]))) if len(sys.argv) > 4 and sys.argv[4].isdigit() else 70
        sh = sys.argv[5] if len(sys.argv) > 5 else ''
        of = sys.argv[6] if len(sys.argv) > 6 else ''
        out = _capture_frame(did, mw, ql, sh, of)
    elif cmd == 'input':
        payload = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
        consent = load_consent()
        if not consent.get('screenShareEnabled'):
            out = {**consent_meta(consent), 'ok': False, 'code': 'consent_required', 'state': 'consent_required', 'error': '호스트 머신에서 화면 공유가 비활성화되어 있습니다.'}
        elif not consent.get('remoteControlEnabled'):
            out = {**consent_meta(consent), 'ok': False, 'code': 'control_disabled', 'state': 'control_disabled', 'error': '호스트 머신에서 원격 제어가 비활성화되어 있습니다 (보기 전용).'}
        else:
            paused, reason, until = check_human_takeover(consent, env)
            if paused:
                out = {**consent_meta(consent), 'ok': False, 'code': 'user_intervened', 'state': 'user_intervened', 'error': '호스트 사용자가 직접 조작 중이어서 원격 제어가 일시중단되었습니다.', 'pauseReason': reason, 'pausedUntilMs': until}
            else:
                disp = _pick_display(_list_displays(env), payload.get('displayId', ''))
                out = apply_remote_input(payload, disp, env)
                if out.get('ok') and payload.get('kind') in ('move', 'click', 'scroll'):
                    ax = int(round((disp.get('x') or 0) + max(0.0, min(1.0, float(payload.get('x', 0.5)))) * max(1, disp.get('width') or 1920)))
                    ay = int(round((disp.get('y') or 0) + max(0.0, min(1.0, float(payload.get('y', 0.5)))) * max(1, disp.get('height') or 1080)))
                    record_remote_cursor(ax, ay)
    elif cmd == 'setup':
        payload = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
        act = str(payload.get('action') or 'enable-share').strip().lower()
        consent = load_consent()
        if act in ('enable-share', 'enable-control'):
            consent['screenShareEnabled'] = True
            if act == 'enable-control' or payload.get('enableControl'):
                consent['remoteControlEnabled'] = True
            consent['pausedUntilMs'] = 0
            consent['pauseReason'] = ''
            saved = save_consent(consent)
            maybe_notify_connect(saved, env, '원격 화면 공유가 허용되었습니다.' if not saved['remoteControlEnabled'] else '원격 화면 공유 및 제어가 허용되었습니다.')
            extra = trigger_os_permission_setup(payload.get('scope') or 'screen', env) if payload.get('triggerOs') else {}
            out = {'ok': True, 'action': act, 'platform': PLAT, **consent_meta(saved), **{k: v for k, v in extra.items() if k in ('opened', 'message')}}
        elif act == 'disable':
            consent['screenShareEnabled'] = False
            consent['remoteControlEnabled'] = False
            out = {'ok': True, 'action': act, 'platform': PLAT, **consent_meta(save_consent(consent))}
        elif act == 'resume-takeover':
            consent['pausedUntilMs'] = 0
            consent['pauseReason'] = ''
            out = {'ok': True, 'action': act, 'platform': PLAT, **consent_meta(save_consent(consent))}
        elif act in ('trigger-os-permissions', 'open-screen-sharing', 'install-win-service', 'attach-win-console'):
            sc = 'service' if act == 'install-win-service' else ('console' if act == 'attach-win-console' else ('sharing' if act == 'open-screen-sharing' else str(payload.get('scope') or 'all')))
            res = trigger_os_permission_setup(sc, env)
            out = {**consent_meta(consent), **res, 'action': act, 'platform': PLAT}
        else:
            out = {'ok': False, 'error': f'unsupported setup action: {act}'}
    elif cmd == 'pause':
        payload = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
        consent = load_consent()
        if payload.get('resume') or int(payload.get('seconds') or 0) == 0:
            consent['pausedUntilMs'] = 0
            consent['pauseReason'] = ''
        else:
            secs = max(5, min(3600, int(payload.get('seconds') or 30)))
            consent['pausedUntilMs'] = int(time.time() * 1000) + secs * 1000
            consent['pauseReason'] = str(payload.get('reason') or 'human_takeover')[:64]
        out = {'ok': True, **consent_meta(save_consent(consent))}
    else:
        out = {'ok': False, 'error': f'unknown command: {cmd}'}
    sys.stdout.write(json.dumps(out, ensure_ascii=False))


if __name__ == '__main__':
    main()
