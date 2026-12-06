// Lays the narration under the picture: each scene's line starts at its cue (scene start + offset).
//   node video/mix.mjs                 scratch voice (video/out/vo/*.wav, Windows TTS) -> video/out/oathbook-demo-scratch-voice.mp4
//   node video/mix.mjs --voice DIR     your recordings, one file per scene named <scene>.wav (or .mp3/.m4a) -> oathbook-demo-final.mp4
// Also writes video/out/cue-sheet.md with the timings to record against.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FF = 'C:/Users/msaje/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-8.1.2-full_build/bin/ffmpeg.exe';
const here = p => fileURLToPath(new URL(p, import.meta.url));
// Same timing as the stage: video/cues.json (written from the fitted narration).
const SCENES = JSON.parse(readFileSync(here('./cues.json'), 'utf8')).scenes.map(({ id, dur, vo, len }) => ({ id, dur, vo, len }));
let acc = 0; for (const s of SCENES) { s.start = acc; acc += s.dur; }
const TOTAL = acc;
const script = JSON.parse(readFileSync(here('./voiceover.json'), 'utf8')).scenes;
const mmss = x => `${Math.floor(x / 60)}:${(x % 60).toFixed(1).padStart(4, '0')}`;

const cue = ['# Voice-over cue sheet', '', `Total length ${mmss(TOTAL)}. Record each scene as its own take. Start speaking at the cue; aim to finish within the target.`, '',
  '| # | Scene | Picture | Start speaking | Target length | Line |', '|---|---|---|---|---|---|',
  ...SCENES.map((s, i) => `| ${i + 1} | ${script[i].title} | ${mmss(s.start)}–${mmss(s.start + s.dur)} | ${mmss(s.start + s.vo)} | ≤ ${s.len.toFixed(0)} s | ${script[i].text} |`)];
writeFileSync(here('./out/cue-sheet.md'), cue.join('\n') + '\n');

const dirArg = process.argv.indexOf('--voice');
const dir = dirArg > 0 ? process.argv[dirArg + 1] : here('./out/vo');
const final = dirArg > 0;
const files = SCENES.map(s => ['wav', 'mp3', 'm4a'].map(e => `${dir}/${s.id}.${e}`).find(existsSync));
const missing = SCENES.filter((s, i) => !files[i]).map(s => s.id);
if (missing.length) throw Error(`missing narration for: ${missing.join(', ')}`);
const video = here('./out/oathbook-demo-silent.mp4');
if (!existsSync(video)) throw Error('render the picture first: node video/render.mjs --full');
const inputs = files.flatMap(f => ['-i', f]);
const chains = SCENES.map((s, i) => `[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round((s.start + s.vo) * 1000)}|${Math.round((s.start + s.vo) * 1000)}[v${i}]`);
// --music: a soft, slowly moving pad far under the voice (synthesised here, so no licensing), so a pause between two
// sections is never dead air. It fades in over 2 s and out over the last 3 s.
const music = process.argv.includes('--music');
const tone = (f, a, r, ph) => `${a}*sin(2*PI*${f}*t)*(0.65+0.35*sin(2*PI*${r}*t+${ph}))`;
const pad = [tone(110, 0.20, 0.031, 0), tone(110.4, 0.14, 0.023, 2), tone(164.81, 0.13, 0.041, 1), tone(220, 0.10, 0.037, 3), tone(261.63, 0.07, 0.029, 4.5),
  tone(329.63, 0.05, 0.047, 5), tone(392, 0.03, 0.053, 0.7)].join('+');
const bed = music ? `;aevalsrc='${pad}':s=48000:d=${TOTAL},lowpass=f=900,aecho=0.8:0.6:90|170:0.35|0.22,volume=-12dB,afade=t=in:d=2,afade=t=out:st=${TOTAL - 3}:d=3,aformat=channel_layouts=stereo[bed]` : '';
const filter = `${chains.join(';')}${bed};${SCENES.map((_, i) => `[v${i}]`).join('')}amix=inputs=${SCENES.length}:normalize=0,apad,atrim=0:${TOTAL}[voice];` +
  (music ? `[voice][bed]amix=inputs=2:normalize=0,` : `[voice]`) + `loudnorm=I=-16:TP=-1.5:LRA=11[a]`;
const nameArg = process.argv.indexOf('--name');
const out = here(`./out/${nameArg > 0 ? process.argv[nameArg + 1] : final ? 'oathbook-demo-final' : 'oathbook-demo-scratch-voice'}.mp4`);
const run = spawnSync(FF, ['-y', '-i', video, ...inputs, '-filter_complex', filter, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', out], { encoding: 'utf8' });
if (run.status !== 0) { console.log(run.stderr.slice(-2000)); throw Error('ffmpeg failed'); }
console.log('wrote', out, 'and video/out/cue-sheet.md');
