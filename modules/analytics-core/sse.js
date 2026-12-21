export const openSseStream = (
  req,
  res,
  { heartbeatMs = 15_000, maxLifetimeMs = 30 * 60 * 1000, retryMs = 5000 } = {}
) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(`retry: ${retryMs}\n\n`);

  const closeHandlers = [];
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(lifetime);
    for (const handler of closeHandlers) {
      try {
        handler();
      } catch (error) {
        console.error('[analytics-server][sse] Close handler failed:', error.message);
      }
    }
  };

  const write = (chunk) => {
    if (closed) return;
    try {
      res.write(chunk);
    } catch {
      cleanup();
    }
  };

  const heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs);
  const lifetime = setTimeout(() => close(), maxLifetimeMs);

  const close = () => {
    if (closed) return;
    cleanup();
    try {
      res.end();
    } catch {
      // Already closed by the client.
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  res.on('finish', cleanup);

  return {
    send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    close,
    onClose: (handler) => closeHandlers.push(handler),
    isClosed: () => closed,
  };
};
