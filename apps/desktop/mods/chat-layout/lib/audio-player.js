import * as fs from 'fs/promises';
import { fnvHash, slashed } from './format.js';
import { normalizeFilePath } from './media.js';
import { execPythonProbe } from './py-transport.js';
import { fetchRemoteImageToDisk } from './remote-media.js';

const AUDIO_META_PY = [
  'import json,math,os,shutil,struct,subprocess,sys,wave',
  'p=os.path.abspath(os.path.expanduser(sys.argv[1]))',
  'if not os.path.isfile(p): print(json.dumps({"error":"missing"})); sys.exit(0)',
  'out={"size":os.path.getsize(p),"duration":0,"sampleRate":0,"channels":0,"codec":"","peaks":[]}',
  'def rms_peaks(samples,bins=48):',
  ' if not samples: return []',
  ' step=max(1,len(samples)//bins); res=[]',
  ' for i in range(0,len(samples),step):',
  '  chunk=samples[i:i+step]',
  '  if not chunk: break',
  '  mx=max(abs(v) for v in chunk); res.append(min(100,int(round(mx*100/32768.0))))',
  '  if len(res)>=bins: break',
  ' return res',
  'ffprobe=shutil.which("ffprobe"); ffmpeg=shutil.which("ffmpeg")',
  'if ffprobe:',
  ' try:',
  '  r=subprocess.run([ffprobe,"-v","error","-select_streams","a:0","-show_entries","stream=codec_name,sample_rate,channels,duration","-show_entries","format=duration","-of","json",p],capture_output=True,text=True,timeout=6)',
  '  if r.returncode==0 and r.stdout:',
  '   d=json.loads(r.stdout); st=(d.get("streams") or [{}])[0]; fmt=d.get("format") or {}',
  '   dur=st.get("duration") or fmt.get("duration") or 0',
  '   out["duration"]=round(float(dur),3) if dur else 0',
  '   out["sampleRate"]=int(st.get("sample_rate") or 0); out["channels"]=int(st.get("channels") or 0); out["codec"]=str(st.get("codec_name") or "")',
  ' except Exception: pass',
  'if out["duration"]<=0 and p.lower().endswith(".wav"):',
  ' try:',
  '  with wave.open(p,"rb") as w:',
  '   nf,fr,nc,sw=w.getnframes(),w.getframerate(),w.getnchannels(),w.getsampwidth()',
  '   out["duration"]=round(nf/float(fr),3) if fr else 0; out["sampleRate"]=fr; out["channels"]=nc; out["codec"]="pcm"',
  '   if sw==2 and nf>0:',
  '    raw=w.readframes(min(nf,fr*60)); vals=struct.unpack(f"<{len(raw)//2}h",raw)',
  '    out["peaks"]=rms_peaks(vals[::max(1,nc)],48)',
  ' except Exception: pass',
  'if not out["peaks"] and ffmpeg:',
  ' try:',
  '  r=subprocess.run([ffmpeg,"-v","error","-i",p,"-ac","1","-ar","4000","-f","s16le","-t","180","-"],capture_output=True,timeout=8)',
  '  if r.returncode==0 and len(r.stdout)>=4:',
  '   n=len(r.stdout)//2; vals=struct.unpack(f"<{n}h",r.stdout[:n*2]); out["peaks"]=rms_peaks(vals,48)',
  ' except Exception: pass',
  'print(json.dumps(out))',
].join('\n');

const AUDIO_PLAY_PY = [
  'import os,shutil,signal,subprocess,sys',
  'action=sys.argv[1]; pidfile=sys.argv[2]; target=sys.argv[3] if len(sys.argv)>3 else ""',
  'def stop_existing():',
  ' if not os.path.isfile(pidfile): return',
  ' try: pid=int(open(pidfile).read().strip())',
  ' except Exception: pid=0',
  ' try: os.remove(pidfile)',
  ' except OSError: pass',
  ' if pid>1:',
  '  try:',
  '   if os.name=="nt": subprocess.run(["taskkill","/PID",str(pid),"/T","/F"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)',
  '   else: os.killpg(pid,signal.SIGTERM)',
  '  except Exception:',
  '   try: os.kill(pid,signal.SIGTERM)',
  '   except Exception: pass',
  'stop_existing()',
  'if action=="stop": print("stopped"); sys.exit(0)',
  'if not target or not os.path.isfile(target): sys.stderr.write("File not found"); sys.exit(2)',
  'os.makedirs(os.path.dirname(pidfile),exist_ok=True)',
  'cmd=None',
  'if sys.platform=="darwin" and shutil.which("afplay"): cmd=["afplay",target]',
  'elif os.name=="nt":',
  ' ps=shutil.which("pwsh") or shutil.which("powershell")',
  ' if ps: cmd=[ps,"-NoProfile","-NonInteractive","-Command",f"Add-Type -AssemblyName presentationCore; $p=New-Object System.Windows.Media.MediaPlayer; $p.Open([Uri]\'{target}\'); $p.Play(); Start-Sleep -Milliseconds 300; while($p.NaturalDuration.HasTimeSpan -and $p.Position -lt $p.NaturalDuration.TimeSpan){{Start-Sleep -Milliseconds 200}}"]',
  'else:',
  ' for b,args in (("mpv",["--no-video","--really-quiet",target]),("ffplay",["-nodisp","-autoexit","-loglevel","quiet",target]),("pw-play",[target]),("paplay",[target])):',
  '  fb=shutil.which(b)',
  '  if fb: cmd=[fb,*args]; break',
  'if not cmd: sys.stderr.write("No audio player found (mpv/ffplay/afplay)"); sys.exit(3)',
  'kw={"stdin":subprocess.DEVNULL,"stdout":subprocess.DEVNULL,"stderr":subprocess.DEVNULL}',
  'if os.name!="nt": kw["start_new_session"]=True',
  'proc=subprocess.Popen(cmd,**kw)',
  'with open(pidfile,"w") as f: f.write(str(proc.pid))',
  'print(str(proc.pid))',
].join('\n');

