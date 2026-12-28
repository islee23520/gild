import { detectPlatform } from './clipboard.js';
import { slashed } from './format.js';

export const resolveLocalImagePath = ({ rel = '', src = '', appHome = '' } = {}) => {
  const cleanRel = slashed(rel).replace(/^\/+/, '');
  const home = slashed(appHome).replace(/\/+$/, '');
  if (cleanRel && home) return `${home}/${cleanRel}`;
  const cleanSrc = String(src || '').trim();
  if (!cleanSrc || /^https?:\/\//i.test(cleanSrc)) return '';
  return cleanSrc;
};

const LINUX_COPY_IMG_SCRIPT = [
  'src="$1"',
  'case "$src" in "~/"*) src="$HOME/${src#~/}";; esac',
  '[ -f "$src" ] || exit 3',
  'low=$(printf "%s" "$src" | tr "A-Z" "a-z")',
  'mime="image/png"; target="$src"; tmp=""',
  'case "$low" in *.jpg|*.jpeg) mime="image/jpeg";; *.webp) mime="image/webp";; *.gif) mime="image/gif";; esac',
  'if [ "$mime" != "image/png" ]; then',
  '  tmp=$(mktemp /tmp/gild-clip-XXXXXX.png)',
  '  if command -v python3 >/dev/null 2>&1 && python3 -c "from PIL import Image; import sys; Image.open(sys.argv[1]).convert(\\"RGBA\\").save(sys.argv[2], \\"PNG\\")" "$src" "$tmp" 2>/dev/null && [ -s "$tmp" ]; then',
  '    target="$tmp"; mime="image/png"',
  '  elif command -v magick >/dev/null 2>&1 && magick "$src" "$tmp" 2>/dev/null && [ -s "$tmp" ]; then',
  '    target="$tmp"; mime="image/png"',
  '  else rm -f "$tmp"; tmp=""; fi',
  'fi',
  'if command -v wl-copy >/dev/null 2>&1; then',
  '  wl-copy --type "$mime" < "$target" >/dev/null 2>&1 && { [ -n "$tmp" ] && rm -f "$tmp"; exit 0; }',
  'fi',
  'if command -v xclip >/dev/null 2>&1; then',
  '  xclip -selection clipboard -t "$mime" -i "$target" >/dev/null 2>&1 && { [ -n "$tmp" ] && rm -f "$tmp"; exit 0; }',
  'fi',
  '[ -n "$tmp" ] && rm -f "$tmp"',
  'if ! command -v wl-copy >/dev/null 2>&1 && ! command -v xclip >/dev/null 2>&1; then exit 2; fi',
  'exit 1',
].join('\n');

const DARWIN_COPY_IMG_SCRIPT = [
  'src="$1"',
  'case "$src" in "~/"*) src="$HOME/${src#~/}";; esac',
  '[ -f "$src" ] || exit 3',
  'target="$src"; tmp=""',
  'case "$(printf "%s" "$src" | tr "A-Z" "a-z")" in *.png) ;; *)',
  '  tmp=$(mktemp /tmp/gild-clip-XXXXXX.png)',
  '  if command -v sips >/dev/null 2>&1 && sips -s format png "$src" --out "$tmp" >/dev/null 2>&1 && [ -s "$tmp" ]; then target="$tmp"; else rm -f "$tmp"; tmp=""; fi ;;',
  'esac',
  'osascript -e \'on run argv\' -e \'set p to item 1 of argv\' -e \'set the clipboard to (read (POSIX file p) as «class PNGf»)\' -e \'end run\' "$target" >/dev/null 2>&1',
  'rc=$?; [ -n "$tmp" ] && rm -f "$tmp"; exit $rc',
].join('\n');

const WIN_COPY_IMG_SCRIPT = [
  'param([string]$p)',
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  'if (-not (Test-Path -LiteralPath $p)) { exit 3 }',
  '$img = [System.Drawing.Image]::FromFile($p)',
  'try { [System.Windows.Forms.Clipboard]::SetImage($img) } finally { $img.Dispose() }',
].join('; ');

export const buildCopyImageCommand = (platform, filePath) => {
  if (platform === 'win32') {
    const winPath = String(filePath || '').replace(/\//g, '\\');
    return {
      bin: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Sta', '-Command', WIN_COPY_IMG_SCRIPT, '-p', winPath],
    };
  }
  if (platform === 'darwin') return { bin: 'sh', args: ['-c', DARWIN_COPY_IMG_SCRIPT, '_', filePath] };
  return { bin: 'sh', args: ['-c', LINUX_COPY_IMG_SCRIPT, '_', filePath] };
};

export const copyImageFileToClipboard = async (filePath, deps = {}) => {
  const execFn = deps.exec;
  if (!execFn || !filePath) return { ok: false, reason: '이미지 경로를 찾을 수 없습니다.' };
  const platform = deps.platform || detectPlatform(deps.home || '');
  const cmd = buildCopyImageCommand(platform, filePath);
  const res = await execFn(cmd.bin, cmd.args, { timeout: 10000 }).catch((err) => ({ code: -1, stderr: String(err?.message || err) }));
  if (res?.code === 0) return { ok: true, path: filePath };
  if (res?.code === 2) return { ok: false, reason: 'wl-copy 또는 xclip이 설치되어 있지 않습니다.' };
  if (res?.code === 3) return { ok: false, reason: '로컬 이미지 파일을 찾을 수 없습니다.' };
  const detail = String(res?.stderr || '').trim().split(/\r?\n/)[0].slice(0, 140);
  return { ok: false, reason: `이미지 복사에 실패했습니다.${detail ? ` ${detail}` : ''}` };
};

export const copyImageToClipboard = (view, copyId, { rel = '', src = '' } = {}, cx = null, deps = {}) => {
  if (deps.checking?.()) return;
  const home = typeof deps.appHome === 'function' ? deps.appHome() : String(deps.home || '');
  const fp = resolveLocalImagePath({ rel, src, appHome: home });
  if (!fp) {
    deps.notify?.({ title: '이미지 복사 실패', body: '이미지가 아직 준비되지 않았습니다.', level: 'warning' });
    return;
  }
  const run = async (ncx) => {
    const res = await copyImageFileToClipboard(fp, { exec: deps.exec, platform: deps.platform, home });
    if (res.ok) {
      if (view && copyId) {
        view.copiedId = copyId;
        ncx?.notify?.();
        ncx?.timer?.after?.(1800, (c2) => { if (view.copiedId === copyId) { view.copiedId = null; c2.notify(); } });
      }
      deps.notify?.({ title: '이미지 복사됨', body: '클립보드에 이미지를 복사했습니다.', level: 'info' });
    } else {
      deps.notify?.({ title: '이미지 복사 실패', body: res.reason || '복사할 수 없습니다.', level: 'error' });
    }
  };
  if (cx?.spawn) cx.spawn(run);
  else Promise.resolve().then(() => run(cx));
};
