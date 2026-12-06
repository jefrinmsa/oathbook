// Oathbook demo video: every frame is a pure function of time t (seconds). The renderer calls window.__frame(t).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mountOathModel } from '/dashboard/dist/hero3d.js';

const W = 1920, H = 1080;
// The beats below were authored against this design timing ([dur, vo, len]: scene length, when the line starts, how
// long it runs). video/cues.json (written from the recorded narration) gives each scene its real length and a map from
// design time to real time, so every on-screen beat still lands on its words.
const DESIGN = { problem: [14.5, 0.8, 12.3], title: [13, 1.2, 8.9], why: [17.5, 0.6, 16.0], how: [31, 0.6, 30.4],
  ens: [42.5, 0.8, 41.0], uniswap: [38, 0.8, 37.1], demo: [44, 0.6, 42.7], close: [12.5, 0.8, 8.9] };
const CUES = await (await fetch(new URL('./cues.json', import.meta.url))).json();
export const SCENES = CUES.scenes.map(c => ({ id: c.id, dur: c.dur, vo: c.vo, len: c.len, map: c.map, design: DESIGN[c.id] }));
let acc = 0;
for (const s of SCENES) { s.start = acc; acc += s.dur; }
export const TOTAL = acc;
window.__timeline = { scenes: SCENES, total: TOTAL };

// ---------------------------------------------------------------- math
const clamp01 = x => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
const eOut = t => 1 - Math.pow(1 - clamp01(t), 3);
const eInOut = t => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const eBack = t => { t = clamp01(t); const c1 = 1.4, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
const span = (t, a, b) => clamp01((t - a) / (b - a));
/** Opacity for something shown from a (fading in over `fi`) until b (fading out over `fo`). */
const vis = (t, a, b = 1e9, fi = 0.5, fo = 0.4) => Math.min(span(t, a, a + fi), 1 - span(t, b - fo, b));
/** Time inside a scene for a fraction of its voice line: beats follow the words. */
// design time -> real time (piecewise linear through the cue map)
const TW = (s, x) => { const m = s.map; for (let i = 1; i < m.length; i++) if (x <= m[i][0] || i === m.length - 1) { const [a0, b0] = m[i - 1], [a1, b1] = m[i]; return b0 + (x - a0) * (b1 - b0) / ((a1 - a0) || 1); } };
const at = (s, f) => TW(s, s.design[1] + f * s.design[2]);

// ---------------------------------------------------------------- renderer, light, environment
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(W, H, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setClearColor(0x000000, 0);
const pmrem = new THREE.PMREMGenerator(renderer);
const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(30, W / H, 0.1, 200);
const world = new THREE.Scene();
world.environment = envTex;
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-5, 9, 7);
const rim = new THREE.DirectionalLight(0xdfe6ff, 1.2); rim.position.set(6, 3, -5);
world.add(key, rim, new THREE.HemisphereLight(0xffffff, 0xcfd3dd, 0.55));

// ---------------------------------------------------------------- materials
const C = { paper: 0xf1f0eb, ink: 0x101113, blue: 0x2f48e6, blueLight: 0x8ea0ff, green: 0x1d7a4a, red: 0xc0392b, amber: 0xd08a1e, grey: 0x9aa0ad };
const M = {
  chrome: new THREE.MeshStandardMaterial({ color: 0xe6e8ee, metalness: 1, roughness: 0.12 }),
  steel: new THREE.MeshStandardMaterial({ color: 0xb9bec8, metalness: 1, roughness: 0.28 }),
  gold: new THREE.MeshStandardMaterial({ color: 0xe8cf8f, metalness: 1, roughness: 0.2 }),
  white: new THREE.MeshPhysicalMaterial({ color: 0xf7f7f4, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.15 }),
  ink: new THREE.MeshPhysicalMaterial({ color: 0x17181b, roughness: 0.4, clearcoat: 0.6 }),
  blue: new THREE.MeshPhysicalMaterial({ color: C.blue, roughness: 0.15, clearcoat: 1, emissive: 0x0a1fb8, emissiveIntensity: 0.35 }),
  blueGlow: new THREE.MeshBasicMaterial({ color: 0x4f66ff }),
  red: new THREE.MeshPhysicalMaterial({ color: 0xb4241a, roughness: 0.25, metalness: 0.2, clearcoat: 1, emissive: 0x5a0a05, emissiveIntensity: 0.6 }),
  amber: new THREE.MeshPhysicalMaterial({ color: C.amber, roughness: 0.2, clearcoat: 1, emissive: 0x4a2a00, emissiveIntensity: 0.3 }),
  green: new THREE.MeshPhysicalMaterial({ color: 0x23a35f, roughness: 0.2, clearcoat: 1, emissive: 0x05401c, emissiveIntensity: 0.4 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0xeef2ff, roughness: 0.05, transparent: true, opacity: 0.22, depthWrite: false, specularIntensity: 0.6, envMapIntensity: 0.6 }),
  glassBlue: new THREE.MeshPhysicalMaterial({ color: 0x9fb0ff, roughness: 0.08, transparent: true, opacity: 0.35, depthWrite: false, envMapIntensity: 0.8 }),
  rail: new THREE.MeshStandardMaterial({ color: 0xd9d7d0, metalness: 0.2, roughness: 0.6 }),
};

// ---------------------------------------------------------------- canvas textures (site typography)
function tex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.userData.draw = draw; t.userData.g = g;
  return t;
}
function redraw(t, ...args) { const g = t.userData.g; g.clearRect(0, 0, g.canvas.width, g.canvas.height); t.userData.draw(g, g.canvas.width, g.canvas.height, ...args); t.needsUpdate = true; }
const font = (weight, size, family) => `${weight} ${size}px ${family === 'serif' ? '"Newsreader"' : family === 'mono' ? '"IBM Plex Mono"' : '"Inter"'}`;
function textPlane(text, { w = 4, h = 0.6, px = 120, family = 'sans', weight = 500, color = '#101113', bg = null, align = 'center', pad = 0 } = {}) {
  const cw = Math.round(px * w / h * 1.0), ch = px;
  const t = tex(Math.max(64, Math.round(cw * 1.6)), Math.round(ch * 1.6), (g, gw, gh) => {
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, gw, gh); }
    g.fillStyle = color; g.font = font(weight, Math.round(gh * 0.62), family); g.textBaseline = 'middle'; g.textAlign = align;
    g.fillText(text, align === 'center' ? gw / 2 : align === 'left' ? pad * gw : gw - pad * gw, gh / 2);
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false }));
  return m;
}
/** A rounded slab with a printed face: ENS name plates, plan cards, record panels. */
function plate({ w = 3, h = 1.6, d = 0.18, color = 0xffffff, draw, px = 360 }) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 4, Math.min(0.08, d * 0.45)),
    new THREE.MeshPhysicalMaterial({ color, roughness: 0.38, clearcoat: 0.8, clearcoatRoughness: 0.2 }));
  g.add(body);
  if (draw) {
    const t = tex(Math.round(px * w / h), px, draw);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.96, h * 0.92), new THREE.MeshBasicMaterial({ map: t, transparent: true, toneMapped: false }));
    face.position.z = d / 2 + 0.002; g.add(face); g.userData.tex = t;
  }
  return g;
}
const shadowTex = tex(256, 256, (g, w, h) => { const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); r.addColorStop(0, 'rgba(16,17,19,0.38)'); r.addColorStop(1, 'rgba(16,17,19,0)'); g.fillStyle = r; g.fillRect(0, 0, w, h); });
function contactShadow(size = 3, opacity = 0.8) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity }));
  m.rotation.x = -Math.PI / 2; return m;
}
function coin() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.09, 64), M.gold); body.rotation.x = Math.PI / 2; g.add(body);
  const rimM = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.022, 12, 64), M.chrome); g.add(rimM);
  return g;
}
function agentCube(color = M.blue) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new RoundedBoxGeometry(1, 1, 1, 5, 0.16), M.white));
  const core = new THREE.Mesh(new RoundedBoxGeometry(0.5, 0.5, 0.5, 4, 0.1), color); core.position.z = 0.3; g.add(core);
  return g;
}
function glowCube(mat = M.blue, s = 0.34) { return new THREE.Mesh(new RoundedBoxGeometry(s, s, s, 4, s * 0.18), mat); }
function bot() {
  const g = new THREE.Group();
  const b = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0), M.red); g.add(b);
  const eye = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff6b5a })); eye.position.set(0, 0.04, 0.27); g.add(eye);
  return g;
}
function ringMesh(radius, tube, mat) { return new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 24, 160), mat); }
function poolCore() {
  const g = new THREE.Group();
  [[1.5, 0.05, M.chrome], [1.15, 0.035, M.steel]].forEach(([r, tb, m]) => { const ring = ringMesh(r, tb, m); ring.rotation.x = Math.PI / 2; g.add(ring); });
  const liquid = new THREE.Mesh(new THREE.CylinderGeometry(1.45, 1.45, 0.22, 96, 1, true), M.glassBlue); g.add(liquid);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1.45, 96), new THREE.MeshPhysicalMaterial({ color: 0x5a6cf0, roughness: 0.1, transparent: true, opacity: 0.55, clearcoat: 1 })); disc.rotation.x = -Math.PI / 2; disc.position.y = 0.11; g.add(disc);
  return g;
}
function line(points, color = C.blue, opacity = 1) {
  const geo = new THREE.BufferGeometry().setFromPoints(points);
  return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
}
function tube(curve, r = 0.025, mat = M.steel) { return new THREE.Mesh(new THREE.TubeGeometry(curve, 64, r, 10, false), mat); }
const arc = (a, b, h) => new THREE.QuadraticBezierCurve3(a, new THREE.Vector3((a.x + b.x) / 2, Math.max(a.y, b.y) + h, (a.z + b.z) / 2), b);
function setOpacity(obj, o) {
  obj.traverse(m => { if (m.material) { const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) { if (mat.userData.baseOpacity === undefined) { mat.userData.baseOpacity = mat.opacity; mat.userData.baseTransparent = mat.transparent; }
      mat.transparent = o < 1 || mat.userData.baseTransparent; mat.opacity = mat.userData.baseOpacity * o; } } });
  obj.visible = o > 0.001;
}
// Each scene owns its materials when it fades, so clone shared ones per object that fades.
function own(obj) { obj.traverse(m => { if (m.material) m.material = Array.isArray(m.material) ? m.material.map(x => x.clone()) : m.material.clone(); }); return obj; }