const resolveBase = (appHome) => String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');
const mediaExtOf = (p) => {
  const m = /\.([a-z0-9]{1,8})(?:[?#].*)?$/i.exec(String(p || ''));
  return m ? m[1].toLowerCase() : 'bin';
};

export const audioPidFile = (appHome) => `${resolveBase(appHome)}/data/chat-layout/audio-player.pid`;

export const stageMediaFileLocally = async ({ path, machine = null, appHome, exec, fsMod = fs, timeout = 45000, maxBytes = 134217728 }) => {
  const clean = normalizeFilePath(path);
  if (!clean) return { ok: false, error: '파일 경로가 비어 있습니다.' };
  if (!machine) return { ok: true, localPath: clean };
  const base = resolveBase(appHome);
  const cacheDir = `${base}/data/chat-layout/media-cache`;
  const absDst = `${cacheDir}/${fnvHash(`${machine}|${clean}`)}.${mediaExtOf(clean)}`;
  const cached = await fsMod?.stat?.(absDst).catch(() => null);
  if (cached?.isFile?.() && cached.size > 0) return { ok: true, localPath: absDst };
  await fsMod?.mkdir?.(cacheDir, { recursive: true }).catch(() => {});
  const res = await fetchRemoteImageToDisk({ exec, machine, remotePath: clean, absDst, appHomePath: base, timeout, maxBytes });
  if (res?.ok) return { ok: true, localPath: absDst };
  return { ok: false, error: '원격 미디어 파일을 불러오지 못했습니다.' };
};

export const ensureAudioMeta = (view, art, cx, { appHome, exec, checking }) => {
  if (!view || !art?.path || checking?.()) return null;
  const cache = view.audioMetaCache || (view.audioMetaCache = new Map());
  const key = `${art.machine || ''}|${art.path}`;
  const prev = cache.get(key);
  if (prev) return prev;
  if (cache.size >= 48) cache.delete(cache.keys().next().value);
  const entry = { status: 'loading', duration: 0, sampleRate: 0, channels: 0, codec: '', peaks: [], localPath: '' };
  cache.set(key, entry);
  cx?.spawn?.(async (nextCx) => {
    try {
      const staged = await stageMediaFileLocally({ path: art.path, machine: art.machine || null, appHome, exec });
      if (!staged.ok) {
        cache.set(key, { ...entry, status: 'error', error: staged.error });
        nextCx?.notify?.();
        return;
      }
      const res = await execPythonProbe({ exec, source: AUDIO_META_PY, args: [staged.localPath], machine: null, timeout: 12000, appHomePath: resolveBase(appHome) });
      const parsed = res?.stdout ? JSON.parse(res.stdout) : null;
      if (parsed && !parsed.error) {
        cache.set(key, { status: 'ready', ...parsed, localPath: staged.localPath });
      } else {
        cache.set(key, { ...entry, status: 'ready', localPath: staged.localPath });
      }
    } catch {
      cache.set(key, { ...entry, status: 'error', error: '오디오 정보를 읽지 못했습니다.' });
    }
    nextCx?.notify?.();
  });
  return entry;
};

export const stopInlineAudio = (view, cx, { appHome, exec }) => {
  if (view) view.playingAudioKey = '';
  const pidPath = audioPidFile(appHome);
  cx?.spawn?.(async (nextCx) => {
    await execPythonProbe({ exec, source: AUDIO_PLAY_PY, args: ['stop', pidPath], machine: null, timeout: 5000, appHomePath: resolveBase(appHome) }).catch(() => {});
    nextCx?.notify?.();
  });
  cx?.notify?.();
};

export const toggleInlineAudio = (view, art, cx, { appHome, exec, notify, checking }) => {
  if (!view || !art?.path || checking?.()) return;
  const key = `${art.machine || ''}|${art.path}`;
  if (view.playingAudioKey === key) {
    stopInlineAudio(view, cx, { appHome, exec });
    return;
  }
  const pidPath = audioPidFile(appHome);
  view.playingAudioKey = key;
  cx?.notify?.();
  cx?.spawn?.(async (nextCx) => {
    const staged = await stageMediaFileLocally({ path: art.path, machine: art.machine || null, appHome, exec });
    if (!staged.ok) {
      if (view.playingAudioKey === key) view.playingAudioKey = '';
      notify?.({ level: 'error', title: '오디오 재생 실패', body: staged.error });
      nextCx?.notify?.();
      return;
    }
    const res = await execPythonProbe({ exec, source: AUDIO_PLAY_PY, args: ['play', pidPath, staged.localPath], machine: null, timeout: 8000, appHomePath: resolveBase(appHome) }).catch(() => null);
    if (!res || res.code !== 0) {
      if (view.playingAudioKey === key) view.playingAudioKey = '';
      notify?.({ level: 'error', title: '오디오 재생 불가', body: String(res?.stderr || 'mpv/ffplay/afplay를 찾을 수 없습니다.') });
    }
    nextCx?.notify?.();
  });
};

export const buildAudioPlayCmdPreview = (target) => ({ target: slashed(String(target || '')), hasScript: AUDIO_PLAY_PY.length > 0 });
