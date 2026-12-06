// Static server for the video composition: serves the repository root on 127.0.0.1:4310, with byte ranges for video.
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', woff2: 'font/woff2', mp4: 'video/mp4' };
export function serve(port = 4310) {
  return new Promise(resolve => {
    const server = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path.includes('..')) return res.writeHead(400).end();
      const file = root + path.replace(/^\//, '');
      const type = types[path.split('.').pop()] ?? 'application/octet-stream';
      try {
        if (type === 'video/mp4') {
          const { size } = await stat(file);
          const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
          if (m) {
            const start = m[1] ? Number(m[1]) : 0, end = m[2] ? Number(m[2]) : size - 1;
            res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
            return createReadStream(file, { start, end }).pipe(res);
          }
          res.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': size });
          return createReadStream(file).pipe(res);
        }
        const body = await readFile(file);
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
      } catch { res.writeHead(404).end(); }
    }).listen(port, '127.0.0.1', () => resolve(server));
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { await serve(); console.log('video stage at http://127.0.0.1:4310/video/stage.html'); }
