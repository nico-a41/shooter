import * as THREE from 'three';

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const video = $('cam');
const canvas = $('gl');
const ui = {
  hp: $('hp'), wave: $('wave'), kills: $('kills'), weapon: $('weapon'), ammo: $('ammo'),
  msg: $('msg'), tag: $('modeTag'), btnMode: $('btnMode'), start: $('start'), startErr: $('startErr'),
  cross: $('cross'), joyRing: $('joyRing'), joyKnob: $('joyKnob'), fireBtn: $('fireBtn'),
  mapBar: $('mapBar'), ghostBar: $('ghostBar'), gDist: $('gDist'), gInfo: $('gInfo'),
};

// ---------- Three.js ----------
const FOV = 70;
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 0.05, 100);
scene.add(new THREE.HemisphereLight(0xffffff, 0x445544, 1.7));
const sun = new THREE.DirectionalLight(0xffffff, 0.6);
sun.position.set(2, 4, 2);
scene.add(sun);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- Estado ----------
const player = { pos: new THREE.Vector3(0, 0, 0), hp: 100 };
let mode = 'play';          // 'map' | 'play'
let blockType = 'wall';
let ghost = null;           // figura en previsualización
let eraseOn = false;
let dragG = null;           // arrastre de la figura
let joy = null;             // joystick de caminar
let started = false;
let gameOver = false;
let wave = 0, toSpawn = 0, spawnTimer = 0, kills = 0;
let yaw = 0, pitch = 0;     // respaldo con teclado (sin giroscopio)
let firing = false;
let lastShot = 0;
let weapon = 'pistola';
let infiniteAmmo = true;    // para probar: munición infinita
let stepWalk = true;        // caminar con pasos (acelerómetro)
let lastTagT = 0;
const ammo = { pistola: 12, escopeta: 0, rifle: 0 };

const WEAPONS = {
  pistola: { name: 'Pistola', dmg: 25, rate: 0.35, pellets: 1, spread: 0.005, maxAmmo: 12, color: 0x66aaff },
  escopeta: { name: 'Escopeta', dmg: 14, rate: 0.9, pellets: 6, spread: 0.08, maxAmmo: 6, color: 0xff8844 },
  rifle: { name: 'Rifle', dmg: 16, rate: 0.12, pellets: 1, spread: 0.02, maxAmmo: 30, color: 0xdddd55 },
};

const PLACE_DISTANCE = 2;   // metros: distancia a la que aparece la figura
const STEP = 0.1;           // metros por toque en las flechas
const ROT_STEP = THREE.MathUtils.degToRad(15);
const CENTER = new THREE.Vector2(0, 0);
const raycaster = new THREE.Raycaster();
const shootDir = new THREE.Vector3();

// ---------- Bloques del mapa ----------
const mat = (color) => new THREE.MeshLambertMaterial({ color });
const BLOCKS = {
  wall: { label: 'Pared', geo: new THREE.BoxGeometry(2, 2.6, 0.2), y: 1.3, mat: mat(0xbdb5a5) },
  door: { label: 'Puerta', geo: new THREE.BoxGeometry(0.9, 2.1, 0.12), y: 1.05, mat: mat(0x8b5a2b), spawn: true },
  window: { label: 'Ventana', geo: new THREE.BoxGeometry(1.2, 1.2, 0.12), y: 1.5, mat: mat(0x66ccff), spawn: true },
  furn: { label: 'Mueble', geo: new THREE.BoxGeometry(1, 0.8, 1), y: 0.4, mat: mat(0x7a4f2a) },
};

const mapGroup = new THREE.Group();
scene.add(mapGroup);
let blocks = []; // datos persistentes

// Cuadrícula del piso (líneas cada 1 m, a la altura del suelo)
const grid = new THREE.GridHelper(30, 30, 0x66ffcc, 0x66ffcc);
grid.material.transparent = true;
grid.material.opacity = 0.4;
grid.material.depthWrite = false;
scene.add(grid);

// Altura del piso: desplaza todo el mundo en vertical para alinearlo con el suelo real
let floorOffset = parseFloat(localStorage.getItem('casa-zombis-piso') || '0');
scene.position.y = floorOffset;

function buildBlock(b) {
  const def = BLOCKS[b.type];
  const m = new THREE.Mesh(def.geo, def.mat);
  m.position.set(b.x, b.y ?? def.y, b.z);
  m.rotation.y = b.ry;
  m.userData.type = b.type;
  mapGroup.add(m);
  return m;
}

function saveMap() {
  localStorage.setItem('casa-zombis-map', JSON.stringify(blocks));
}

function loadMap() {
  try {
    blocks = JSON.parse(localStorage.getItem('casa-zombis-map') || '[]');
  } catch { blocks = []; }
  mapGroup.clear();
  blocks.forEach((b) => buildBlock(b));
}

// ---------- Orientación del dispositivo (giroscopio) ----------
const q0 = new THREE.Quaternion();
const q1 = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
const zee = new THREE.Vector3(0, 0, 1);
const euler = new THREE.Euler();
const orient = { ok: false, alpha: 0, beta: 0, gamma: 0 };

window.addEventListener('deviceorientation', (e) => {
  if (e.beta == null) return;
  if (!orient.ok) { orient.ok = true; updateTag(); }
  orient.alpha = e.alpha || 0;
  orient.beta = e.beta || 0;
  orient.gamma = e.gamma || 0;
});

