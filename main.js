import * as THREE from 'three';

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const video = $('cam');
const canvas = $('gl');
const ui = {
  hp: $('hp'), wave: $('wave'), kills: $('kills'), weapon: $('weapon'), ammo: $('ammo'), msg: $('msg'),
  btnMode: $('btnMode'), start: $('start'), startErr: $('startErr'),
};

// ---------- Three.js ----------
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 100);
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
let mode = 'play';        // 'map' | 'play'
let blockType = 'wall';
let ghost = null; // bloque en previsualización { type, x, y, z, ry, fx, fz, mesh }
let started = false;
let gameOver = false;
let wave = 0;
let toSpawn = 0;
let spawnTimer = 0;
let kills = 0;
let yaw = 0;              // rotación de respaldo (teclado / escritorio)
let pitch = 0;
let firing = false;
let lastShot = 0;
let weapon = 'pistola';
const ammo = { pistola: 12, escopeta: 0, rifle: 0 };

const WEAPONS = {
  pistola: { name: 'Pistola', dmg: 25, rate: 0.35, pellets: 1, spread: 0.005, maxAmmo: 12, color: 0x66aaff },
  escopeta: { name: 'Escopeta', dmg: 14, rate: 0.9, pellets: 6, spread: 0.08, maxAmmo: 6, color: 0xff8844 },
  rifle: { name: 'Rifle', dmg: 16, rate: 0.12, pellets: 1, spread: 0.02, maxAmmo: 30, color: 0xdddd55 },
};

// ---------- Materiales y geometrías de bloques del mapa ----------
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

// suelo de referencia (sombra) para que se vea el plano
const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 32), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25 }));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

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
  orient.ok = true;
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

// ---------- Entrada ----------
const keys = {};
window.addEventListener('keydown', (e) => { keys[e.code] = true; if (e.code === 'Space') firing = true; });
window.addEventListener('keyup', (e) => { keys[e.code] = false; if (e.code === 'Space') firing = false; });

let joy = null; // { id, x0, y0, dx, dy }
function isUiTarget(e) {
  return !!e.target.closest && !!e.target.closest('button');
}

window.addEventListener('pointerdown', (e) => {
  if (!started || isUiTarget(e)) return;
  if (mode === 'map') {
    if (eraseOn) eraseAt(e.clientX, e.clientY);
    else if (!ghost) startGhost(blockType);
    return;
  }
  if (e.clientX < window.innerWidth * 0.5) {
    joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0 };
  } else {
    firing = true;
    fire();
  }
});
window.addEventListener('pointermove', (e) => {
  if (joy && e.pointerId === joy.id) {
    joy.dx = THREE.MathUtils.clamp((e.clientX - joy.x0) / 60, -1, 1);
    joy.dy = THREE.MathUtils.clamp((e.clientY - joy.y0) / 60, -1, 1);
  }
});
window.addEventListener('pointerup', () => { joy = null; firing = false; });
window.addEventListener('pointercancel', () => { joy = null; firing = false; });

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
function setMode(m) {
  mode = m;
  const isMap = mode === 'map';
  $('modeTag').textContent = isMap ? 'MODO MAPA: toca para colocar' : 'MODO JUGAR';
  $('modeTag').classList.toggle('map', isMap);
  $('mapBar').classList.toggle('hidden', !isMap);
  ui.btnMode.textContent = isMap ? 'Cambiar a Jugar' : 'Cambiar a Mapa';
  if (!isMap) { cancelGhost(); eraseOn = false; $('btnErase').classList.remove('on'); }
  flash(isMap ? 'Modo mapa' : 'Modo jugar', 1);
}
ui.btnMode.addEventListener('click', () => setMode(mode === 'play' ? 'map' : 'play'));

let eraseOn = false;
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

const ndc = new THREE.Vector2();
function eraseAt(x, y) {
  ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(mapGroup.children, false)[0];
  if (!hit) { flash('No hay bloque ahí', 0.8); return; }
  const m = hit.object;
  const idx = blocks.findIndex((b) => b.type === m.userData.type && Math.abs(b.x - m.position.x) < 0.01 && Math.abs(b.z - m.position.z) < 0.01);
  if (idx >= 0) blocks.splice(idx, 1);
  mapGroup.remove(m);
  saveMap();
  flash('Bloque borrado', 0.8);
}

// ---------- Fantasma: previsualiza el bloque antes de confirmar ----------
const PLACE_DISTANCE = 2;                   // metros delante de la cámara
const STEP = 0.1;                           // metros por toque en las flechas
const ROT_STEP = THREE.MathUtils.degToRad(15);

function ghostMesh(type) {
  const def = BLOCKS[type];
  return new THREE.Mesh(def.geo, new THREE.MeshBasicMaterial({
    color: def.mat.color.getHex(), transparent: true, opacity: 0.5, depthWrite: false,
  }));
}