// ---------------------------------------------------------------- DOM overlay
const ui = document.getElementById('ui');
function el(html, style = {}, cls = 'abs') {
  const d = document.createElement('div'); d.className = cls; d.innerHTML = html; Object.assign(d.style, style); d.style.opacity = '0'; ui.append(d); return d;
}
function show(d, o, dy = 0, extra = '') { d.style.opacity = String(o); d.style.transform = `translate3d(0, ${(1 - o) * dy}px, 0) ${extra}`; d.style.visibility = o > 0.001 ? 'visible' : 'hidden'; }
const chrome = el(`<div class="wordmark">OATHBOOK</div><div style="display:flex;gap:18px;align-items:center"><div class="sponsor" id="sponsor"></div><div class="chapter"><b id="chapN">01</b><span id="chapT"></span></div></div>`, {}, 'chrome');
const chapN = chrome.querySelector('#chapN'), chapT = chrome.querySelector('#chapT'), sponsor = chrome.querySelector('#sponsor');
const bg = document.getElementById('bg');

// ---------------------------------------------------------------- scene registry
const scenes = {};
function scene(id, build) { const s = SCENES.find(x => x.id === id); const group = new THREE.Group(); group.visible = false; world.add(group); scenes[id] = { ...s, group, ...build(group, s) }; }

// ================================================================ 1. THE PROBLEM (dark)
scene('problem', (g, s) => {
  const pool = poolCore(); pool.position.set(2.6, -0.6, 0); g.add(pool);
  const poolShadow = contactShadow(5, 0.5); poolShadow.position.set(2.6, -0.75, 0); g.add(poolShadow);
  const poolLabel = textPlane('UNISWAP POOL', { w: 2.6, h: 0.28, family: 'mono', color: '#c9cbd2', weight: 500 }); poolLabel.position.set(2.6, -1.3, 1.2); g.add(poolLabel);
  const agent = agentCube(); agent.position.set(-4.2, 0.2, 0); agent.scale.setScalar(1.1); g.add(agent);
  const agentLabel = textPlane('AI AGENT', { w: 1.8, h: 0.28, family: 'mono', color: '#c9cbd2' }); agentLabel.position.set(-4.2, -0.95, 0.6); g.add(agentLabel);
  const order = own(glowCube(M.blue, 0.38)); g.add(order);
  const orderPath = arc(new THREE.Vector3(-3.5, 0.4, 0.3), new THREE.Vector3(2.6, -0.3, 0), 2.6);
  const trail = tube(orderPath, 0.012, new THREE.MeshBasicMaterial({ color: 0x4f66ff, transparent: true, opacity: 0.0 })); g.add(trail);
  const bots = [0, 1, 2].map(i => { const b = bot(); g.add(b); return b; });
  const botPaths = [0, 1, 2].map(i => arc(new THREE.Vector3(5 + i * 0.4, 3.2 - i * 0.3, -1.5 + i), new THREE.Vector3(2.6 + (i - 1) * 0.5, -0.3, 0.2), 0.4));
  const scan = line([new THREE.Vector3(), new THREE.Vector3()], 0xff5a48, 0); g.add(scan);
  // price bars: the pool's price climbs as bots buy first
  const bars = [0, 1, 2, 3].map(i => { const m = new THREE.Mesh(new RoundedBoxGeometry(0.3, 1, 0.3, 3, 0.06), i < 3 ? M.red : M.blue); m.position.set(4.2 + i * 0.4, -0.7, -0.6); g.add(m); return m; });
  const caps = [
    el(`<div class="h2">AI agents trade<br>on their own.</div>`, { left: '96px', top: '790px', width: '1100px' }),
    el(`<div class="h2">On a public chain,<br>every order is a <em>signal</em>.</div>`, { left: '96px', top: '790px', width: '1200px' }),
    el(`<div class="h2">Bots copy it, jump ahead,<br>and make it <span style="color:#ff7a6a">pay more</span>.</div>`, { left: '96px', top: '790px', width: '1300px' }),
  ];
  const worse = el(`<div class="label" style="color:#ff9a8c">A copier front-running a trade that moves a thin pool ~2%</div><div class="metric" style="color:#fff">+138 bps <span class="source sim" style="vertical-align:middle">Sim</span></div><div class="small">profit taken from the agent, measured in a controlled run</div>`, { right: '96px', top: '170px', width: '620px', textAlign: 'right' });
  return {
    dark: true,
    update(t) {
      camera.position.set(lerp(-0.6, 0.4, t / s.dur), lerp(2.2, 1.6, t / s.dur), lerp(15, 12.5, eInOut(t / s.dur)));
      camera.lookAt(0.2, 0, 0);
      agent.rotation.set(Math.sin(t * 0.6) * 0.08, 0.5 + Math.sin(t * 0.4) * 0.1, 0);
      pool.rotation.y = t * 0.15;
      const fo = span(t, TW(s, 3.0), TW(s, 11.5)); // the order travels slowly
      order.position.copy(orderPath.getPoint(eInOut(fo))); order.rotation.set(t * 1.2, t * 0.9, 0);
      setOpacity(order, t > TW(s, 2.6) && fo < 0.995 ? 1 : 0);
      trail.material.opacity = 0.45 * vis(t, TW(s, 3), TW(s, 12.5));
      // bots wake up, scan, then dive in ahead of the order
      bots.forEach((b, i) => {
        const appear = span(t, TW(s, 4.4 + i * 0.2), TW(s, 5.2 + i * 0.2));
        const dive = eInOut(span(t, TW(s, 6.6 + i * 0.15), TW(s, 8.6 + i * 0.15)));
        const p = botPaths[i].getPoint(dive);
        b.position.copy(p); b.position.y += (1 - dive) * Math.sin(t * 3 + i) * 0.12;
        b.rotation.set(t * 2 + i, t * 1.4, 0); b.scale.setScalar(appear * (1 - span(t, TW(s, 8.6 + i * 0.15), TW(s, 9.0 + i * 0.15)) * 0.6));
        b.visible = appear > 0;
      });
      const scanO = vis(t, TW(s, 5.4), TW(s, 7.0), 0.2, 0.3) * (0.6 + 0.4 * Math.sin(t * 40));
      scan.geometry.setFromPoints([bots[1].position, order.position]); scan.material.opacity = scanO;
      bars.forEach((m, i) => { const grow = i < 3 ? eOut(span(t, TW(s, 8.2 + i * 0.25), TW(s, 9.0 + i * 0.25))) : eOut(span(t, TW(s, 11.3), TW(s, 12.0))); const hgt = 0.3 + (i < 3 ? (i + 1) * 0.3 : 1.15) * grow; m.scale.y = Math.max(0.01, hgt); m.position.y = -0.7 + hgt / 2; m.visible = grow > 0.01; });
      show(caps[0], vis(t, at(s, 0.0), at(s, 0.24)), 24);
      show(caps[1], vis(t, at(s, 0.26), at(s, 0.5)), 24);
      show(caps[2], vis(t, at(s, 0.52), s.dur - 0.3), 24);
      show(worse, vis(t, TW(s, 9.4), s.dur - 0.3), 16);
    },
  };
});

// ================================================================ 2. TITLE (dark → paper, the live model assembles)
const modelCanvas = document.getElementById('model');
const model = mountOathModel(modelCanvas, { mode: 'intro' });
model.setSwaps([...Array(7)].map((_, i) => ({ lane: 'oath', block: i })).concat([...Array(7)].map((_, i) => ({ lane: 'normal', block: i })),
  [...Array(2)].map((_, i) => ({ lane: 'frontrun', block: i })), [{ lane: 'breaker', block: 0 }]));
