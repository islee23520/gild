const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const bootCache = new Map();
const binCache = new Map();
const remoteStageCache = new Map();
const MAX_INLINE_BOOT = 24000;
const CHUNK_B64_LEN = 12000;
const CACHE_MISS_CODE = 79;

const fnvHashHex = (str) => {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b1;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}_${str.length.toString(16)}`;
};

const utf8Bytes = (str) => {
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    const cp = str.codePointAt(i);
    if (cp > 0xffff) i += 1;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return out;
};

const toBase64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 3) {
    const a = u8[i];
    const b = i + 1 < u8.length ? u8[i + 1] : 0;
    const c = i + 2 < u8.length ? u8[i + 2] : 0;
    s += B64[a >> 2]
      + B64[((a & 3) << 4) | (b >> 4)]
      + (i + 1 < u8.length ? B64[((b & 15) << 2) | (c >> 6)] : '=')
      + (i + 2 < u8.length ? B64[c & 63] : '=');
  }
  return s;
};

const lzwEncodeVar = (bytes) => {
  const dict = new Map();
  for (let i = 0; i < 256; i += 1) dict.set(String.fromCharCode(i), i);
  let next = 256;
  let width = 9;
  let acc = 0;
  let bits = 0;
  let count = 0;
  let w = '';
  const out = [];
  const emit = (code) => {
    if (next > (1 << width) && width < 14) width += 1;
    acc |= code << bits;
    bits += width;
    while (bits >= 8) {
      out.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
    }
    count += 1;
  };
  for (let i = 0; i < bytes.length; i += 1) {
    const ch = String.fromCharCode(bytes[i]);
    const wc = w + ch;
    if (dict.has(wc)) {
      w = wc;
    } else {
      emit(dict.get(w));
      if (next < 16384) { dict.set(wc, next); next += 1; }
      w = ch;
    }
  }
  if (w) emit(dict.get(w));
  if (bits > 0) out.push(acc & 255);
  return { bytes: new Uint8Array(out), count };
};

export const isWindowsTarget = (machine, appHomePath = '') =>
  machine ? /(?:^|[-_.])win(?:dows|\d*|$)/i.test(String(machine)) : /^[A-Za-z]:|^\\\\/.test(String(appHomePath || ''));

export const encodeRemotePyBootstrap = (source) => {
  const src = String(source || '');
  if (!src) return '';
  if (bootCache.has(src)) {
    const hit = bootCache.get(src);
    bootCache.delete(src);
    bootCache.set(src, hit);
    return hit;
  }
  const bytes = utf8Bytes(src);
  const rawB64 = toBase64(bytes);
  let boot;
  if (rawB64.length <= 12000) {
    boot = `import base64;exec(compile(base64.b64decode('${rawB64}').decode('utf-8'),'<probe>','exec'))`;
  } else {
    const { bytes: packed, count } = lzwEncodeVar(bytes);
    const lzwB64 = toBase64(packed);
    boot = `import base64;b=base64.b64decode('${lzwB64}');p=a=r=0;bw=9\ndef rd():\n global p,a,r\n while r<bw:a|=b[p]<<r;p+=1;r+=8\n v=a&((1<<bw)-1);a>>=bw;r-=bw;return v\nd={i:bytes([i]) for i in range(256)};n=256;w=d[rd()];o=[w]\nfor _ in range(${count - 1}):\n if n>=(1<<bw) and bw<14:bw+=1\n k=rd();e=d[k] if k in d else w+w[:1];o.append(e)\n if n<16384:d[n]=w+e[:1];n+=1\n w=e\nexec(compile(b''.join(o).decode('utf-8'),'<probe>','exec'))`;
  }
  if (bootCache.size >= 48) bootCache.delete(bootCache.keys().next().value);
  bootCache.set(src, boot);
  return boot;
};

export const buildPythonCandidates = (machine, appHomePath = '', cachedKey = '') => {
  const base = isWindowsTarget(machine, appHomePath)
    ? [['python', []], ['py', ['-3']], ['python3', []]]
    : [['python3', []], ['python', []]];
  if (!cachedKey) return base;
  const hit = base.find(([cmd, pre]) => `${cmd}|${pre.join(',')}` === cachedKey);
  if (!hit) return base;
  return [hit, ...base.filter((x) => x !== hit)];
};

export const providerDir = (appHomePath) =>
  `${String(typeof appHomePath === 'function' ? appHomePath() : (appHomePath || '')).replace(/[\\/]+$/, '')}/mods/chat-layout/providers`;

export const parseProbeJson = (stdout) => {
  const raw = String(stdout || '').trim();
  if (!raw || raw === 'null') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
};

const runCachedScriptCode = (tag) =>
  `import os,runpy,sys,tempfile;p=os.path.join(tempfile.gettempdir(),'hcl-p','${tag}.py');sys.exit(${CACHE_MISS_CODE}) if not os.path.isfile(p) else (sys.argv.__setitem__(0,p),runpy.run_path(p,run_name='__main__'))`;

const stageRemoteScript = async ({ exec, cmd, pre, machine, tag, source, deadline }) => {
  const key = `${machine}:${tag}`;
  if (remoteStageCache.has(key)) return remoteStageCache.get(key);
  const job = (async () => {
    const b64 = toBase64(utf8Bytes(source));
    const tmpTag = `${tag}_${Math.floor(Math.random() * 1e6).toString(36)}`;
    for (let i = 0; i < b64.length; i += CHUNK_B64_LEN) {
      const rem = deadline - Date.now();
      if (rem <= 0) return false;
      const chunk = b64.slice(i, i + CHUNK_B64_LEN);
      const isLast = i + CHUNK_B64_LEN >= b64.length;
      const mode = i === 0 ? 'wb' : 'ab';
      const fin = isLast ? `;os.replace(t,os.path.join(d,'${tag}.py'))` : '';
      const py = `import base64,os,tempfile;d=os.path.join(tempfile.gettempdir(),'hcl-p');os.makedirs(d,exist_ok=True);t=os.path.join(d,'${tmpTag}.tmp');open(t,'${mode}').write(base64.b64decode('${chunk}'))${fin}`;
      const r = await exec(cmd, [...pre, '-B', '-X', 'utf8', '-c', py], { on: machine, timeout: rem }).catch(() => null);
      if (r?.code !== 0) return false;
    }
    return true;
  })();
  remoteStageCache.set(key, job);
  const ok = await job;
  if (!ok) remoteStageCache.delete(key);
  return ok;
};

export const execPythonProbe = async ({ exec, scriptPath = '', source = '', args = [], machine = null, timeout = 10000, appHomePath = '' }) => {
  const mk = machine || '__local__';
  const useLocalFile = !machine && Boolean(scriptPath);
  if (!useLocalFile && !source) return null;
  const useRemoteCache = Boolean(machine && !useLocalFile && (isWindowsTarget(machine, appHomePath) || source.length > 9000));
  const boot = (useLocalFile || useRemoteCache) ? '' : encodeRemotePyBootstrap(source);
  const tag = useRemoteCache ? fnvHashHex(source) : '';
  const tailArgs = useLocalFile ? [scriptPath, ...args] : ['-c', useRemoteCache ? runCachedScriptCode(tag) : boot, ...args];
  const deadline = Date.now() + timeout;
  const candidates = buildPythonCandidates(machine, appHomePath, binCache.get(mk) || '');
  for (const [cmd, pre] of candidates) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const opts = machine ? { on: machine, timeout: remaining } : { timeout: remaining };
    let res = await exec(cmd, [...pre, '-B', '-X', 'utf8', ...tailArgs], opts).catch(() => null);
    if (useRemoteCache && res?.code === CACHE_MISS_CODE) {
      const staged = await stageRemoteScript({ exec, cmd, pre, machine, tag, source, deadline });
      const rem2 = deadline - Date.now();
      if (staged && rem2 > 0) {
        res = await exec(cmd, [...pre, '-B', '-X', 'utf8', ...tailArgs], { on: machine, timeout: rem2 }).catch(() => null);
      }
    }
    if (res?.code === 0) {
      binCache.set(mk, `${cmd}|${pre.join(',')}`);
      return res;
    }
  }
  return null;
};