function updateGhostMesh() {
  ghost.mesh.position.set(ghost.x, ghost.y, ghost.z);
  ghost.mesh.rotation.y = ghost.ry;
}

function startGhost(type) {
  cancelGhost();
  const fwd = forwardFlat();
  const p = player.pos.clone().addScaledVector(fwd, PLACE_DISTANCE);
  ghost = { type, x: p.x, y: BLOCKS[type].y, z: p.z, ry: Math.atan2(fwd.x, fwd.z), fx: fwd.x, fz: fwd.z, mesh: null };
  ghost.mesh = ghostMesh(type);
  scene.add(ghost.mesh);
  updateGhostMesh();
  $('ghostBar').classList.remove('hidden');
  flash('Ajusta la figura y pulsa Confirmar', 2);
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
  $('ghostBar').classList.add('hidden');
}

function confirmGhost() {
  if (!ghost) return;
  const b = { type: ghost.type, x: +ghost.x.toFixed(2), y: +ghost.y.toFixed(2), z: +ghost.z.toFixed(2), ry: +ghost.ry.toFixed(3) };
  blocks.push(b);
  buildBlock(b);
  saveMap();
  cancelGhost();
  flash('Bloque colocado', 0.8);
}

// right/forward en unidades de paso; la referencia es la dirección en que apuntabas al crear el fantasma
function moveGhost(right, forward, up = 0, rot = 0) {
  if (!ghost) return;
  ghost.x += (-ghost.fz * right + ghost.fx * forward) * STEP;
  ghost.z += (ghost.fx * right + ghost.fz * forward) * STEP;
  ghost.y += up * STEP;
  ghost.ry += rot;
  updateGhostMesh();
}

$('gLeft').addEventListener('click', () => moveGhost(-1, 0));
$('gRight').addEventListener('click', () => moveGhost(1, 0));
$('gFwd').addEventListener('click', () => moveGhost(0, -1));   // acercar
$('gBack').addEventListener('click', () => moveGhost(0, 1));   // alejar
$('gUp').addEventListener('click', () => moveGhost(0, 0, 1));
$('gDown').addEventListener('click', () => moveGhost(0, 0, -1));
$('gRot').addEventListener('click', () => moveGhost(0, 0, 0, ROT_STEP));
$('gOk').addEventListener('click', confirmGhost);
$('gCancel').addEventListener('click', cancelGhost);

// ---------- Mensajes ----------
let msgTimer = 0;
function flash(text, seconds = 1.6) {
  ui.msg.textContent = text;
  msgTimer = seconds;
}

// ---------- Zombis ----------
const zombies = [];
const pickups = [];

function makeZombie(pos) {
  const g = new THREE.Group();
  const bodyMat = mat(0x4e7a3a);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.1, 0.3), bodyMat);
  body.position.y = 0.85;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), mat(0x9ccc6a));
  head.position.y = 1.6;
  g.add(body, head);
  g.position.set(pos.x, 0, pos.z);
  g.userData = { hp: 50, speed: 1.0 + Math.random() * 0.7, body: bodyMat, hit: 0, zombie: true };
  zombies.push(g);
  scene.add(g);
  return g;
}

function removeZombie(z) {
  scene.remove(z);
  const i = zombies.indexOf(z);
  if (i >= 0) zombies.splice(i, 1);
}

function spawnPoints() {
  return blocks.filter((b) => BLOCKS[b.type].spawn);
}

function spawnZombie() {
  const sp = spawnPoints();
  let p;
  if (sp.length) {
    const far = sp.filter((b) => Math.hypot(b.x - player.pos.x, b.z - player.pos.z) > 4);
    const pick = (far.length ? far : sp)[Math.floor(Math.random() * (far.length ? far.length : sp.length))];
    p = new THREE.Vector3(pick.x, 0, pick.z);
  } else {
    const a = Math.random() * Math.PI * 2;
    p = new THREE.Vector3(player.pos.x + Math.cos(a) * 10, 0, player.pos.z + Math.sin(a) * 10);
  }
  makeZombie(p);
}

function startWave() {
  wave++;
  toSpawn = 3 + wave * 2;
  spawnTimer = 0;
  flash('Oleada ' + wave);
}