let modelStaged = false;
function driveModel(tm) {
  if (!modelStaged && tm >= 0) { modelStaged = true; }
  window.__vt = Math.max(0, tm) * 1000;
  if (tm > 0.3 && !driveModel.b) { driveModel.b = 1; model.stage('block', true); }
  if (tm > 0.9 && !driveModel.p) { driveModel.p = 1; model.stage('price', true); }
  if (tm > 1.6 && !driveModel.e) { driveModel.e = 1; model.stage('ens', true); }
  if (tm > 2.4 && !driveModel.a) { driveModel.a = 1; model.stage('activity', true); }
  window.__flushRaf();
}
scene('title', (g, s) => {
  const word = el(`<div style="font:400 150px/1 var(--serif);letter-spacing:.02em;color:#f4f3ee">OATHBOOK</div>`, { left: '0', right: '0', top: '742px', textAlign: 'center' });
  const tag = el(`<div style="font:400 50px/1.1 var(--serif);color:#f4f3ee">Swear your <em>trade</em>. Keep your word.</div>`, { left: '0', right: '0', top: '905px', textAlign: 'center' });
  const sub = el(`<div class="label" style="color:#a8aebb;letter-spacing:.18em">Sunshine trading for AI agents &nbsp;·&nbsp; Uniswap v4 &nbsp;·&nbsp; ENSv2</div>`, { left: '0', right: '0', top: '990px', textAlign: 'center' });
  return {
    dark: true, model: true,
    update(t) {
      driveModel(t);
      const lift = eInOut(span(t, TW(s, 8.2), TW(s, 10.5)));
      modelCanvas.style.transform = `translateY(${-lift * 150}px) scale(${1 - lift * 0.22})`;
      show(word, vis(t, TW(s, 8.6), s.dur - 0.2, 0.9), 30);
      show(tag, vis(t, TW(s, 9.4), s.dur - 0.2, 0.9), 24);
      show(sub, vis(t, TW(s, 10.4), s.dur - 0.2, 0.9), 16);
    },
  };
});

// ================================================================ 3. WHY OATHBOOK (paper)
scene('why', (g, s) => {
  const rail = new THREE.Mesh(new RoundedBoxGeometry(10, 0.12, 0.5, 3, 0.05), M.rail); rail.position.set(1.2, -1.6, 0); g.add(rail);
  for (let i = 0; i <= 10; i++) { const tick = new THREE.Mesh(new THREE.BoxGeometry(0.03, i % 5 === 0 ? 0.3 : 0.16, 0.03), M.steel); tick.position.set(-3.8 + i, -1.45, 0.24); g.add(tick); }
  const windowBox = own(new THREE.Mesh(new RoundedBoxGeometry(3.2, 2.6, 1.2, 3, 0.06), M.glassBlue)); windowBox.position.set(3.7, -0.25, 0); g.add(windowBox);
  const winLabel = textPlane('TRADING WINDOW', { w: 2.6, h: 0.26, family: 'mono', color: '#2f48e6' }); winLabel.position.set(3.7, 1.35, 0.62); g.add(winLabel);
  const card = plate({ w: 3.0, h: 1.9, d: 0.16, draw: (c, w, h) => {
    c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); c.fillStyle = '#2f48e6'; c.fillRect(0, 0, w, 14);
    c.fillStyle = '#6b6d72'; c.font = font(500, 34, 'mono'); c.fillText('PLAN · IN ENS', 34, 70);
    c.fillStyle = '#101113'; c.font = font(400, 64, 'serif'); c.fillText('Sell 20 oUSD', 34, 160);
    c.font = font(400, 34, 'sans'); c.fillStyle = '#2b2d31'; c.fillText('worst price: 3% below Chainlink', 34, 232); c.fillText('window: 13:30 – 13:40', 34, 290);
    c.fillStyle = '#1d7a4a'; c.font = font(600, 34, 'mono'); c.fillText('BOND POSTED ✓', 34, 356);
  } });
  card.position.set(-1.7, 0, 0); g.add(card);
  const bricks = [0, 1, 2, 3, 4, 5].map(i => { const b = own(new THREE.Mesh(new RoundedBoxGeometry(0.9, 0.42, 0.9, 3, 0.06), M.glassBlue)); g.add(b); return b; });
  const honest = own(glowCube(M.blue, 0.42)); g.add(honest);
  const cheat = own(glowCube(M.red, 0.42)); g.add(cheat);
  const head = el(`<div class="label blue" style="margin-bottom:18px">Sunshine trading · Admati &amp; Pfleiderer, 1991</div><div class="h2">Announce first.<br><em>Then</em> trade.</div>`, { left: '96px', top: '180px', width: '900px' });
  const pts = [
    el(`<div class="body"><b style="color:#2f48e6">Liquidity prepares</b> instead of running away.</div>`, { left: '96px', top: '800px', width: '900px' }),
    el(`<div class="body"><b style="color:#1d7a4a">Honest agents pay less.</b></div>`, { left: '96px', top: '860px', width: '760px' }),
    el(`<div class="body"><b style="color:#c0392b">Cheaters pay more.</b></div>`, { left: '96px', top: '915px', width: '760px' }),
  ];
  const less = el(`<div class="pill" style="border-color:#1d7a4a;color:#1d7a4a">Oath lane · pays less</div>`, { left: '1180px', top: '860px' });
  const more = el(`<div class="pill" style="border-color:#c0392b;color:#c0392b">Copier · pays 0.60%</div>`, { left: '1180px', top: '915px' });
  return {
    update(t) {
      camera.position.set(lerp(1.4, 0.8, t / s.dur), 1.6, lerp(15, 14.2, eInOut(t / s.dur))); camera.lookAt(lerp(1.4, 0.8, t / s.dur), -0.6, 0);
      const drop = eBack(span(t, 0.8, 2.0));
      card.position.y = lerp(4, -0.45, drop); card.rotation.set((1 - drop) * 0.6, 0.18 + Math.sin(t * 0.5) * 0.04, (1 - drop) * -0.2); setOpacity(card, span(t, 0.8, 1.2));
      setOpacity(windowBox, 0.9 * vis(t, 1.6, 1e9, 0.8)); winLabel.material.opacity = vis(t, 2, 1e9, 0.8);
      bricks.forEach((b, i) => { const k = eOut(span(t, at(s, 0.18) + i * 0.25, at(s, 0.18) + i * 0.25 + 1.1)); const row = i % 3, col = Math.floor(i / 3);
        b.position.set(lerp(8, 2.85 + row * 0.85, k), lerp(3, -1.3 + col * 0.46, k), lerp(-2, 0, k)); setOpacity(b, 0.9 * k); });
      const go = eInOut(span(t, at(s, 0.5), at(s, 0.62)));
      honest.position.set(lerp(-0.2, 3.7, go), -0.9 + Math.sin(go * Math.PI) * 0.6, 0.3); honest.rotation.set(t * 1.3, t, 0); setOpacity(honest, vis(t, at(s, 0.48), 1e9, 0.3));
      const c = span(t, at(s, 0.74), at(s, 0.9));
      cheat.position.set(lerp(7.6, 5.5, eOut(Math.min(1, c * 1.6))) + (c > 0.62 ? (c - 0.62) * 4 : 0), -0.9 + (c > 0.62 ? (c - 0.62) * 2 : 0), 0.3); cheat.rotation.set(t * 2, t * 1.5, 0); setOpacity(cheat, vis(t, at(s, 0.72), 1e9, 0.3));
      show(head, vis(t, 0.3, s.dur - 0.3), 24);
      show(pts[0], vis(t, at(s, 0.16), s.dur - 0.3), 16);
      show(pts[1], vis(t, at(s, 0.6), s.dur - 0.3), 16);
      show(pts[2], vis(t, at(s, 0.82), s.dur - 0.3), 16);
      show(less, vis(t, at(s, 0.62), s.dur - 0.3), 12);
      show(more, vis(t, at(s, 0.88), s.dur - 0.3), 12);
    },
  };
});

