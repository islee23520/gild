import * as fs from 'fs/promises';
import { decodeBase64, fnvHash, slashed } from './format.js';
import { normalizeFilePath } from './media.js';
import { execPythonProbe } from './py-transport.js';
import { fetchRemoteImageToDisk } from './remote-media.js';

const VIDEO_EXTRACT_PY = [
  'import base64,json,os,shutil,subprocess,sys',
  'src=os.path.abspath(os.path.expanduser(sys.argv[1]))',
  'out_dir=os.path.abspath(sys.argv[2])',
  'count=max(4,min(12,int(sys.argv[3]) if len(sys.argv)>3 else 8))',
  'if not os.path.isfile(src): print(json.dumps({"error":"파일을 찾을 수 없습니다"})); sys.exit(0)',
  'ffmpeg,ffprobe=shutil.which("ffmpeg"),shutil.which("ffprobe")',
  'if not ffmpeg: print(json.dumps({"error":"ffmpeg가 설치되어 있지 않습니다"})); sys.exit(0)',
  'w,h,fps,dur,codec=0,0,30.0,0.0,""',
  'if ffprobe:',
  ' try:',
  '  r=subprocess.run([ffprobe,"-v","error","-select_streams","v:0","-show_entries","stream=width,height,avg_frame_rate,r_frame_rate,duration,codec_name","-show_entries","format=duration","-of","json",src],capture_output=True,text=True,timeout=8)',
  '  if r.returncode==0 and r.stdout:',
  '   d=json.loads(r.stdout); st=(d.get("streams") or [{}])[0]; fmt=d.get("format") or {}',
  '   w=int(st.get("width") or 0); h=int(st.get("height") or 0); codec=str(st.get("codec_name") or "")',
  '   dur=float(st.get("duration") or fmt.get("duration") or 0)',
  '   fr=str(st.get("avg_frame_rate") or st.get("r_frame_rate") or "30/1")',
  '   if "/" in fr:',
  '    a,b=fr.split("/",1); fps=float(a)/float(b) if float(b or 0) else 30.0',
  '   else: fps=float(fr or 30.0)',
  '   if not (1.0<=fps<=240.0): fps=30.0',
  ' except Exception: pass',
  'os.makedirs(out_dir,exist_ok=True)',
  'frames=[]',
  'n=1 if dur<=0 else count',
  'for i in range(n):',
  ' t=0.0 if n==1 else (dur*i/(n-1))*0.96',
  ' fp=os.path.join(out_dir,f"f{i:02d}.jpg")',
  ' r=subprocess.run([ffmpeg,"-y","-v","error","-ss",f"{t:.3f}","-i",src,"-frames:v","1","-vf","scale=960:-2:flags=lanczos","-q:v","4",fp],capture_output=True,timeout=10)',
  ' if r.returncode==0 and os.path.isfile(fp) and os.path.getsize(fp)>0:',
  '  frames.append({"index":i,"time":round(t,3),"frame":int(round(t*fps)),"file":f"f{i:02d}.jpg"})',
  'print(json.dumps({"width":w,"height":h,"fps":round(fps,2),"duration":round(dur,3),"codec":codec,"frames":frames}))',
].join('\n');

const REMOTE_VIDEO_EXTRACT_PY = [
  'import base64,json,os,shutil,subprocess,sys,tempfile',
  'src=os.path.abspath(os.path.expanduser(sys.argv[1]))',
  'count=max(4,min(10,int(sys.argv[2]) if len(sys.argv)>2 else 8))',
  'if not os.path.isfile(src): print(json.dumps({"error":"missing"})); sys.exit(0)',
  'ffmpeg,ffprobe=shutil.which("ffmpeg"),shutil.which("ffprobe")',
  'if not ffmpeg: print(json.dumps({"error":"no_ffmpeg"})); sys.exit(0)',
  'w,h,fps,dur,codec=0,0,30.0,0.0,""',
  'if ffprobe:',
  ' try:',
  '  r=subprocess.run([ffprobe,"-v","error","-select_streams","v:0","-show_entries","stream=width,height,avg_frame_rate,r_frame_rate,duration,codec_name","-show_entries","format=duration","-of","json",src],capture_output=True,text=True,timeout=8)',
  '  if r.returncode==0 and r.stdout:',
  '   d=json.loads(r.stdout); st=(d.get("streams") or [{}])[0]; fmt=d.get("format") or {}',
  '   w=int(st.get("width") or 0); h=int(st.get("height") or 0); codec=str(st.get("codec_name") or "")',
  '   dur=float(st.get("duration") or fmt.get("duration") or 0)',
  '   fr=str(st.get("avg_frame_rate") or st.get("r_frame_rate") or "30/1")',
  '   if "/" in fr:',
  '    a,b=fr.split("/",1); fps=float(a)/float(b) if float(b or 0) else 30.0',
  '   else: fps=float(fr or 30.0)',
  '   if not (1.0<=fps<=240.0): fps=30.0',
  ' except Exception: pass',
  'frames=[]',
  'n=1 if dur<=0 else count',
  'for i in range(n):',
  ' t=0.0 if n==1 else (dur*i/(n-1))*0.96',
  ' r=subprocess.run([ffmpeg,"-v","error","-ss",f"{t:.3f}","-i",src,"-frames:v","1","-vf","scale=640:-2","-f","image2pipe","-vcodec","mjpeg","-q:v","6","-"],capture_output=True,timeout=8)',
  ' if r.returncode==0 and r.stdout:',
  '  frames.append({"index":i,"time":round(t,3),"frame":int(round(t*fps)),"b64":base64.b64encode(r.stdout).decode("ascii")})',
  'print(json.dumps({"width":w,"height":h,"fps":round(fps,2),"duration":round(dur,3),"codec":codec,"frames":frames}))',
].join('\n');

