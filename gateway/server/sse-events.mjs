import { buildCorsHeaders } from './auth-routes.mjs';

export const handleSseEvents = (req, res, bridge, { deviceControl = null, authUser = null, deviceId = '' } = {}) => {
  res.writeHead(200, { ...buildCorsHeaders(req), 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  let running = false, timer = null, lastSig = '', lastKeepalive = Date.now();
  const unsubDc = deviceControl && authUser?.login ? deviceControl.subscribe(authUser.login, deviceId, (evt) => {
    if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(evt)}

`);
  }) : null;
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } if (unsubDc) unsubDc(); };
  const emit = async () => {
    if (running || res.writableEnded || res.destroyed || res.writableLength > 65536) return;
    running = true;
    try {
      const terminals = await bridge.listTerminals();
      if (res.writableEnded || res.destroyed) return;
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
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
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
