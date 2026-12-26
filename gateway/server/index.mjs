import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGithubAuth } from './github-auth.mjs';
import { createHcBridge } from './hc-bridge.mjs';
import { attachPtyUpgrade } from './pty-ws.mjs';
import { createDeviceControlHub } from './device-control.mjs';
import { createRelayHub } from './relay-hub.mjs';
import { createRouter } from './routes.mjs';
import { createHostTrustStore, createTicketStore } from './security-tickets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4178);
const TOKEN = process.env.HERDR_MOBILE_TOKEN || process.env.HERDR_WEB_TOKEN || '';
const DATA_DIR = process.env.HERDR_MOBILE_DATA || path.join(ROOT, 'data');

export const startServer = ({ host = HOST, port = PORT, bridge = createHcBridge(), dataDir = DATA_DIR, authToken = TOKEN, githubAuth = null, relayHub = null, basePath = process.env.HERDR_BASE_PATH || '' } = {}) => {
  const ghAuth = githubAuth || createGithubAuth({ dataDir });
  const ticketStore = createTicketStore(60_000);
  const deviceControl = createDeviceControlHub();
  const hostTrustStore = createHostTrustStore(dataDir);
  const hub = relayHub || createRelayHub({ hostTrustStore });
  const router = createRouter({ bridge, dataDir, authToken, githubAuth: ghAuth, relayHub: hub, deviceControl, ticketStore, hostTrustStore, basePath });
  const server = http.createServer(router);
  attachPtyUpgrade(server, { dataDir, authToken, githubAuth: ghAuth, relayHub: hub, ticketStore, basePath });
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then((server) => {
    const addr = server.address();
    console.log(`herdr-chat-mobile gateway v0.2.4 listening on http://${addr.address}:${addr.port}`);
    console.log(`GitHub App setup: http://${addr.address}:${addr.port}/setup/github-app`);
    console.log(`Tip: expose privately over Tailscale with: tailscale serve --bg --https=${addr.port} http://127.0.0.1:${addr.port}`);
    const stop = () => server.close(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}
