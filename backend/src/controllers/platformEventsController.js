import { subscribeToPlatformChanges } from '../utils/platformEvents.js';

export const streamPlatformEvents = (req, res) => {
  res.status(200);
  res.set({
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Content-Type': 'text/event-stream',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');

  const clientId = req.query.clientId;
  const unsubscribe = subscribeToPlatformChanges((change) => {
    if (clientId && change.clientId === clientId) return;
    res.write(`event: change\ndata: ${JSON.stringify(change)}\n\n`);
  });
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
  const close = () => {
    clearInterval(heartbeat);
    unsubscribe();
  };

  res.on('close', close);
};