function applyOrientationToCamera() {
  if (orient.ok) {
    const a = THREE.MathUtils.degToRad(orient.alpha);
    const b = THREE.MathUtils.degToRad(orient.beta);
    const g = THREE.MathUtils.degToRad(orient.gamma);
    const screenAngle = THREE.MathUtils.degToRad((screen.orientation && screen.orientation.angle) || 0);
    euler.set(b, a, -g, 'YXZ');
    camera.quaternion.setFromEuler(euler);
    camera.quaternion.multiply(q1);
    camera.quaternion.multiply(q0.setFromAxisAngle(zee, -screenAngle));
  } else {
    euler.set(pitch, yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(euler);
  }
}

function forwardFlat() {
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
  f.y = 0;
  return f.lengthSq() > 0 ? f.normalize() : new THREE.Vector3(0, 0, -1);
}

// Derecha en el plano del suelo: mirando -Z, la derecha es +X
function rightFlat() {
  const f = forwardFlat();
  return new THREE.Vector3(-f.z, 0, f.x);
}

// ---------- Entrada ----------
const keys = {};
window.addEventListener('keydown', (e) => { keys[e.code] = true; if (e.code === 'Space') firing = true; });
window.addEventListener('keyup', (e) => { keys[e.code] = false; if (e.code === 'Space') firing = false; });

function isUiTarget(e) {
  return !!(e.target.closest && e.target.closest('button, input, label'));
}

window.addEventListener('pointerdown', (e) => {
  if (!started || isUiTarget(e)) return;
  if (mode === 'map') {
    if (eraseOn) { eraseAt(e.clientX, e.clientY); return; }
    if (!ghost) startGhost(blockType);
    else dragG = { id: e.pointerId, x: e.clientX, y: e.clientY };
    return;
  }
  if (e.clientX < window.innerWidth * 0.5) {
    joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 };
    ui.joyRing.style.left = e.clientX + 'px';
    ui.joyRing.style.top = e.clientY + 'px';
    ui.joyRing.classList.remove('hidden');
  } else {
    firing = true;
    fire();
  }
});

window.addEventListener('pointermove', (e) => {
  if (joy && e.pointerId === joy.id) {
    joy.dx = THREE.MathUtils.clamp((e.clientX - joy.x0) / 60, -1, 1);
    joy.dy = THREE.MathUtils.clamp((e.clientY - joy.y0) / 60, -1, 1);
    ui.joyKnob.style.transform = `translate(${joy.dx * 40}px, ${joy.dy * 40}px)`;
  }
  if (dragG && e.pointerId === dragG.id && ghost) {
    // metros por píxel a la distancia de la figura
    const k = 2 * ghost.d * Math.tan(THREE.MathUtils.degToRad(FOV / 2)) / window.innerHeight;
    ghost.lat += (e.clientX - dragG.x) * k;
    ghost.y -= (e.clientY - dragG.y) * k;
    dragG.x = e.clientX;
    dragG.y = e.clientY;
    updateGhostMesh();
  }
});

function endPointer(e) {
  if (joy && e.pointerId === joy.id) {
    joy = null;
    ui.joyRing.classList.add('hidden');
    ui.joyKnob.style.transform = '';
  }
  if (dragG && e.pointerId === dragG.id) dragG = null;
  firing = false;
}
window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);

ui.fireBtn.addEventListener('pointerdown', () => { firing = true; fire(); });

// ---------- Botones de mapa ----------
const modeButtons = { wall: $('btnWall'), door: $('btnDoor'), window: $('btnWin'), furn: $('btnFurn') };
function setBlockType(t) {
  blockType = t;
  Object.entries(modeButtons).forEach(([k, btn]) => btn.classList.toggle('on', k === t));
  changeGhostType(t);
}
Object.entries(modeButtons).forEach(([k, btn]) => btn.addEventListener('click', () => setBlockType(k)));
setBlockType('wall');

$('btnUndo').addEventListener('click', () => {
  const b = blocks.pop();
  if (!b) return;
  const m = mapGroup.children.find((c) => c.userData.type === b.type && c.position.x === b.x && c.position.z === b.z);
  if (m) mapGroup.remove(m);
  saveMap();
});

$('btnClear').addEventListener('click', () => {
  if (!confirm('¿Borrar todo el mapa?')) return;
  blocks = [];
  mapGroup.clear();
  saveMap();
});

$('btnErase').addEventListener('click', () => {
  eraseOn = !eraseOn;
  $('btnErase').classList.toggle('on', eraseOn);
  flash(eraseOn ? 'Toca un bloque para borrarlo' : 'Modo colocar', 1.2);
});

$('btnReset').addEventListener('click', () => {
  if (!started) return;
  if (!confirm('¿Reiniciar la partida? El mapa no se borra.')) return;
  restartGame();
  setMode('play');
  flash('Partida reiniciada', 1.5);
});

ui.btnMode.addEventListener('click', () => setMode(mode === 'play' ? 'map' : 'play'));

function setMode(m) {
  mode = m;
  const isMap = m === 'map';
  if (!isMap) { cancelGhost(); eraseOn = false; $('btnErase').classList.remove('on'); }
  ui.mapBar.classList.toggle('hidden', !isMap);
  ui.fireBtn.classList.toggle('hidden', isMap);
  $('radar').classList.toggle('hidden', isMap);
  ui.joyRing.classList.add('hidden');
  ui.btnMode.textContent = isMap ? 'Cambiar a Jugar' : 'Cambiar a Mapa';
  updateTag();
  flash(isMap ? 'Modo mapa' : 'Modo jugar', 1);
}

function updateTag() {
  const isMap = mode === 'map';
  const base = isMap ? 'MODO MAPA: arrastra la figura' : 'MODO JUGAR';
  const gyro = orient.ok
    ? ` · giro α${Math.round(orient.alpha)} β${Math.round(orient.beta)} γ${Math.round(orient.gamma)}`
    : ' · SIN GIROSCOPIO';
  ui.tag.textContent = base + gyro;
  ui.tag.classList.toggle('map', isMap);
}

