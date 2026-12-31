import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BINS = ['brave-browser', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'chrome', 'msedge'];

const existing = (list) => list.find((p) => {
  try { return Boolean(p && fs.statSync(p).isFile()); } catch { return false; }
}) || null;

export const findChromium = () => {
  const fixed = [];
  if (process.platform === 'darwin') {
    for (const rel of [
      'Brave Browser.app/Contents/MacOS/Brave Browser',
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Chromium.app/Contents/MacOS/Chromium',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]) fixed.push(path.join('/Applications', rel), path.join(os.homedir(), 'Applications', rel));
  } else if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const rels = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe', 'Chromium\\Application\\chrome.exe'];
    for (const root of roots) for (const rel of rels) fixed.push(path.join(root, rel));
  } else {
    fixed.push('/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/brave-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium');
  }
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const fromPath = dirs.flatMap((d) => BINS.flatMap((b) => exts.map((e) => path.join(d, b + e))));
  return existing([...fixed, ...fromPath]);
};

const removeDir = (dir) => {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }, 600).unref?.();
  }
};

export const launchViewerWindow = ({ url, title = 'Gild Remote View', width = 1360, height = 860 } = {}) => {
  const bin = findChromium();
  const w = Math.max(480, Math.round(Number(width) || 1360));
  const h = Math.max(360, Math.round(Number(height) || 860));
  let profileDir = null;
  let proc = null;
  if (bin) {
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gild-rv-'));
    const args = [
      `--app=${url}`, `--window-size=${w},${h}`, '--new-window', `--user-data-dir=${profileDir}`,
      '--no-first-run', '--no-default-browser-check', '--ozone-platform-hint=auto',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    ];
    proc = spawn(bin, args, { stdio: 'ignore', env: { ...process.env, GILD_RV_TITLE: String(title || '') } });
  } else if (process.platform === 'darwin') proc = spawn('open', [url], { stdio: 'ignore' });
  else if (process.platform === 'win32') proc = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' });
  else proc = spawn('xdg-open', [url], { stdio: 'ignore' });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (proc && !proc.killed && proc.exitCode === null) { try { proc.kill('SIGTERM'); } catch {} }
    removeDir(profileDir);
  };
  proc?.unref?.();
  return { proc, profileDir, browser: bin ? path.basename(bin) : 'system', cleanup };
};
