import * as fs from 'fs/promises';
import { stageMediaFileLocally } from './audio-player.js';
import { fnvHash } from './format.js';
import { execPythonProbe } from './py-transport.js';
import { fetchRemoteImageToDisk } from './remote-media.js';

const MODEL3D_META_PY = [
  'import json,os,struct,sys',
  'p=os.path.abspath(os.path.expanduser(sys.argv[1]))',
  'thumb_out=sys.argv[2] if len(sys.argv)>2 else ""',
  'if not os.path.isfile(p): print(json.dumps({"error":"missing"})); sys.exit(0)',
  'ext=os.path.splitext(p)[1].lower().lstrip(".")',
  'out={"ext":ext,"size":os.path.getsize(p),"meshes":0,"tris":0,"bones":0,"clips":0,"draco":False,"thumb":False}',
  'doc=None; bin_chunk=b""',
  'try:',
  ' if ext in ("glb","vrm"):',
  '  with open(p,"rb") as fp:',
  '   hdr=fp.read(12)',
  '   if len(hdr)==12 and hdr[:4]==b"glTF":',
  '    clen,ctype=struct.unpack("<II",fp.read(8))',
  '    if ctype==0x4E4F534A: doc=json.loads(fp.read(clen).decode("utf-8","ignore"))',
  '    rem=fp.read(8)',
  '    if len(rem)==8:',
  '     blen,btype=struct.unpack("<II",rem)',
  '     if btype==0x004E4942 and blen<=32*1024*1024: bin_chunk=fp.read(blen)',
  ' elif ext=="gltf":',
  '  with open(p,"r",encoding="utf-8",errors="ignore") as fp: doc=json.load(fp)',
  ' if isinstance(doc,dict):',
  '  meshes=doc.get("meshes") or []; accs=doc.get("accessors") or []',
  '  out["meshes"]=len(meshes); out["clips"]=len(doc.get("animations") or [])',
  '  out["bones"]=sum(len(s.get("joints") or []) for s in (doc.get("skins") or []) if isinstance(s,dict))',
  '  exts=set((doc.get("extensionsUsed") or [])+(doc.get("extensionsRequired") or []))',
  '  out["draco"]="KHR_draco_mesh_compression" in exts',
  '  tris=0',
  '  for m in meshes:',
  '   for pr in (m.get("primitives") or []):',
  '    idx=pr.get("indices")',
  '    if isinstance(idx,int) and 0<=idx<len(accs): tris+=int(accs[idx].get("count") or 0)//3',
  '    else:',
  '     pos=(pr.get("attributes") or {}).get("POSITION")',
  '     if isinstance(pos,int) and 0<=pos<len(accs): tris+=int(accs[pos].get("count") or 0)//3',
  '  out["tris"]=tris',
  '  if thumb_out and bin_chunk:',
  '   bvs=doc.get("bufferViews") or []',
  '   for im in (doc.get("images") or []):',
  '    bv_i=im.get("bufferView"); mt=str(im.get("mimeType") or "")',
  '    if isinstance(bv_i,int) and 0<=bv_i<len(bvs) and mt in ("image/png","image/jpeg"):',
  '     bv=bvs[bv_i]; off=int(bv.get("byteOffset") or 0); ln=int(bv.get("byteLength") or 0)',
  '     if ln>256 and off+ln<=len(bin_chunk):',
  '      os.makedirs(os.path.dirname(thumb_out),exist_ok=True)',
  '      with open(thumb_out,"wb") as tf: tf.write(bin_chunk[off:off+ln])',
  '      out["thumb"]=True; break',
  'except Exception: pass',
  'print(json.dumps(out))',
].join('\n');

const resolveBase = (appHome) => String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');

export const stageGltfSiblings = async ({ remotePath, localPath, machine, appHome, exec, fsMod = fs }) => {
  if (!machine || !String(localPath || '').toLowerCase().endsWith('.gltf')) return;
  try {
    const raw = await fsMod.readFile(localPath, 'utf8');
    const doc = JSON.parse(raw);
    const uris = new Set();
    for (const b of doc?.buffers || []) if (b?.uri) uris.add(String(b.uri));
    for (const im of doc?.images || []) if (im?.uri) uris.add(String(im.uri));
    const remDir = String(remotePath || '').replace(/\\/g, '/').replace(/\/[^/]*$/, '');
    const locDir = String(localPath || '').replace(/\\/g, '/').replace(/\/[^/]*$/, '');
    const base = resolveBase(appHome);
    for (const u of uris) {
      if (!u || u.startsWith('data:') || u.startsWith('http:') || u.startsWith('https:') || u.includes('..') || u.startsWith('/')) continue;
      const dst = `${locDir}/${u}`;
      const st = await fsMod.stat(dst).catch(() => null);
      if (st?.isFile?.() && st.size > 0) continue;
      await fsMod.mkdir(dst.replace(/\/[^/]*$/, ''), { recursive: true }).catch(() => {});
      await fetchRemoteImageToDisk({ exec, machine, remotePath: `${remDir}/${u}`, absDst: dst, appHomePath: base, timeout: 30000, maxBytes: 67108864 }).catch(() => {});
    }
  } catch {}
};

export const ensureModel3dMeta = (view, art, cx, { appHome, exec, checking }) => {
  if (!view || !art?.path || checking?.()) return null;
  const cache = view.model3dMetaCache || (view.model3dMetaCache = new Map());
  const key = `${art.machine || ''}|${art.path}`;
  const prev = cache.get(key);
  if (prev) return prev;
  if (cache.size >= 32) cache.delete(cache.keys().next().value);
  const entry = { status: 'loading', ext: '', meshes: 0, tris: 0, bones: 0, clips: 0, draco: false, thumbRel: '' };
  cache.set(key, entry);
  cx?.spawn?.(async (nextCx) => {
    try {
      const base = resolveBase(appHome);
      const staged = await stageMediaFileLocally({ path: art.path, machine: art.machine || null, appHome: base, exec });
      if (!staged.ok) {
        cache.set(key, { ...entry, status: 'error', error: staged.error });
        nextCx?.notify?.(); return;
      }
      const thumbRel = `data/chat-layout/media-cache/${fnvHash(key)}.thumb.png`;
      const thumbAbs = `${base}/${thumbRel}`;
      const res = await execPythonProbe({ exec, source: MODEL3D_META_PY, args: [staged.localPath, thumbAbs], machine: null, timeout: 10000, appHomePath: base });
      const parsed = res?.stdout ? JSON.parse(res.stdout) : null;
      if (parsed && !parsed.error) {
        cache.set(key, { status: 'ready', ...parsed, thumbRel: parsed.thumb ? thumbRel : '' });
      } else {
        cache.set(key, { ...entry, status: 'ready' });
      }
    } catch {
      cache.set(key, { ...entry, status: 'ready' });
    }
    nextCx?.notify?.();
  });
  return entry;
};
