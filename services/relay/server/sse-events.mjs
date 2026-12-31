import { buildCorsHeaders } from './auth-routes.mjs';

export const createLocalSseRegistry = () => {
  const clients = new Set();
  const register = ({ login = '', deviceId = '', close }) => {
    const entry = {
      login: String(login || '').trim().toLowerCase(),
      deviceId: String(deviceId || '').trim(),
      close,
    };
    clients.add(entry);
    return () => { clients.delete(entry); };
  };
  const disconnectByDevice = (login, deviceId) => {
    const wantLogin = String(login || '').trim().toLowerCase();
    const wantDev = String(deviceId || '').trim();
    if (!wantDev) return 0;
    let disconnected = 0;
    for (const c of [...clients]) {
      if (c.deviceId !== wantDev) continue;
      if (wantLogin && c.login && c.login !== wantLogin) continue;
      clients.delete(c);
      disconnected += 1;
      try { c.close?.('device_revoked'); } catch {}
    }
    return disconnected;
  };
  return { register, disconnectByDevice };
};

export const handleSseEvents = (req, res, bridge, { deviceControl = null, authUser = null, deviceId = '', authDeviceId = '', relayHub = null, localSseRegistry = null, canvasEvents = null } = {}) => {
  res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  let running = false, timer = null, lastSig = '', lastKeepalive = Date.now(), stopped = false;
  const controlDevId = String(deviceId || authUser?.id || '').trim();
  const revokeDevId = String(authDeviceId || authUser?.id || deviceId || '').trim();
  const loginKey = String(authUser?.login || '').trim().toLowerCase();
  const unsubDc = deviceControl && authUser?.login ? deviceControl.subscribe(authUser.login, controlDevId, (evt) => {
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(evt)}\n\n`);
  }) : null;
  const unsubCanvas = canvasEvents?.subscribe ? canvasEvents.subscribe((evt) => {
    const type = String(evt?.type || '');
    if (!stopped && !res.writableEnded && !res.destroyed && type.startsWith('canvas.')) {
      res.write(`event: ${type}\ndata: ${JSON.stringify(evt)}\n\n`);
    }
  }) : null;
  let unregisterHub = () => {};
  let unregisterLocal = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) { clearInterval(timer); timer = null; }
    if (unsubDc) unsubDc();
    if (unsubCanvas) unsubCanvas();
    unregisterHub();
    unregisterLocal();
  };
  const closeStream = (reason = '') => {
    stop();
    if (!res.writableEnded && !res.destroyed) {
      if (reason === 'device_revoked' || reason === 'account_revoked') {
        try {
          res.write(`event: revoked\ndata: ${JSON.stringify({ type: 'revoked', reason, ts: Date.now() })}\n\n`);
        } catch {}
      }
      try { res.end(); } catch {}
    }
  };
  if (relayHub?.registerClientSocket && loginKey && revokeDevId) {
    unregisterHub = relayHub.registerClientSocket(loginKey, {
      deviceId: revokeDevId,
      hostId: 'local',
      kind: 'sse',
      close: closeStream,
    });
  } else if (localSseRegistry?.register && revokeDevId) {
    unregisterLocal = localSseRegistry.register({ login: loginKey, deviceId: revokeDevId, close: closeStream });
  }
  const emit = async () => {
    if (stopped || running || res.writableEnded || res.destroyed || res.writableLength > 65536) return;
    running = true;
    try {
      const terminals = await bridge.listTerminals();
      if (stopped || res.writableEnded || res.destroyed) return;
      const blocked = terminals.filter((t) => t.isAgent && !t.isDoriInternal && t.status === 'blocked')
        .map((t) => ({ address: t.address, name: t.name, workspace: t.workspace }));
      const sig = `${terminals.length}|${terminals.map((t) => `${t.address}:${t.status || ''}:${t.name || ''}:${t.parent || ''}`).join(',')}`;
      const now = Date.now();
      if (sig !== lastSig) {
        lastSig = sig;
        lastKeepalive = now;
        res.write(`data: ${JSON.stringify({ type: 'state', count: terminals.length, blockedCount: blocked.length, blocked, ts: now })}\n\n`);
      } else if (now - lastKeepalive >= 15000) {
        lastKeepalive = now;
        res.write(': keepalive\n\n');
      }
    } catch {
      if (!stopped && !res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    } finally {
      running = false;
    }
  };
  emit();
  timer = setInterval(emit, 3000);
  req.on('close', stop);
  res.on('close', stop);
  res.on('error', stop);
  return undefined;
};
