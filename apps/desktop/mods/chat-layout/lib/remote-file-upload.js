export const REMOTE_PUT_BUG_RE = /invalid_request|names its params and its terminal|at most 64 keys/i;
export const isRemotePutProtocolError = (msg) => REMOTE_PUT_BUG_RE.test(String(msg || ''));

export const chunkHcKeys = (keys, max = 32) => {
  const list = Array.isArray(keys) ? keys.map((k) => String(k || '')).filter(Boolean) : [];
  const cap = Math.max(1, Number(max) || 32);
  const out = [];
  for (let i = 0; i < list.length; i += cap) out.push(list.slice(i, i + cap));
  return out;
};

export const sendHcKeysSafe = async (hcFn, address, keys, max = 32) => {
  const chunks = chunkHcKeys(keys, max);
  let last = { code: 0, stdout: '', stderr: '' };
  for (const ch of chunks) {
    last = await hcFn(['keys', address, ...ch]);
    if (last?.code !== 0) return last;
  }
  return last;
};

const PY_WRITE_CHUNK = [
  'import base64,os,sys,tempfile',
  'term,tag,mode,b64=sys.argv[1:5]',
  'd=os.path.join(tempfile.gettempdir(),"gild-uploads",term)',
  'os.makedirs(d,exist_ok=True)',
  'p=os.path.join(d,tag)',
  'open(p,mode).write(base64.b64decode(b64))',
  'sys.stdout.write(p)',
].join(';');

const safeUploadName = (filePath) => {
  const base = String(filePath || '').split(/[\\/]/).pop() || '';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'attachment.bin';
};

export const uploadFileToRemoteTerminal = async ({ hcFn, fsMod, address, filePath, parsePutPathFn }) => {
  const putRes = await hcFn(['put', '--json', address, filePath]);
  if (putRes?.code === 0) {
    return { ok: true, path: (parsePutPathFn ? parsePutPathFn(putRes.stdout) : '') || filePath };
  }
  const errMsg = String(putRes?.stderr || putRes?.stdout || `hc put exited with ${putRes?.code}`).trim();
  if (!isRemotePutProtocolError(errMsg) || !String(address || '').includes('/')) {
    return { ok: false, error: errMsg };
  }
  const slash = address.indexOf('/');
  const machine = address.slice(0, slash);
  const bareTerm = address.slice(slash + 1).replace(/[^a-zA-Z0-9._-]/g, '_') || 'term';
  let b64 = '';
  try {
    const raw = await fsMod.readFile(filePath);
    b64 = Buffer.isBuffer(raw) ? raw.toString('base64') : Buffer.from(raw).toString('base64');
  } catch (err) {
    return { ok: false, error: `로컬 첨부 읽기 실패: ${String(err?.message || err)}` };
  }
  const tag = `${Date.now()}-${safeUploadName(filePath)}`;
  const chunkSize = 24000;
  const chunks = [];
  for (let i = 0; i < b64.length; i += chunkSize) chunks.push(b64.slice(i, i + chunkSize));
  if (!chunks.length) chunks.push('');
  let pyBin = 'python3';
  let landedPath = '';
  for (let i = 0; i < chunks.length; i += 1) {
    const mode = i === 0 ? 'wb' : 'ab';
    let res = await hcFn(['exec', '--on', machine, '--', pyBin, '-B', '-c', PY_WRITE_CHUNK, bareTerm, tag, mode, chunks[i]]);
    if (i === 0 && res?.code !== 0 && pyBin === 'python3') {
      pyBin = 'python';
      res = await hcFn(['exec', '--on', machine, '--', pyBin, '-B', '-c', PY_WRITE_CHUNK, bareTerm, tag, mode, chunks[i]]);
    }
    if (res?.code !== 0) {
      return { ok: false, error: String(res?.stderr || res?.stdout || `remote upload failed (${res?.code})`).trim() };
    }
    if (i === chunks.length - 1) landedPath = String(res.stdout || '').trim();
  }
  return landedPath ? { ok: true, path: landedPath } : { ok: false, error: '원격 파일 경로를 확인할 수 없습니다.' };
};
