import * as T from 'three';
import { OrbitControls } from 'addons/controls/OrbitControls.js';
import { collectRigInventory, createRigHelpers, extractClipKeyframes, formatBoneSnapshot } from './model-rig.js';
import { createMarkupController, renderBoneDetailPanel, renderBoneTreePanel, renderKeyframeTicksBar } from './model-ui.js';

const cfg = window.__STUDIO__ || {};
const $ = (id) => document.getElementById(id);
const glCanvas = $('glCanvas');
const scene = new T.Scene(), camera = new T.PerspectiveCamera(42, 1, 0.01, 1000);
const renderer = new T.WebGLRenderer({ canvas: glCanvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.toneMapping = T.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
const controls = new OrbitControls(camera, glCanvas), sun = new T.DirectionalLight(0xffeedb, 2.5);
sun.position.set(4, 6, 3); scene.add(new T.HemisphereLight(0xeaf4ff, 0x80758c, 2), sun);
import('addons/environments/RoomEnvironment.js').then(({ RoomEnvironment }) => {
  const pmrem = new T.PMREMGenerator(renderer); scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; pmrem.dispose(); request();
}).catch(() => {});
const grid = new T.GridHelper(4, 20, 0x64748b, 0x2a3345);
scene.add(grid);

let model, mixer, action, rig = null, rigHelpers = null, selectedRow = null, wireOverlays = [];
let radius = 1, center = new T.Vector3(), playing = false, pending = false, last = 0;
let materials = new Map(), clipKeyframes = [], rangeStart = null, rangeEnd = null, activeTag = '';

const checker = new T.DataTexture(new Uint8Array([44, 70, 135, 255, 217, 230, 244, 255, 217, 230, 244, 255, 44, 70, 135, 255]), 2, 2);
checker.wrapS = checker.wrapT = T.RepeatWrapping; checker.repeat.set(12, 12); checker.needsUpdate = true;
const modes = {
  Normals: new T.MeshNormalMaterial({ side: T.DoubleSide }),
  'UV checker': new T.MeshBasicMaterial({ map: checker, side: T.DoubleSide }),
  Wireframe: new T.MeshBasicMaterial({ color: 0x60a5fa, wireframe: true }),
  Solid: new T.MeshStandardMaterial({ color: 0xb8c3d0, side: T.DoubleSide }),
  'X-Ray (Rig)': new T.MeshStandardMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.24, depthWrite: false, side: T.DoubleSide }),
};

$('title').textContent = cfg.fileName || '3D Mesh & Rig Studio';

function request() { if (!pending && !document.hidden) { pending = true; requestAnimationFrame(render); } }

function focusBone(row) {
  const wp = new T.Vector3();
  row.bone.getWorldPosition(wp);
  fit(1, 0.5, 1.4, wp, 0.45);
}

function render(now) {
  pending = false;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (playing && action) {
    mixer.update(dt * Number($('rate').value || 1));
    if (rangeStart != null && rangeEnd != null && rangeEnd > rangeStart && action.time >= rangeEnd) mixer.setTime(rangeStart);
    $('timeline').value = action.time;
    showTime();
  }
  if (rigHelpers) rigHelpers.syncMarkers(selectedRow?.bone || null);
  if (selectedRow) renderBoneDetailPanel($('boneDetail'), selectedRow, focusBone);
  renderer.render(scene, camera);
  if (playing) request();
}

controls.addEventListener('change', request);
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = glCanvas;
  if (!w || !h) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  request();
}).observe(glCanvas.parentElement);

function fit(x, y, z, target = center, distMult = 1.15) {
  controls.target.copy(target);
  const half = T.MathUtils.degToRad(camera.fov / 2);
  const dist = distMult * radius / Math.sin(Math.min(half, Math.atan(Math.tan(half) * camera.aspect)));
  camera.position.copy(target).addScaledVector(new T.Vector3(x, y, z).normalize(), dist);
  controls.update();
  request();
}

function applySurface() {
  const mode = $('mode').value;
  for (const [obj, entry] of materials) {
    if (modes[mode]) obj.material = modes[mode];
    else if (mode === 'Albedo') {
      if (!entry.flat) {
        const mk = (m) => new T.MeshBasicMaterial({ map: m.map, color: m.color, side: m.side, transparent: m.transparent, opacity: m.opacity });
        entry.flat = Array.isArray(entry.raw) ? entry.raw.map(mk) : mk(entry.raw);
      }
      obj.material = entry.flat;
    } else obj.material = entry.raw;
  }
  const wireOn = $('wireBtn').getAttribute('aria-pressed') === 'true';
  for (const w of wireOverlays) w.visible = wireOn;
  if (rigHelpers?.skeletonHelper) rigHelpers.skeletonHelper.visible = $('skelBtn').getAttribute('aria-pressed') === 'true';
  if (rigHelpers?.jointGroup) rigHelpers.jointGroup.visible = $('jointsBtn').getAttribute('aria-pressed') === 'true';
  grid.visible = $('gridBtn').getAttribute('aria-pressed') === 'true';
  request();
}

