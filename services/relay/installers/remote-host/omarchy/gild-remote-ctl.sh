#!/usr/bin/env bash
set -euo pipefail

export PYTHONDONTWRITEBYTECODE=1
CONSENT_FILE="${GILD_REMOTE_CONSENT_FILE:-$HOME/.config/gild-remote/consent.json}"
CMD="${1:-status}"
ARG="${2:-}"

python3 -B - "$CONSENT_FILE" "$CMD" "$ARG" <<'PY'
import json, os, shutil, subprocess, sys, time

path, cmd, arg = sys.argv[1], sys.argv[2], sys.argv[3]
now_ms = int(time.time() * 1000)

def load():
    try:
        data = json.load(open(path, 'r', encoding='utf-8'))
        if isinstance(data, dict):
            return data
    except Exception:
        pass
    return {
        'version': 1, 'screenShareEnabled': False, 'remoteControlEnabled': False,
        'notifyOnConnect': True, 'hostAppInstalled': True, 'hostAppKind': 'omarchy-user-service',
        'pausedUntilMs': 0, 'pauseReason': '', 'updatedAt': 0,
    }

def save(d):
    d['version'] = 1
    d['hostAppInstalled'] = True
    d['hostAppKind'] = 'omarchy-user-service'
    d['updatedAt'] = now_ms
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(d, f, indent=2, ensure_ascii=False)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)

def notify(msg):
    if shutil.which('notify-send'):
        subprocess.Popen(['notify-send', 'Gild Remote View', msg])

st = load()
if cmd == 'waybar':
    paused = int(st.get('pausedUntilMs') or 0) > now_ms
    if not st.get('screenShareEnabled'):
        out = {'text': '󰍹 OFF', 'tooltip': 'Gild Remote View: 꺼짐 (클릭하여 화면 공유 켜기)', 'class': 'off'}
    elif paused:
        out = {'text': '󰍹 PAUSED', 'tooltip': 'Gild Remote View: Human Takeover 일시중단', 'class': 'paused'}
    elif st.get('remoteControlEnabled'):
        out = {'text': '󰍹 CTRL', 'tooltip': 'Gild Remote View: 화면 공유 + 원격 제어 활성', 'class': 'control'}
    else:
        out = {'text': '󰍹 VIEW', 'tooltip': 'Gild Remote View: 보기 전용 화면 공유 활성', 'class': 'view'}
    print(json.dumps(out, ensure_ascii=False))
    sys.exit(0)

if cmd == 'enable':
    st['screenShareEnabled'] = True
    if arg == '--control':
        st['remoteControlEnabled'] = True
    st['pausedUntilMs'] = 0
    st['pauseReason'] = ''
    save(st)
    notify('화면 공유 활성화' + (' (+ 원격 제어)' if st['remoteControlEnabled'] else ' (보기 전용)'))
elif cmd == 'disable':
    st['screenShareEnabled'] = False
    st['remoteControlEnabled'] = False
    st['pausedUntilMs'] = 0
    save(st)
    notify('화면 공유 비활성화됨')
elif cmd == 'toggle':
    st['screenShareEnabled'] = not bool(st.get('screenShareEnabled'))
    if not st['screenShareEnabled']:
        st['remoteControlEnabled'] = False
    st['pausedUntilMs'] = 0
    save(st)
    notify('화면 공유 켜짐' if st['screenShareEnabled'] else '화면 공유 꺼짐')
elif cmd == 'control':
    on = arg in ('on', 'enable', '1', 'true')
    st['remoteControlEnabled'] = on
    if on:
        st['screenShareEnabled'] = True
    save(st)
    notify('원격 제어 켜짐' if on else '원격 제어 꺼짐 (보기 전용)')
elif cmd == 'pause':
    secs = int(arg) if arg.isdigit() else 30
    st['pausedUntilMs'] = now_ms + max(5, min(3600, secs)) * 1000
    st['pauseReason'] = 'human_takeover'
    save(st)
    notify(f'Human Takeover: {secs}초간 원격 제어 일시중단')
elif cmd == 'resume':
    st['pausedUntilMs'] = 0
    st['pauseReason'] = ''
    save(st)
    notify('원격 제어 일시중단 해제')

print(json.dumps({'ok': True, 'consent': st}, ensure_ascii=False))
PY
