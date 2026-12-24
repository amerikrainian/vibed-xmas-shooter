/**
 * Vite plugin, development server only: inspect and drive the game in the open browser tab over HTTP.
 *   GET  /dev/state   screen, match view, connection status, draw calls
 *   GET  /dev/log     screen reader announcements and page errors
 *   POST /dev/eval    body = a JavaScript expression; `arena` is the debug hook
 *   POST /dev/key     body = key code, for example KeyW, optionally ":" and milliseconds to hold
 * Only answers requests from this machine that do not come from another website.
 */
export function devBridge() {
  return {
    name: 'arena-dev-bridge',
    apply: 'serve',
    configureServer(server) {
      const waiting = new Map();
      let next = 1;
      server.ws.on('arena:answer', ({ id, out }) => { waiting.get(id)?.(out); });
      const ask = (path, body) => new Promise((ok) => {
        const id = next++;
        const timer = setTimeout(() => { waiting.delete(id); ok('{"error":"no answer: open the game in a browser tab and keep it visible"}'); }, 5000);
        waiting.set(id, (out) => { clearTimeout(timer); waiting.delete(id); ok(out); });
        server.ws.send('arena:ask', { id, path, body });
      });
      server.middlewares.use('/dev', (req, res, nextHandler) => {
        const path = (req.url ?? '').split('?')[0];
        if (!['/state', '/log', '/eval', '/key'].includes(path)) { nextHandler(); return; }
        const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
        const host = (req.headers.host ?? '').replace(/:\d+$/, '');
        if (!local || req.headers.origin || !['localhost', '127.0.0.1', '[::1]'].includes(host)) { res.statusCode = 403; res.end(); return; }
        if ((path === '/eval' || path === '/key') && req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', async () => {
          let answer;
          if (path === '/key') {
            const [code, ms = '50'] = body.trim().split(':');
            const send = (type) => ask('/eval', `window.dispatchEvent(new KeyboardEvent('${type}', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(code)}, bubbles: true, cancelable: true }))`);
            await send('keydown');
            await new Promise((ok) => setTimeout(ok, Math.min(10000, Number(ms) || 50)));
            answer = await send('keyup');
          } else answer = await ask(path, body);
          res.setHeader('content-type', 'application/json');
          res.end(`${answer}\n`);
        });
      });
    },
  };
}