// ---------- Fantasma: previsualiza la figura antes de confirmar ----------
// La posición se define respecto a la dirección en que apuntabas al crear la figura.
function ghostMesh(type) {
  const def = BLOCKS[type];
  const m = new THREE.Mesh(def.geo, new THREE.MeshBasicMaterial({
    color: def.mat.color.getHex(), transparent: true, opacity: 0.45, depthWrite: false,
  }));
  m.add(new THREE.LineSegments(new THREE.EdgesGeometry(def.geo), new THREE.LineBasicMaterial({ color: 0xffffff })));
  return m;
}

function ghostPos() {
  return {
    x: ghost.ox + ghost.fx * ghost.d + (-ghost.fz) * ghost.lat,
    z: ghost.oz + ghost.fz * ghost.d + ghost.fx * ghost.lat,
  };
}

function updateGhostMesh() {
  if (!ghost) return;
  const p = ghostPos();
  ghost.mesh.position.set(p.x, ghost.y, p.z);
  ghost.mesh.rotation.y = ghost.ry;
  ui.gDist.value = ghost.d;
  ui.gInfo.textContent = ghost.d.toFixed(1) + ' m';
}

function startGhost(type) {
  cancelGhost();
  const fwd = forwardFlat();
  ghost = {
    type, ox: player.pos.x, oz: player.pos.z, fx: fwd.x, fz: fwd.z,
    d: PLACE_DISTANCE, lat: 0, y: BLOCKS[type].y, ry: Math.atan2(fwd.x, fwd.z), mesh: null,
  };
  ghost.mesh = ghostMesh(type);
  scene.add(ghost.mesh);
  updateGhostMesh();
  ui.ghostBar.classList.remove('hidden');
  flash('Arrastra la figura o usa los botones, luego confirma', 2.5);
}

function changeGhostType(type) {
  if (!ghost) return;
  scene.remove(ghost.mesh);
  ghost.type = type;
  ghost.y = BLOCKS[type].y;
  ghost.mesh = ghostMesh(type);
  scene.add(ghost.mesh);
  updateGhostMesh();
}

function cancelGhost() {
  if (!ghost) return;
  scene.remove(ghost.mesh);
  ghost = null;
  dragG = null;
  ui.ghostBar.classList.add('hidden');
}

function confirmGhost() {
  if (!ghost) return;
  const p = ghostPos();
  const b = { type: ghost.type, x: +p.x.toFixed(2), y: +ghost.y.toFixed(2), z: +p.z.toFixed(2), ry: +ghost.ry.toFixed(3) };
  blocks.push(b);
  buildBlock(b);
  saveMap();
  cancelGhost();
  flash('Bloque colocado', 0.8);
}

function nudge(dLat, dD, dY, dRot = 0) {
  if (!ghost) return;
  ghost.lat += dLat;
  ghost.d = THREE.MathUtils.clamp(ghost.d + dD, 0.5, 8);
  ghost.y += dY;
  ghost.ry += dRot;
  updateGhostMesh();
}

$('gLeft').addEventListener('click', () => nudge(-STEP, 0, 0));
$('gRight').addEventListener('click', () => nudge(STEP, 0, 0));
$('gFwd').addEventListener('click', () => nudge(0, -STEP, 0));   // acercar
$('gBack').addEventListener('click', () => nudge(0, STEP, 0));   // alejar
$('gUp').addEventListener('click', () => nudge(0, 0, STEP));
$('gDown').addEventListener('click', () => nudge(0, 0, -STEP));
$('gRot').addEventListener('click', () => nudge(0, 0, 0, ROT_STEP));
$('gOk').addEventListener('click', confirmGhost);
$('gCancel').addEventListener('click', cancelGhost);
ui.gDist.addEventListener('input', () => {
  if (!ghost) return;
  ghost.d = parseFloat(ui.gDist.value);
  updateGhostMesh();
});

// ---------- Borrar un bloque tocándolo ----------
function eraseAt(x, y) {
  const ndc = new THREE.Vector2((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  raycaster.far = 40;
  const hit = raycaster.intersectObjects(mapGroup.children, false)[0];
  if (!hit) { flash('No hay bloque ahí', 0.8); return; }
  const m = hit.object;
  const idx = blocks.findIndex((b) => b.type === m.userData.type && Math.abs(b.x - m.position.x) < 0.01 && Math.abs(b.z - m.position.z) < 0.01);
  if (idx >= 0) blocks.splice(idx, 1);
  mapGroup.remove(m);
  saveMap();
  flash('Bloque borrado', 0.8);
}

// ---------- Mensajes ----------
let msgTimer = 0;
function flash(text, seconds = 1.6) {
  ui.msg.textContent = text;
  msgTimer = seconds;
}

// ---------- Sonidos (generados en el navegador, sin archivos) ----------
let actx = null, master = null, noiseBuf = null;
let lastGroan = 0;

function ensureAudio() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain();
    master.gain.value = 0.5;
    master.connect(actx.destination);
    noiseBuf = actx.createBuffer(1, actx.sampleRate * 0.5, actx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (actx.state === 'suspended') actx.resume();
}

function tone(type, f0, f1, dur, vol) {
  if (!actx) return;
  const o = actx.createOscillator();
  const g = actx.createGain();
  const t = actx.currentTime;
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g);
  g.connect(master);
  o.start(t);
  o.stop(t + dur);
}

function noise(dur, vol, cutoff) {
  if (!actx) return;
  const s = actx.createBufferSource();
  s.buffer = noiseBuf;
  const f = actx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = cutoff;
  const g = actx.createGain();
  const t = actx.currentTime;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f);
  f.connect(g);
  g.connect(master);
  s.start(t);
  s.stop(t + dur);
}

const sfx = {
  shot: () => { noise(0.18, 0.9, 2500); tone('square', 180, 60, 0.12, 0.25); },
  hit: () => { tone('square', 900, 300, 0.08, 0.2); },
  kill: () => { tone('sawtooth', 140, 40, 0.35, 0.4); noise(0.3, 0.5, 800); },
  groan: () => { tone('sawtooth', 110, 70, 0.7, 0.18); },
};

