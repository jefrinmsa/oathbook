// Builds each section's narration from hand-picked takes of the recording (video/voice/voiceover.wav), using the
// word timings in video/voice/parts/_transcript.txt: phrases are cut at pauses, long pauses are shortened to a
// natural 0.3 s, every cut is faded, the voice is lightly cleaned, and a section that would overrun its scene is
// eased by at most 8%. Writes video/voice/parts/<scene>.wav for mix.mjs.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FF = 'C:/Users/msaje/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.2-full_build/bin/ffmpeg.exe';
const FFP = FF.replace('ffmpeg.exe', 'ffprobe.exe');
const here = p => fileURLToPath(new URL(p, import.meta.url));
const words = readFileSync(here('./voice/parts/_transcript.txt'), 'utf8').trim().split(/\r?\n/).map(l => { const [s, w] = l.trim().split(/\s+/); return { s: Number(s), w }; });
// [scene, target seconds, [take ranges in the recording (seconds)]] — chosen by reading both takes.
// target = what the scene can hold: its length minus the cue offset and a short tail before the next scene.
const PLAN = [
  ['problem', 16.5 - 0.8 - 0.4, [[3.4, 17.6]]],
  ['title', 13.5 - 1.2 - 0.4, [[19.9, 30.4]]],
  ['why', 19.5 - 0.6 - 0.4, [[303.5, 323.8]]],
  ['how', 34 - 0.6 - 0.4, [[58.9, 93.6]]],
  ['ens', 45 - 0.8 - 0.4, [[365.0, 413.3]]],
  ['uniswap', 44 - 0.8 - 0.4, [[148.0, 194.8]]],
  ['demo', 55.5 - 0.6 - 0.4, [[489.0, 548.1]]],
  ['close', 12 - 0.8 - 0.4, [[554.4, 563.6]]],
];
const GAP = 0.26, BREAK = 0.35; // a pause longer than BREAK becomes GAP
const dur = f => Number(spawnSync(FFP, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout);
for (const [id, target, ranges] of PLAN) {
  // phrases inside the chosen ranges, split where the next word starts more than BREAK after the previous one
  const phrases = [];
  for (const [a, b] of ranges) {
    const ws = words.filter(w => w.s >= a && w.s <= b);
    let cur = null;
    for (let i = 0; i < ws.length; i++) {
      if (!cur || ws[i].s - ws[i - 1].s > BREAK + 0.45) { if (cur) phrases.push(cur); cur = { s: ws[i].s, last: ws[i].s }; }
      cur.last = ws[i].s;
    }
    if (cur) phrases.push(cur);
    // a phrase ends shortly after its last word starts, never past the range or into the next phrase
    phrases.forEach((p, k) => { const next = phrases[k + 1]; p.e = Math.min(b, p.last + 0.8, next ? next.s - 0.05 : b); p.s = Math.max(a, p.s - 0.1); });
  }
  // Generous window, then trim back to where the voice really stops (and starts), keeping 60 ms of air: whole final
  // words, no dead air. Fades go on after the trim.
  const trim = 'silenceremove=start_periods=1:start_threshold=-36dB:start_silence=0.06';
  const parts = phrases.map((p, k) => `[0:a]atrim=${p.s.toFixed(3)}:${p.e.toFixed(3)},asetpts=PTS-STARTPTS,${trim},areverse,${trim},areverse,afade=t=in:d=0.02,areverse,afade=t=in:d=0.05,areverse[p${k}]`);
  const gaps = phrases.slice(1).map((_, k) => `anullsrc=r=48000:cl=mono,atrim=0:${GAP}[g${k}]`);
  const order = phrases.map((_, k) => `[p${k}]` + (k < phrases.length - 1 ? `[g${k}]` : '')).join('');
  const out = here(`./voice/parts/${id}.wav`);
  const filter = [...parts, ...gaps].join(';') + `;${order}concat=n=${phrases.length * 2 - 1}:v=0:a=1,highpass=f=80,afftdn=nf=-28,apad=pad_dur=0.2[out]`;
  const run = spawnSync(FF, ['-v', 'error', '-y', '-i', here('./voice/voiceover.wav'), '-filter_complex', filter, '-map', '[out]', '-ar', '48000', '-ac', '1', out], { encoding: 'utf8' });
  if (run.status !== 0) throw Error(`${id}: ${run.stderr}`);
  let d = dur(out);
  const limit = target;
  let note = '';
  if (d > limit) {
    const tempo = Math.min(1.10, d / limit);
    const tmp = out.replace('.wav', '_t.wav');
    spawnSync(FF, ['-v', 'error', '-y', '-i', out, '-af', `atempo=${tempo.toFixed(4)}`, tmp]);
    spawnSync('cmd', ['/c', 'move', '/y', tmp.replace(/\//g, '\\'), out.replace(/\//g, '\\')]);
    d = dur(out); note = ` (eased ${((tempo - 1) * 100).toFixed(1)}%)`;
  }
  console.log(`${id.padEnd(8)} ${phrases.length} phrases  ${d.toFixed(1)} s / target ${target} s  ${d <= limit + 0.05 ? 'ok' : 'LONG'}${note}`);
}