// ================================================================ 4. HOW IT WORKS (four stations)
scene('how', (g, s) => {
  const X = [-21, -7, 7, 21];
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 20), new THREE.MeshStandardMaterial({ color: C.paper, roughness: 1 })); floor.rotation.x = -Math.PI / 2; floor.position.y = -1.6; 
  // 1 · the ENS name and its plan record
  let typed = 0;
  const name = plate({ w: 3.6, h: 2.2, d: 0.2, draw: (c, w, h, p = 0) => {
    c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); c.fillStyle = '#2f48e6'; c.fillRect(0, 0, w, 12);
    c.fillStyle = '#101113'; c.font = font(500, 46, 'mono'); c.fillText('treasury.oathbook-agents.eth', 30, 76);
    c.fillStyle = '#6b6d72'; c.font = font(500, 30, 'mono'); c.fillText('oath.plan', 30, 150);
    const rows = ['size  20 oUSD', 'side  sell oUSD for oWETH', 'worst 3% below Chainlink', 'window 13:30 – 13:40'];
    c.fillStyle = '#101113'; c.font = font(400, 36, 'mono');
    rows.forEach((r, i) => { const n = Math.floor(clamp01(p * rows.length - i) * r.length); c.fillText(r.slice(0, n), 30, 210 + i * 56); });
    c.fillStyle = '#e4e8fd'; c.fillRect(30, 440, w - 60, 2);
  } });
  name.position.set(X[0], 0.2, 0); g.add(name);
  const s1 = contactShadow(4.5, 0.6); s1.position.set(X[0], -1.58, 0.2); g.add(s1);
  // 2 · the bond vault
  const vault = own(new THREE.Mesh(new RoundedBoxGeometry(2.2, 1.9, 2.2, 4, 0.12), M.glass)); vault.position.set(X[1], -0.6, 0); g.add(vault);
  const vaultBase = new THREE.Mesh(new RoundedBoxGeometry(2.4, 0.18, 2.4, 3, 0.05), M.steel); vaultBase.position.set(X[1], -1.55, 0); g.add(vaultBase);
  const coins = [0, 1, 2, 3, 4].map(() => { const c = coin(); c.rotation.x = Math.PI / 2; g.add(c); return c; });
  const bondLabel = textPlane('BOND · 2% OF THE TRADE', { w: 3.2, h: 0.3, family: 'mono', color: '#2b2d31' }); bondLabel.position.set(X[1], 0.75, 1.15); g.add(bondLabel);
  // 3 · the hook's lanes
  const lanes = [[1.0, M.blue], [1.35, M.steel], [1.7, M.amber], [2.05, M.red]].map(([r, m]) => { const ring = ringMesh(r, 0.045, m); ring.position.set(X[2], 0, 0); ring.rotation.x = 1.15; g.add(ring); return ring; });
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 8), M.chrome); hub.position.set(X[2], 0, 0); hub.rotation.x = 1.15 - Math.PI / 2; g.add(hub);
  const swap = glowCube(M.blue, 0.32); g.add(swap);
  // 4 · the keeper, Chainlink and the two outcomes
  const keeper = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), M.chrome); keeper.position.set(X[3], 0.9, 0); g.add(keeper);
  const keeperLabel = textPlane('KEEPER', { w: 1.4, h: 0.26, family: 'mono', color: '#2b2d31' }); keeperLabel.position.set(X[3], 0.1, 0.7); g.add(keeperLabel);
  const feedPts = []; for (let i = 0; i <= 40; i++) feedPts.push(new THREE.Vector3(X[3] - 2.2 + i * 0.11, 1.9 + Math.sin(i * 0.5) * 0.12 + i * 0.004, -0.6));
  const feed = line(feedPts, C.blue, 0); g.add(feed);
  const feedLabel = textPlane('CHAINLINK ETH/USD', { w: 2.4, h: 0.24, family: 'mono', color: '#2f48e6' }); feedLabel.position.set(X[3] - 1.0, 2.35, -0.6); g.add(feedLabel);
  const keptCoin = coin(); g.add(keptCoin); const lostCoin = coin(); g.add(lostCoin);
  const lpStack = [0, 1, 2].map(i => { const b = own(new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.36, 0.8, 3, 0.05), M.glassBlue)); b.position.set(X[3] + 2.1, -1.35 + i * 0.4, 0); g.add(b); return b; });
  const lpLabel = textPlane('LIQUIDITY PROVIDERS', { w: 2.4, h: 0.24, family: 'mono', color: '#2f48e6' }); lpLabel.position.set(X[3] + 2.1, -0.05, 0.6); g.add(lpLabel);
  const agentBack = agentCube(); agentBack.scale.setScalar(0.6); agentBack.position.set(X[3] - 2.2, -1.1, 0); g.add(agentBack);
  const steps = [
    ['01', 'Write the plan in ENS', 'Size, direction, worst price and window, in the agent’s own name: <code>oath.plan</code>.'],
    ['02', 'Post the bond', '2% of the trade, at least 1 oUSD, locked before the window opens.'],
    ['03', 'The hook prices the swap', 'A Uniswap v4 hook sorts every swap into a fee lane by what it does.'],
    ['04', 'Settle against Chainlink', 'Kept: the bond comes back. Broken: it goes to LPs. The score goes back to ENS.'],
  ].map(([n, h, b], i) => el(`<div class="step on"><div class="n">${n}</div><div><div class="h3">${h}</div><div class="small" style="margin-top:10px;max-width:620px">${b}</div></div></div>`, { left: '96px', top: '170px', width: '800px' }));
  const rail = el([0, 1, 2, 3].map(i => `<span data-i="${i}" style="display:inline-block;width:150px;height:4px;margin-right:10px;background:#d3d1ca"></span>`).join(''), { left: '96px', top: '1000px' });
  const kept = el(`<div class="pill" style="border-color:#1d7a4a;color:#1d7a4a">Kept → bond returned</div>`, { left: '96px', top: '560px' });
  const broke = el(`<div class="pill" style="border-color:#2f48e6;color:#2f48e6">Broken → bond to LPs</div>`, { left: '96px', top: '622px' });
  const back = el(`<div class="pill">oath.score · oath.tier · oath.markout → ENS</div>`, { left: '96px', top: '684px' });
  const T = [at(s, 0.05), at(s, 0.3), at(s, 0.42), at(s, 0.6), s.dur];
  return {
    update(t) {
      const idx = t < T[1] ? 0 : t < T[2] ? 1 : t < T[3] ? 2 : 3;
      // camera glides station to station
      const camX = (() => { let x = X[0]; for (let i = 1; i < 4; i++) x = lerp(x, X[i], eInOut(span(t, T[i] - 0.9, T[i] + 0.6))); return x; })();
      camera.position.set(camX - 3.3, 1.6, 14.5); camera.lookAt(camX - 3.3, -0.1, 0);
      // 1
      const p = span(t, T[0] + 1.2, T[0] + 6.5); if (Math.abs(p - typed) > 0.004 || (p === 1 && typed !== 1)) { typed = p; redraw(name.userData.tex, p); }
      name.rotation.y = 0.25 + Math.sin(t * 0.4) * 0.04;
      // 2
      coins.forEach((c, i) => { const k = eOut(span(t, T[1] + 0.4 + i * 0.35, T[1] + 1.2 + i * 0.35)); c.position.set(X[1] + (i % 2) * 0.1 - 0.05, lerp(3, -1.36 + i * 0.1, k), 0); c.rotation.set(Math.PI / 2, 0, (1 - k) * 4); c.visible = k > 0; });
      setOpacity(vault, 0.95);
      // 3
      lanes.forEach((r, i) => { r.rotation.z = t * (0.2 + i * 0.07); });
      const sw = span(t, T[2] + 0.6, T[2] + 2.6);
      const sp = arc(new THREE.Vector3(X[2] - 3, 1.6, 1), new THREE.Vector3(X[2] + Math.cos(t) * 1.0, Math.sin(t) * 0.42, Math.sin(t) * 0.9 * 0), 1.2).getPoint(eInOut(sw));
      if (sw < 1) swap.position.copy(sp); else swap.position.set(X[2] + Math.cos(t * 1.5) * 1.0, Math.sin(t * 1.5) * 0.41, Math.sin(t * 1.5) * -0.92);
      swap.rotation.set(t * 1.4, t, 0); swap.visible = t > T[2] + 0.5;
      // 4
      keeper.rotation.set(t * 0.6, t * 0.9, 0); feed.material.opacity = vis(t, T[3], 1e9, 0.6);
      const kc = eInOut(span(t, at(s, 0.7), at(s, 0.78))); keptCoin.position.copy(arc(new THREE.Vector3(X[3], 0.6, 0), new THREE.Vector3(X[3] - 2.2, -0.6, 0), 1).getPoint(kc)); keptCoin.visible = kc > 0 && kc < 1; keptCoin.rotation.set(Math.PI / 2, 0, t * 3);
      const lc = eInOut(span(t, at(s, 0.8), at(s, 0.88))); lostCoin.position.copy(arc(new THREE.Vector3(X[3], 0.6, 0), new THREE.Vector3(X[3] + 2.1, -0.1, 0), 1).getPoint(lc)); lostCoin.visible = lc > 0 && lc < 1; lostCoin.rotation.set(Math.PI / 2, 0, t * 3);
      steps.forEach((d, i) => show(d, vis(t, T[i], T[i + 1], 0.5, 0.35), 18));
      [...rail.children].forEach((c, i) => { c.style.background = i < idx ? '#101113' : i === idx ? '#2f48e6' : '#d3d1ca'; });
      show(rail, vis(t, 0.3, s.dur - 0.3));
      show(kept, vis(t, at(s, 0.72), s.dur - 0.3), 12); show(broke, vis(t, at(s, 0.82), s.dur - 0.3), 12); show(back, vis(t, at(s, 0.92), s.dur - 0.3), 12);
    },
  };
});