// ---------- Radar (abajo a la izquierda) ----------
const radarCtx = $('radar').getContext('2d');
const RADAR_RANGE = 10; // metros hasta el borde del radar

function drawRadar() {
  const c = radarCtx;
  const W = 200, H = 200, cx = W / 2, cy = H / 2, R = W / 2 - 6;
  c.clearRect(0, 0, W, H);
  c.strokeStyle = 'rgba(255,255,255,.35)';
  c.lineWidth = 1;
  c.beginPath(); c.arc(cx, cy, R / 2, 0, Math.PI * 2); c.stroke();
  c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.stroke();

  // Ejes según la dirección en que miras (arriba = adelante)
  const f = forwardFlat();
  const rx = -f.z, rz = f.x;
  const k = R / RADAR_RANGE;
  const toScreen = (x, z) => {
    const dx = x - player.pos.x, dz = z - player.pos.z;
    const fwd = dx * f.x + dz * f.z;
    const right = dx * rx + dz * rz;
    return [cx + right * k, cy - fwd * k];
  };

  for (const b of blocks) {
    const [x, y] = toScreen(b.x, b.z);
    if (Math.hypot(x - cx, y - cy) > R) continue;
    c.fillStyle = b.type === 'furn' ? '#999' : (BLOCKS[b.type].spawn ? '#ffb020' : '#ddd');
    c.fillRect(x - 2, y - 2, 4, 4);
  }

  for (const z of zombies) {
    const [x, y] = toScreen(z.position.x, z.position.z);
    const dist = Math.hypot(x - cx, y - cy);
    const outside = dist > R;
    const px = outside ? cx + (x - cx) * R / dist : x;
    const py = outside ? cy + (y - cy) * R / dist : y;
    c.fillStyle = outside ? 'rgba(255,80,80,.5)' : '#ff3b3b';
    c.beginPath(); c.arc(px, py, 4, 0, Math.PI * 2); c.fill();
  }

  // Tu posición y dirección
  c.fillStyle = '#fff';
  c.beginPath();
  c.moveTo(cx, cy - 8);
  c.lineTo(cx - 6, cy + 6);
  c.lineTo(cx + 6, cy + 6);
  c.closePath();
  c.fill();
}

// ---------- Zombis ----------
const zombies = [];   // vivos
const corpses = [];   // derritiéndose
const effects = [];   // partes sueltas y partículas
const bullets = [];   // proyectiles visibles
const SHIRT = 0x5c7a4a;

// Tipos: el caminante mide ~2,2 m; el volador flota a ~2 m; la araña tiene 1 m de cuerpo
const ZTYPES = {
  walker: { hp: 100, speed: 0.5, reach: 1.0, dps: 6, fly: 0, scale: 1.2 },
  flyer: { hp: 70, speed: 1.0, reach: 1.0, dps: 8, fly: 2.0, scale: 1.2 },
  spider: { hp: 50, speed: 2.6, reach: 0.8, dps: 10, fly: 0, scale: 1.0 },
};

function box(w, h, d, m) {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
}

function rm(arr, x) {
  const i = arr.indexOf(x);
  if (i >= 0) arr.splice(i, 1);
}

function buildHuman(g, u, flyer) {
  const shirt = mat(SHIRT), skin = mat(0x9fbf7a), pants = mat(0x2f3e54);
  const eye = new THREE.MeshBasicMaterial({ color: 0xff2a2a }), dark = mat(0x1a1a1a);
  const torso = box(0.5, 0.7, 0.28, shirt); torso.position.y = 1.0; torso.userData.part = 'torso';
  const head = box(0.4, 0.4, 0.4, skin); head.position.y = 1.55; head.userData.part = 'head';
  const eyeL = box(0.08, 0.06, 0.02, eye); eyeL.position.set(-0.09, 1.6, 0.21); eyeL.userData.part = 'head';
  const eyeR = box(0.08, 0.06, 0.02, eye); eyeR.position.set(0.09, 1.6, 0.21); eyeR.userData.part = 'head';
  const mouth = box(0.22, 0.05, 0.02, dark); mouth.position.set(0, 1.45, 0.21); mouth.userData.part = 'head';
  const armL = box(0.14, 0.14, 0.6, skin); armL.position.set(-0.34, 1.12, 0.3); armL.userData.part = 'limb';
  const armR = box(0.14, 0.14, 0.6, skin); armR.position.set(0.34, 1.12, 0.3); armR.userData.part = 'limb';
  const legL = box(0.18, 0.7, 0.2, pants); legL.position.set(-0.12, 0.35, 0); legL.userData.part = 'limb';
  const legR = box(0.18, 0.7, 0.2, pants); legR.position.set(0.12, 0.35, 0); legR.userData.part = 'limb';
  g.add(torso, head, eyeL, eyeR, mouth, armL, armR, legL, legR);
  u.shirt = shirt;
  u.baseCol = SHIRT;
  u.headParts = [head, eyeL, eyeR, mouth];
  u.limbs = [armL, armR, legL, legR];
  u.legs = [legL, legR];
  u.wings = [];
  if (flyer) {
    const wm = mat(0x553366);
    const wl = box(0.9, 0.04, 0.45, wm); wl.position.set(-0.5, 1.3, -0.2);
    const wr = box(0.9, 0.04, 0.45, wm); wr.position.set(0.5, 1.3, -0.2);
    g.add(wl, wr);
    u.wings = [wl, wr];
  }
}

function buildSpider(g, u) {
  const black = mat(0x2a1a1a);
  const redM = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.5, 14, 10), black);
  body.position.y = 0.5;
  body.userData.part = 'body';
  for (const sx of [-0.15, 0.15]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), redM);
    e.position.set(sx, 0.2, 0.44);
    e.userData.part = 'body';
    body.add(e);
  }
  g.add(body);
  const legs = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const leg = box(0.07, 0.07, 0.8, black);
    leg.position.set(Math.cos(a) * 0.55, 0.35, Math.sin(a) * 0.55);
    leg.rotation.y = Math.PI / 2 - a;
    leg.userData.part = 'limb';
    g.add(leg);
    legs.push(leg);
  }
  u.shirt = black;
  u.baseCol = 0x2a1a1a;
  u.headParts = [];
  u.limbs = legs;
  u.legs = legs.slice();
  u.wings = [];
}

