import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGithubAuth } from './github-auth.mjs';
import { createHcBridge } from './hc-bridge.mjs';
import { attachPtyUpgrade } from './pty-ws.mjs';
import { attachRemoteViewWsUpgrade } from './rv-ws.mjs';
import { attachVoiceLiveUpgrade } from './voice-live-ws.mjs';
import { createDeviceControlHub } from './device-control.mjs';
import { createCanvasEventBus, createCanvasStore } from './canvas-store.mjs';
import { createRelayHub } from './relay-hub.mjs';
import { createRouter } from './routes.mjs';
import { createSaasGuard } from './saas-guard.mjs';
import { createSaasStore } from './saas-store.mjs';
import { createHostTrustStore, createTicketStore } from './security-tickets.mjs';
import { APP_VERSION } from './site-routes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4178);
const TOKEN = process.env.HERDR_MOBILE_TOKEN || process.env.HERDR_WEB_TOKEN || '';
const DATA_DIR = process.env.HERDR_MOBILE_DATA || path.join(ROOT, 'data');

const PRIMARY_RELAY_PREFIX = '/gild-relay';
const LEGACY_RELAY_PREFIX = '/gonow-relay'; // legacy route alias

const rewriteLegacyRelayAlias = (req, basePath) => {
  const rawUrl = String(req?.url || '/');
  if (
    rawUrl === LEGACY_RELAY_PREFIX ||
    rawUrl.startsWith(`${LEGACY_RELAY_PREFIX}/`) ||
    rawUrl.startsWith(`${LEGACY_RELAY_PREFIX}?`)
  ) {
    const suffix = rawUrl.slice(LEGACY_RELAY_PREFIX.length);
    req.url = `${basePath || ''}${suffix}` || '/';
  } else if (
    !basePath &&
    (rawUrl === PRIMARY_RELAY_PREFIX ||
      rawUrl.startsWith(`${PRIMARY_RELAY_PREFIX}/`) ||
      rawUrl.startsWith(`${PRIMARY_RELAY_PREFIX}?`))
  ) {
    req.url = rawUrl.slice(PRIMARY_RELAY_PREFIX.length) || '/';
  }
};

export const startServer = ({ host = HOST, port = PORT, bridge = createHcBridge(), dataDir = DATA_DIR, authToken = TOKEN, githubAuth = null, relayHub = null, saasGuard = null, saasStore = null, basePath = process.env.HERDR_BASE_PATH || '', canvasStore = null, canvasEvents = null, canvasAllowedRoots = null } = {}) => {
  const normBase = String(basePath || '').trim().replace(/\/+$/, '');
  const effBase = normBase ? (normBase.startsWith('/') ? normBase : `/${normBase}`) : '';
  const guard = saasGuard || createSaasGuard();
  const store = saasStore !== undefined && saasStore !== null ? saasStore : createSaasStore(dataDir);
  const ghAuth = githubAuth || createGithubAuth({ dataDir, saasStore: store, saasRelayOnly: guard.saasRelayOnly });
  const ticketStore = createTicketStore(60_000);
  const deviceControl = createDeviceControlHub();
  const hostTrustStore = createHostTrustStore(dataDir, { saasStore: store });
  const hub = relayHub || createRelayHub({ hostTrustStore, saasGuard: guard });
  const cEvents = canvasEvents || canvasStore?.events || createCanvasEventBus();
  const cStore = canvasStore || createCanvasStore({
    eventBus: cEvents,
    ...(canvasAllowedRoots ? { allowedRoots: canvasAllowedRoots } : {}),
  });
  const router = createRouter({ bridge, dataDir, authToken, githubAuth: ghAuth, relayHub: hub, deviceControl, ticketStore, hostTrustStore, saasGuard: guard, saasStore: store, basePath: effBase, canvasStore: cStore, canvasEvents: cEvents, canvasAllowedRoots });
  const server = http.createServer((req, res) => {
    rewriteLegacyRelayAlias(req, effBase);
    return router(req, res);
  });
  attachPtyUpgrade(server, { dataDir, authToken, githubAuth: ghAuth, relayHub: hub, ticketStore, saasGuard: guard, basePath: effBase });
  attachRemoteViewWsUpgrade(server, { dataDir, authToken, githubAuth: ghAuth, ticketStore, basePath: effBase });
  attachVoiceLiveUpgrade(server, { dataDir, authToken, githubAuth: ghAuth, ticketStore, saasGuard: guard, bridge, canvasStore: cStore, canvasEvents: cEvents, basePath: effBase });
  server.prependListener('upgrade', (req) => rewriteLegacyRelayAlias(req, effBase));
  server.on('close', () => { if (!saasStore && store) store.close(); });
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
};

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isDirectRun) {
  startServer().then((server) => {
    const addr = server.address();
    console.log(`gild relay gateway v${APP_VERSION} listening on http://${addr.address}:${addr.port}`);
    console.log(`GitHub App setup: http://${addr.address}:${addr.port}/setup/github-app`);
    const stop = () => server.close(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}
