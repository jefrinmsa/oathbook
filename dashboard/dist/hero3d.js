// Oathbook's hero model, built in code with three.js: a gimballed watch movement inside four glass rings, one per
// fee lane. The rings carry blue cubes, one per real recent swap in that lane, and the movement's gears turn with
// each new Sepolia block. While live data loads, the model is apart; each part locks into place as its data arrives.
//   const model = mountOathModel(canvas); model.stage('block', true); model.setSwaps([...]); model.tick();
import * as THREE from 'three';
import { RoomEnvironment } from './vendor/three/addons/RoomEnvironment.js';
import { RoundedBoxGeometry } from './vendor/three/addons/RoundedBoxGeometry.js';

export const LANES = [
  { key: 'oath', label: 'OATH  0.30 → 0.05%', radius: 1.78 },
  { key: 'normal', label: 'NORMAL  0.30%', radius: 2.2 },
  { key: 'frontrun', label: 'FRONT-RUN  0.60%', radius: 2.62 },
  { key: 'breaker', label: 'BREAKER  1.00%', radius: 3.04 },
];
const RING_WIDTH = 0.34;
const RING_THICKNESS = 0.11;
const STAGES = ['block', 'price', 'ens', 'activity'];

// ---------------------------------------------------------------- geometry helpers
/** A rounded rectangle profile spun around Y: a flat annulus (wide in X) or a band (tall in Y). */
function latheRing(inner, outer, height, corner = 0.02, segments = 160) {
  const pts = [];
  const steps = 4;
  const arc = (cx, cy, from) => {
    for (let i = 0; i <= steps; i++) {
      const a = from + (i / steps) * (Math.PI / 2);
      pts.push(new THREE.Vector2(cx + Math.cos(a) * corner, cy + Math.sin(a) * corner));
    }
  };
  arc(outer - corner, -height / 2 + corner, -Math.PI / 2);
  arc(outer - corner, height / 2 - corner, 0);
  arc(inner + corner, height / 2 - corner, Math.PI / 2);
  arc(inner + corner, -height / 2 + corner, Math.PI);
  pts.push(pts[0].clone());
  return new THREE.LatheGeometry(pts, segments);
}

/** An annulus in the XZ plane with polar UVs (u around, v across), so text drawn on a canvas follows the ring. */
function polarAnnulus(inner, outer, segments = 256) {
  const positions = []; const uvs = []; const index = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const c = Math.cos(a); const s = Math.sin(a);
    positions.push(c * inner, 0, -s * inner, c * outer, 0, -s * outer);
    uvs.push(1 - i / segments, 0, 1 - i / segments, 1); // u runs clockwise seen from above, so text reads forwards
    if (i < segments) {
      const k = i * 2;
      index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** A spur gear: trapezoid teeth, a centre bore and spoke windows, extruded with a small bevel. */
function gearGeometry({ teeth, radius, toothDepth = radius * 0.12, bore = radius * 0.16, windows = 5, depth = 0.05 }) {
  const shape = new THREE.Shape();
  const root = radius - toothDepth;
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const pts = [[root, a], [root, a + step * 0.22], [radius, a + step * 0.36], [radius, a + step * 0.64], [root, a + step * 0.78]];
    pts.forEach(([r, t], j) => (i === 0 && j === 0 ? shape.moveTo(r * Math.cos(t), r * Math.sin(t)) : shape.lineTo(r * Math.cos(t), r * Math.sin(t))));
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  if (windows > 0) {
    const rIn = bore + radius * 0.12; const rOut = root - radius * 0.12;
    if (rOut - rIn > radius * 0.12) {
      for (let w = 0; w < windows; w++) {
        const a0 = (w / windows) * Math.PI * 2 + 0.16;
        const a1 = ((w + 1) / windows) * Math.PI * 2 - 0.16;
        const p = new THREE.Path();
        p.absarc(0, 0, rOut, a0, a1, false);
        p.absarc(0, 0, rIn, a1, a0, true);
        p.closePath();
        shape.holes.push(p);
      }
    }
  }
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2, curveSegments: 10 });
  g.translate(0, 0, -depth / 2);
  return g;
}