function makeZombie(pos, kind = 'walker') {
  const def = ZTYPES[kind];
  const g = new THREE.Group();
  const u = {
    zombie: true, kind, hp: def.hp, maxHp: def.hp,
    speed: def.speed * (0.85 + Math.random() * 0.3),
    reach: def.reach, dps: def.dps, fly: def.fly, base: def.scale,
    lost: 0, hit: 0, nextGroan: 0, phase: Math.random() * 6.28,
  };
  if (kind === 'spider') buildSpider(g, u);
  else buildHuman(g, u, kind === 'flyer');

  // barra de vida que mira a la cámara
  const bar = new THREE.Group();
  bar.position.y = kind === 'spider' ? 1.3 : 2.05;
  const bg = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.08), new THREE.MeshBasicMaterial({ color: 0x330000, side: THREE.DoubleSide }));
  const fg = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.08), new THREE.MeshBasicMaterial({ color: 0x33ff55, side: THREE.DoubleSide }));
  fg.position.z = 0.002;
  bg.raycast = () => {};
  fg.raycast = () => {};
  bar.add(bg, fg);
  g.add(bar);
  u.bar = bar;
  u.fg = fg;

  g.scale.setScalar(def.scale);
  g.position.set(pos.x, def.fly, pos.z);
  g.userData = u;
  zombies.push(g);
  scene.add(g);
  return g;
}

function spawnPoints() {
  return blocks.filter((b) => BLOCKS[b.type].spawn);
}

function pickKind() {
  const r = Math.random();
  if (wave >= 3 && r < 0.25) return 'spider';
  if (wave >= 2 && r < 0.5) return 'flyer';
  return 'walker';
}

// Los zombis solo aparecen lejos del jugador (más de 6 m), para no atacarte al instante
function spawnZombie() {
  const far = spawnPoints().filter((b) => Math.hypot(b.x - player.pos.x, b.z - player.pos.z) > 6);
  let p;
  if (far.length) {
    const pick = far[Math.floor(Math.random() * far.length)];
    p = new THREE.Vector3(pick.x, 0, pick.z);
  } else {
    const a = Math.random() * Math.PI * 2;
    p = new THREE.Vector3(player.pos.x + Math.cos(a) * 10, 0, player.pos.z + Math.sin(a) * 10);
  }
  makeZombie(p, pickKind());
}

// Desmembrado: quita un miembro y lo deja caer
function detachLimb(u) {
  if (!u.limbs.length) return;
  const part = u.limbs.splice(Math.floor(Math.random() * u.limbs.length), 1)[0];
  rm(u.legs, part);
  rm(u.wings, part);
  scene.attach(part);
  effects.push({
    obj: part, vel: new THREE.Vector3((Math.random() - 0.5) * 2, 2, (Math.random() - 0.5) * 2), life: 4, spin: true,
  });
}

// Cada 25 % de vida perdido, un miembro menos (la araña pierde dos patas por etapa)
function checkDismember(u) {
  const f = u.hp / u.maxHp;
  const steps = (f <= 0.75 ? 1 : 0) + (f <= 0.5 ? 1 : 0) + (f <= 0.25 ? 1 : 0);
  const target = u.kind === 'spider' ? steps * 2 : steps;
  while (u.lost < target && u.limbs.length) {
    detachLimb(u);
    u.lost++;
  }
}

// Headshot: la cabeza explota en trozos
function explodeHead(u) {
  if (!u.headParts.length) return;
  const c = new THREE.Vector3();
  u.headParts[0].getWorldPosition(c);
  scene.worldToLocal(c);
  u.headParts.forEach((p) => { if (p.parent) p.parent.remove(p); });
  u.headParts = [];
  for (let i = 0; i < 18; i++) {
    const colors = [0x9fbf7a, 0xaa1111, 0x6b4a2a];
    const m = box(0.08, 0.08, 0.08, mat(colors[i % 3]));
    m.position.copy(c);
    scene.add(m);
    effects.push({
      obj: m,
      vel: new THREE.Vector3((Math.random() - 0.5) * 4, 1 + Math.random() * 3, (Math.random() - 0.5) * 4),
      life: 2.5, spin: true,
    });
  }
}

// Muerte: el zombi se queda como charco que se derrite
function killZombie(z, headshot) {
  const u = z.userData;
  rm(zombies, z);
  kills++;
  sfx.kill();
  if (headshot) explodeHead(u);
  u.bar.visible = false;
  const puddle = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 16),
    new THREE.MeshBasicMaterial({ color: 0x3a5a20, transparent: true, opacity: 0.85, depthWrite: false }),
  );
  puddle.rotation.x = -Math.PI / 2;
  puddle.position.set(z.position.x, 0.01, z.position.z);
  scene.add(puddle);
  corpses.push({ g: z, puddle, t: 0, base: u.base, shirt: u.shirt });
}

function updateCorpses(dt) {
  for (let i = corpses.length - 1; i >= 0; i--) {
    const c = corpses[i];
    c.t += dt;
    const k = Math.min(1, c.t / 3);
    const s = c.base;
    // se aplasta y se ensancha como si se derritiera
    c.g.scale.set(s * (1 + 0.5 * k), s * (1 - 0.92 * k), s * (1 + 0.5 * k));
    if (c.g.position.y > 0) c.g.position.y = Math.max(0, c.g.position.y - 6 * dt);
    c.shirt.color.lerp(new THREE.Color(0x203010), dt * 2);
    c.puddle.scale.setScalar(1 + k * 1.2);
    if (c.t > 6) {
      scene.remove(c.g);
      scene.remove(c.puddle);
      corpses.splice(i, 1);
    }
  }
}

