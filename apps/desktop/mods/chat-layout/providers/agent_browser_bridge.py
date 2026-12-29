#!/usr/bin/env python3
import glob, hashlib, json, os, platform, re, shutil, subprocess, sys, time
from pathlib import Path

VIEWPORT_W, VIEWPORT_H = 1280, 800
MUTATING = {'open', 'back', 'forward', 'reload', 'click', 'scroll', 'type', 'press', 'tab-new', 'tab-select', 'tab-close'}


def config_root() -> Path:
    env = os.environ.get('GILD_BROWSER_ROOT', '').strip()
    if env:
        return Path(env).expanduser()
    return Path.home() / '.config' / 'gild'


def registry_path() -> Path:
    return config_root() / 'browser-sessions.json'


def pinned_bookmarks_path() -> Path:
    return config_root() / 'browser-bookmarks.json'


def slugify_scope(scope: str) -> tuple[str, str]:
    raw = str(scope or 'global').strip().lower()
    if raw in ('', 'global', 'gild-global'):
        return 'global', 'gild-global'
    body = raw[3:] if raw.startswith('ws:') else raw
    clean = re.sub(r'[^a-z0-9_-]+', '-', body).strip('-')[:36] or 'workspace'
    return f'ws:{clean}', f'gild-ws-{clean}'


def profile_dir_for(scope_key: str) -> Path:
    sub = 'global' if scope_key == 'global' else scope_key.replace(':', '-')
    p = config_root() / 'browser-profiles' / sub
    p.mkdir(parents=True, exist_ok=True)
    return p


def find_agent_browser_bin() -> str | None:
    env_bin = os.environ.get('AGENT_BROWSER_BIN', '').strip()
    if env_bin and Path(env_bin).is_file():
        return env_bin
    found = shutil.which('agent-browser')
    if found and 'mise/shims' not in found.replace('\\', '/'):
        return found
    home = Path.home()
    candidates = []
    for pat in (
        str(home / '.local' / 'share' / 'mise' / 'installs' / 'node' / '*' / 'bin' / 'agent-browser'),
        str(home / '.nvm' / 'versions' / 'node' / '*' / 'bin' / 'agent-browser'),
        '/opt/homebrew/bin/agent-browser',
        '/usr/local/bin/agent-browser',
        str(home / '.bun' / 'bin' / 'agent-browser'),
        str(home / '.cargo' / 'bin' / 'agent-browser'),
    ):
        candidates.extend(sorted(glob.glob(pat)))
    if platform.system() == 'Windows':
        appdata = os.environ.get('APPDATA', '')
        if appdata:
            candidates.append(str(Path(appdata) / 'npm' / 'agent-browser.cmd'))
    for c in reversed(candidates):
        if Path(c).is_file():
            return c
    return found


def load_json(path: Path, default):
    try:
        if path.is_file():
            return json.loads(path.read_text(encoding='utf-8'))
    except Exception:
        pass
    return default


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f'.{os.getpid()}.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(tmp, path)


def normalize_url(raw: str) -> str:
    u = str(raw or '').strip()
    if not u:
        return ''
    if re.match(r'^(?:javascript|file|chrome|edge|about|data):', u, re.I):
        return ''
    if not re.match(r'^https?://', u, re.I):
        u = f'http://{u}' if re.match(r'^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:$|/)', u, re.I) else f'https://{u}'
    return u


def run_ab(bin_path: str, session: str, prof: Path, args: list[str], timeout: int = 25) -> tuple[int, str, str]:
    cmd = [bin_path, '--session', session, '--profile', str(prof), '--color-scheme', 'dark', *args]
    env = os.environ.copy()
    env.setdefault('AGENT_BROWSER_DEFAULT_TIMEOUT', '15000')
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
    return p.returncode, (p.stdout or '').strip(), (p.stderr or '').strip()


def update_registry(scope_key: str, patch: dict) -> dict:
    reg = load_json(registry_path(), {'version': 1, 'scopes': {}})
    if not isinstance(reg, dict):
        reg = {'version': 1, 'scopes': {}}
    scopes = reg.setdefault('scopes', {})
    cur = scopes.get(scope_key) if isinstance(scopes.get(scope_key), dict) else {}
    cur.update(patch)
    cur['updatedAt'] = int(time.time() * 1000)
    scopes[scope_key] = cur
    reg['updatedAt'] = cur['updatedAt']
    save_json(registry_path(), reg)
    return cur