/** Text laid out around a ring, drawn twice so it reads from any side. */
function labelTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 4096; canvas.height = 160;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#1d1f24';
  ctx.font = '600 92px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  for (const x of [0.06, 0.56]) ctx.fillText(text, canvas.width * x, canvas.height * 0.52);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a, b, t) => a + (b - a) * t;

// ---------------------------------------------------------------- the model
export function mountOathModel(canvas, { reducedMotion = false, background = 0xf1f0eb, onSwapHover = () => {}, onSwapClick = () => {} } = {}) {
  // An opaque paper background: glass refraction samples what is behind it, which a transparent canvas lacks.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // Neutral tone mapping keeps the paper white through the glass and the cubes a true blue.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.set(0, 0.35, 11.2);
  camera.lookAt(0, 0, 0);
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-4, 6, 5);
  scene.add(key, new THREE.HemisphereLight(0xffffff, 0xd8dbe4, 0.5));

  const metal = new THREE.MeshPhysicalMaterial({ color: 0xdfe2e7, metalness: 1, roughness: 0.2, clearcoat: 0.4, clearcoatRoughness: 0.15 });
  const steel = new THREE.MeshPhysicalMaterial({ color: 0xb4bac3, metalness: 1, roughness: 0.32 });
  const darkSteel = new THREE.MeshPhysicalMaterial({ color: 0x8a919b, metalness: 1, roughness: 0.4 });
  const brass = new THREE.MeshPhysicalMaterial({ color: 0xd9d3c4, metalness: 1, roughness: 0.26 });
  // Clear glass: a faint, highly reflective face plus crisp blue-tinted rims at both edges. It reads as glass on
  // every GPU and costs far less than refraction.
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xf3f5ff, metalness: 0, roughness: 0.05, transparent: true, opacity: 0.38, depthWrite: false,
    clearcoat: 1, clearcoatRoughness: 0.03, specularIntensity: 1, envMapIntensity: 2.2, side: THREE.DoubleSide,
  });
  const rimGlass = new THREE.MeshPhysicalMaterial({
    color: 0xc7d1ff, metalness: 0, roughness: 0.03, transparent: true, opacity: 0.5, clearcoat: 1,
    clearcoatRoughness: 0.03, envMapIntensity: 2, side: THREE.DoubleSide,
  });
  const cubeMaterial = new THREE.MeshPhysicalMaterial({ color: 0x1f3cf0, metalness: 0.1, roughness: 0.14, clearcoat: 1, clearcoatRoughness: 0.05, emissive: 0x0a1fb8, emissiveIntensity: 0.4 });

  const root = new THREE.Group();
  root.scale.setScalar(0.92);
  scene.add(root);

  // Gimbal: an outer band spinning about the vertical axis, an inner band facing the viewer, the movement inside.
  const gimbal = new THREE.Group();
  gimbal.rotation.set(0.08, -0.42, 0.06);
  root.add(gimbal);
  const outer = new THREE.Mesh(latheRing(1.38, 1.5, 0.36, 0.03), metal);
  outer.rotation.z = Math.PI / 2; // band axis along X: the ring stands upright, seen nearly edge-on
  const outerPivot = new THREE.Group();
  outerPivot.add(outer);
  gimbal.add(outerPivot);
  const inner = new THREE.Mesh(latheRing(1.06, 1.17, 0.3, 0.025), metal);
  inner.rotation.x = Math.PI / 2; // axis along Z: faces the viewer
  const innerPivot = new THREE.Group();
  innerPivot.add(inner);
  gimbal.add(innerPivot);
  for (const side of [-1, 1]) { // pivots joining the two bands
    const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.34, 24), steel);
    pin.rotation.z = Math.PI / 2;
    pin.position.x = side * 1.27;
    innerPivot.add(pin);
  }
  const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 3.3, 24), steel);
  gimbal.add(axle);
  for (const y of [-1.66, 1.66]) {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.075, 24, 16), metal);
    cap.position.y = y;
    gimbal.add(cap);
  }

  // The movement: plate, bridges, gears, balance wheel, screws.
  const movement = new THREE.Group();
  innerPivot.add(movement);
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(1.02, 1.02, 0.05, 96), darkSteel);
  plate.rotation.x = Math.PI / 2;
  plate.position.z = -0.08;
  movement.add(plate);
  const gears = [];
  const addGear = (spec, x, y, z, material, ratioSign) => {
    const mesh = new THREE.Mesh(gearGeometry(spec), material);
    mesh.position.set(x, y, z);
    movement.add(mesh);
    gears.push({ mesh, ratio: ratioSign * (40 / spec.teeth) });
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(spec.radius * 0.2, spec.radius * 0.2, 0.08, 24), steel);
    hub.rotation.x = Math.PI / 2;
    hub.position.set(x, y, z + 0.02);
    movement.add(hub);
    return mesh;
  };
  addGear({ teeth: 40, radius: 0.5, windows: 5 }, 0, 0, 0.02, brass, 1);
  addGear({ teeth: 24, radius: 0.31, windows: 4 }, 0.74, 0.18, 0.05, metal, -1);
  addGear({ teeth: 18, radius: 0.23, windows: 3 }, -0.6, -0.42, 0.05, metal, -1);
  addGear({ teeth: 30, radius: 0.36, windows: 5 }, -0.42, 0.56, 0.0, steel, -1);
  addGear({ teeth: 15, radius: 0.18, windows: 0 }, 0.42, -0.66, 0.07, brass, 1);
  // Balance wheel: a thin rim with arms, oscillating.
  const balance = new THREE.Group();
  balance.position.set(0.52, 0.62, 0.11);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.018, 12, 64), metal);
  balance.add(rim);
  for (let i = 0; i < 3; i++) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.016, 0.012), metal);
    arm.rotation.z = (i / 3) * Math.PI;
    balance.add(arm);
  }
  movement.add(balance);
  // Bridges holding the train, with screws.
  const bridgeShape = new THREE.Shape();
  bridgeShape.absarc(0, 0, 0.98, 0.15, 1.15, false);
  bridgeShape.absarc(0, 0, 0.78, 1.15, 0.15, true);
  bridgeShape.closePath();
  for (const [rot, z] of [[0, 0.1], [2.3, 0.1], [4.2, 0.1]]) {
    const bridge = new THREE.Mesh(new THREE.ExtrudeGeometry(bridgeShape, { depth: 0.035, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2, curveSegments: 24 }), steel);
    bridge.rotation.z = rot;
    bridge.position.z = z;
    movement.add(bridge);
  }
  const screwHead = new THREE.CylinderGeometry(0.045, 0.045, 0.035, 24);
  const slot = new THREE.BoxGeometry(0.075, 0.012, 0.012);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + 0.3;
    const screw = new THREE.Group();
    const head = new THREE.Mesh(screwHead, metal);
    head.rotation.x = Math.PI / 2;
    const cut = new THREE.Mesh(slot, darkSteel);
    cut.position.z = 0.018;
    cut.rotation.z = a * 2;
    screw.add(head, cut);
    screw.position.set(Math.cos(a) * 0.88, Math.sin(a) * 0.88, 0.14);
    movement.add(screw);
  }
  for (let i = 0; i < 4; i++) { // jewels
    const jewel = new THREE.Mesh(new THREE.SphereGeometry(0.03, 16, 12), cubeMaterial);
    const a = (i / 4) * Math.PI * 2 + 0.8;
    jewel.position.set(Math.cos(a) * 0.62, Math.sin(a) * 0.62, 0.13);
    movement.add(jewel);
  }

  // Lane rings: glass annuli in one tilted plane, each with its label, each turning at its own pace.
  const laneTilt = new THREE.Group();
  laneTilt.rotation.set(0.52, 0.18, 0.4); // tipped back into ellipses rising to the right, as in the reference
  root.add(laneTilt);
  const lanes = LANES.map((lane, i) => {
    const group = new THREE.Group();
    const ring = new THREE.Mesh(latheRing(lane.radius - RING_WIDTH / 2, lane.radius + RING_WIDTH / 2, RING_THICKNESS, 0.03, 200), glass);
    ring.renderOrder = 1;
    for (const edge of [lane.radius - RING_WIDTH / 2, lane.radius + RING_WIDTH / 2 - 0.022]) {
      const rim = new THREE.Mesh(latheRing(edge, edge + 0.022, RING_THICKNESS * 1.02, 0.008, 200), rimGlass);
      rim.renderOrder = 2;
      group.add(rim);
    }
    const labelMaterial = new THREE.MeshBasicMaterial({ map: labelTexture(lane.label), transparent: true, depthWrite: false, toneMapped: false, opacity: 0 });
    const label = new THREE.Mesh(polarAnnulus(lane.radius - RING_WIDTH * 0.32, lane.radius + RING_WIDTH * 0.32), labelMaterial);
    label.position.y = RING_THICKNESS / 2 + 0.003;
    label.renderOrder = 3;
    group.add(ring, label);
    laneTilt.add(group);
    return { ...lane, group, labelMaterial, cubes: [], speed: 0.05 + i * 0.018, offset: i * 1.3 };
  });

  // ---------------------------------------------------------------- assembly (the loader)
  // Each part has an assembled pose and a scattered one; `progress` eases from 0 to 1 when its stage reports in.
  // An exploded view stacked along the axle, like a watchmaker's diagram; it closes up as the data arrives.
  const parts = [
    { stage: 'block', object: outerPivot, from: { y: 0.95, rx: 0.25, s: 0.92 } },
    { stage: 'price', object: innerPivot, from: { y: -0.85, rx: -0.3, s: 0.9 } },
    { stage: 'ens', object: lanes[0].group, from: { y: 0.45, rx: 0.12, s: 0.96 }, label: lanes[0].labelMaterial },
    { stage: 'ens', object: lanes[1].group, from: { y: 0.8, rx: -0.1, s: 0.97 }, label: lanes[1].labelMaterial },
    { stage: 'activity', object: lanes[2].group, from: { y: -0.45, rx: 0.1, s: 0.98 }, label: lanes[2].labelMaterial },
    { stage: 'activity', object: lanes[3].group, from: { y: -0.8, rx: -0.12, s: 0.98 }, label: lanes[3].labelMaterial },
  ].map(p => ({ ...p, progress: 0, target: 0, failed: false }));
  const stageState = Object.fromEntries(STAGES.map(s => [s, 'pending']));

  function poseParts(time) {
    for (const p of parts) {
      p.progress += (p.target - p.progress) * (reducedMotion ? 1 : 0.045);
      const k = ease(Math.min(1, Math.max(0, p.progress)));
      // While waiting, a part drifts in its scattered pose, so the model visibly "breathes".
      const wobble = (1 - k) * Math.sin(time * 1.4 + p.from.y) * 0.12;
      p.object.position.y = lerp(p.from.y + wobble, 0, k);
      p.object.rotation.x = lerp(p.from.rx, 0, k);
      const s = lerp(p.from.s, 1, k);
      p.object.scale.setScalar(s);
      if (p.label) p.label.opacity = Math.max(0, (k - 0.6) / 0.4);
    }
  }

  // ---------------------------------------------------------------- swaps as cubes
  const cubeGeometry = new RoundedBoxGeometry(0.17, 0.17, 0.17, 3, 0.03);
  function setSwaps(swaps) {
    for (const lane of lanes) {
      for (const cube of lane.cubes) lane.group.remove(cube.mesh);
      lane.cubes = [];
    }
    for (const swap of swaps) {
      const lane = lanes.find(l => l.key === swap.lane);
      if (!lane || lane.cubes.length >= 6) continue;
      const mesh = new THREE.Mesh(cubeGeometry, cubeMaterial);
      const angle = Math.random() * Math.PI * 2;
      mesh.userData = { swap, angle, spin: Math.random() * Math.PI, rate: 0.06 + Math.random() * 0.05 };
      mesh.position.y = RING_THICKNESS / 2 + 0.09;
      lane.group.add(mesh);
      lane.cubes.push({ mesh });
    }
  }

  // ---------------------------------------------------------------- interaction
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2(10, 10);
  let parallaxX = 0; let parallaxY = 0;
  let hovered = null;
  canvas.addEventListener('pointermove', event => {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    parallaxX = pointer.x; parallaxY = pointer.y;
  });
  canvas.addEventListener('pointerleave', () => { pointer.set(10, 10); parallaxX = 0; parallaxY = 0; });
  canvas.addEventListener('click', () => { if (hovered) onSwapClick(hovered.userData.swap); });
  function pick() {
    raycaster.setFromCamera(pointer, camera);
    const meshes = lanes.flatMap(l => l.cubes.map(c => c.mesh));
    const hit = raycaster.intersectObjects(meshes, false)[0]?.object ?? null;
    if (hit !== hovered) {
      hovered = hit;
      canvas.style.cursor = hit ? 'pointer' : '';
      onSwapHover(hit ? hit.userData.swap : null);
    }
  }

  // ---------------------------------------------------------------- loop
  let drive = 0; let impulse = 0; let last = performance.now(); let visible = true; let raf = 0;
  const clock = { t: 0 };
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    clock.t += dt;
    const t = clock.t;
    const assembled = parts.every(p => p.progress > 0.98);
    impulse *= 0.94;
    drive += dt * (assembled ? 0.35 : 0.12) + impulse * dt * 6;
    for (const g of gears) g.mesh.rotation.z = drive * g.ratio;
    balance.rotation.z = Math.sin(t * 5.2) * 1.1;
    outerPivot.rotation.y = t * 0.22;
    innerPivot.rotation.x = Math.sin(t * 0.4) * 0.08;
    for (const lane of lanes) {
      lane.group.rotation.y = lane.offset + t * lane.speed;
      for (const { mesh } of lane.cubes) {
        mesh.userData.angle += dt * mesh.userData.rate;
        const a = mesh.userData.angle;
        mesh.position.x = Math.cos(a) * lane.radius;
        mesh.position.z = -Math.sin(a) * lane.radius;
        mesh.rotation.set(mesh.userData.spin + t * 0.6, a, mesh.userData.spin);
        mesh.scale.setScalar(mesh === hovered ? 1.35 : 1);
      }
    }
    poseParts(t);
    root.rotation.y = lerp(root.rotation.y, parallaxX * 0.18, 0.05);
    root.rotation.x = lerp(root.rotation.x, -parallaxY * 0.1, 0.05);
    pick();
    renderer.render(scene, camera);
    if (!reducedMotion || !assembled) raf = visible ? requestAnimationFrame(frame) : 0;
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Keep the whole model in frame on narrow screens.
    camera.position.z = w / h < 1 ? 11.2 / Math.max(0.62, w / h) : 11.2;
    camera.updateProjectionMatrix();
    if (!raf) renderer.render(scene, camera);
  }
  new ResizeObserver(resize).observe(canvas);
  resize();
  const io = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting && !document.hidden;
    if (visible && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  });
  io.observe(canvas);
  document.addEventListener('visibilitychange', () => {
    visible = !document.hidden;
    if (visible && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  });
  raf = requestAnimationFrame(frame);

  const wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  return {
    /** A data source reported in: its parts lock into place (ok) or stay apart (failed). */
    stage(name, ok) {
      stageState[name] = ok ? 'ok' : 'failed';
      for (const p of parts) if (p.stage === name) { p.target = ok ? 1 : 0.25; p.failed = !ok; }
      wake();
    },
    setSwaps(swaps) { setSwaps(swaps); wake(); },
    /** A new block: the movement gives a small push. */
    tick() { impulse = 1; wake(); },
    get stages() { return { ...stageState }; },
    dispose() { cancelAnimationFrame(raf); io.disconnect(); renderer.dispose(); pmrem.dispose(); },
  };
}