function updateZombies(dt, t) {
  const camQ = camera.quaternion;
  for (const z of zombies) {
    const u = z.userData;
    const dx = player.pos.x - z.position.x;
    const dz = player.pos.z - z.position.z;
    const d = Math.hypot(dx, dz);
    z.rotation.y = Math.atan2(dx, dz);

    // Gruñido cuando se acerca (con pausa para no saturar)
    if (d < 8 && elapsed > u.nextGroan && elapsed > lastGroan + 0.5) {
      sfx.groan();
      lastGroan = elapsed;
      u.nextGroan = elapsed + 3 + Math.random() * 3;
    }

    const walking = d > u.reach;
    if (walking) {
      let vx = dx / d, vz = dz / d;
      if (u.kind === 'spider') {
        // la araña avanza en zigzag
        const side = Math.sin(t * 5 + u.phase) * 0.5;
        const px = -vz, pz = vx; // perpendicular a la dirección
        vx += px * side;
        vz += pz * side;
        const n = Math.hypot(vx, vz) || 1;
        vx /= n;
        vz /= n;
      }
      const step = Math.min(u.speed * dt, d - u.reach);
      z.position.x += vx * step;
      z.position.z += vz * step;
    } else {
      player.hp -= u.dps * dt;
    }

    if (u.fly) z.position.y = u.fly + Math.sin(t * 3 + u.phase) * 0.12;

    // animaciones
    if (u.kind === 'spider') {
      u.legs.forEach((l, i) => { l.rotation.z = Math.sin(t * 14 + i * 0.8) * 0.25; });
    } else {
      const swing = walking ? Math.sin(t * 4 + u.phase) * 0.5 : 0;
      u.legs.forEach((l, i) => { l.rotation.x = i === 0 ? swing : -swing; });
      u.wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * Math.sin(t * 20) * 0.6; });
    }

    if (u.hit > 0) { u.hit -= dt; u.shirt.color.setHex(0xff5555); }
    else u.shirt.color.setHex(u.baseCol);

    const ratio = Math.max(0, u.hp / u.maxHp);
    u.fg.scale.x = Math.max(0.001, ratio);
    u.fg.position.x = -0.3 * (1 - ratio);
    // barra de vida orientada a la cámara (compensando la rotación del zombi)
    u.bar.quaternion.copy(z.quaternion.clone().invert()).multiply(camQ);
  }
}

// ---------- Proyectiles y efectos ----------
const bulletGeo = new THREE.SphereGeometry(0.04, 8, 6);
const bulletMat = new THREE.MeshBasicMaterial({ color: 0xffee66 });

// from y to en coordenadas del mundo; el proyectil viaja visiblemente hasta el impacto
function spawnBullet(from, to) {
  const a = scene.worldToLocal(from.clone());
  const b = scene.worldToLocal(to.clone());
  const m = new THREE.Mesh(bulletGeo, bulletMat);
  m.position.copy(a);
  scene.add(m);
  const dur = Math.max(0.03, a.distanceTo(b) / 90);
  bullets.push({ m, a, b, t: 0, dur });
}

function updateBullets(dt) {
  for (let i = bullets.length - 1; i >= 0; i--) {
    const bl = bullets[i];
    bl.t += dt;
    const k = Math.min(1, bl.t / bl.dur);
    bl.m.position.lerpVectors(bl.a, bl.b, k);
    if (k >= 1) {
      scene.remove(bl.m);
      bullets.splice(i, 1);
    }
  }
}

function updateEffects(dt) {
  for (let i = effects.length - 1; i >= 0; i--) {
    const e = effects[i];
    e.life -= dt;
    e.vel.y -= 9.8 * dt;
    e.obj.position.addScaledVector(e.vel, dt);
    if (e.obj.position.y < 0.04) {
      e.obj.position.y = 0.04;
      e.vel.x *= 0.8;
      e.vel.z *= 0.8;
      e.vel.y = 0;
    }
    if (e.spin) { e.obj.rotation.x += dt * 6; e.obj.rotation.z += dt * 5; }
    if (e.life <= 0) {
      scene.remove(e.obj);
      effects.splice(i, 1);
    }
  }
}

function updateWaves(dt) {
  if (toSpawn > 0) {
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnZombie();
      toSpawn--;
      spawnTimer = Math.max(1.5, 3.5 - wave * 0.2);
    }
  } else if (zombies.length === 0) {
    startWave();
    spawnPickups(2);
  }
}

function startWave() {
  wave++;
  toSpawn = 3 + wave * 2;
  spawnTimer = 5; // tiempo para prepararte antes de la oleada
  flash('Oleada ' + wave + ' en 5 segundos', 3);
}

// ---------- Armas y recogibles ----------
const pickups = [];

function spawnPickups(n) {
  const furn = blocks.filter((b) => b.type === 'furn');
  const kinds = ['escopeta', 'rifle', 'ammo'];
  for (let i = 0; i < n; i++) {
    let x, z;
    if (furn.length && Math.random() < 0.7) {
      const f = furn[Math.floor(Math.random() * furn.length)];
      x = f.x + (Math.random() - 0.5) * 1.2;
      z = f.z + (Math.random() - 0.5) * 1.2;
    } else {
      const a = Math.random() * Math.PI * 2;
      const r = 3 + Math.random() * 6;
      x = player.pos.x + Math.cos(a) * r;
      z = player.pos.z + Math.sin(a) * r;
    }
    const kind = kinds[Math.floor(Math.random() * kinds.length)];
    const color = kind === 'ammo' ? 0xffffff : WEAPONS[kind].color;
    const m = box(0.35, 0.25, 0.35, mat(color));
    m.position.set(x, 0.2, z);
    m.userData = { kind };
    scene.add(m);
    pickups.push(m);
  }
}

