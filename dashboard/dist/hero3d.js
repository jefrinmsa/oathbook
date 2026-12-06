// Oathbook's hero model, built in code with three.js: a skeleton watch movement in a deep bearing case, held in a
// gimbal, inside four thick glass rings, one per fee lane. Blue cubes on the rings are real recent swaps; new
// Sepolia blocks push the gear train. The model assembles piece by piece (the loading animation): in "intro" mode
// as a full-screen sequence, in "inline" mode faster; each part also waits for the live data it stands for.
//   const model = mountOathModel(canvas, { mode: 'intro' }); model.stage('block', true); model.onAssembled(fn);
import * as THREE from 'three';
import { RoundedBoxGeometry } from './vendor/three/addons/RoundedBoxGeometry.js';

export const LANES = [
  { key: 'oath', label: '0.30 → 0.05%  OATH', radius: 1.86 },
  { key: 'normal', label: '0.30%  NORMAL', radius: 2.34 },
  { key: 'frontrun', label: '0.60%  FRONT-RUN', radius: 2.82 },
  { key: 'breaker', label: '1.00%  BREAKER', radius: 3.3 },
];
const RING_WIDTH = 0.4;
const RING_THICKNESS = 0.17;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- easing
const clamp01 = x => Math.min(1, Math.max(0, x));
const EASE = {
  cubic: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  back: t => { const c1 = 0.7, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }, // a gentle settle, not a spring
  quint: t => 1 - Math.pow(1 - t, 5),
  expo: t => 1 - Math.pow(1 - t, 4), // a long, soft settle
};
const lerp = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- geometry helpers
/** A rounded rectangle profile spun around Y: a flat annulus, or a deep band when height exceeds width. */
function latheRing(inner, outer, height, corner = 0.02, segments = 180) {
  const pts = [];
  const arc = (cx, cy, from) => { for (let i = 0; i <= 4; i++) { const a = from + (i / 4) * (Math.PI / 2); pts.push(new THREE.Vector2(cx + Math.cos(a) * corner, cy + Math.sin(a) * corner)); } };
  arc(outer - corner, -height / 2 + corner, -Math.PI / 2);
  arc(outer - corner, height / 2 - corner, 0);
  arc(inner + corner, height / 2 - corner, Math.PI / 2);
  arc(inner + corner, -height / 2 + corner, Math.PI);
  pts.push(pts[0].clone());
  return new THREE.LatheGeometry(pts, segments);
}
/** An annulus in the XZ plane with polar UVs, so canvas text follows the ring and reads forwards from above. */
function polarAnnulus(inner, outer, segments = 256) {
  const positions = []; const uvs = []; const index = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * TAU, c = Math.cos(a), s = Math.sin(a);
    positions.push(c * inner, 0, -s * inner, c * outer, 0, -s * outer);
    uvs.push(1 - i / segments, 0, 1 - i / segments, 1);
    if (i < segments) { const k = i * 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
/** A gear: trapezoid, club (escape wheel) or sawtooth (ratchet) teeth, a bore and spoke windows. */
function gearGeometry({ teeth, radius, toothDepth = radius * 0.11, bore = radius * 0.14, windows = 5, depth = 0.04, kind = 'spur', spokeWidth = 0.13 }) {
  const shape = new THREE.Shape();
  const root = radius - toothDepth;
  const step = TAU / teeth;
  let first = true;
  const at = (r, t) => { if (first) { shape.moveTo(r * Math.cos(t), r * Math.sin(t)); first = false; } else shape.lineTo(r * Math.cos(t), r * Math.sin(t)); };
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    let pts;
    if (kind === 'ratchet') pts = [[root, a], [radius, a + step * 0.85], [root, a + step * 0.92]];
    else if (kind === 'club') pts = [[root, a], [root, a + step * 0.3], [radius * 0.97, a + step * 0.52], [radius, a + step * 0.62], [radius * 0.92, a + step * 0.7], [root, a + step * 0.78]];
    else pts = [[root, a], [root, a + step * 0.22], [radius, a + step * 0.36], [radius, a + step * 0.64], [root, a + step * 0.78]];
    for (const [r, t] of pts) at(r, t);
  }
  shape.closePath();
  const hole = new THREE.Path(); hole.absarc(0, 0, bore, 0, TAU, true); shape.holes.push(hole);
  const rIn = bore + radius * 0.1, rOut = root - radius * 0.1;
  if (windows > 0 && rOut - rIn > radius * 0.12) {
    for (let w = 0; w < windows; w++) {
      const a0 = (w / windows) * TAU + spokeWidth, a1 = ((w + 1) / windows) * TAU - spokeWidth;
      const p = new THREE.Path(); p.absarc(0, 0, rOut, a0, a1, false); p.absarc(0, 0, rIn, a1, a0, true); p.closePath(); shape.holes.push(p);
    }
  }
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.005, bevelSegments: 2, curveSegments: 10 });
  g.translate(0, 0, -depth / 2);
  return g;
}
/** A knurled ring (crown, axle caps): a short cylinder with many fine ridges. */
const knurled = (radius, height, ridges = 48) => gearGeometry({ teeth: ridges, radius, toothDepth: radius * 0.06, bore: radius * 0.35, windows: 0, depth: height });
/** A hairspring: a flat Archimedean spiral as a thin tube. */
function hairspring(inner, outer, turns) {
  const pts = [];
  for (let i = 0; i <= turns * 64; i++) { const t = i / (turns * 64); const a = t * turns * TAU; const r = lerp(inner, outer, t); pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0)); }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), turns * 64, 0.0035, 6, false);
}