def _bookmark_sources() -> list[tuple[str, Path]]:
    home, sys_name = Path.home(), platform.system()
    roots = []
    if sys_name == 'Darwin':
        base = home / 'Library' / 'Application Support'
        roots = [
            ('Chrome', base / 'Google' / 'Chrome'), ('Brave', base / 'BraveSoftware' / 'Brave-Browser'),
            ('Arc', base / 'Arc' / 'User Data'), ('Edge', base / 'Microsoft Edge'),
            ('Chromium', base / 'Chromium'), ('Vivaldi', base / 'Vivaldi'),
        ]
    elif sys_name == 'Windows':
        base = Path(os.environ.get('LOCALAPPDATA', str(home / 'AppData' / 'Local')))
        roots = [
            ('Chrome', base / 'Google' / 'Chrome' / 'User Data'),
            ('Edge', base / 'Microsoft' / 'Edge' / 'User Data'),
            ('Brave', base / 'BraveSoftware' / 'Brave-Browser' / 'User Data'),
            ('Vivaldi', base / 'Vivaldi' / 'User Data'),
        ]
    else:
        base = home / '.config'
        roots = [
            ('Chrome', base / 'google-chrome'), ('Chromium', base / 'chromium'),
            ('Brave', base / 'BraveSoftware' / 'Brave-Browser'), ('Edge', base / 'microsoft-edge'),
            ('Vivaldi', base / 'vivaldi'), ('Helium', base / 'helium'),
        ]
    files = []
    for label, r in roots:
        if not r.is_dir():
            continue
        for sub in ('Default', 'Profile 1', 'Profile 2'):
            f = r / sub / 'Bookmarks'
            if f.is_file():
                files.append((label, f))
    return files


def read_synced_bookmarks(limit: int = 120) -> list[dict]:
    out, seen = [], set()
    def walk(node, browser: str, folder: str):
        if len(out) >= limit or not isinstance(node, dict):
            return
        if node.get('type') == 'url':
            url = str(node.get('url') or '').strip()
            if url.startswith(('http://', 'https://')) and url not in seen:
                seen.add(url)
                out.append({'browser': browser, 'folder': folder, 'title': str(node.get('name') or url)[:80], 'url': url})
            return
        next_folder = str(node.get('name') or folder) if node.get('type') == 'folder' else folder
        for ch in node.get('children') or []:
            walk(ch, browser, next_folder)
    for label, path in _bookmark_sources():
        data = load_json(path, {})
        for root in (data.get('roots') or {}).values():
            walk(root, label, '')
    return out


def fetch_meta(bin_path: str, session: str, prof: Path) -> dict:
    _, url, _ = run_ab(bin_path, session, prof, ['get', 'url'], timeout=12)
    _, title, _ = run_ab(bin_path, session, prof, ['get', 'title'], timeout=12)
    _, cdp, _ = run_ab(bin_path, session, prof, ['get', 'cdp-url'], timeout=12)
    return {
        'url': url if url.startswith(('http://', 'https://', 'about:')) else '',
        'title': title[:160] if title and not title.startswith('✗') else '',
        'cdpUrl': cdp if cdp.startswith(('ws://', 'http://')) else '',
    }


def capture_frame(bin_path: str, session: str, prof: Path, scope_key: str, out_path: str, read_only: bool) -> dict:
    target = Path(out_path) if out_path else (config_root() / 'browser-frames' / f'{session}.png')
    target.parent.mkdir(parents=True, exist_ok=True)
    rc, out, err = run_ab(bin_path, session, prof, ['screenshot', str(target)], timeout=20)
    meta = fetch_meta(bin_path, session, prof)
    if rc != 0 or not target.is_file():
        return {'ok': False, 'code': 'screenshot_failed', 'error': err or out or '화면 캡처 실패', **meta, 'scope': scope_key, 'sessionName': session, 'readOnly': read_only}
    raw = target.read_bytes()
    h = hashlib.sha256(raw).hexdigest()[:16]
    update_registry(scope_key, {'sessionName': session, 'profileDir': str(prof), 'readOnly': read_only, **meta})
    return {'ok': True, 'scope': scope_key, 'sessionName': session, 'outPath': str(target), 'bytes': len(raw), 'hash': h, 'width': VIEWPORT_W, 'height': VIEWPORT_H, 'readOnly': read_only, 'registryPath': str(registry_path()), **meta}