// ---------- Armas y recogibles ----------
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
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 0.35), mat(color));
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
const raycaster = new THREE.Raycaster();
const shootDir = new THREE.Vector3();
let lastPickupRefill = 0;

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
  if (ammo[weapon] <= 0) {
    flash('Sin munición', 0.6);
    return;
  }
  lastShot = now;
  ammo[weapon]--;

  for (let i = 0; i < w.pellets; i++) {
    shootDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
    shootDir.x += (Math.random() - 0.5) * w.spread * 2;
    shootDir.y += (Math.random() - 0.5) * w.spread * 2;
    shootDir.normalize();
    raycaster.set(camera.position, shootDir);
    raycaster.far = 40;
    const hits = raycaster.intersectObjects([...zombies, ...mapGroup.children], true);
    if (!hits.length) continue;
    const first = hits[0];
    const z = rootZombie(first.object);
    if (!z) continue; // golpeó una pared o mueble
    z.userData.hp -= w.dmg;
    z.userData.hit = 0.1;
    if (z.userData.hp <= 0) {
      removeZombie(z);
      kills++;
    }
  }
}

// ---------- Juego ----------
function restartGame() {
  zombies.forEach((z) => scene.remove(z));
  zombies.length = 0;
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

function updateZombies(dt) {
  for (const z of zombies) {
    const dx = player.pos.x - z.position.x;
    const dz = player.pos.z - z.position.z;
    const d = Math.hypot(dx, dz);
    z.rotation.y = Math.atan2(dx, dz);
    if (d > 0.9) {
      z.position.x += (dx / d) * z.userData.speed * dt;
      z.position.z += (dz / d) * z.userData.speed * dt;
    } else {
      player.hp -= 12 * dt;
    }
    if (z.userData.hit > 0) {
      z.userData.hit -= dt;
      z.userData.body.color.setHex(0xff5555);
    } else {
      z.userData.body.color.setHex(0x4e7a3a);
    }
    // Pequeña animación de balanceo
    z.children[0].rotation.z = Math.sin(performance.now() / 200 + z.id) * 0.1;
  }
}

function updateWaves(dt) {
  if (toSpawn > 0) {
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnZombie();
      toSpawn--;
      spawnTimer = Math.max(0.6, 2.2 - wave * 0.15);
    }
  } else if (zombies.length === 0) {
    startWave();
    spawnPickups(2);
  }
}

function updateHUD() {
  ui.hp.textContent = 'Vida ' + Math.max(0, Math.round(player.hp));
  ui.wave.textContent = 'Oleada ' + wave;
  ui.kills.textContent = 'Bajas ' + kills;
  ui.weapon.textContent = WEAPONS[weapon].name;
  ui.ammo.textContent = 'Munición ' + ammo[weapon];
}

// ---------- Bucle principal ----------
let lastT = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;

  // Rotación por teclado (escritorio)
  if (!orient.ok) {
    if (keys.ArrowLeft) yaw += 1.8 * dt;
    if (keys.ArrowRight) yaw -= 1.8 * dt;
    if (keys.ArrowUp) pitch = Math.min(1.2, pitch + 1.2 * dt);
    if (keys.ArrowDown) pitch = Math.max(-1.2, pitch - 1.2 * dt);
  }
  applyOrientationToCamera();

  if (started && mode === 'play' && !gameOver) {
    const fwd = forwardFlat();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x); // perpendicular derecha (mirando -Z, derecha es +X)
    let mx = 0, mz = 0; // mz: adelante (+), mx: derecha (+)
    if (keys.KeyW) mz += 1;
    if (keys.KeyS) mz -= 1;
    if (keys.KeyD) mx += 1;
    if (keys.KeyA) mx -= 1;
    if (joy) { mx += joy.dx; mz -= joy.dy; }
    const len = Math.hypot(mx, mz);
    if (len > 0.01) {
      const speed = 2.2;
      const s = Math.min(1, len) * speed * dt / len;
      player.pos.addScaledVector(fwd, mz * s);
      player.pos.addScaledVector(right, mx * s);
    }
    if (firing) fire();
    updateZombies(dt);
    updateWaves(dt);
    updatePickups();
    if (player.hp <= 0) {
      gameOver = true;
      flash('Has caído. Pulsa "Reiniciar partida"', 99);
    }
  }

  camera.position.set(player.pos.x, 1.6, player.pos.z);

  if (msgTimer > 0) {
    msgTimer -= dt;
    if (msgTimer <= 0) ui.msg.textContent = '';
  }
  updateHUD();
  renderer.render(scene, camera);
}

// ---------- Inicio ----------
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

async function init() {
  ui.startErr.textContent = '';
  const camErr = await startCamera();
  if (camErr) ui.startErr.textContent = camErr + ' El juego sigue en fondo negro.';
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') ui.startErr.textContent += ' Sin permiso de giroscopio: usa las flechas del teclado.';
    }
  } catch (err) {
    ui.startErr.textContent += ' Giroscopio no disponible.';
  }
  loadMap();
  started = true;
  ui.start.classList.add('hidden');
  restartGame();
  flash('Mapa cargado. Modo Jugar', 2);
}

document.getElementById('btnStart').addEventListener('click', init);
requestAnimationFrame(loop);
