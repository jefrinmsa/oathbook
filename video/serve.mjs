// Static server for the video composition: serves the repository root on 127.0.0.1:4310.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', woff2: 'font/woff2' };
export function serve(port = 4310) {
  return new Promise(resolve => {
    const server = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path.includes('..')) return res.writeHead(400).end();
      try {
        const body = await readFile(root + path.replace(/^\//, ''));
        res.writeHead(200, { 'content-type': types[path.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
      } catch { res.writeHead(404).end(); }
    }).listen(port, '127.0.0.1', () => resolve(server));
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { await serve(); console.log('video stage at http://127.0.0.1:4310/video/stage.html'); }
