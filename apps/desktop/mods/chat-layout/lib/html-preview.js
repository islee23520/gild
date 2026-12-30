import * as fs from 'fs/promises';
import { decodeBase64, fnvHash, slashed } from './format.js';
import { HTML_CDP_RENDER_PY } from './html-cdp-py.js';
import { HTML_BUNDLE_PY, HTML_RENDER_PY } from './html-render-py.js';
import { normalizeFilePath } from './media.js';
import { buildPythonCandidates, execPythonProbe } from './py-transport.js';

export { HTML_BUNDLE_PY, HTML_CDP_RENDER_PY, HTML_RENDER_PY };

export const HTML_EXT_RE = /\.html?(?:[?#][^\s"'<>()]*)?$/i;
export const HTML_VIEWPORTS = {
  desktop: { key: 'desktop', width: 1280, height: 900, label: '1280' },
  mobile: { key: 'mobile', width: 390, height: 844, label: '390' },
};

const MAX_HTML_CACHE = 64;
const RENDER_TIMEOUT_MS = 22000;

export const isHtmlArt = (artOrPath) => {
  if (!artOrPath) return false;
  if (typeof artOrPath === 'string') return HTML_EXT_RE.test(artOrPath.trim());
  if (artOrPath.kind === 'html') return true;
  return HTML_EXT_RE.test(String(artOrPath.path || artOrPath.name || '').trim());
};

export const cleanHtmlPath = (rawPath, homeDir = '') => {
  let p = normalizeFilePath(String(rawPath || '').replace(/[?#].*$/, ''));
  if (!p) return '';
  if (p.startsWith('~/') && homeDir) {
    p = `${slashed(homeDir).replace(/\/+$/, '')}/${p.slice(2)}`;
  }
  return p;
};

export const resolveHtmlViewport = (viewport = 'desktop') =>
  (viewport === 'mobile' ? HTML_VIEWPORTS.mobile : HTML_VIEWPORTS.desktop);

export const htmlPreviewKey = (artOrPath, viewport = 'desktop', machine = null) => {
  const path = typeof artOrPath === 'string'
    ? cleanHtmlPath(artOrPath)
    : cleanHtmlPath(artOrPath?.path || '');
  const mach = machine ?? (typeof artOrPath === 'object' ? artOrPath?.machine : null) ?? '';
  const vp = resolveHtmlViewport(viewport).key;
  return `${mach || ''}|${path}|${vp}`;
};

const resolveAppHome = (appHome) =>
  String(typeof appHome === 'function' ? appHome() : (appHome || '')).replace(/[\\/]+$/, '');

export const htmlCachePaths = (appHome, key, width = 1280, rev = 0) => {
  const base = resolveAppHome(appHome);
  const hash = fnvHash(String(key || ''));
  const suffix = rev > 0 ? `-r${rev}` : '';
  const relPng = `data/chat-layout/html-cache/${hash}-${width}${suffix}.png`;
  const cacheDir = base ? `${base}/data/chat-layout/html-cache` : 'data/chat-layout/html-cache';
  const outPng = base ? `${base}/${relPng}` : relPng;
  const outHtml = `${cacheDir}/${hash}.html`;
  return { base, hash, cacheDir, relPng, outPng, outHtml };
};

export const toFileUrl = (absPath) => {
  const s = slashed(String(absPath || '').trim());
  if (!s) return '';
  if (/^file:\/\//i.test(s)) return s;
  const prefixed = /^[A-Za-z]:\//.test(s) ? `/${s}` : s;
  return `file://${encodeURI(prefixed).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
};

export const buildHtmlRenderCmd = ({ htmlPath, outPng, width = 1280, height = 900, appHomePath = '' }) => {
  const w = Math.max(240, Math.round(Number(width) || 1280));
  const h = Math.max(240, Math.round(Number(height) || 900));
  const candidates = buildPythonCandidates(null, appHomePath);
  const args = ['-B', '-X', 'utf8', '-c', HTML_RENDER_PY, String(htmlPath || ''), String(outPng || ''), String(w), String(h)];
  const [cmd, pre] = candidates[0];
  return { cmd, args: [...pre, ...args], rawArgs: args, candidates, width: w, height: h };
};

const formatRenderError = (stderr = '', code = 1) => {
  const raw = String(stderr || '').trim();
  if (code === 2 || raw.includes('NO_BROWSER')) {
    return 'Chrome/Chromium/Edge를 찾지 못해 HTML을 렌더링할 수 없습니다. 소스 모드로 확인하세요.';
  }
  if (code === 3 || raw.includes('HTML_NOT_FOUND')) {
    return 'HTML 파일을 찾을 수 없습니다.';
  }
  if (raw.includes('RENDER_TIMEOUT')) {
    return 'HTML 페이지 렌더링 시간이 초과되었습니다.';
  }
  return raw ? `HTML 렌더링 실패: ${raw.slice(0, 140)}` : 'HTML 페이지를 렌더링하지 못했습니다.';
};

const setCacheEntry = (cache, key, val) => {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_HTML_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, val);
  return val;
};

export const formatArtifactBodyText = (name, content, htmlMode = false) => {
  if (!content) return '';
  if (htmlMode || HTML_EXT_RE.test(String(name || ''))) return `\`\`\`html\n${content}\n\`\`\``;
  if (/\.json$/i.test(String(name || ''))) return `\`\`\`json\n${content}\n\`\`\``;
  return content;
};

const parseRemotePngOutput = (stdout) => {
  const raw = String(stdout || '');
  const idx = raw.indexOf('PNG_B64:');
  if (idx < 0) return null;
  const body = raw.slice(idx + 8);
  const nl = body.indexOf('\n');
  if (nl < 0) return null;
  const b64 = body.slice(nl + 1).trim();
  if (!b64) return null;
  const bytes = decodeBase64(b64);
  if (!bytes || bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return null;
  return bytes;
};

const parseRemoteBundleOutput = (stdout) => {
  const raw = String(stdout || '');
  const idx = raw.indexOf('HTML_B64:');
  if (idx < 0) return '';
  const bytes = decodeBase64(raw.slice(idx + 9).trim());
  if (!bytes || !bytes.length) return '';
  try { return new TextDecoder('utf-8').decode(bytes); } catch { return ''; }
};

export const buildHtmlCdpCmd = ({ htmlPath, outPng, width = 1280, height = 900, cacheDir = '', appHomePath = '' }) => {
  const w = Math.max(240, Math.round(Number(width) || 1280));
  const h = Math.max(240, Math.round(Number(height) || 900));
  const candidates = buildPythonCandidates(null, appHomePath);
  const rawArgs = ['-B', '-X', 'utf8', '-c', HTML_CDP_RENDER_PY, String(htmlPath || ''), String(outPng || ''), String(w), String(h), String(cacheDir || '')];
  const [cmd, pre] = candidates[0];
  return { cmd, args: [...pre, ...rawArgs], rawArgs, candidates, width: w, height: h };
};

export const ensureHtmlPreview = (
  view,
  art,
  { appHome, exec, cx, viewport = 'desktop', htmlContent = '', force = false, checking = null, homeDir = '', fs: fsMod = fs, allowImmediateRemote = false } = {},
) => {
  if (!view || !art?.path || !isHtmlArt(art)) return null;
  const cache = view.htmlPreviewCache || (view.htmlPreviewCache = new Map());
  const vp = resolveHtmlViewport(viewport);
  const machine = art.machine || null;
  const srcPath = cleanHtmlPath(art.path, homeDir);
  if (!srcPath) return null;
  const key = htmlPreviewKey(srcPath, vp.key, machine);
  const prev = cache.get(key);
  if (!force && prev) return prev;
  if (machine && !htmlContent && !allowImmediateRemote) {
    return { status: 'loading', rel: null, error: null, w: vp.width, h: vp.height, waitingContent: true, rev: prev?.rev || 0 };
  }
  const base = resolveAppHome(appHome);
  if (!base || !exec || !cx || checking?.()) return prev || null;
  const rev = force ? ((prev?.rev || 0) + 1) : (prev?.rev || 0);
  const { cacheDir, relPng, outPng, outHtml } = htmlCachePaths(base, key, vp.width, rev);
  const loadingEntry = setCacheEntry(cache, key, { status: 'loading', rel: prev?.rel || null, error: null, w: vp.width, h: vp.height, rev });

  const runRender = async (nextCx) => {
    const finishReady = () => { setCacheEntry(cache, key, { status: 'ready', rel: relPng, error: null, w: vp.width, h: vp.height, rev }); nextCx?.notify?.(); };
    const writeReady = async (bytes) => { await fsMod.mkdir(cacheDir, { recursive: true }); await fsMod.writeFile(outPng, bytes); finishReady(); };
    try {
      if (!force && fsMod?.stat) {
        const cachedSt = await fsMod.stat(outPng).catch(() => null);
        if (cachedSt && cachedSt.size > 24) {
          const fresh = machine ? (Date.now() - cachedSt.mtimeMs < 180000) : ((await fsMod.stat(srcPath).catch(() => null))?.mtimeMs ?? 0) <= cachedSt.mtimeMs;
          if (fresh) { finishReady(); return; }
        }
      }
      let targetHtml = srcPath;
      if (machine) {
        const bRes = await execPythonProbe({ exec, source: HTML_BUNDLE_PY, args: [srcPath], machine, timeout: 10000, appHomePath: base }).catch(() => null);
        const directPng = bRes?.code === 0 ? parseRemotePngOutput(bRes.stdout) : null;
        if (directPng) { await writeReady(directPng); return; }
        const bundled = bRes?.code === 0 ? parseRemoteBundleOutput(bRes.stdout) : '';
        if (bundled || htmlContent) {
          await fsMod.mkdir(cacheDir, { recursive: true });
          await fsMod.writeFile(outHtml, bundled || String(htmlContent), 'utf8');
          targetHtml = outHtml;
        } else {
          const rRes = await execPythonProbe({ exec, source: HTML_RENDER_PY, args: [srcPath, '-', String(vp.width), String(vp.height)], machine, timeout: RENDER_TIMEOUT_MS, appHomePath: base }).catch(() => null);
          const pngBytes = rRes?.code === 0 ? parseRemotePngOutput(rRes.stdout) : null;
          if (pngBytes) { await writeReady(pngBytes); return; }
        }
      }
      let lastRes = null;
      for (const spec of [buildHtmlCdpCmd({ htmlPath: targetHtml, outPng, width: vp.width, height: vp.height, cacheDir, appHomePath: base }), buildHtmlRenderCmd({ htmlPath: targetHtml, outPng, width: vp.width, height: vp.height, appHomePath: base })]) {
        for (const [py, pre] of spec.candidates) {
          const res = await exec(py, [...pre, ...spec.rawArgs], { timeout: RENDER_TIMEOUT_MS }).catch(() => null);
          if (!res) continue;
          lastRes = res;
          if (res.code === 0) { finishReady(); return; }
          if (res.code === 2 || res.code === 3 || res.code === 4) break;
        }
        if (lastRes && (lastRes.code === 2 || lastRes.code === 3)) break;
      }
      setCacheEntry(cache, key, { status: 'error', rel: null, error: formatRenderError(lastRes?.stderr, lastRes?.code), w: vp.width, h: vp.height, rev });
    } catch (err) {
      setCacheEntry(cache, key, { status: 'error', rel: null, error: formatRenderError(err?.message || String(err), 1), w: vp.width, h: vp.height, rev });
    } finally {
      nextCx?.notify?.();
    }
  };

  if (cx.spawn) cx.spawn(runRender);
  else runRender(cx);
  return loadingEntry;
};

export const openHtmlInBrowser = (
  rawPath,
  cx,
  { appHome, machine = null, htmlContent = '', homeDir = '', exec = null, fs: fsMod = fs } = {},
) => {
  const cleaned = cleanHtmlPath(rawPath, homeDir);
  if (!cleaned) return false;
  if (!machine) {
    const url = toFileUrl(cleaned);
    if (url) cx?.open_url?.(url);
    return Boolean(url);
  }
  const base = resolveAppHome(appHome);
  if (!base || (!htmlContent && !exec)) return false;
  const { cacheDir, outHtml } = htmlCachePaths(base, htmlPreviewKey(cleaned, 'desktop', machine), 1280, 0);
  const stageAndOpen = async () => {
    let body = String(htmlContent || '');
    if (exec) {
      const bRes = await execPythonProbe({ exec, source: HTML_BUNDLE_PY, args: [cleaned], machine, timeout: 12000, appHomePath: base }).catch(() => null);
      const bundled = bRes?.code === 0 ? parseRemoteBundleOutput(bRes.stdout) : '';
      if (bundled) body = bundled;
    }
    await fsMod.mkdir(cacheDir, { recursive: true });
    await fsMod.writeFile(outHtml, body, 'utf8');
    const url = toFileUrl(outHtml);
    if (url) cx?.open_url?.(url);
    return url;
  };
  if (cx?.spawn) {
    cx.spawn(async () => { await stageAndOpen().catch(() => {}); });
    return true;
  }
  return stageAndOpen();
};
