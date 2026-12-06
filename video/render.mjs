// Renders the Oathbook demo video frame by frame from video/stage.html on the GPU.
//   node video/render.mjs --preview 3,12,25        stills at those seconds -> video/out/preview/
//   node video/render.mjs --full [--fps 30] [--scale 1.5]   every frame -> video/out/oathbook-demo-silent.mp4
//   node video/render.mjs --full --from 177 --to 219        one stretch only (for checking a scene)
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { serve } from './serve.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const FFMPEG = 'C:/Users/msaje/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.2-full_build/bin/ffmpeg.exe';
const fps = Number(arg('fps', 30));
const scale = Number(arg('scale', 1.5)); // supersampling: render larger, downscale in ffmpeg
const out = new URL('./out/', import.meta.url);
mkdirSync(new URL('./preview/', out), { recursive: true });

const server = await serve(4310);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu', '--enable-gpu-rasterization', '--disable-background-timer-throttling'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: scale });
page.on('pageerror', e => console.log('page error:', e.message));
page.on('console', m => { if (m.type() === 'error') console.log('console:', m.text()); });
await page.goto('http://127.0.0.1:4310/video/stage.html');
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000, polling: 250 }); // timed polling: the stage replaces requestAnimationFrame
await page.waitForTimeout(4000); // the model's shader warm-up runs on real time
const gpu = await page.evaluate(() => { const g = document.createElement('canvas').getContext('webgl2'); const d = g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
console.log('GPU:', gpu);
const { total } = await page.evaluate(() => window.__timeline);
const frame = async t => page.evaluate(x => window.__frame(x), t);

if (process.argv.includes('--preview')) {
  const times = arg('preview', '').split(',').map(Number);
  // the model and transitions depend on what came before: walk up to each time at a coarse step first
  let last = 0;
  for (const t of times.sort((a, b) => a - b)) {
    for (let x = last; x < t; x += 0.5) await frame(x);
    await frame(t); last = t;
    await page.screenshot({ path: new URL(`./preview/t${String(t).padStart(6, '0')}.png`, out).pathname.slice(1) });
    console.log('still', t);
  }
} else if (process.argv.includes('--full')) {
  const from = Number(arg('from', 0)), to = Math.min(total, Number(arg('to', total)));
  const name = arg('name', from === 0 && to === total ? 'oathbook-demo-silent' : `part-${from}-${to}`);
  const target = new URL(`./${name}.mp4`, out).pathname.slice(1);
  const ff = spawn(FFMPEG, ['-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-',
    '-vf', 'scale=1920:1080:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '15', '-tune', 'animation',
    '-movflags', '+faststart', target], { stdio: ['pipe', 'ignore', 'pipe'] });
  let ffErr = ''; ff.stderr.on('data', d => { ffErr = (ffErr + d).slice(-2000); });
  for (let x = Math.max(0, from - 20); x < from; x += 0.5) await frame(x); // settle state before a partial render
  const n = Math.round((to - from) * fps);
  const started = Date.now();
  for (let i = 0; i < n; i++) {
    await frame(from + i / fps);
    const jpg = await page.screenshot({ type: 'jpeg', quality: 93 });
    if (!ff.stdin.write(jpg)) await new Promise(r => ff.stdin.once('drain', r));
    if (i % (fps * 10) === 0) { const el = (Date.now() - started) / 1000; console.log(`frame ${i}/${n}  t=${(from + i / fps).toFixed(1)}s  ${(i / Math.max(el, 0.01)).toFixed(1)} fps render`); }
  }
  ff.stdin.end();
  const code = await new Promise(r => ff.on('close', r));
  if (code !== 0) { console.log(ffErr); throw Error(`ffmpeg exited ${code}`); }
  console.log('wrote', target, `in ${((Date.now() - started) / 60000).toFixed(1)} min`);
}
await browser.close();
server.close();