// ================================================================ 5. ENS
const ensLive = await fetch('./captures/ens-records.json').then(r => r.json()).catch(() => ({}));
scene('ens', (g, s) => {
  const nodePlate = (label, sub, accent = '#2f48e6', w = 2.5) => plate({ w, h: 0.95, d: 0.16, draw: (c, cw, ch) => {
    c.fillStyle = '#fff'; c.fillRect(0, 0, cw, ch); c.fillStyle = accent; c.fillRect(0, 0, 14, ch);
    c.fillStyle = '#101113'; c.font = font(500, 70, 'mono'); c.fillText(label, 44, 150);
    c.fillStyle = '#6b6d72'; c.font = font(500, 46, 'mono'); c.fillText(sub, 44, 250);
  }, px: 340 });
  const fleet = (ensLive['oathbook-agents.eth'] ?? {})['oath.fleet'] ?? 'agents=28;active=26;pruned=2';
  const root = nodePlate('oathbook-agents.eth', `oath.fleet  ${fleet.replace(/;/g, ' · ')}`, '#101113', 5.4); root.position.set(0, 2.6, 0); g.add(root);
  const kids = [
    ['treasury', 'T0 · Groq planner', '#2f48e6'], ['payroll', 'T0 · Groq planner', '#2f48e6'], ['dca', 'T0 · Groq planner', '#2f48e6'],
    ['guest-300cfb27', 'T1 · kept 3 plans', '#1d7a4a'], ['guest-breaker', '2 breaks in 10', '#c0392b'],
  ].map(([l, sub, acc], i) => { const p = nodePlate(l, sub, acc); p.position.set(-5.6 + i * 2.8, 0, 0); g.add(own(p)); return p; });
  const respawn = own(nodePlate('payroll2', 'locked · T0 × 5', '#6b6d72')); respawn.position.set(5.6, 0, 0.05); g.add(respawn);
  const lock = new THREE.Group(); const lockBody = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.34, 0.2, 3, 0.05), M.gold); const shackle = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.035, 10, 24, Math.PI), M.chrome); shackle.position.y = 0.17; lock.add(lockBody, shackle); lock.position.set(6.7, 0.5, 0.25); g.add(lock);
  const branches = kids.map((k, i) => { const c = new THREE.CubicBezierCurve3(new THREE.Vector3(0, 2.1, 0), new THREE.Vector3(0, 1.1, 0), new THREE.Vector3(k.position.x, 1.3, 0), new THREE.Vector3(k.position.x, 0.48, 0)); const m = own(tube(c, 0.03, M.steel)); g.add(m); return m; });
  const poolB = new THREE.Group(); [[1.0, M.blue], [1.3, M.steel]].forEach(([r, m]) => { const ring = ringMesh(r, 0.05, m); ring.rotation.x = 1.2; poolB.add(ring); }); poolB.position.set(8.5, 2.3, -1); own(poolB); g.add(poolB);
  const poolBLabel = textPlane('POOL B · FEE FROM oath.tier', { w: 3.4, h: 0.28, family: 'mono', color: '#2f48e6' }); poolBLabel.position.set(8.5, 0.85, -0.4); g.add(poolBLabel);
  const beamCurve = arc(new THREE.Vector3(2.8, 0.5, 0), new THREE.Vector3(8.5, 1.4, -1), 1.6);
  const beam = own(tube(beamCurve, 0.035, M.blueGlow)); g.add(beam);
  // records card (EAC) and live proof
  const records = el(`<div class="terminal" style="width:760px"><div class="head"><span>treasury.oathbook-agents.eth</span><span>who may write</span></div>
    <div class="kv"><span>oath.plan</span><span class="blue">the agent · only its own name</span>
    <span>oath.score</span><span>the score contract</span><span>oath.tier</span><span>the score contract</span><span>oath.markout</span><span>the score contract</span></div>
    <div class="small" style="margin-top:16px;font-size:21px">Enhanced Access Control: each writer is granted exactly these records. Leftover roles from earlier builds were revoked on chain.</div></div>`, { right: '96px', top: '470px' });
  const ensip = el(['ENSIP-25 · registry link', 'ENSIP-26 · agent context', 'ENSIP-28 · consented accounts', 'ENSIP-31 · payment preferences'].map(x => `<div class="pill" style="margin:0 12px 12px 0">${x}</div>`).join(''), { right: '96px', top: '872px', width: '760px', display: 'flex', flexWrap: 'wrap' });
  const guest = ensLive['guest-300cfb27.oathbook-agents.eth'] ?? {};
  const context = ((ensLive['treasury.oathbook-agents.eth'] ?? {})['agent-context'] ?? '').split('\n')[0];
  const live = el(`<div class="terminal" style="width:880px"><div class="head"><span>Read live from Sepolia ENS</span><span class="source live">Live</span></div>
    <div class="kv" style="grid-template-columns:380px 1fr;font-size:21px"><span>oathbook-agents.eth  fleet</span><span>${fleet}</span>
    <span>guest-300cfb27  oath.tier</span><span class="green" style="font-weight:600">${guest['oath.tier'] ?? 'T1'}</span>
    <span>guest-300cfb27  oath.score</span><span>${guest['oath.score'] ?? '4'}</span>
    <span>treasury  agent-context</span><span>${context || '# Treasury agent'}</span></div></div>`, { right: '96px', top: '560px' });
  const ensApp = el(`<div style="position:relative;width:760px;height:200px;overflow:hidden;border:1.5px solid #101113;box-shadow:10px 10px 0 rgba(16,17,19,.08);background:#fff"><img src="./captures/ens-guest.png" style="position:absolute;width:1411px;left:-215px;top:-250px"></div><div class="label" style="margin-top:12px">sepolia.app.ens.domains · the name resolves under its parent</div>`, { left: '96px', top: '640px' });
  const head = el(`<div class="label blue" style="margin-bottom:14px">ENS · the agent’s identity, promise and reputation</div><div class="h2" style="font-size:58px">Every agent is a name.</div>`, { left: '96px', top: '160px', width: '1000px' });
  const lines = [
    [0.12, 0.36, 'Agents are subnames of <b>oathbook-agents.eth</b>. The fleet spawns them, prunes repeat promise-breakers, and respawns them locked at T0.'],
    [0.36, 0.74, 'The trade plan lives <b>only</b> in the agent’s <code>oath.plan</code> record. The protocol writes the score, tier and markout back. Agents also publish ENSIP records.'],
    [0.74, 0.86, 'A second pool prices the agent <b>straight from its ENS tier</b>.'],
    [0.86, 1.2, 'Registered on Sepolia, resolving live. Nothing hard-coded.'],
  ].map(([a, b, txt]) => ({ a, b, d: el(`<div class="body" style="font-size:28px">${txt}</div>`, { left: '96px', top: '320px', width: '900px' }) }));
  return {
    update(t) {
      const tRec = at(s, 0.36), tPool = at(s, 0.74), tLive = at(s, 0.86);
      // camera: wide on the tree, nudges left when the side cards take the right half
      // A: the tree low across the frame. B: it slides left and steps back while the cards take the right half.
      const side = eInOut(span(t, tRec - 0.6, tRec + 0.6));
      const back = side * (1 - 0.55 * eInOut(span(t, tPool - 0.6, tPool + 0.4)) * (1 - eInOut(span(t, tLive - 0.4, tLive + 0.6))));
      const treeO = 1 - 0.72 * back;
      camera.position.set(lerp(0, 5.2, side), 2.0, lerp(20, 21, side)); camera.lookAt(lerp(0, 5.2, side), 2.0, 0);
      setOpacity(root, vis(t, 0.4, 1e9, 0.8) * treeO); root.rotation.y = Math.sin(t * 0.3) * 0.05;
      const tS = at(s, 0.12);
      kids.forEach((k, i) => { const k0 = tS + i * 0.55; const grow = eBack(span(t, k0, k0 + 0.9)); k.scale.setScalar(Math.max(0.001, grow)); if (i < 4) { setOpacity(k, span(t, k0, k0 + 0.3) * (i === 3 ? Math.max(treeO, vis(t, tPool, tLive)) : treeO)); setOpacity(branches[i], span(t, k0 - 0.2, k0 + 0.3) * treeO); } });
      // prune the breaker, respawn locked
      const tP = at(s, 0.26), fall = eInOut(span(t, tP, tP + 1.4));
      const br = kids[4]; br.position.y = -fall * 3.2; br.rotation.z = fall * 0.6; setOpacity(br, span(t, tS + 4 * 0.55, tS + 4 * 0.55 + 0.3) * (1 - fall)); setOpacity(branches[4], span(t, tS + 2, tS + 2.3) * (1 - span(t, tP, tP + 0.5)));
      const rs = eBack(span(t, tP + 1.5, tP + 2.4)); respawn.scale.setScalar(Math.max(0.001, rs)); setOpacity(respawn, span(t, tP + 1.5, tP + 1.8) * treeO); lock.scale.setScalar(Math.max(0.001, eBack(span(t, tP + 2.2, tP + 2.8)))); lock.rotation.y = t;
      // pool B reads the tier
      setOpacity(poolB, vis(t, tPool, 1e9, 0.6)); poolB.rotation.y = t * 0.3; poolBLabel.material.opacity = vis(t, tPool + 0.3, 1e9, 0.6);
      setOpacity(beam, vis(t, tPool + 0.4, 1e9, 0.8) * (0.7 + 0.3 * Math.sin(t * 6)));
      show(head, vis(t, 0.3, s.dur - 0.3), 20);
      for (const l of lines) show(l.d, vis(t, at(s, l.a), Math.min(s.dur - 0.3, at(s, l.b)), 0.5, 0.35), 14);
      show(records, vis(t, tRec + 0.4, tPool), 20);
      show(ensip, vis(t, tRec + 2.6, tPool), 20);
      show(live, vis(t, tLive + 0.5, s.dur - 0.3), 20);
      show(ensApp, vis(t, tLive + 1.2, s.dur - 0.3), 20);
    },
  };
});