function syncBonePanel() {
  renderBoneTreePanel($('boneTree'), rig, selectedRow, $('boneSearch').value, (row) => {
    selectedRow = selectedRow?.bone === row.bone ? null : row;
    syncBonePanel();
    request();
  });
  renderBoneDetailPanel($('boneDetail'), selectedRow, focusBone);
}

function seekTo(t) {
  playing = false; $('playBtn').textContent = '▶ Play';
  mixer?.setTime(t); $('timeline').value = t; showTime(); request();
}

function syncTicks() {
  renderKeyframeTicksBar($('kfTicks'), {
    duration: action?.getClip?.()?.duration || 0,
    keyframes: clipKeyframes, rangeStart, rangeEnd, onSeek: seekTo,
  });
}

function showTime() {
  const cur = Number($('timeline').value || 0);
  const rng = rangeStart != null && rangeEnd != null && rangeEnd > rangeStart ? ` [${rangeStart.toFixed(2)}–${rangeEnd.toFixed(2)}s]` : '';
  $('timeLbl').textContent = `${cur.toFixed(2)}s${rng}`;
}

function selectClip() {
  if (!mixer || !model?.animations?.length) return;
  mixer.stopAllAction();
  const clip = model.animations[$('clips').selectedIndex];
  action = clip ? mixer.clipAction(clip).reset().play() : null;
  clipKeyframes = extractClipKeyframes(clip);
  rangeStart = rangeEnd = null;
  $('timeline').max = String(clip?.duration || 0);
  $('timeline').value = '0';
  mixer.update(0);
  syncTicks(); showTime(); request();
}

const markup = createMarkupController({
  glCanvas, markCanvas: $('markCanvas'), penBtn: $('penBtn'), undoBtn: $('undoBtn'), clearBtn: $('clearBtn'),
  onFreeze: () => { playing = false; $('playBtn').textContent = '▶ Play'; renderer.render(scene, camera); },
});