const OPEN_PLAYER_PY = [
  'import os,shutil,subprocess,sys',
  'p=os.path.abspath(os.path.expanduser(sys.argv[1]))',
  'if not os.path.isfile(p): sys.stderr.write("File not found"); sys.exit(2)',
  'kw={"stdin":subprocess.DEVNULL,"stdout":subprocess.DEVNULL,"stderr":subprocess.DEVNULL}',
  'if os.name!="nt": kw["start_new_session"]=True',
  'if sys.platform=="darwin": subprocess.Popen(["open",p],**kw)',
  'elif os.name=="nt": os.startfile(p)',
  'else:',
  ' b=shutil.which("mpv") or shutil.which("vlc") or shutil.which("xdg-open")',
  ' if not b: sys.stderr.write("No video player found"); sys.exit(3)',
  ' subprocess.Popen([b,p],**kw)',
  'print("ok")',
].join('\n');

const resolveBase = (appHome) => String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');

export const videoCacheKey = (path, machine = null) => `${machine || ''}|${normalizeFilePath(path)}`;

export const ensureVideoPreview = (view, art, cx, { appHome, exec, checking, fsMod = fs } = {}) => {
  if (!view || !art?.path || checking?.()) return null;
  const cache = view.videoPreviewCache || (view.videoPreviewCache = new Map());
  const cleanPath = normalizeFilePath(art.path);
  const machine = art.machine || null;
  const key = `${machine || ''}|${cleanPath}`;
  const prev = cache.get(key);
  if (prev) return prev;
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  const loading = { status: 'loading', width: 0, height: 0, fps: 30, duration: 0, codec: '', frames: [], error: '' };
  cache.set(key, loading);
  const base = resolveBase(appHome);
  const hash = fnvHash(key);
  const relDir = `data/chat-layout/video-cache/${hash}`;
  const absDir = `${base}/${relDir}`;

  cx?.spawn?.(async (nextCx) => {
    try {
      await fsMod?.mkdir?.(absDir, { recursive: true }).catch(() => {});
      if (!machine) {
        const res = await execPythonProbe({ exec, source: VIDEO_EXTRACT_PY, args: [cleanPath, absDir, '10'], machine: null, timeout: 25000, appHomePath: base });
        const parsed = res?.stdout ? JSON.parse(res.stdout) : null;
        if (parsed && !parsed.error && Array.isArray(parsed.frames) && parsed.frames.length > 0) {
          const frames = parsed.frames.map((f) => ({ ...f, rel: `${relDir}/${f.file}` }));
          cache.set(key, { status: 'ready', ...parsed, frames, error: '' });
        } else {
          cache.set(key, { ...loading, status: 'error', error: parsed?.error || '영상 프레임을 추출하지 못했습니다.' });
        }
        nextCx?.notify?.();
        return;
      }

      const rem = await execPythonProbe({ exec, source: REMOTE_VIDEO_EXTRACT_PY, args: [cleanPath, '8'], machine, timeout: 25000, appHomePath: base }).catch(() => null);
      const parsed = rem?.stdout ? JSON.parse(rem.stdout) : null;
      if (parsed && !parsed.error && Array.isArray(parsed.frames) && parsed.frames.length > 0) {
        const frames = [];
        for (const f of parsed.frames) {
          if (!f?.b64) continue;
          const file = `f${String(f.index).padStart(2, '0')}.jpg`;
          const bytes = decodeBase64(f.b64);
          if (!bytes.length) continue;
          await fsMod.writeFile(`${absDir}/${file}`, bytes);
          frames.push({ index: f.index, time: f.time, frame: f.frame, rel: `${relDir}/${file}` });
        }
        if (frames.length > 0) {
          cache.set(key, { status: 'ready', width: parsed.width, height: parsed.height, fps: parsed.fps, duration: parsed.duration, codec: parsed.codec, frames, error: '' });
          nextCx?.notify?.();
          return;
        }
      }

      const ext = /\.([a-z0-9]{1,6})$/i.exec(cleanPath)?.[1]?.toLowerCase() || 'mp4';
      const stagedPath = `${base}/data/chat-layout/media-cache/${hash}.${ext}`;
      const dl = await fetchRemoteImageToDisk({ exec, machine, remotePath: cleanPath, absDst: stagedPath, appHomePath: base, timeout: 45000, maxBytes: 134217728 });
      if (!dl.ok) {
        cache.set(key, { ...loading, status: 'error', error: '원격 영상 파일을 불러오지 못했습니다.' });
        nextCx?.notify?.();
        return;
      }
      const loc = await execPythonProbe({ exec, source: VIDEO_EXTRACT_PY, args: [stagedPath, absDir, '10'], machine: null, timeout: 25000, appHomePath: base });
      const locParsed = loc?.stdout ? JSON.parse(loc.stdout) : null;
      if (locParsed && !locParsed.error && Array.isArray(locParsed.frames) && locParsed.frames.length > 0) {
        const frames = locParsed.frames.map((f) => ({ ...f, rel: `${relDir}/${f.file}` }));
        cache.set(key, { status: 'ready', ...locParsed, frames, error: '' });
      } else {
        cache.set(key, { ...loading, status: 'error', error: locParsed?.error || '영상 프레임을 추출하지 못했습니다.' });
      }
    } catch (err) {
      cache.set(key, { ...loading, status: 'error', error: String(err?.message || '영상 미리보기 오류') });
    }
    nextCx?.notify?.();
  });
  return loading;
};