// ================================================================ 6. UNISWAP v4
scene('uniswap', (g, s) => {
  const LANE = [
    { key: 'oath', r: 1.4, mat: M.blue, fee: '0.15%', name: 'Oath lane', what: 'Keeps a bonded plan. Tier fee: 0.30% → 0.15% (T1) → 0.05% (T2).', css: '#2f48e6' },
    { key: 'frontrun', r: 2.6, mat: M.amber, fee: '0.60%', name: 'Front-run lane', what: 'Copies an announced trade. Same-block totals: splitting doesn’t help.', css: '#b7791f' },
    { key: 'breaker', r: 3.2, mat: M.red, fee: '1.00%', name: 'Promise-breaker', what: 'Trades against its own plan. Adds nothing to its promise.', css: '#c0392b' },
    { key: 'normal', r: 2.0, mat: M.steel, fee: '0.30%', name: 'Normal lane', what: 'Everyone else, including arbitrage toward Chainlink.', css: '#2b2d31' },
  ];
  const core = new THREE.Group(); core.position.set(4.6, 0.1, 0); core.rotation.x = 0.95; core.scale.setScalar(0.84); g.add(core);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 0.4, 8), M.chrome); hub.rotation.x = Math.PI / 2; core.add(hub);
  const hubTop = textPlane('HOOK', { w: 1.1, h: 0.3, family: 'mono', color: '#101113', weight: 600 }); hubTop.position.z = 0.21; core.add(hubTop);
  LANE.forEach(l => { l.ring = own(ringMesh(l.r, 0.06, l.mat)); core.add(l.ring); l.glass = own(new THREE.Mesh(new THREE.RingGeometry(l.r - 0.22, l.r + 0.22, 160), M.glass)); core.add(l.glass); });
  const shadow = contactShadow(7, 0.22); shadow.position.set(4.6, -2.6, 0); g.add(shadow);
  // swaps flying into their lanes
  const swaps = [
    { lane: 0, mat: M.blue, t0: 0.12 }, { lane: 0, mat: M.blue, t0: 0.16 },
    { lane: 1, mat: M.amber, t0: 0.31, split: true }, { lane: 2, mat: M.red, t0: 0.45 }, { lane: 3, mat: new THREE.MeshPhysicalMaterial({ color: 0x8b919c, roughness: 0.2, clearcoat: 1 }), t0: 0.54 }, { lane: 3, mat: new THREE.MeshPhysicalMaterial({ color: 0x8b919c, roughness: 0.2, clearcoat: 1 }), t0: 0.57 },
  ].map(w => ({ ...w, m: glowCube(w.mat, 0.36), half: w.split ? [glowCube(w.mat, 0.26), glowCube(w.mat, 0.26)] : null }));
  swaps.forEach(w => { g.add(w.m); w.half?.forEach(h => g.add(h)); });
  const lpBars = [0, 1, 2, 3, 4, 5, 6].map(i => { const b = own(new THREE.Mesh(new RoundedBoxGeometry(0.42, 1, 0.42, 3, 0.06), M.glassBlue)); b.position.set(2.6 + i * 0.62, -2.4, 1.4); g.add(b); return b; });
  const drips = [0, 1, 2, 3].map(() => { const c = coin(); c.scale.setScalar(0.6); g.add(c); return c; });
  const reactive = own(new THREE.Mesh(new RoundedBoxGeometry(2.6, 0.22, 0.7, 3, 0.08), M.blue)); g.add(reactive);
  const reactiveLabel = textPlane('REACTIVE LP · MOVES IN BEFORE THE WINDOW', { w: 4.6, h: 0.24, family: 'mono', color: '#2f48e6' }); reactiveLabel.position.set(4.6, -3.15, 1.6); g.add(reactiveLabel);
  const head = el(`<div class="label blue" style="margin-bottom:14px">Uniswap v4 · a hook that prices the promise</div><div class="h2" style="font-size:58px">One pool. Four prices.</div>`, { left: '96px', top: '160px', width: '900px' });
  const cards = LANE.map((l, i) => el(`<div class="lanecard"><div class="fee" style="color:${l.css}">${l.fee}</div><div><div class="name">${l.name}</div><div class="what">${l.what}</div></div></div>`, { left: '96px', top: `${330 + i * 118}px`, width: '760px' }));
  const sameBlock = el(`<div class="tag" style="background:#b7791f">2 swaps · same block → summed</div>`, { left: '1150px', top: '250px' });
  const lp = el(`<div class="pill" style="border-color:#2f48e6;color:#2f48e6">Forfeited bonds → donated to in-range LPs</div>`, { left: '1050px', top: '960px' });
  const metric = el(`<div class="terminal" style="width:880px"><div class="head"><span>Measured · front-runner profit</span><span class="source sim">Sim</span></div>
    <div style="display:flex;gap:40px;align-items:baseline"><div><div class="label">Trade moves the pool ~2%</div><div class="metric" style="font-size:58px;white-space:nowrap">+138 → <span class="blue">+108</span><span style="font-size:28px"> bps</span></div></div>
    <div><div class="label">Pool 3× deeper</div><div class="metric" style="font-size:58px;white-space:nowrap">+6 → <span class="red">−24</span><span style="font-size:28px"> bps</span></div></div></div></div>`, { left: '96px', top: '330px' });
  const code = el(`<div style="position:relative;width:780px;height:420px;overflow:hidden;border:1.5px solid #101113;box-shadow:10px 10px 0 rgba(16,17,19,.08);background:#fff"><img src="./captures/es-swap.png" style="position:absolute;width:1300px;left:-80px;top:-240px"><div class="tag" style="left:16px;bottom:16px">LaneCharged · lane 1 (Oath) · fee 1500 = 0.15%</div></div>`, { left: '96px', top: '600px' });
  return {
    update(t) {
      const tLanes = at(s, 0.1), tLP = at(s, 0.62), tMeasure = at(s, 0.84);
      const left = eInOut(span(t, tMeasure - 0.4, tMeasure + 0.8));
      camera.position.set(lerp(1.4, 1.0, t / s.dur) + left * 0.6, 2.4, lerp(15.5, 14.2, eInOut(t / s.dur))); camera.lookAt(1.5 + left * 0.6, -0.3, 0);
      core.rotation.z = t * 0.08;
      LANE.forEach((l, i) => { const o = vis(t, 0.4 + i * 0.25, 1e9, 0.8); setOpacity(l.ring, o); setOpacity(l.glass, o * 0.9); });
      const beats = [at(s, 0.1), at(s, 0.27), at(s, 0.43), at(s, 0.52), tLP];
      cards.forEach((c, i) => { const on = t >= beats[i] && t < beats[i + 1]; show(c, vis(t, beats[i], tMeasure, 0.5, 0.4) * (on ? 1 : 0.55), 14); c.style.background = on ? 'rgba(47,72,230,.06)' : 'transparent'; });
      swaps.forEach((w, k) => {
        const l = LANE[w.lane]; const t0 = at(s, w.t0); const fly = span(t, t0, t0 + 1.8);
        const ang = t * (0.55 - w.lane * 0.08) + k * 1.3;
        const local = new THREE.Vector3(Math.cos(ang) * l.r, Math.sin(ang) * l.r, 0).applyEuler(core.rotation).add(core.position);
        const start = new THREE.Vector3(-1.2, 2.1 - w.lane * 0.35, 2.4);
        if (w.split) {
          const mergeAt = 0.55;
          w.half.forEach((h, j) => { const p = arc(start.clone().add(new THREE.Vector3(0, j * 0.9 - 0.45, 0)), local, 1).getPoint(eInOut(Math.min(fly / mergeAt, 1) * mergeAt)); h.position.copy(p); h.rotation.set(t * 2, t, 0); h.visible = fly > 0 && fly < mergeAt; });
          w.m.visible = fly >= mergeAt; w.m.position.copy(fly < 1 ? arc(start, local, 1).getPoint(eInOut(fly)) : local); w.m.rotation.set(t * 1.5, t, 0);
        } else { w.m.visible = fly > 0; w.m.position.copy(fly < 1 ? arc(start, local, 1.2).getPoint(eInOut(fly)) : local); w.m.rotation.set(t * 1.5, t * 0.9, 0); }
      });
      show(sameBlock, vis(t, at(s, 0.27) + 0.6, at(s, 0.43)), 12);
      // LPs: bars rise as forfeits drip in; the reactive LP slides into place first
      const r = eOut(span(t, tLP, tLP + 1.6)); reactive.position.set(lerp(10, 4.6, r), -1.45, 1.4); setOpacity(reactive, span(t, tLP, tLP + 0.4)); reactiveLabel.material.opacity = vis(t, tLP + 0.6, tMeasure);
      drips.forEach((c, i) => { const d = span(t, tLP + 1.8 + i * 0.6, tLP + 2.8 + i * 0.6); c.position.copy(arc(new THREE.Vector3(4.6, 0.2, 0.4), new THREE.Vector3(2.6 + (i * 2) * 0.62, -1.6, 1.4), 1).getPoint(eInOut(d))); c.visible = d > 0 && d < 1; c.rotation.set(Math.PI / 2, 0, t * 4); });
      lpBars.forEach((b, i) => { const grow = eOut(span(t, tLP + 1 + i * 0.12, tLP + 4 + i * 0.12)); const hh = 0.3 + grow * (0.3 + (i % 3) * 0.25); b.scale.y = hh; b.position.y = -2.6 + hh / 2; setOpacity(b, 0.9 * span(t, tLP + 0.8, tLP + 1.3) * (1 - span(t, tMeasure - 0.3, tMeasure + 0.3) * 0.0)); });
      show(lp, vis(t, tLP + 1.6, tMeasure), 12);
      show(head, vis(t, 0.3, s.dur - 0.3), 20);
      show(metric, vis(t, tMeasure + 0.2, s.dur - 0.3), 20);
      show(code, vis(t, tMeasure + 1.6, s.dur - 0.3), 20);
    },
  };
});