const toggleBtn = (id) => { const b = $(id); b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); applySurface(); };
$('skelBtn').onclick = () => toggleBtn('skelBtn');
$('jointsBtn').onclick = () => toggleBtn('jointsBtn');
$('wireBtn').onclick = () => toggleBtn('wireBtn');
$('gridBtn').onclick = () => toggleBtn('gridBtn');
$('mode').onchange = applySurface;
$('fitBtn').onclick = () => fit(1, 0.65, 1.7);
$('frontBtn').onclick = () => fit(0, 0, 1);
$('sideBtn').onclick = () => fit(1, 0, 0);
$('boneSearch').oninput = syncBonePanel;
$('clips').onchange = selectClip;
$('playBtn').onclick = () => { playing = !playing; $('playBtn').textContent = playing ? '⏸ Pause' : '▶ Play'; last = performance.now(); request(); };
$('timeline').oninput = () => seekTo(Number($('timeline').value));
$('prevFrame').onclick = () => seekTo(Math.max(0, Number($('timeline').value) - 1 / 30));
$('nextFrame').onclick = () => seekTo(Math.min(action?.getClip()?.duration || 0, Number($('timeline').value) + 1 / 30));
$('prevKf').onclick = () => { const prev = [...clipKeyframes].reverse().find((k) => k < Number($('timeline').value) - 0.005); if (prev != null) seekTo(prev); };
$('nextKf').onclick = () => { const nxt = clipKeyframes.find((k) => k > Number($('timeline').value) + 0.005); if (nxt != null) seekTo(nxt); };
$('setIn').onclick = () => { rangeStart = Number($('timeline').value); if (rangeEnd != null && rangeEnd <= rangeStart) rangeEnd = null; syncTicks(); showTime(); };
$('setOut').onclick = () => { rangeEnd = Number($('timeline').value); if (rangeStart == null || rangeStart >= rangeEnd) rangeStart = 0; syncTicks(); showTime(); };
$('clearRange').onclick = () => { rangeStart = rangeEnd = null; syncTicks(); showTime(); };
$('tags').querySelectorAll('.chip').forEach((btn) => {
  btn.onclick = () => { activeTag = activeTag === btn.dataset.tag ? '' : btn.dataset.tag; $('tags').querySelectorAll('.chip').forEach((el) => el.classList.toggle('active', el.dataset.tag === activeTag)); };
});
const assetUrl = cfg.assetUrl || '/asset';
const relBase = cfg.relBase || '/rel/';
const postStudioResult = async (payload) => {
  if (window.GildStudio?.postMessage) {
    window.GildStudio.postMessage(JSON.stringify({ type: 'submit', mode: 'model3d', source: cfg.source || '', ...payload }));
    return;
  }
  await fetch(`/api/submit?token=${encodeURIComponent(cfg.token || '')}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  window.close();
};
const postStudioClose = async () => {
  if (window.GildStudio?.postMessage) {
    window.GildStudio.postMessage(JSON.stringify({ type: 'close' }));
    return;
  }
  await fetch(`/api/close?token=${encodeURIComponent(cfg.token || '')}`, { method: 'POST' }).catch(() => {});
  window.close();
};

$('closeBtn').onclick = postStudioClose;
$('save').onclick = async () => {
  $('save').disabled = true;
  const { png, mask } = markup.exportImages(() => renderer.render(scene, camera));
  const clip = model?.animations?.[$('clips').selectedIndex];
  const payload = {
    png, mask, clip: clip?.name || '', time: clip ? `${Number($('timeline').value || 0).toFixed(3)}s` : '',
    rangeStart: rangeStart != null && rangeEnd != null && rangeEnd > rangeStart ? Number(rangeStart.toFixed(3)) : null,
    rangeEnd: rangeStart != null && rangeEnd != null && rangeEnd > rangeStart ? Number(rangeEnd.toFixed(3)) : null,
    bone: formatBoneSnapshot(selectedRow), surfaceMode: $('mode').value,
    skeleton: $('skelBtn').getAttribute('aria-pressed') === 'true',
    actionTag: activeTag, note: $('note').value.trim(),
  };
  await postStudioResult(payload);
};

async function loadModel() {
  const ext = String(cfg.ext || 'glb').toLowerCase();
  const manager = new T.LoadingManager();
  manager.setURLModifier((u) => (u === assetUrl || u === '/asset' || u.startsWith('/') || u.startsWith('http') || u.startsWith('data:') || u.startsWith('blob:') ? u : `${relBase}${u}`));
  let root, animations = [];
  if (ext === 'fbx') {
    const { FBXLoader } = await import('addons/loaders/FBXLoader.js');
    root = await new FBXLoader(manager).loadAsync(assetUrl);
    animations = root.animations || [];
  } else if (ext === 'obj') {
    const { OBJLoader } = await import('addons/loaders/OBJLoader.js');
    root = await new OBJLoader(manager).loadAsync(assetUrl);
  } else {
    const { GLTFLoader } = await import('addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader(manager);
    try { const { DRACOLoader } = await import('addons/loaders/DRACOLoader.js'); const d = new DRACOLoader(); d.setDecoderPath(cfg.dracoBase || '/three/examples/jsm/libs/draco/gltf/'); loader.setDRACOLoader(d); } catch {}
    try { const { MeshoptDecoder } = await import('addons/libs/meshopt_decoder.module.js'); if (MeshoptDecoder) loader.setMeshoptDecoder(MeshoptDecoder); } catch {}
    const res = await loader.loadAsync(assetUrl);
    root = res.scene; animations = res.animations || [];
  }
  model = root; model.animations = animations;
  scene.add(model);
  const bounds = new T.Box3().setFromObject(model);
  radius = Math.max(0.001, bounds.getBoundingSphere(new T.Sphere()).radius);
  center = bounds.getCenter(new T.Vector3());
  camera.near = radius / 1000; camera.far = radius * 1000; camera.updateProjectionMatrix();
  grid.position.set(center.x, bounds.min.y, center.z); grid.scale.setScalar(radius);

  let tris = 0;
  const wireMat = new T.MeshBasicMaterial({ color: 0x94a3b8, wireframe: true, transparent: true, opacity: 0.35 });
  model.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
    materials.set(o, { raw: o.material });
    tris += (o.geometry.index || o.geometry.attributes.position).count / 3;
    const ov = new T.Mesh(o.geometry, wireMat);
    ov.visible = false; o.add(ov); wireOverlays.push(ov);
  });
  rig = collectRigInventory(model);
  rigHelpers = createRigHelpers(model, rig.bones, radius);
  scene.add(rigHelpers.group);
  $('boneCount').textContent = `${rig.bones.length} bones`;
  syncBonePanel();
  mixer = new T.AnimationMixer(model);
  if (animations.length) {
    $('clips').replaceChildren(...animations.map((a, i) => new Option(a.name || `Clip ${i + 1}`, i)));
    $('animBar').hidden = false;
    selectClip();
  }
  fit(1, 0.65, 1.7);
  applySurface();
  $('stats').textContent = `${materials.size} meshes · ${Math.round(tris).toLocaleString()} tris · ${rig.bones.length} bones · ${rig.skinnedMeshes.length} skinned · ${animations.length} clips`;
}

loadModel().catch((err) => { $('stats').textContent = `3D 모델 로드 실패: ${err.message}`; });