def main():
    payload = json.loads(sys.stdin.read() or '{}') if len(sys.argv) < 2 else json.loads(sys.argv[1])
    action = str(payload.get('action') or 'status').strip().lower()
    scope_key, session = slugify_scope(payload.get('scope') or 'global')
    actor = str(payload.get('actor') or 'human').strip().lower()
    reg = load_json(registry_path(), {'scopes': {}})
    cur = (reg.get('scopes') or {}).get(scope_key) or {}
    read_only = bool(cur.get('readOnly', False))

    if action == 'bookmarks':
        pins = load_json(pinned_bookmarks_path(), [])
        return print(json.dumps({'ok': True, 'pinned': pins if isinstance(pins, list) else [], 'synced': read_synced_bookmarks()}, ensure_ascii=False))
    if action in ('pin-bookmark', 'unpin-bookmark'):
        url = normalize_url(payload.get('url') or '')
        pins = [p for p in (load_json(pinned_bookmarks_path(), []) or []) if isinstance(p, dict) and p.get('url') != url]
        if action == 'pin-bookmark' and url:
            pins.insert(0, {'title': str(payload.get('title') or url)[:80], 'url': url, 'browser': 'Gild', 'folder': 'Pinned'})
        save_json(pinned_bookmarks_path(), pins[:60])
        return print(json.dumps({'ok': True, 'pinned': pins[:60]}, ensure_ascii=False))
    if action == 'set-readonly':
        next_ro = bool(payload.get('readOnly'))
        entry = update_registry(scope_key, {'sessionName': session, 'readOnly': next_ro})
        return print(json.dumps({'ok': True, 'scope': scope_key, 'sessionName': session, 'readOnly': next_ro, 'entry': entry}, ensure_ascii=False))

    bin_path = find_agent_browser_bin()
    if not bin_path:
        return print(json.dumps({'ok': False, 'code': 'missing_agent_browser', 'error': 'agent-browser CLI가 설치되어 있지 않습니다. `npm i -g agent-browser` 또는 `brew install agent-browser`로 설치하세요.', 'scope': scope_key, 'sessionName': session, 'readOnly': read_only}, ensure_ascii=False))
    if actor == 'agent' and read_only and action in MUTATING:
        return print(json.dumps({'ok': False, 'code': 'read_only_locked', 'error': '브라우저가 보기 전용(Read-Only)으로 잠겨 있어 에이전트 조작이 차단되었습니다.', 'scope': scope_key, 'sessionName': session, 'readOnly': True}, ensure_ascii=False))

    prof = profile_dir_for(scope_key)
    out_path = str(payload.get('outPath') or '')
    if action == 'status':
        meta = fetch_meta(bin_path, session, prof)
        entry = update_registry(scope_key, {'sessionName': session, 'profileDir': str(prof), 'readOnly': read_only, **meta})
        return print(json.dumps({'ok': True, 'available': True, 'bin': bin_path, 'scope': scope_key, 'sessionName': session, 'profileDir': str(prof), 'readOnly': read_only, 'registryPath': str(registry_path()), **meta, 'snapshotExcerpt': entry.get('snapshotExcerpt', '')}, ensure_ascii=False))
    if action == 'frame':
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    if action == 'snapshot':
        _, snap, err = run_ab(bin_path, session, prof, ['snapshot', '-i'], timeout=20)
        _, errs, _ = run_ab(bin_path, session, prof, ['errors'], timeout=10)
        meta = fetch_meta(bin_path, session, prof)
        excerpt = (snap or '')[:4000]
        update_registry(scope_key, {'sessionName': session, 'profileDir': str(prof), 'readOnly': read_only, 'snapshotExcerpt': excerpt, **meta})
        return print(json.dumps({'ok': True, 'scope': scope_key, 'sessionName': session, 'readOnly': read_only, 'snapshot': excerpt, 'errors': (errs or '')[:1000], 'registryPath': str(registry_path()), **meta}, ensure_ascii=False))
    if action == 'open':
        url = normalize_url(payload.get('url') or '')
        if not url:
            return print(json.dumps({'ok': False, 'code': 'invalid_url', 'error': '유효한 http/https URL을 입력하세요.'}, ensure_ascii=False))
        run_ab(bin_path, session, prof, ['set', 'viewport', str(VIEWPORT_W), str(VIEWPORT_H)], timeout=12)
        rc, out, err = run_ab(bin_path, session, prof, ['open', url], timeout=25)
        if rc != 0:
            return print(json.dumps({'ok': False, 'code': 'open_failed', 'error': err or out or '페이지 열기 실패'}, ensure_ascii=False))
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    if action in ('back', 'forward', 'reload'):
        run_ab(bin_path, session, prof, [action], timeout=20)
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    if action == 'click':
        x = max(0, min(VIEWPORT_W - 1, round(float(payload.get('x', 0.5)) * VIEWPORT_W)))
        y = max(0, min(VIEWPORT_H - 1, round(float(payload.get('y', 0.5)) * VIEWPORT_H)))
        run_ab(bin_path, session, prof, ['mouse', 'move', str(x), str(y)], timeout=10)
        run_ab(bin_path, session, prof, ['mouse', 'down', 'left'], timeout=10)
        run_ab(bin_path, session, prof, ['mouse', 'up', 'left'], timeout=10)
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    if action == 'scroll':
        dy = max(-2400, min(2400, int(payload.get('dy', 320))))
        run_ab(bin_path, session, prof, ['mouse', 'wheel', str(dy), '0'], timeout=10)
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    if action == 'type':
        txt = str(payload.get('text') or '')
        if txt:
            run_ab(bin_path, session, prof, ['keyboard', 'type', txt], timeout=12)
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    if action == 'press':
        key = str(payload.get('key') or 'Enter').strip()[:32]
        run_ab(bin_path, session, prof, ['press', key], timeout=10)
        return print(json.dumps(capture_frame(bin_path, session, prof, scope_key, out_path, read_only), ensure_ascii=False))
    return print(json.dumps({'ok': False, 'code': 'unknown_action', 'error': f'지원하지 않는 동작: {action}'}, ensure_ascii=False))


if __name__ == '__main__':
    main()