// ================================================================ 7. LIVE DEMO (real captures, a real MetaMask session, live cheaters)
const IMG = {};
function loadImg(name) { return new Promise(res => { const i = new Image(); i.onload = () => res(IMG[name] = i); i.onerror = () => res(null); i.src = `./captures/${name}.png`; }); }
await Promise.all(['home-hero', 'try-reasons', 'try-commitment', 'es-swap', 'try-agents', 'es-limit', 'es-copier', 'es-breaker', 'es-forfeit', 'ev-benefits', 'mm/f0.5', 'mm/f4', 'mm/f7', 'mm/f17', 'mm/f20'].map(loadImg));
const mmVideo = document.createElement('video');
Object.assign(mmVideo, { muted: true, playsInline: true, preload: 'auto', src: './captures/mm-site-intra.mp4' });
await new Promise(res => { mmVideo.onloadeddata = res; mmVideo.onerror = res; setTimeout(res, 15000); });
const seekTo = t => new Promise(res => {
  if (!mmVideo.duration || Math.abs(mmVideo.currentTime - t) < 0.001) return res();
  const done = () => { mmVideo.removeEventListener('seeked', done); res(); };
  mmVideo.addEventListener('seeked', done); mmVideo.currentTime = t; setTimeout(done, 3000);
});
scene('demo', (g, s) => {
  const VW = 1500, VH = 760;
  const frame = el(`<div class="bar"><i></i><i></i><i></i><div class="url" id="url">oathbook-judge-demo.vercel.app</div><span class="source live">Live · Sepolia</span></div><div class="view" id="view"></div>`, { left: '210px', top: '170px', width: `${VW}px`, height: `${VH + 54}px` }, 'browser abs');
  const view = frame.querySelector('#view'), url = frame.querySelector('#url');
  const head = el(`<div class="label blue">Live on Ethereum Sepolia · no server, no keys, nothing scripted</div>`, { left: '210px', top: '122px' });
  // a: crop [x, y, w] at the start, b: at the end (image pixels); hl: highlight rects; tag: a callout
  const shots = [
    { img: 'home-hero', url: 'oathbook-judge-demo.vercel.app', a: [0, 0, 2880], b: [0, 0, 2880], f: [0, 0.057], hl: [[2468, 24, 340, 104]], tag: ['Judges: start here', 2290, 150], cap: 'Open the site and press Launch App: it goes straight to the live market.' },
    { img: 'try-reasons', url: 'oathbook-judge-demo.vercel.app/try.html#agents', a: [0, 0, 1040], b: [0, 10, 980], f: [0.057, 0.231], hl: [[352, 44, 378, 46], [36, 112, 700, 310]], cap: 'Each plan’s reasoning, drafted by Groq, decoded from its own Sepolia transaction.' },
    ...[['mm/f0.5', [251, 202, 224, 65], '1 · Connect MetaMask'], ['mm/f4', [143, 158, 190, 64], '2 · Claim a name in ENS'], ['mm/f7', [143, 403, 184, 54], '3 · Claim test tokens'], ['mm/f17', [143, 519, 273, 82], '4 · Publish the plan in ENS'], ['mm/f20', [143, 357, 147, 65], '5 · Post the bond']].map(([img, hl, label], k, all) => ({ img, still: true, a: [-248, 0, 1796], b: [-248, 0, 1796], url: 'oathbook-judge-demo.vercel.app/try.html#join', f: [0.231 + k * (0.198 / all.length), 0.231 + (k + 1) * (0.198 / all.length)], hl: [hl], tag: [label, hl[0] + hl[2] + 40, hl[1] + hl[3] / 2 - 22], cap: 'A real guest with MetaMask, step by step: every action is signed by the wallet.' })),
    { img: 'try-commitment', url: 'oathbook-judge-demo.vercel.app/try.html#commitment', a: [0, 400, 2360], b: [0, 820, 2360], f: [0.429, 0.496], hl: [[56, 676, 2066, 96], [56, 1528, 2066, 162]], cap: 'Nobody presses settle. The keeper bot settles it and returns the bond.' },
    { img: 'es-swap', url: 'sepolia.etherscan.io/tx/0xae102d33…46f1', a: [60, 380, 2300], b: [60, 520, 2100], f: [0.496, 0.62], hl: [[300, 722, 2180, 66], [440, 1098, 1700, 92]], cap: 'Tier 1 earned live: the hook charged this swap 15 bps instead of 30.' },
    { img: 'try-agents', url: 'oathbook-judge-demo.vercel.app/try.html#agents', a: [0, 0, 1377], b: [0, 40, 1300], f: [0.62, 0.677], hl: [[62, 500, 1290, 86]], cap: 'Its ENS name reads oath.tier = T1, straight from the resolver.' },
    { img: 'es-limit', url: 'sepolia.etherscan.io/tx/0x23a50ec6…53e7', a: [60, 420, 2300], b: [60, 560, 2000], f: [0.677, 0.757], hl: [[780, 915, 500, 72]], cap: 'Cheater 1: a limit only 1% from Chainlink is refused on chain (LimitTooClose).' },
    { img: 'es-copier', url: 'sepolia.etherscan.io/tx/0xeeec3a1c…068c', a: [60, 380, 2300], b: [60, 520, 2100], f: [0.757, 0.837], hl: [[440, 1098, 1700, 92]], cap: 'Cheater 2: a copier lands in the front-run lane. Fee 6000 = 0.60%.' },
    { img: 'es-breaker', url: 'sepolia.etherscan.io/tx/0x9d3be6fe…dd91', a: [60, 380, 2300], b: [60, 520, 2100], f: [0.837, 0.918], hl: [[440, 1098, 1700, 92]], cap: 'Cheater 3: trading against its own plan. Fee 10000 = 1.00%.' },
    { img: 'es-forfeit', url: 'sepolia.etherscan.io/tx/0x690228ef…1e04', a: [60, 380, 2300], b: [60, 620, 2100], f: [0.918, 1.0], hl: [[440, 960, 1720, 90], [440, 1530, 1720, 130]], cap: 'Cheater 4: a pushed pool is no excuse. Bond forfeited (outcome 3), queued for LPs.' },
    { img: 'ev-benefits', url: 'oathbook-judge-demo.vercel.app/evidence.html#benefits', a: [0, 0, 1811], b: [300, 0, 1700], f: [1.0, 1.4], cap: 'Every number on the site is labelled Live, Fork or Sim, with its source.' },
  ].map(sh => {
    const D = CUES.demo;
    sh.t = { 'home-hero': [0, D.reasons], 'try-reasons': [D.reasons, D.s1], 'mm/f0.5': [D.s1, D.s2], 'mm/f4': [D.s2, D.s3], 'mm/f7': [D.s3, D.s4],
      'mm/f17': [D.s4, D.s5], 'mm/f20': [D.s5, D.keeper], 'try-commitment': [D.keeper, D.swap], 'try-agents': [D.swap, D.fourth], 'es-swap': [D.fourth, D.agents],
      'es-limit': [D.agents, D.copier], 'es-copier': [D.copier, D.breaker], 'es-breaker': [D.breaker, D.forfeit], 'es-forfeit': [D.forfeit, s.dur], 'ev-benefits': [s.dur + 1, s.dur + 2] }[sh.img];
    let node = null;
    if (sh.video) { node = mmVideo; Object.assign(mmVideo.style, { position: 'absolute', height: `${VH}px`, left: `${(VW - VH * 1300 / 910) / 2}px`, top: '0' }); view.append(mmVideo); }
    else if (IMG[sh.img]) { node = IMG[sh.img].cloneNode(); view.append(node); }
    const hls = (sh.hl ?? []).map(() => { const d = document.createElement('div'); d.className = 'hl'; view.append(d); return d; });
    let tagEl = null;
    if (sh.tag) { tagEl = document.createElement('div'); tagEl.className = 'tag'; tagEl.textContent = sh.tag[0]; view.append(tagEl); }
    return { ...sh, el: node, hls, tagEl };
  });
  const speed = el(`<div class="tag" style="background:#101113">Real MetaMask session · 3.5× speed</div>`, { left: '230px', top: '940px' });
  const cap = el(`<div class="body" id="cap" style="font-size:30px;color:#101113"></div>`, { left: '210px', top: '1012px', width: '1500px' });
  return {
    async update(t) {
      show(head, vis(t, 0.3, s.dur - 0.3)); show(frame, vis(t, 0.2, s.dur - 0.25, 0.6), 30);
      let active = shots[0], seek = null;
      for (const sh of shots) {
        // Text-heavy shots: short dissolves with little overlap, so two receipts never sit on top of each other.
        const a0 = sh === shots[0] ? 0 : sh.t[0] - 0.12, a1 = Math.min(s.dur, sh.t[1] + 0.12);
        const o = vis(t, a0, a1, 0.22, 0.22);
        if (!sh.el) continue;
        sh.el.style.opacity = String(o); sh.el.style.visibility = o > 0 ? 'visible' : 'hidden';
        if (t >= a0 && t < a1) active = sh;
        const k = eInOut(span(t, a0, a1));
        if (sh.video) { if (o > 0) seek = clamp01(span(t, a0 + 0.2, a1 - 0.2)) * Math.max(0, (mmVideo.duration || 31.8) - 0.05); show(speed, o); continue; }
        const [x, y, w] = sh.a.map((v, j) => lerp(v, sh.b[j], k));
        const sc = VW / w; sh.el.style.width = `${sh.el.naturalWidth}px`; sh.el.style.transform = `translate(${-x * sc}px, ${-y * sc}px) scale(${sc})`;
        if (sh.tagEl) { const [, tx, ty] = sh.tag; const lo = vis(t, a0 + (sh.still ? 0.25 : 0.9), a1, 0.3, 0.25); sh.tagEl.style.opacity = String(Math.min(o, lo)); sh.tagEl.style.left = `${Math.min(VW - 420, (tx - x) * sc)}px`; sh.tagEl.style.top = `${(ty - y) * sc}px`; }
        (sh.hl ?? []).forEach(([rx, ry, rw, rh], j) => {
          const d = sh.hls[j]; const local = vis(t, a0 + (sh.still ? 0.2 : 0.8) + j * 0.9, a1, 0.3, 0.25);
          d.style.opacity = String(Math.min(o, local)); d.style.left = `${(rx - x) * sc}px`; d.style.top = `${(ry - y) * sc}px`; d.style.width = `${rw * sc}px`; d.style.height = `${rh * sc}px`;
          d.style.boxShadow = j === 0 ? '0 0 0 9999px rgba(16,17,19,.11)' : 'none';
        });
      }
      url.textContent = active.url;
      const capEl = cap.querySelector('#cap'); const key = active.img ?? 'video'; if (capEl.dataset.k !== key) { capEl.dataset.k = key; capEl.textContent = active.cap; }
      show(cap, vis(t, 0.6, s.dur - 0.3));
      if (seek !== null) await seekTo(seek);
    },
  };
});