function updatePickups() {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.rotation.y += 0.02;
    if (Math.hypot(p.position.x - player.pos.x, p.position.z - player.pos.z) < 1.1) {
      const k = p.userData.kind;
      if (k === 'ammo') {
        ammo[weapon] += Math.ceil(WEAPONS[weapon].maxAmmo / 2);
        flash('+ Munición');
      } else {
        weapon = k;
        ammo[k] = (ammo[k] || 0) + WEAPONS[k].maxAmmo;
        flash('Arma: ' + WEAPONS[k].name);
      }
      scene.remove(p);
      pickups.splice(i, 1);
    }
  }
}

// ---------- Disparo ----------
function rootZombie(obj) {
  let o = obj;
  while (o && !o.userData.zombie) o = o.parent;
  return o;
}

function fire() {
  if (gameOver || mode !== 'play' || !started) return;
  const w = WEAPONS[weapon];
  const now = performance.now() / 1000;
  if (now - lastShot < w.rate) return;
  if (!infiniteAmmo && ammo[weapon] <= 0) {
    flash('Sin munición', 0.6);
    return;
  }
  lastShot = now;
  if (!infiniteAmmo) ammo[weapon]--;
  ensureAudio();
  sfx.shot();

  // El proyectil sale de un punto junto a la cámara, abajo a la derecha
  const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);

  for (let i = 0; i < w.pellets; i++) {
    shootDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
    shootDir.x += (Math.random() - 0.5) * w.spread * 2;
    shootDir.y += (Math.random() - 0.5) * w.spread * 2;
    shootDir.normalize();
    raycaster.set(camera.position, shootDir);
    raycaster.far = 40;
    const hit = raycaster.intersectObjects([...zombies, ...mapGroup.children], true)[0];
    const muzzle = camera.position.clone()
      .addScaledVector(shootDir, 0.5)
      .addScaledVector(camRight, 0.12)
      .addScaledVector(camUp, -0.15);
    const end = hit ? hit.point.clone() : camera.position.clone().addScaledVector(shootDir, 40);
    spawnBullet(muzzle, end);
    if (!hit) continue;
    const z = rootZombie(hit.object);
    if (!z) continue; // pared o mueble: no hace daño
    const u = z.userData;
    const headshot = hit.object.userData.part === 'head' && u.kind !== 'spider';
    u.hp -= w.dmg;
    u.hit = 0.1;
    if (u.hp <= 0) {
      killZombie(z, headshot);
    } else {
      sfx.hit();
      checkDismember(u);
    }
  }
}

function aimedAtZombie() {
  raycaster.setFromCamera(CENTER, camera);
  raycaster.far = 40;
  const hit = raycaster.intersectObjects([...zombies, ...mapGroup.children], true)[0];
  return !!hit && !!rootZombie(hit.object);
}

// ---------- Partida ----------
function restartGame() {
  zombies.forEach((z) => scene.remove(z));
  zombies.length = 0;
  corpses.forEach((c) => { scene.remove(c.g); scene.remove(c.puddle); });
  corpses.length = 0;
  effects.forEach((e) => scene.remove(e.obj));
  effects.length = 0;
  bullets.forEach((b) => scene.remove(b.m));
  bullets.length = 0;
  pickups.forEach((p) => scene.remove(p));
  pickups.length = 0;
  player.pos.set(0, 0, 0);
  player.hp = 100;
  ammo.pistola = 12; ammo.escopeta = 0; ammo.rifle = 0;
  weapon = 'pistola';
  kills = 0;
  wave = 0;
  gameOver = false;
  spawnPickups(5);
  startWave();
}

function updateHUD() {
  ui.hp.textContent = 'Vida ' + Math.max(0, Math.round(player.hp));
  ui.wave.textContent = 'Oleada ' + wave;
  ui.kills.textContent = 'Bajas ' + kills;
  ui.weapon.textContent = WEAPONS[weapon].name;
  ui.ammo.textContent = 'Munición ' + (infiniteAmmo ? '∞' : ammo[weapon]);
}

// ---------- Bucle principal ----------
let lastT = performance.now();
let elapsed = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  elapsed += dt;

  if (!orient.ok) {
    if (keys.ArrowLeft) yaw += 1.8 * dt;
    if (keys.ArrowRight) yaw -= 1.8 * dt;
    if (keys.ArrowUp) pitch = Math.min(1.2, pitch + 1.2 * dt);
    if (keys.ArrowDown) pitch = Math.max(-1.2, pitch - 1.2 * dt);
  }
  applyOrientationToCamera();

  if (started && mode === 'play' && !gameOver) {
    const fwd = forwardFlat();
    const right = rightFlat();
    let mx = 0, mz = 0; // mz: adelante (+), mx: derecha (+)
    if (keys.KeyW) mz += 1;
    if (keys.KeyS) mz -= 1;
    if (keys.KeyD) mx += 1;
    if (keys.KeyA) mx -= 1;
    if (joy) { mx += joy.dx; mz -= joy.dy; }
    const len = Math.hypot(mx, mz);
    if (len > 0.01) {
      const s = Math.min(1, len) * 2.2 * dt / len;
      player.pos.addScaledVector(fwd, mz * s);
      player.pos.addScaledVector(right, mx * s);
    }
    if (firing) fire();
    updateZombies(dt, elapsed);
    updateWaves(dt);
    updatePickups();
    if (player.hp <= 0) {
      gameOver = true;
      player.hp = 0;
      flash('Has caído. Pulsa "Reiniciar partida"', 99);
    }
  }

  updateCorpses(dt);
  updateEffects(dt);
  updateBullets(dt);

  // La cuadrícula se ajusta a metros enteros para que las líneas no se muevan entre sí
  grid.position.set(Math.round(player.pos.x), 0, Math.round(player.pos.z));
  camera.position.set(player.pos.x, 1.6, player.pos.z);

  if (msgTimer > 0) {
    msgTimer -= dt;
    if (msgTimer <= 0) ui.msg.textContent = '';
  }
  if (now - lastTagT > 500) { lastTagT = now; updateTag(); }
  ui.cross.classList.toggle('target', started && mode === 'play' && aimedAtZombie());
  updateHUD();
  if (started && mode === 'play') drawRadar();
  renderer.render(scene, camera);
}