export const stopInlineVideoLoop = (view) => {
  if (view?._vidLoopTask) {
    try { view._vidLoopTask.cancel(); } catch {}
    view._vidLoopTask = null;
  }
  if (view) view._vidLoopKey = '';
};

export const toggleInlineVideoLoop = (view, key, frameCount, cx) => {
  if (!view || !cx || frameCount < 2) return;
  if (view._vidLoopKey === key && view._vidLoopTask) {
    stopInlineVideoLoop(view);
    cx.notify();
    return;
  }
  stopInlineVideoLoop(view);
  view._vidLoopKey = key;
  view._vidLoopTask = cx.timer.every(420, (nextCx) => {
    if (view._vidLoopKey !== key) { stopInlineVideoLoop(view); return; }
    const cur = Number(view.videoFrameIdx?.get?.(key) || 0);
    const next = (cur + 1) % frameCount;
    (view.videoFrameIdx || (view.videoFrameIdx = new Map())).set(key, next);
    nextCx.notify();
  });
  cx.notify();
};

export const openExternalVideoPlayer = (art, cx, { appHome, exec, notify, checking }) => {
  if (!art?.path || checking?.()) return;
  const clean = normalizeFilePath(art.path);
  const base = resolveBase(appHome);
  cx?.spawn?.(async () => {
    let target = clean;
    if (art.machine) {
      const ext = /\.([a-z0-9]{1,6})$/i.exec(clean)?.[1]?.toLowerCase() || 'mp4';
      target = `${base}/data/chat-layout/media-cache/${fnvHash(`${art.machine}|${clean}`)}.${ext}`;
      const dl = await fetchRemoteImageToDisk({ exec, machine: art.machine, remotePath: clean, absDst: target, appHomePath: base, timeout: 45000, maxBytes: 134217728 });
      if (!dl.ok) { notify?.({ level: 'error', title: '영상 재생 실패', body: '원격 영상을 가져오지 못했습니다.' }); return; }
    }
    const r = await execPythonProbe({ exec, source: OPEN_PLAYER_PY, args: [target], machine: null, timeout: 8000, appHomePath: base }).catch(() => null);
    if (!r || r.code !== 0) notify?.({ level: 'error', title: '외부 플레이어 실패', body: String(r?.stderr || 'mpv/xdg-open 실행 실패') });
  });
};

export const formatVideoPathLabel = (p) => slashed(String(p || ''));