// ================================================================ 8. CLOSE (paper, the model returns)
scene('close', (g, s) => {
  const word = el(`<div style="font:400 120px/1 var(--serif);letter-spacing:.01em">OATHBOOK</div><div style="font:400 48px/1.15 var(--serif);margin-top:18px">Swear your <em>trade</em>. Keep your word.</div>`, { left: '96px', top: '230px', width: '980px' });
  const two = el(`<div style="display:grid;grid-template-columns:1fr 1fr;gap:22px;width:960px">
      <div class="terminal" style="padding:22px 24px"><div class="label blue" style="margin-bottom:10px">Uniswap v4</div><div class="small" style="font-size:22px">A hook with four fee lanes, priced by a bonded promise. Forfeits go to LPs.</div></div>
      <div class="terminal" style="padding:22px 24px"><div class="label blue" style="margin-bottom:10px">ENSv2</div><div class="small" style="font-size:22px">Agent names that hold the plan and the reputation. A second pool reads the tier.</div></div></div>`, { left: '96px', top: '520px' });
  const links = el(`<div class="mono" style="font-size:24px;line-height:1.8">oathbook-judge-demo.vercel.app<br>github.com/jefrinmsa/oathbook</div><div class="label" style="margin-top:14px">Live on Sepolia · 13 contracts verified on Etherscan · open source</div>`, { left: '96px', top: '760px' });
  return {
    model: true,
    update(t) {
      driveModel(SCENES.find(x => x.id === 'title').dur + 30 + t);
      modelCanvas.style.transform = `translate(${470}px, ${20}px) scale(0.8)`;
      show(word, vis(t, 0.4, s.dur, 0.8, 0.01), 24);
      show(two, vis(t, 1.6, s.dur, 0.8, 0.01), 20);
      show(links, vis(t, 3.0, s.dur, 0.8, 0.01), 16);
    },
  };
});

// ---------------------------------------------------------------- frame
const CHAPTERS = { problem: ['01', 'The problem'], title: ['02', 'Oathbook'], why: ['03', 'Why Oathbook'], how: ['04', 'How it works'], ens: ['05', 'ENS'], uniswap: ['06', 'Uniswap v4'], demo: ['07', 'Live demo'], close: ['08', 'Oathbook'] };
const SPONSOR = { ens: ['ENS · Best AI agents with ENSv2', '#2f48e6'], uniswap: ['Uniswap · Build with Uniswap', '#2f48e6'] };
const veil = el('', { left: '0', top: '0', width: '1920px', height: '1080px', zIndex: 5 });
window.__frame = async t => {
  t = Math.max(0, Math.min(TOTAL - 1e-6, t));
  const cur = SCENES.find(x => t >= x.start && t < x.start + x.dur) ?? SCENES.at(-1);
  const local = t - cur.start;
  for (const id in scenes) {
    const sc = scenes[id]; const active = id === cur.id;
    sc.group.visible = active;
    if (!active) for (const d of ui.querySelectorAll(`[data-scene="${id}"]`)) d.style.visibility = 'hidden';
  }
  // hide every overlay element, then let the active scene show its own
  for (const d of ui.children) if (d !== chrome && d !== veil) { d.style.opacity = '0'; d.style.visibility = 'hidden'; }
  const sc = scenes[cur.id];
  // background: dark for the opening, paper after; the title fades to paper at its end
  const darkness = cur.id === 'problem' ? 1 : cur.id === 'title' ? 1 - eInOut(span(local, cur.dur - 2.2, cur.dur - 0.2)) : 0;
  const dark = darkness > 0.5;
  const c0 = [13, 14, 16], c1 = [241, 240, 235];
  const mix = c0.map((v, i) => Math.round(lerp(c1[i], v, darkness)));
  bg.style.background = darkness > 0 ? `radial-gradient(ellipse at 50% 42%, rgb(${mix.map((v, i) => Math.round(v + (c1[i] - v) * 0.05 + 18 * darkness)).join(',')}), rgb(${mix.join(',')}) 72%)` : 'var(--paper)';
  document.body.classList.toggle('dark', dark);
  chrome.classList.toggle('dark', dark);
  const [n, title] = CHAPTERS[cur.id]; chapN.textContent = n; chapT.textContent = title;
  const sp = SPONSOR[cur.id]; sponsor.style.display = sp ? 'block' : 'none'; if (sp) { sponsor.textContent = sp[0]; sponsor.style.color = sp[1]; }
  show(chrome, cur.id === 'title' ? vis(local, 11, 1e9, 1) : cur.id === 'close' ? 0 : 1);
  modelCanvas.style.display = sc.model ? 'block' : 'none';
  if (!sc.model) modelCanvas.style.transform = '';
  await sc.update(local);
  // dissolve through the background at every cut
  const edge = Math.min(local, cur.dur - local);
  const v = cur.id === 'problem' && local < 1 ? 1 - span(local, 0, 1) : clamp01(1 - edge / 0.35);
  veil.style.background = dark ? '#0d0e10' : '#f1f0eb'; veil.style.opacity = String(v * (cur.id === 'title' && local > cur.dur - 1 ? 0 : 1)); veil.style.visibility = v > 0 ? 'visible' : 'hidden';
  renderer.render(world, camera);
  return cur.id;
};
await document.fonts.ready;
await Promise.all(['500 40px "IBM Plex Mono"', '400 40px "Newsreader"', '500 40px "Inter"', '600 40px "Inter"', 'italic 400 40px "Newsreader"'].map(f => document.fonts.load(f)));
// redraw every canvas texture now that the fonts are in
world.traverse(o => { const m = o.material?.map; if (m?.userData?.draw) redraw(m); });
window.__ready = true;