// ---------- Caminar con pasos (acelerómetro) ----------
// Cada pico de aceleración (un paso) avanza 0,6 m hacia donde miras.
let accAvg = 0;
let lastStep = 0;
window.addEventListener('devicemotion', (e) => {
  if (!started || mode !== 'play' || !stepWalk || gameOver) return;
  const a = e.acceleration;
  if (!a || a.x == null) return;
  const m = Math.hypot(a.x, a.y, a.z);
  accAvg = accAvg * 0.95 + m * 0.05;
  const now = performance.now() / 1000;
  if (m - accAvg > 1.5 && now - lastStep > 0.4) {
    lastStep = now;
    player.pos.addScaledVector(forwardFlat(), 0.6);
  }
});

$('floorSlider').value = floorOffset;
$('floorInfo').textContent = floorOffset.toFixed(2) + ' m';
$('floorSlider').addEventListener('input', () => {
  floorOffset = parseFloat($('floorSlider').value);
  scene.position.y = floorOffset;
  $('floorInfo').textContent = floorOffset.toFixed(2) + ' m';
  localStorage.setItem('casa-zombis-piso', String(floorOffset));
});

// Botón de prueba: reproduce un disparo y muestra el estado del audio
$('btnSound').addEventListener('click', () => {
  ensureAudio();
  sfx.shot();
  setTimeout(() => flash('Audio: ' + (actx ? actx.state : 'sin contexto'), 3), 200);
});

$('btnGrid').addEventListener('click', () => {
  grid.visible = !grid.visible;
  $('btnGrid').classList.toggle('on', grid.visible);
  $('btnGrid').textContent = 'Piso: ' + (grid.visible ? 'ON' : 'OFF');
});

$('btnMore').addEventListener('click', () => {
  $('extraBar').classList.toggle('hidden');
  $('btnMore').textContent = $('extraBar').classList.contains('hidden') ? 'Más ▾' : 'Menos ▴';
});

$('btnInf').addEventListener('click', () => {
  infiniteAmmo = !infiniteAmmo;
  $('btnInf').classList.toggle('on', infiniteAmmo);
  $('btnInf').textContent = 'Munición ' + (infiniteAmmo ? '∞' : 'normal');
});

// Pedir permisos con un toque directo, para ver el resultado exacto en pantalla
$('btnGyro').addEventListener('click', async () => {
  const out = [];
  for (const [name, api] of [['giro', DeviceOrientationEvent], ['movim', DeviceMotionEvent]]) {
    try {
      if (api && typeof api.requestPermission === 'function') out.push(name + ': ' + (await api.requestPermission()));
      else out.push(name + ': no requiere permiso');
    } catch (err) {
      out.push(name + ': ' + err.name);
    }
  }
  flash(out.join(' · '), 5);
  setTimeout(updateTag, 1500);
  setTimeout(() => { if (!orient.ok) flash('Sin datos del giro. Revisa Ajustes > Safari > Movimiento y orientación', 5); }, 2500);
});

$('btnSteps').addEventListener('click', () => {
  stepWalk = !stepWalk;
  $('btnSteps').classList.toggle('on', stepWalk);
  $('btnSteps').textContent = 'Pasos: ' + (stepWalk ? 'ON' : 'OFF');
});

// ---------- Cámara ----------
let camStream = null;
async function startCamera() {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    return 'Este navegador no permite usar la cámara.';
  }
  try {
    if (camStream) camStream.getTracks().forEach((t) => t.stop());
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    video.srcObject = camStream;
    await video.play().catch(() => {});
    return '';
  } catch (err) {
    return 'No se pudo abrir la cámara (' + err.name + ').';
  }
}

// Si iOS corta la cámara (app en segundo plano, bloqueo de pantalla), la reabrimos
function ensureCamera() {
  if (!started) return;
  const track = camStream && camStream.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') startCamera();
  else if (video.paused) video.play().catch(() => {});
}
setInterval(ensureCamera, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) ensureCamera(); });

// ---------- Inicio ----------
// iOS solo acepta pedir el permiso de movimiento dentro del toque del botón,
// así que se pide antes de cualquier "await".
function init() {
  ui.startErr.textContent = '';
  ensureAudio(); // el audio solo arranca dentro de un toque
  let permOri = Promise.resolve('granted');
  let permMot = Promise.resolve('granted');
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    permOri = DeviceOrientationEvent.requestPermission().catch(() => 'denied');
  }
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    permMot = DeviceMotionEvent.requestPermission().catch(() => 'denied');
  }
  return startAll(permOri, permMot);
}

async function startAll(permOri, permMot) {
  const camErr = await startCamera();
  if (camErr) ui.startErr.textContent = camErr + ' El juego sigue en fondo negro.';
  const [ro, rm2] = await Promise.all([permOri, permMot]);
  if (ro !== 'granted') ui.startErr.textContent += ' Sin permiso de giroscopio: la figura no se moverá al girar. Cierra la pestaña, vuelve a abrirla y acepta.';
  if (rm2 !== 'granted') ui.startErr.textContent += ' Sin permiso de movimiento: caminar con pasos no funcionará.';
  loadMap();
  started = true;
  ui.start.classList.add('hidden');
  restartGame();
  setMode('play');
  setTimeout(updateTag, 3000);
  flash('Mapa cargado', 2);
}

$('btnStart').addEventListener('click', init);
requestAnimationFrame(loop);