// ---------------------------------------------------------------- studio lighting
/** A dim studio with softbox strips: chrome picks up crisp light bands and dark reflections, which gives the metal definition. */
function studioEnvironment() {
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.BoxGeometry(24, 24, 24), new THREE.MeshBasicMaterial({ color: 0x5a5d65, side: THREE.BackSide })));
  const panel = (w, h, position, rotation, intensity) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(intensity), side: THREE.DoubleSide }));
    m.position.set(...position); m.rotation.set(...rotation); env.add(m);
  };
  panel(16, 3.5, [0, 11, 0], [Math.PI / 2, 0, 0], 5);         // overhead softbox
  panel(3, 14, [-11, 1, 3], [0, Math.PI / 2, 0], 3.2);        // key strip, left
  panel(2.2, 14, [11, 0, -3], [0, -Math.PI / 2, 0], 2.2);     // rim strip, right
  panel(12, 6, [0, 2, -11.5], [0, 0, 0], 1.1);                // back wall wash
  panel(10, 2.5, [0, -11, 2], [-Math.PI / 2, 0, 0], 0.7);     // floor bounce
  panel(4, 4, [6, 6, 10], [0, Math.PI, 0], 1.6);              // front fill
  return env;
}

// ---------------------------------------------------------------- textures
/** Côtes de Genève: the fine parallel stripes on watch bridges, as a bump map. */
function genevaStripes() {
  const texture = canvasTexture(512, 512, (ctx, w, h) => {
    for (let x = 0; x < w; x++) { const v = 128 + Math.round(70 * Math.sin((x / w) * TAU * 8)); ctx.fillStyle = `rgb(${v},${v},${v})`; ctx.fillRect(x, 0, 1, h); }
  }, { color: false });
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  texture.rotation = Math.PI / 5;
  return texture;
}
function canvasTexture(width, height, draw, { color = true } = {}) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  draw(canvas.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(canvas);
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
/** Perlage: the overlapping circular grain watchmakers put on a movement plate. */
function perlage() {
  return canvasTexture(1024, 1024, (ctx, w, h) => {
    ctx.fillStyle = '#7d7d7d'; ctx.fillRect(0, 0, w, h);
    const r = 34;
    for (let y = -r; y < h + r; y += r * 0.9) for (let x = -r; x < w + r; x += r * 0.9) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, '#b4b4b4'); g.addColorStop(0.55, '#8a8a8a'); g.addColorStop(1, '#5c5c5c');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    }
  }, { color: false });
}
/** Lane label with precision graduations along both edges. */
function laneTexture(text) {
  return canvasTexture(4096, 192, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#16181c';
    ctx.fillStyle = 'rgba(22,24,28,.45)';
    for (let i = 0; i < 180; i++) {
      const x = (i / 180) * w, major = i % 9 === 0;
      const len = major ? 20 : 9;
      ctx.fillRect(x, 0, 2, len); ctx.fillRect(x, h - len, 2, len);
    }
    ctx.fillStyle = '#16181c';
    ctx.font = '600 84px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    for (const x of [0.04, 0.54]) ctx.fillText(text, w * x, h * 0.53);
  });
}
/** Text engraved around the case's front lip. */
function engravedTexture(text) {
  return canvasTexture(4096, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(40,44,52,.85)';
    ctx.font = '500 64px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textBaseline = 'middle';
    const width = ctx.measureText(text).width;
    for (let x = 30; x < w; x += width + 120) ctx.fillText(text, x, h / 2);
  });
}
function shadowTexture() {
  return canvasTexture(512, 512, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(20,22,30,.32)'); g.addColorStop(0.45, 'rgba(20,22,30,.12)'); g.addColorStop(1, 'rgba(20,22,30,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
}

// ---------------------------------------------------------------- the model
export function mountOathModel(canvas, { mode = 'inline', background = 0xf1f0eb, onSwapHover = () => {}, onSwapClick = () => {} } = {}) {
  const reduced = mode === 'static';
  const speed = mode === 'intro' ? 1 : 0.5; // timeline scale: inline assembly is quicker
  const PACE = 1.6; // a calm sequence the eye can follow, without dragging
  const BEATS = 6, STEP = (TAU / 20) / 3; // 21,600 vph; one escape tooth per beat
  const OFFSCREEN = 7.5, TOWARD_VIEWER = 4.5, MIN_DUR = 1.25; // entry distance (model units) and the shortest glide (s)
  // A transparent canvas: the page shows through, so the glide can move the canvas without a paper box around it.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0x000000, 0);
  // Full screen, a modest pixel density keeps the intro at frame rate; the hero raises it (setQuality).
  let pixelRatio = Math.min(window.devicePixelRatio, mode === 'intro' ? 1.25 : 2);
  renderer.setPixelRatio(pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(studioEnvironment(), 0.02).texture;
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  const key = new THREE.DirectionalLight(0xffffff, 1.7); key.position.set(-4, 6, 5);
  const rimLight = new THREE.DirectionalLight(0xdfe6ff, 1.1); rimLight.position.set(5, 2, -4);
  scene.add(key, rimLight, new THREE.HemisphereLight(0xffffff, 0xd9dce6, 0.45));

  const polished = new THREE.MeshStandardMaterial({ color: 0xe4e7ec, metalness: 1, roughness: 0.14 });
  const bridgeMat = new THREE.MeshStandardMaterial({ color: 0xd3d7de, metalness: 1, roughness: 0.26, bumpMap: genevaStripes(), bumpScale: 0.16 });
  const brushed = new THREE.MeshStandardMaterial({ color: 0xc3c8d0, metalness: 1, roughness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x8c939d, metalness: 1, roughness: 0.38 });
  const grain = perlage();
  const plateMat = new THREE.MeshStandardMaterial({ color: 0xd3d7de, metalness: 0.75, roughness: 0.45, bumpMap: grain, bumpScale: 0.45, envMapIntensity: 1.3 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xdcd5c3, metalness: 1, roughness: 0.24 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xe8cf8f, metalness: 1, roughness: 0.2 });
  const blued = new THREE.MeshStandardMaterial({ color: 0x2c44d8, metalness: 1, roughness: 0.28 });
  const jewelMat = new THREE.MeshPhysicalMaterial({ color: 0x2440ff, metalness: 0, roughness: 0.05, clearcoat: 1, emissive: 0x0a1aa0, emissiveIntensity: 0.3 });
  const steelBall = new THREE.MeshStandardMaterial({ color: 0xf2f4f7, metalness: 1, roughness: 0.06 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xeef2ff, metalness: 0, roughness: 0.05, transparent: true, opacity: 0.16, depthWrite: false,
    clearcoat: 0, specularIntensity: 0.35, envMapIntensity: 0.12, side: THREE.FrontSide });
  // Glass edges: a darker outer line and a bright inner highlight define each ring.
  const edgeGlass = new THREE.MeshStandardMaterial({ color: 0x8e9ac8, metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.75 });
  const rimGlass = new THREE.MeshPhysicalMaterial({ color: 0xdfe5fb, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.5, clearcoat: 1, envMapIntensity: 1.0, side: THREE.DoubleSide });
  const cubeMat = new THREE.MeshPhysicalMaterial({ color: 0x1f3cf0, metalness: 0.1, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.04, emissive: 0x0a1fb8, emissiveIntensity: 0.4 });

  const root = new THREE.Group(); root.scale.setScalar(0.88); scene.add(root);
  const parts = [];
  /** Registers an animated part: `child` sits in a wrapper at `at`; the wrapper flies in from `from` (offsets). */
  function part(parent, child, { at = [0, 0, 0], from = {}, start = 0, dur = 0.7, ease = 'back', gate = null, fade = null }) {
    const wrap = new THREE.Group();
    wrap.position.set(...at);
    wrap.add(child);
    parent.add(wrap);
    // Every piece enters like the glass rings: from off screen, along the direction it already came from,
    // at full size, on one long soft ease. Nothing pops into view next to the model.
    const fp = new THREE.Vector3(...(from.p ?? [0, 0, 0])).multiplyScalar(0.8);
    if (fp.length() < 5) {
      const dir = fp.lengthSq() > 1e-6 ? fp.clone() : new THREE.Vector3(at[0], at[1], Math.max(0.4, at[2] + 0.4));
      dir.normalize();
      const flat = Math.hypot(dir.x, dir.y);
      if (flat > 0.35) fp.copy(dir.multiplyScalar(OFFSCREEN / flat)); // sideways: until the screen edge is behind it
      else fp.copy(dir.multiplyScalar(dir.z > 0 ? TOWARD_VIEWER : OFFSCREEN)); // straight on: from the viewer or out of the depth
    }
    parts.push({ wrap, base: new THREE.Vector3(...at), fp, fr: new THREE.Vector3(...(from.r ?? [0, 0, 0])).multiplyScalar(0.35),
      fs: 1, start: start * speed * PACE, dur: Math.max(dur, MIN_DUR) * Math.max(0.7, speed) * PACE, ease: 'expo', gate, fade, seed: Math.random() * 10,
      wob: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize() });
    return wrap;
  }
  const mesh = (geometry, material) => new THREE.Mesh(geometry, material);
  const m4 = new THREE.Matrix4(); const quat = new THREE.Quaternion();

  // ---------------------------------------------------------------- gimbal: outer ring with engraved ticks
  const gimbal = new THREE.Group(); gimbal.rotation.set(0.08, -0.28, 0.04); root.add(gimbal); // the movement faces the viewer
  const outerSpin = new THREE.Group();
  const outerBand = mesh(latheRing(1.52, 1.66, 0.4, 0.03), polished); outerBand.rotation.z = Math.PI / 2;
  outerSpin.add(outerBand);
  const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.012, 0.05, 0.006), dark, 240);
  for (let i = 0; i < 240; i++) {
    const a = ((i % 120) / 120) * TAU; const side = i < 120 ? 1 : -1; const long = (i % 120) % 10 === 0 ? 1.8 : 1;
    quat.setFromEuler(new THREE.Euler(a, 0, 0));
    m4.compose(new THREE.Vector3(side * 0.17, Math.cos(a) * 1.665, Math.sin(a) * 1.665), quat, new THREE.Vector3(1, long, 1));
    ticks.setMatrixAt(i, m4);
  }
  outerSpin.add(ticks);
  part(gimbal, outerSpin, { from: { p: [0, 1, 0], r: [0, 3.4, 0.6] }, start: 1.95, dur: 1.05, ease: 'expo', gate: 'block' });

  // ---------------------------------------------------------------- inner case: a deep bearing case
  const caseTilt = new THREE.Group(); gimbal.add(caseTilt);
  const caseGroup = new THREE.Group(); caseTilt.add(caseGroup);
  const caseShell = mesh(latheRing(1.06, 1.22, 0.62, 0.05, 200), polished); caseShell.rotation.x = Math.PI / 2;
  for (const z of [-0.16, 0.0, 0.16]) { const groove = mesh(new THREE.TorusGeometry(1.222, 0.006, 8, 200), dark); groove.position.z = z; caseShell.add(groove); groove.rotation.x = -Math.PI / 2; groove.position.set(0, z, 0); }
  part(caseGroup, caseShell, { from: { p: [0, -1, 0], r: [0, 0, -3] }, start: 1.55, dur: 1.0, ease: 'expo', gate: 'price' });
  // Front lip: a brushed ring, a race groove, 48 polished balls in a gold cage, and an engraved bezel.
  const lip = new THREE.Group();
  // The race: an outer and an inner track with 56 polished balls between them, held by a gold cage, plus a
  // second race at the back of the case, visible through the skeleton movement.
  const lipRing = mesh(latheRing(0.98, 1.1, 0.05, 0.015, 200), brushed); lipRing.rotation.x = Math.PI / 2; lipRing.position.z = 0.25;
  const race = new THREE.Group();
  for (const [radius, tube] of [[1.09, 0.016], [1.0, 0.016]]) { const track = mesh(new THREE.TorusGeometry(radius, tube, 16, 220), polished); track.position.z = 0.29; race.add(track); }
  const balls = new THREE.InstancedMesh(new THREE.SphereGeometry(0.036, 24, 16), steelBall, 56);
  for (let i = 0; i < 56; i++) { const a = (i / 56) * TAU; m4.makeTranslation(Math.cos(a) * 1.045, Math.sin(a) * 1.045, 0.29); balls.setMatrixAt(i, m4); }
  const cage = new THREE.Group();
  const cageRing = mesh(new THREE.TorusGeometry(1.045, 0.007, 8, 220), gold); cageRing.position.z = 0.322; cage.add(cageRing);
  const bars = new THREE.InstancedMesh(new THREE.BoxGeometry(0.012, 0.05, 0.03), gold, 56);
  for (let i = 0; i < 56; i++) { const a = ((i + 0.5) / 56) * TAU; quat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), a); m4.compose(new THREE.Vector3(Math.cos(a) * 1.045, Math.sin(a) * 1.045, 0.3), quat, new THREE.Vector3(1, 1, 1)); bars.setMatrixAt(i, m4); }
  cage.add(bars);
  const backBalls = new THREE.InstancedMesh(new THREE.SphereGeometry(0.03, 16, 12), steelBall, 48);
  for (let i = 0; i < 48; i++) { const a = (i / 48) * TAU; m4.makeTranslation(Math.cos(a) * 1.04, Math.sin(a) * 1.04, -0.27); backBalls.setMatrixAt(i, m4); }
  const backTrack = mesh(new THREE.TorusGeometry(1.04, 0.012, 12, 200), polished); backTrack.position.z = -0.27;
  race.add(backBalls, backTrack);
  const engraveMat = new THREE.MeshBasicMaterial({ map: engravedTexture('OATHBOOK · SWEAR YOUR TRADE · KEEP YOUR WORD · '), transparent: true, depthWrite: false, opacity: 0 });
  const engraving = mesh(polarAnnulus(1.115, 1.205), engraveMat); engraving.rotation.x = Math.PI / 2; engraving.position.z = 0.312;
  lip.add(lipRing, race, balls, cage, engraving);
  part(caseGroup, lip, { from: { p: [0, 0, 1.4], r: [0, 0, 2.5], s: 1.3 }, start: 1.8, dur: 0.9, ease: 'back', gate: 'price', fade: [engraveMat] });

  /** A ball-bearing pivot along +X: housing, races, twelve balls, shaft, washer, hex nut, finial and blued screws. */
  function bearing() {
    const b = new THREE.Group();
    const housing = mesh(new THREE.CylinderGeometry(0.16, 0.17, 0.14, 48), brushed); housing.rotation.z = Math.PI / 2;
    const face = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.01, 48), polished); face.rotation.z = Math.PI / 2; face.position.x = 0.075;
    const outerRace = mesh(new THREE.TorusGeometry(0.105, 0.016, 12, 48), polished); outerRace.rotation.y = Math.PI / 2; outerRace.position.x = 0.085;
    const innerRace = mesh(new THREE.TorusGeometry(0.06, 0.012, 12, 48), polished); innerRace.rotation.y = Math.PI / 2; innerRace.position.x = 0.085;
    const ring = new THREE.InstancedMesh(new THREE.SphereGeometry(0.019, 16, 12), steelBall, 12);
    for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; m4.makeTranslation(0.088, Math.cos(a) * 0.083, Math.sin(a) * 0.083); ring.setMatrixAt(i, m4); }
    const shaft = mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.42, 32), polished); shaft.rotation.z = Math.PI / 2; shaft.position.x = 0.2;
    const washer = mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.015, 40), dark); washer.rotation.z = Math.PI / 2; washer.position.x = 0.33;
    const nut = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 6), polished); nut.rotation.z = Math.PI / 2; nut.position.x = 0.365;
    const tip = mesh(new THREE.SphereGeometry(0.03, 20, 14), polished); tip.position.x = 0.4;
    b.add(housing, face, outerRace, innerRace, ring, shaft, washer, nut, tip);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU + 0.5;
      const screw = mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.02, 16), blued); screw.rotation.z = Math.PI / 2; screw.position.set(0.08, Math.cos(a) * 0.135, Math.sin(a) * 0.135);
      b.add(screw);
    }
    return b;
  }
  for (const side of [1, -1]) { // case pivots, joining the case to the outer ring
    const b = bearing(); if (side < 0) b.rotation.y = Math.PI; b.scale.setScalar(1.35);
    part(caseTilt, b, { at: [side * 1.2, 0, 0], from: { p: [side * 1.4, 0, 0], r: [side * 3, 0, 0] }, start: 2.15, dur: 0.6, ease: 'back', gate: 'price' });
  }
  for (const side of [1, -1]) { // axle bearings at the top and bottom of the outer ring
    const b = bearing(); b.rotation.z = side * Math.PI / 2;
    part(outerSpin, b, { at: [0, side * 1.62, 0], from: { p: [0, side * 1.2, 0], r: [0, side * 3, 0] }, start: 2.3, dur: 0.6, ease: 'back', gate: 'block' });
    const capGroup = new THREE.Group();
    const cap = mesh(knurled(0.11, 0.08), polished); cap.rotation.x = Math.PI / 2;
    const finial = mesh(new THREE.SphereGeometry(0.07, 24, 16), polished); finial.position.y = side * 0.08;
    capGroup.add(cap, finial);
    part(gimbal, capGroup, { at: [0, side * 2.06, 0], from: { p: [0, side * 1.6, 0] }, start: 2.45, dur: 0.6, ease: 'back', gate: 'block' });
  }
  // A knurled crown on the case, with a jewel.
  const crown = new THREE.Group();
  const crownStem = mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.16, 20), polished); crownStem.position.y = 0.08;
  const crownHead = mesh(knurled(0.11, 0.12, 36), polished); crownHead.rotation.x = Math.PI / 2; crownHead.position.y = 0.2;
  const crownJewel = mesh(new THREE.SphereGeometry(0.035, 16, 12), jewelMat); crownJewel.position.y = 0.27;
  crown.add(crownStem, crownHead, crownJewel);
  crown.rotation.z = -Math.PI / 4;
  part(caseGroup, crown, { at: [0.86, 0.86, 0], from: { p: [0.6, 0.6, 0], s: 0.2 }, start: 2.6, dur: 0.5, ease: 'back', gate: 'price' });

  // ---------------------------------------------------------------- the movement
  const movement = new THREE.Group(); movement.position.z = -0.1; caseGroup.add(movement);
  const plate = mesh(new THREE.CylinderGeometry(1.02, 1.02, 0.05, 120), plateMat); plate.rotation.x = Math.PI / 2;
  part(movement, plate, { at: [0, 0, -0.12], from: { p: [0, 0, -2.5], r: [0, 0, -1], s: 0.5 }, start: 0.15, dur: 0.75, ease: 'expo' });
  const train = [];
  function wheel({ teeth, radius, kind = 'spur', windows = 4, material = brass, pinion = true }, x, y, z, sign, i) {
    const spinner = new THREE.Group();
    spinner.add(mesh(gearGeometry({ teeth, radius, kind, windows }), material));
    if (pinion) { const p = mesh(gearGeometry({ teeth: 8, radius: radius * 0.24, windows: 0, depth: 0.08 }), polished); p.position.z = 0.04; spinner.add(p); }
    const arbor = mesh(new THREE.CylinderGeometry(radius * 0.06, radius * 0.06, 0.2, 16), polished); arbor.rotation.x = Math.PI / 2; spinner.add(arbor);
    const dir = new THREE.Vector3(x || 0.3, y || 0.3, 0).normalize();
    part(movement, spinner, { at: [x, y, z], from: { p: [dir.x * 2.6, dir.y * 2.6, 1.6], r: [0.6, -0.4, -7 * sign], s: 0.7 }, start: 0.4 + i * 0.12, dur: 0.8, ease: 'back' });
    train.push({ spinner, ratio: sign * (60 / teeth) });
  }
  wheel({ teeth: 60, radius: 0.38, windows: 4 }, 0, 0, 0.0, 1, 0); // centre wheel
  wheel({ teeth: 48, radius: 0.28, windows: 4, material: polished }, 0.47, -0.24, 0.03, -1, 1); // third wheel
  wheel({ teeth: 40, radius: 0.24, windows: 5 }, 0.12, -0.6, 0.05, 1, 2); // fourth wheel
  wheel({ teeth: 20, radius: 0.16, kind: 'club', windows: 5, material: polished, pinion: false }, 0.66, 0.16, 0.06, -1, 3); // escape wheel
  // Mainspring barrel, its cover, ratchet wheel and blued screw; the click holds the ratchet.
  const barrel = new THREE.Group();
  barrel.add(mesh(gearGeometry({ teeth: 72, radius: 0.37, windows: 0, depth: 0.1 }), brass));
  const cover = mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.02, 64), plateMat); cover.rotation.x = Math.PI / 2; cover.position.z = 0.06; barrel.add(cover);
  const ratchet = mesh(gearGeometry({ teeth: 28, radius: 0.22, kind: 'ratchet', windows: 0, depth: 0.03 }), polished); ratchet.position.z = 0.085; barrel.add(ratchet);
  const barrelText = new THREE.MeshBasicMaterial({ map: engravedTexture('OATHBOOK · CALIBRE 25 · '), transparent: true, depthWrite: false });
  const barrelRing = mesh(polarAnnulus(0.235, 0.29, 128), barrelText); barrelRing.rotation.x = Math.PI / 2; barrelRing.position.z = 0.072; barrel.add(barrelRing);
  const ratchetScrew = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.03, 24), blued); ratchetScrew.rotation.x = Math.PI / 2; ratchetScrew.position.z = 0.11; barrel.add(ratchetScrew);
  part(movement, barrel, { at: [-0.42, 0.38, 0.02], from: { p: [-2.4, 2.2, 1.4], r: [0.8, 0.5, 6], s: 0.6 }, start: 0.35, dur: 0.85, ease: 'back' });
  train.push({ spinner: barrel, ratio: 0.2 });
  const clickShape = new THREE.Shape(); clickShape.moveTo(0, 0); clickShape.lineTo(0.16, 0.03); clickShape.lineTo(0.17, 0.06); clickShape.lineTo(0.02, 0.05); clickShape.closePath();
  part(movement, mesh(new THREE.ExtrudeGeometry(clickShape, { depth: 0.02, bevelEnabled: false }), polished), { at: [-0.22, 0.58, 0.1], from: { p: [0, 0.6, 0.6], s: 0.1 }, start: 1.25, dur: 0.4, ease: 'back' });
  // Pallet fork with two pallet jewels.
  const fork = new THREE.Group();
  const forkShape = new THREE.Shape(); forkShape.moveTo(-0.13, -0.02); forkShape.lineTo(0.13, -0.02); forkShape.lineTo(0.13, 0.02); forkShape.lineTo(0.02, 0.03); forkShape.lineTo(0.0, 0.2); forkShape.lineTo(-0.02, 0.03); forkShape.lineTo(-0.13, 0.02); forkShape.closePath();
  fork.add(mesh(new THREE.ExtrudeGeometry(forkShape, { depth: 0.02, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.003 }), polished));
  for (const x of [-0.12, 0.12]) { const stone = mesh(new THREE.BoxGeometry(0.03, 0.02, 0.02), jewelMat); stone.position.set(x, -0.02, 0.01); fork.add(stone); }
  part(movement, fork, { at: [0.6, 0.38, 0.1], from: { p: [1, 0.8, 0.8], r: [0, 0, 4], s: 0.3 }, start: 1.15, dur: 0.5, ease: 'back' });
  // Balance wheel: gold rim and arms, twelve timing screws, a blued hairspring.
  const balance = new THREE.Group();
  balance.add(mesh(new THREE.TorusGeometry(0.21, 0.016, 12, 72), gold));
  for (let i = 0; i < 3; i++) { const arm = mesh(new THREE.BoxGeometry(0.42, 0.014, 0.012), gold); arm.rotation.z = (i / 3) * Math.PI; balance.add(arm); }
  for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; const s = mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.035, 10), polished); s.rotation.z = a + Math.PI / 2; s.position.set(Math.cos(a) * 0.235, Math.sin(a) * 0.235, 0); balance.add(s); }
  const spring = mesh(hairspring(0.03, 0.17, 9), blued); spring.position.z = 0.03; balance.add(spring);
  part(movement, balance, { at: [0.36, 0.62, 0.16], from: { p: [1.6, 1.8, 1.6], r: [1.2, -1, 5], s: 0.4 }, start: 1.3, dur: 0.75, ease: 'back' });
  // Bridges and the balance cock.
  function bridge(a0, a1, rIn, rOut, rot, z, i) {
    const s = new THREE.Shape(); s.absarc(0, 0, rOut, a0, a1, false); s.absarc(0, 0, rIn, a1, a0, true); s.closePath();
    const g = new THREE.Group();
    const m = mesh(new THREE.ExtrudeGeometry(s, { depth: 0.035, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 3, curveSegments: 40 }), bridgeMat);
    m.rotation.z = rot; g.add(m);
    part(movement, g, { at: [0, 0, z], from: { p: [0, 0, 2.2], r: [0.9, 0.3, 0.6], s: 1.15 }, start: 1.0 + i * 0.12, dur: 0.6, ease: 'back' });
  }
  bridge(0.1, 1.05, 0.8, 0.99, 0, 0.12, 0);
  bridge(0.1, 1.0, 0.8, 0.99, 2.25, 0.12, 1);
  bridge(0.1, 0.9, 0.8, 0.99, 4.25, 0.12, 2);
  const cock = new THREE.Shape(); cock.moveTo(0.78, 0.38); cock.quadraticCurveTo(0.6, 0.62, 0.4, 0.66); cock.lineTo(0.36, 0.58); cock.quadraticCurveTo(0.56, 0.52, 0.72, 0.3); cock.closePath();
  part(movement, mesh(new THREE.ExtrudeGeometry(cock, { depth: 0.03, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006 }), polished),
    { at: [0, 0, 0.2], from: { p: [0.8, 0.8, 1.4], r: [0.5, 0, 1], s: 1.2 }, start: 1.45, dur: 0.55, ease: 'back' });
  // Sixteen heat-blued screws twist in; jewels in gold chatons pop into the bridges.
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU + 0.21; const r = i % 2 ? 0.9 : 0.86;
    const screw = new THREE.Group();
    const head = mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.028, 24), blued); head.rotation.x = Math.PI / 2;
    const slot = mesh(new THREE.BoxGeometry(0.06, 0.01, 0.01), dark); slot.position.z = 0.015; slot.rotation.z = a * 3;
    screw.add(head, slot);
    part(movement, screw, { at: [Math.cos(a) * r, Math.sin(a) * r, 0.17], from: { p: [0, 0, 0.9], r: [0, 0, 9] }, start: 1.55 + i * 0.03, dur: 0.45, ease: 'cubic' });
  }
  [[0, 0], [0.47, -0.24], [0.12, -0.6], [0.66, 0.16], [0.36, 0.62], [-0.42, 0.38], [0.6, 0.38], [-0.6, -0.5], [-0.75, 0.05]].forEach(([x, y], i) => {
    const j = new THREE.Group();
    const chaton = mesh(new THREE.TorusGeometry(0.034, 0.011, 10, 32), gold);
    const stone = mesh(new THREE.SphereGeometry(0.024, 20, 14), jewelMat); stone.scale.z = 0.6;
    j.add(chaton, stone);
    part(movement, j, { at: [x, y, 0.19], from: { s: 0.01 }, start: 1.75 + i * 0.04, dur: 0.4, ease: 'back' });
  });
  // Centre hub: a stacked bearing (cannon pinion, hour wheel, ball race, domed cap).
  const hub = new THREE.Group();
  [[0.14, 0.03, brushed], [0.11, 0.05, polished], [0.085, 0.07, gold], [0.06, 0.09, polished]].forEach(([r, z, m]) => {
    const c = mesh(new THREE.CylinderGeometry(r, r, 0.025, 48), m); c.rotation.x = Math.PI / 2; c.position.z = z; hub.add(c);
  });
  const hubRace = new THREE.InstancedMesh(new THREE.SphereGeometry(0.012, 12, 10), steelBall, 16);
  for (let i = 0; i < 16; i++) { const a = (i / 16) * TAU; m4.makeTranslation(Math.cos(a) * 0.125, Math.sin(a) * 0.125, 0.05); hubRace.setMatrixAt(i, m4); }
  const dome = mesh(new THREE.SphereGeometry(0.05, 24, 16, 0, TAU, 0, Math.PI / 2), polished); dome.rotation.x = Math.PI / 2; dome.position.z = 0.1;
  hub.add(hubRace, dome);
  part(movement, hub, { at: [0, 0, 0.12], from: { p: [0, 0, 1.8], r: [0, 0, 8], s: 0.3 }, start: 1.85, dur: 0.6, ease: 'back' });

  // ---------------------------------------------------------------- lane rings
  const laneTilt = new THREE.Group(); laneTilt.rotation.set(0.5, 0.18, 0.4); root.add(laneTilt);
  const lanes = LANES.map((lane, i) => {
    const spin = new THREE.Group();
    const face = mesh(latheRing(lane.radius - RING_WIDTH / 2, lane.radius + RING_WIDTH / 2, RING_THICKNESS, 0.05, 220), glass); face.renderOrder = 1;
    spin.add(face);
    for (const edge of [lane.radius - RING_WIDTH / 2, lane.radius + RING_WIDTH / 2 - 0.028]) {
      const rim = mesh(latheRing(edge, edge + 0.028, RING_THICKNESS * 1.02, 0.01, 220), rimGlass); rim.renderOrder = 2; spin.add(rim);
    }
    const outerLine = mesh(latheRing(lane.radius + RING_WIDTH / 2 - 0.006, lane.radius + RING_WIDTH / 2 + 0.004, RING_THICKNESS * 1.04, 0.003, 220), edgeGlass); outerLine.renderOrder = 2; spin.add(outerLine);
    const labelMat = new THREE.MeshBasicMaterial({ map: laneTexture(lane.label), transparent: true, depthWrite: false, toneMapped: false, opacity: 0 });
    const label = mesh(polarAnnulus(lane.radius - RING_WIDTH * 0.42, lane.radius + RING_WIDTH * 0.42), labelMat);
    label.position.y = RING_THICKNESS / 2 + 0.003; label.renderOrder = 3;
    spin.add(label);
    spin.rotation.y = i * 1.3;
    // The glass rings fall from above, one after another from the inside out: straight down in screen space (world up,
    // expressed in the tilted ring plane), with a slight sway, slowing to a soft landing.
    const fall = new THREE.Vector3(0, 8.5 + i * 0.9, 0).applyQuaternion(laneTilt.quaternion.clone().invert());
    part(laneTilt, spin, { from: { p: [fall.x, fall.y, fall.z], r: [(i % 2 ? 1 : -1) * 0.35, 0.8, (i % 2 ? -1 : 1) * 0.25] },
      start: 2.3 + i * 0.32, dur: 1.5, ease: 'expo', gate: i < 2 ? 'ens' : 'activity', fade: [labelMat] });
    return { ...lane, spin, cubes: [], speed: 0.045 + i * 0.016 };
  });
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, opacity: 0 });
  const shadow = mesh(new THREE.PlaneGeometry(8, 8), shadowMat); shadow.rotation.x = -Math.PI / 2; shadow.position.y = -2.7; root.add(shadow);

  // ---------------------------------------------------------------- swaps as cubes
  const clock = { t: 0 };
  const cubeGeo = new RoundedBoxGeometry(0.19, 0.19, 0.19, 3, 0.035);
  let pendingSwaps = null;
  function placeSwaps(swaps) {
    for (const lane of lanes) { for (const c of lane.cubes) lane.spin.remove(c); lane.cubes = []; }
    let n = 0;
    for (const swap of swaps) {
      const lane = lanes.find(l => l.key === swap.lane);
      if (!lane || lane.cubes.length >= 7) continue;
      const cube = mesh(cubeGeo, cubeMat);
      cube.userData = { swap, angle: Math.random() * TAU, spin: Math.random() * Math.PI, rate: 0.05 + Math.random() * 0.05, born: clock.t + n++ * 0.07 };
      cube.position.y = RING_THICKNESS / 2 + 0.1;
      cube.scale.setScalar(0.001);
      lane.spin.add(cube); lane.cubes.push(cube);
    }
  }

  // ---------------------------------------------------------------- interaction
  const raycaster = new THREE.Raycaster(); const pointer = new THREE.Vector2(10, 10);
  let hovered = null;
  canvas.addEventListener('pointermove', e => { const r = canvas.getBoundingClientRect(); pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1; pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1; });
  canvas.addEventListener('pointerleave', () => { pointer.set(10, 10); });
  canvas.addEventListener('click', () => { if (hovered) onSwapClick(hovered.userData.swap); });
  function pick() {
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(lanes.flatMap(l => l.cubes), false)[0]?.object ?? null;
    if (hit !== hovered) { hovered = hit; canvas.style.cursor = hit ? 'pointer' : ''; onSwapHover(hit ? hit.userData.swap : null); }
  }

  // ---------------------------------------------------------------- assembly state
  const gates = {}; // stage name -> { at, ok }
  let skip = false;
  let assembledFired = false; const assembledCallbacks = [];
  function progress(p, t) {
    if (reduced) return 1;
    const g = p.gate ? gates[p.gate] : { at: 0, ok: true };
    if (!g) return 0;
    const begin = skip ? g.at : Math.max(p.start, g.at);
    const raw = clamp01((t - begin) / (skip ? 0.3 : p.dur));
    return g.ok ? raw : Math.min(raw, 0.3);
  }
  const settled = t => parts.every(p => { const g = p.gate ? gates[p.gate] : { ok: true }; return g && (!g.ok || progress(p, t) >= 1); });

  // ---------------------------------------------------------------- loop
  let drive = 0, impulse = 0, last = performance.now(), visible = true, raf = 0, distance = 12.4, liveSince = null;
  let startedAt = performance.now();
  function frame(now) {
    // The sequence follows real time, so a slow device still finishes it on schedule; motion uses a capped step.
    const dt = Math.min(0.05, (now - last) / 1000); last = now; clock.t = (now - startedAt) / 1000;
    const t = clock.t;
    for (const p of parts) {
      const k = progress(p, t);
      const e = k >= 1 ? 1 : EASE[p.ease](k);
      const waiting = k === 0;
      // Nothing shows before its moment, but never by toggling visibility (that recompiles shaders mid-animation).
      const hidden = waiting && !skip && t < p.start - 0.05;
      const drift = waiting ? Math.sin(t * 1.3 + p.seed) * 0.08 : 0;
      if (k >= 1 && p.landed === undefined) p.landed = skip || reduced ? -99 : t;
      const tau = k >= 1 ? t - p.landed : 99;
      const settle = tau < 1.4 ? Math.exp(-5.5 * tau) * Math.sin(tau * 21) : 0; // damped, like metal seating on metal
      const dip = settle * 0.022 / (p.fp.length() || 1), tilt = settle * 0.045;
      p.wrap.position.set(p.base.x + p.fp.x * (1 - e + dip), p.base.y + p.fp.y * (1 - e + dip) + drift, p.base.z + p.fp.z * (1 - e + dip));
      p.wrap.rotation.set(p.fr.x * (1 - e) + tilt * p.wob.x, p.fr.y * (1 - e) + tilt * p.wob.y + (waiting ? t * 0.3 : 0), p.fr.z * (1 - e) + tilt * p.wob.z);
      p.wrap.scale.setScalar(hidden ? 0.0001 : Math.max(0.001, lerp(p.fs, 1, e)));
      if (p.fade) for (const m of p.fade) m.opacity = clamp01((k - 0.65) / 0.35);
    }
    shadowMat.opacity = reduced ? 1 : clamp01((t - 0.3) / 2.5);
    const done = settled(t);
    if (done && liveSince === null) liveSince = t;
    if (done && pendingSwaps) { placeSwaps(pendingSwaps); pendingSwaps = null; }
    if (done && !assembledFired) { assembledFired = true; for (const cb of assembledCallbacks) cb(); }
    impulse *= 0.94;
    // The movement stays still while it is built, then starts: the amplitude builds over the first second.
    const run = done && !reduced ? t - liveSince : 0;
    const amp = done ? (reduced ? 1 : clamp01(run / 1.1)) : 0;
    const beats = run * BEATS, beat = Math.floor(beats), inBeat = beats - beat;
    const snap = EASE.quint(clamp01(inBeat / 0.22)); // each tick lands fast and holds still, as a real escapement does
    drive += impulse * dt * 3;
    const ticked = (beat + snap) * STEP;
    for (const w of train) w.spinner.rotation.z = (ticked + drive) * w.ratio;
    const swing = Math.sin(Math.PI * beats); // crosses zero on every beat
    balance.rotation.z = swing * 2.1 * amp;
    spring.scale.set(1 + swing * 0.07 * amp, 1 + swing * 0.07 * amp, 1);
    fork.rotation.z = (beat % 2 ? 1 : -1) * (2 * snap - 1) * 0.13 * amp;
    hub.rotation.z = (ticked + drive) * 0.5;
    // Light: the key slowly circles, so reflections travel across the metal as they would under a moving lamp.
    key.position.set(Math.cos(t * 0.16) * -4.6, 6, 4 + Math.sin(t * 0.16) * 2.2);
    outerSpin.rotation.y = done ? (t - liveSince) * 0.2 : 0;
    caseTilt.rotation.x = Math.sin(t * 0.4) * 0.07;
    for (const lane of lanes) {
      lane.spin.rotation.y += dt * lane.speed;
      for (const cube of lane.cubes) {
        cube.userData.angle += dt * cube.userData.rate;
        const a = cube.userData.angle;
        cube.position.x = Math.cos(a) * lane.radius; cube.position.z = -Math.sin(a) * lane.radius;
        cube.rotation.set(cube.userData.spin + t * 0.6, a, cube.userData.spin);
        const pop = EASE.back(clamp01((t - cube.userData.born) / 0.45));
        cube.scale.setScalar(Math.max(0.001, pop));
      }
    }
    // Intro camera: starts close on the movement and pulls back as the model completes.
    const zoom = mode === 'intro' && !skip ? lerp(0.7, 1, EASE.cubic(clamp01(t / 6.9))) : 1;
    camera.position.set(0, 0.4, distance * zoom);
    camera.lookAt(0, 0, 0);
    const turn = mode === 'intro' && !skip ? -0.5 * (1 - EASE.cubic(clamp01(t / 7))) : 0;
    // No cursor reaction: the model only turns as part of the intro.
    root.rotation.y = lerp(root.rotation.y, turn, 0.06);
    pick();
    renderer.render(scene, camera);
    raf = visible && !(reduced && assembledFired) ? requestAnimationFrame(frame) : 0;
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    distance = w / h < 1 ? 12.4 / Math.max(0.6, w / h) : 12.4;
    camera.updateProjectionMatrix();
    if (!raf) renderer.render(scene, camera);
  }
  new ResizeObserver(resize).observe(canvas); resize();
  const wake = () => { if (!raf && visible) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting && !document.hidden; wake(); });
  io.observe(canvas);
  document.addEventListener('visibilitychange', () => { visible = !document.hidden; wake(); });
  // Warm up before the clock starts: compile every shader and upload every texture, so nothing hitches later.
  (async () => {
    try { await renderer.compileAsync(scene, camera); } catch { renderer.compile(scene, camera); }
    scene.traverse(o => { const m = o.material; if (m?.map) renderer.initTexture(m.map); if (m?.bumpMap) renderer.initTexture(m.bumpMap); });
    startedAt = performance.now(); last = startedAt;
    raf = requestAnimationFrame(frame);
  })();
  // Adaptive quality: if the first seconds run slowly, render fewer pixels rather than drop frames.
  let frames = 0; const fpsFrom = performance.now();
  const fpsCheck = () => {
    frames++;
    if (performance.now() - fpsFrom < 1500) requestAnimationFrame(fpsCheck);
    else if (frames / 1.5 < 40 && pixelRatio > 1) { pixelRatio = 1; renderer.setPixelRatio(1); resize(); }
  };
  requestAnimationFrame(fpsCheck);

  return {
    /** A data source reported in: its parts assemble (ok) or stay apart (failed). */
    stage(name, ok) { gates[name] = { at: clock.t, ok }; wake(); },
    setSwaps(swaps) { if (assembledFired) placeSwaps(swaps); else pendingSwaps = swaps; wake(); },
    tick() { impulse = 1; wake(); },
    /** Skip the choreography: every part whose data is in snaps into place. */
    finish() { skip = true; wake(); },
    onAssembled(cb) { if (assembledFired) cb(); else assembledCallbacks.push(cb); },
    /** Camera distance the model uses at an aspect ratio (for matching its size across canvases). */
    distanceFor: aspect => (aspect < 1 ? 12.4 / Math.max(0.6, aspect) : 12.4),
    /** Pixel density: modest full screen, sharper once the canvas is smaller. */
    setQuality(high) { pixelRatio = Math.min(window.devicePixelRatio, high ? 2 : 1.25); renderer.setPixelRatio(pixelRatio); resize(); },
    dispose() { cancelAnimationFrame(raf); io.disconnect(); renderer.dispose(); pmrem.dispose(); },
  };
}
