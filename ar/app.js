// AR marker measuring (test): WebXR immersive-ar (ARCore on Android Chrome) + raw camera access + OpenCV ArUco.
// Each camera frame read is paired with the camera pose of the same XRFrame, so every marker sighting lands in one
// world space even when markers are never in view together. ID 0 (INS) is the origin; its orientation gives the vehicle
// axes (X forward, Y right, Z down). ARCore depth builds a point cloud, drawn live and in the viewer after Stop.
import * as AP from './arpose.js?v=0.5';
import { loadCv, Detector } from './detect.js?v=0.5';
import { VoxelCloud } from './cloud.js?v=0.5';
import { Scene3D, multiply } from './scene3d.js?v=0.5';
import { nameOf, colourOf, labelItems, drawLabels } from './labels.js?v=0.5';
import { Viewer } from './viewer.js?v=0.5';

const $ = (id) => document.getElementById(id);
const SET_KEY = 'offsetArSettings';
const DETECT_MS = 200;               // detection rate (~5 Hz); the camera keeps running in between
const MAX_REPROJ_PX = 1.5, MIN_SIDE_PX = 24, MIN_FACING = 0.25; // sightings worse than this are not used
const MAX_DIST_SIZES = 20; // ignore sightings from further than 20 marker widths (1 m for 50 mm markers): too few pixels
const DEPTH_MIN = 0.1, DEPTH_MAX = 4;   // metres: depth samples outside this are not added to the cloud
const SAVE_CLOUD_MAX = 40000;

const settings = Object.assign({ markerMm: 40, edgeMm: 0, topEdge: 'forward', upFrom: 'gravity' }, JSON.parse(localStorage.getItem(SET_KEY) || '{}'));
const saveSettings = () => localStorage.setItem(SET_KEY, JSON.stringify(settings));
for (const k of ['markerMm', 'edgeMm']) {
  const el = $(k);
  el.value = settings[k];
  el.addEventListener('change', () => {
    const v = Number(el.value);
    if (Number.isFinite(v) && v >= 0) { settings[k] = v; saveSettings(); }
    el.value = settings[k];
  });
}
// The vehicle-axes settings live on the home screen and (so a wrong choice can be fixed after a scan) in the viewer.
for (const k of ['topEdge', 'upFrom']) {
  for (const el of [$(k), $(k + '2')]) {
    el.value = settings[k];
    el.addEventListener('change', () => {
      settings[k] = el.value; saveSettings();
      $(k).value = settings[k]; $(k + '2').value = settings[k];
      refresh(true); if (viewerOn) pushViewer(false);
    });
  }
}

const store = new AP.MarkerStore(400);
const cloud = new VoxelCloud();
const path = [];     // phone positions (one per detection tick), for the viewer
let cv = null, detector = null, paused = false, cloudOn = true, depthOn = false, viewerOn = false;
let lastSeen = new Map(); // id -> time last used
// Which way up the camera image arrives from WebGL is not pinned down by the spec. Upside down, a marker reads as
// its mirror image and is not found, so until it is clear both ways are tried; 3 frames that only work one way decide.
let flipMode = null; const flipVotes = { yes: 0, no: 0 };
const status = (t) => { $('status').textContent = t; };
const mm = (v) => Math.round(v * 1000);

// ---------------------------------------------------------------- start-up checks
(async () => {
  try {
    cv = await loadCv();
    detector = new Detector(cv, 'DICT_4X4_50');
  } catch (e) { status(String(e.message || e)); $('start').textContent = 'Detector failed to load'; return; }
  let msg = '';
  if (!window.isSecureContext) msg = 'This page must be opened over https:// (or localhost) for the camera and AR.';
  else if (!navigator.xr) msg = 'No WebXR in this browser. Use Chrome on an Android phone that supports ARCore.';
  else if (!(await navigator.xr.isSessionSupported('immersive-ar').catch(() => false))) msg = 'AR is not available here. It needs Chrome on Android with "Google Play Services for AR" installed.';
  $('start').textContent = 'Start AR';
  $('start').disabled = !!msg;
  status(msg);
})();

// ---------------------------------------------------------------- the model: everything derived from the sightings
// Computed at summary time from the store and the current settings, so changing them re-computes everything.
let model = { edge: 0, ids: [], markers: [], ins: null, frame: null, labels: [], vehicle: null, warn: '' };
function buildModel() {
  const edge = settings.edgeMm / 1000, ids = store.ids();
  const sums = new Map(ids.map((id) => [id, store.summary(id, edge)]));
  const ins = sums.get(0) || null;
  const frame = ins && ins.axes ? AP.vehicleFrame(ins.axes, { topEdge: settings.topEdge, up: settings.upFrom === 'marker' ? 'marker' : 'gravity' }) : null;
  const markers = ids.map((id) => {
    const sm = sums.get(id);
    return { id, name: nameOf(id), colour: colourOf(id), pos: sm.pos, sd: sm.sd, n: sm.n, agree: sm.agree, axes: sm.axes,
      vehicleMm: ins && frame && id !== 0 ? AP.toVehicle(frame, ins.pos, sm.pos).map(mm) : null };
  });
  let warn = '';
  if (frame && frame.steep) warn = `INS marker is nearly vertical (tilt ${Math.round(frame.tiltDeg)}°): using the marker's own up instead of gravity.`;
  else if (frame && frame.up === 'gravity' && frame.tiltDeg > 10) warn = `INS marker tilted ${Math.round(frame.tiltDeg)}° — is it flat?`;
  const vehicle = ins && frame ? { ins: ins.pos, frame } : null;
  model = { edge, ids, markers, ins, frame, vehicle, warn,
    labels: labelItems(markers, vehicle) };
  return model;
}
// Markers as the 3D scene wants them (squares sit on the face: half an edge in front of the cube centre).
const sceneMarkers = () => model.markers.map((m) => ({ id: m.id, name: m.name, colour: m.colour, pos: m.pos,
  normal: m.axes ? m.axes.normal : null, yAxis: m.axes ? m.axes.yAxis : null, sizeM: settings.markerMm / 1000, faceM: model.edge / 2 }));

let lastRefresh = 0;
function refresh(force = false) {
  const now = performance.now();
  if (!force && now - lastRefresh < 250) return;
  lastRefresh = now;
  buildModel();
  renderTables(now);
  if (scene) { scene.setMarkers(sceneMarkers()); scene.setVehicle(model.vehicle ? model.vehicle.ins : null, model.vehicle ? model.vehicle.frame : null); }
}

function renderTables(now) {
  const m = model;
  const html = m.markers.map((r) => {
    const recent = now - (lastSeen.get(r.id) || 0) < 600 ? ' recent' : '';
    let cells;
    if (r.id === 0) {
      const sd = r.axes ? ` ±${r.axes.headingSdDeg.toFixed(1)}°` : '';
      cells = `<td colspan="3">origin${sd}</td>`;
    } else if (r.vehicleMm) cells = r.vehicleMm.map((v) => `<td class="num">${v}</td>`).join('');
    else cells = '<td colspan="3">—</td>';
    return `<tr class="${r.id === 0 ? 'origin' : ''}${recent}" data-id="${r.id}"><td><span class="chip" style="background:${r.colour}"></span>${r.name}</td><td>${r.n}</td><td>${mm(Math.hypot(...r.sd))}</td>${cells}
      <td><button class="sec" data-clear="${r.id}" title="Forget this marker's sightings">×</button></td></tr>`;
  }).join('') || '<tr><td colspan="7">No markers yet.</td></tr>';
  for (const id of ['list', 'list2']) $(id).tBodies[0].innerHTML = html;
  for (const id of ['warnLive', 'warnView']) { $(id).hidden = !m.warn; $(id).textContent = m.warn; }
  if (!viewerOn && !noOverlay) $('hintLive').textContent = m.ins ? 'Offsets are in vehicle axes from INS.' : 'Point the camera at a marker. ID 0 (INS) is the origin.';
}

for (const id of ['list', 'list2']) {
  $(id).addEventListener('click', (e) => {
    const clr = e.target.closest('[data-clear]');
    if (clr) { store.clear(Number(clr.dataset.clear)); refresh(true); if (viewerOn) pushViewer(false); }
  });
}

// ---------------------------------------------------------------- AR session
let session = null, gl = null, scene = null, refSpace = null, binding = null, fb = null, buf = null, lastDetect = 0;
let stat = { frames: 0, ms: 0, t0: performance.now(), lost: false, cam: '', lum: 0, fbErr: 0, glErr: 0, depthPts: 0, depthSeen: false };
let peekOn = false, snapWanted = false, noOverlay = false;
let lastDets = [], lastDetsAt = 0, lastDetDims = [1, 1];

function newScan() {
  store.clear(); cloud.clear(); path.length = 0; lastSeen = new Map(); lastDets = [];
  stat.depthPts = 0; stat.depthSeen = false;
  refresh(true);
}

$('start').addEventListener('click', async () => {
  const base = { requiredFeatures: ['local', 'camera-access'], optionalFeatures: ['dom-overlay'], domOverlay: { root: $('ui') } };
  try {
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        ...base, optionalFeatures: ['dom-overlay', 'depth-sensing'],
        depthSensing: { usagePreference: ['cpu-optimized'], dataFormatPreference: ['luminance-alpha', 'float32'] },
      });
    } catch (e1) { // e.g. a Chrome without depth-sensing: try again without it
      session = await navigator.xr.requestSession('immersive-ar', base);
    }
  } catch (e) {
    status(`Could not start AR: ${e.message || e}. ` + (e.name === 'NotSupportedError' ? 'This phone or Chrome version may not allow camera access in AR.' : ''));
    return;
  }
  try { depthOn = !!session.depthUsage; } catch { depthOn = false; }
  const had = store.ids().length > 0;
  newScan();
  const canvas = document.createElement('canvas');
  gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true }) || canvas.getContext('webgl', { xrCompatible: true, alpha: true });
  await gl.makeXRCompatible?.();
  session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
  refSpace = await session.requestReferenceSpace('local');
  binding = new XRWebGLBinding(session, gl);
  fb = gl.createFramebuffer();
  try { scene = new Scene3D(gl); } catch (e) { scene = null; console.warn('3D overlay unavailable', e); }
  document.body.classList.add('ar');
  $('home').hidden = true; $('viewer').hidden = true; $('live').hidden = false;
  $('cloudBtn').textContent = cloudOn ? '3D points: on' : '3D points: off';
  noOverlay = !session.domOverlayState;
  if (noOverlay) $('hintLive').textContent = 'No overlay support: results show after Stop.';
  status(had ? 'Previous scan cleared (each AR session has its own coordinate frame).' : '');
  session.addEventListener('end', onEnd);
  session.requestAnimationFrame(onFrame);
  refresh(true);
});

function onEnd() {
  session = null; scene = null;
  document.body.classList.remove('ar');
  $('live').hidden = true;
  $('marks').getContext('2d').clearRect(0, 0, $('marks').width, $('marks').height);
  refresh(true);
  if (!store.ids().length && !cloud.size) { $('home').hidden = false; status(''); return; }
  showViewer();
}

function onFrame(t, frame) {
  const s = frame.session;
  s.requestAnimationFrame(onFrame);
  const layer = s.renderState.baseLayer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  const pose = frame.getViewerPose(refSpace);
  const lost = !pose || pose.emulatedPosition;
  if (lost !== stat.lost) { stat.lost = lost; showTrack(); }
  if (pose && !lost) { drawScene(pose, layer); drawOverlay(pose.views[0]); }
  if (!pose || paused || t - lastDetect < DETECT_MS) return;
  const view = pose.views[0];
  if (!view.camera) return;
  lastDetect = t;
  const p = view.transform.position;
  if (!lost && path.length < 6000) path.push([p.x, p.y, p.z]);

  // Read the camera image of this frame (valid only inside this callback).
  const w = view.camera.width, h = view.camera.height;
  const tex = binding.getCameraImage(view.camera);
  if (!tex) return;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  if (!buf || buf.length !== w * h * 4) buf = new Uint8Array(w * h * 4);
  const fbs = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  stat.fbErr = fbs === gl.FRAMEBUFFER_COMPLETE ? 0 : fbs;
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  stat.glErr = gl.getError();
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  // diagnostics: what the detector actually gets
  stat.cam = `${w}×${h}`;
  let sum = 0, n = 0;
  for (let i = 0; i < buf.length; i += 4 * 97) { sum += buf[i] + buf[i + 1] + buf[i + 2]; n += 3; }
  stat.lum = n ? sum / n : 0;
  if (peekOn) drawPeek(w, h);
  if (snapWanted) { snapWanted = false; saveFrame(w, h); }

  const camToWorld = Array.from(view.transform.matrix);
  if (depthOn && !lost) addDepth(frame, view, w, h, camToWorld);

  const K = AP.intrinsicsFromProjection(view.projectionMatrix, w, h);
  const t0 = performance.now();
  const msz = settings.markerMm / 1000;
  let dets = detector.detect(buf, w, h, K, msz, { flipY: flipMode ?? true });
  if (flipMode === null) {
    if (dets.length) flipVotes.yes++;
    else { const alt = detector.detect(buf, w, h, K, msz, { flipY: false }); if (alt.length) { flipVotes.no++; dets = alt; } }
    if (flipVotes.yes >= 3) flipMode = true; else if (flipVotes.no >= 3) flipMode = false;
  }
  stat.ms = 0.8 * stat.ms + 0.2 * (performance.now() - t0); stat.frames++;

  const used = [];
  for (const d of dets) {
    const ok = !lost && d.reprojPx <= MAX_REPROJ_PX && d.sidePx >= MIN_SIDE_PX && d.facing >= MIN_FACING && d.dist <= MAX_DIST_SIZES * msz;
    if (ok) {
      // keep both possible poses (the second only if it explains the corners nearly as well); the store votes
      const cands = [d, d.alt].filter((x) => x && x.reprojPx <= Math.max(MAX_REPROJ_PX, 2 * d.reprojPx)).map((x) => {
        const wp = AP.markerToWorld(x.R, x.t, camToWorld);
        return { centre: wp.centre, normal: wp.axes[2], yAxis: wp.axes[1] };
      });
      store.add(d.id, cands, { at: Date.now(), dist: d.dist, facing: d.facing, reprojPx: d.reprojPx });
      lastSeen.set(d.id, performance.now());
    }
    used.push({ ...d, ok });
  }
  lastDets = used; lastDetsAt = performance.now(); lastDetDims = [w, h];
  refresh();
  const o = cloud.build(performance.now());
  if (o && scene) scene.setCloud(o.pos, o.col);
  showRate();
}

// Depth image -> world points (a grid of samples), coloured from the camera image, into the voxel cloud.
function addDepth(frame, view, w, h, camToWorld) {
  let di = null;
  try { di = frame.getDepthInformation(view); } catch { di = null; }
  if (!di) return;
  stat.depthSeen = true;
  const nx = w >= h ? 40 : 24, ny = w >= h ? 24 : 40, flip = flipMode ?? true, P = view.projectionMatrix;
  try {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) / nx, y = (j + 0.5) / ny;
      const d = di.getDepthInMeters(x, y);
      if (!(d > DEPTH_MIN) || d > DEPTH_MAX) continue;
      const u = Math.min(w - 1, Math.floor(x * w)), v = Math.min(h - 1, Math.floor(y * h));
      const k = ((flip ? h - 1 - v : v) * w + u) * 4;
      cloud.add(AP.unprojectDepth(P, camToWorld, x, y, d), [buf[k], buf[k + 1], buf[k + 2]]);
    }
  } catch { /* depth buffer not readable this frame */ }
  stat.depthPts = cloud.size;
}

// The 3D scene on top of the camera image, once per view.
function drawScene(pose, layer) {
  if (!scene) return;
  const k = Math.max(1, layer.framebufferWidth / (window.innerWidth || layer.framebufferWidth));
  scene.lineWidth = 4 * k;
  for (const v of pose.views) {
    const vp = layer.getViewport(v);
    gl.viewport(vp.x, vp.y, vp.width, vp.height);
    scene.draw(v.projectionMatrix, v.transform.inverse.matrix, { pointSize: 3 * k, showCloud: cloudOn, depth: false });
  }
}

// 2D overlay: outlines of the markers detected last (each in its marker's colour; grey = seen but not used), then a name
// label at every stored marker and the X/Y/Z axis tips, projected with the current view.
function drawOverlay(view) {
  const c = $('marks'), dpr = window.devicePixelRatio || 1;
  const W = window.innerWidth, H = window.innerHeight;
  if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  if (performance.now() - lastDetsAt < 600) drawOutlines(g, lastDets, lastDetDims[0], lastDetDims[1], W, H);
  if (view) drawLabels(g, model.labels, multiply(view.projectionMatrix, view.transform.inverse.matrix), W, H);
}
function drawOutlines(g, dets, w, h, W, H) {
  // The camera image fills the screen (cropped to the screen's shape, centred).
  const s = Math.max(W / w, H / h), ox = (W - w * s) / 2, oy = (H - h * s) / 2;
  for (const d of dets) {
    const p = d.corners.map(([u, v]) => [ox + u * s, oy + v * s]);
    g.lineWidth = 4; g.strokeStyle = d.ok ? colourOf(d.id) : 'rgba(160,160,160,.9)';
    g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.stroke();
    if (!d.ok) {
      const cx = p.reduce((a, q) => a + q[0], 0) / 4, cy = p.reduce((a, q) => a + q[1], 0) / 4;
      g.font = 'bold 16px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 3;
      const label = nameOf(d.id) + ' ?';
      g.strokeText(label, cx, cy); g.fillText(label, cx, cy);
    }
  }
}

$('flip').addEventListener('click', () => { flipMode = !(flipMode ?? true); showRate(); });
$('pause').addEventListener('click', () => { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; showRate(); });
$('clearAll').addEventListener('click', () => { if (confirm('Forget all markers?')) { store.clear(); refresh(true); } });
$('exit').addEventListener('click', () => session?.end());
$('save').addEventListener('click', save);
$('cloudBtn').addEventListener('click', () => { cloudOn = !cloudOn; $('cloudBtn').textContent = cloudOn ? '3D points: on' : '3D points: off'; });
$('peekBtn').addEventListener('click', () => { peekOn = !peekOn; $('peek').hidden = !peekOn; $('peekBtn').textContent = peekOn ? 'Hide view' : 'Camera view'; });
$('snap').addEventListener('click', () => { snapWanted = true; });

// The image as the detector sees it (after the current flip setting), as a canvas.
function frameCanvas(w, h, step) {
  const flip = flipMode ?? true, W = Math.floor(w / step), H = Math.floor(h / step);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'), im = g.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    const sy = flip ? h - 1 - y * step : y * step;
    for (let x = 0; x < W; x++) {
      const si = (sy * w + x * step) * 4, di = (y * W + x) * 4;
      im.data[di] = buf[si]; im.data[di + 1] = buf[si + 1]; im.data[di + 2] = buf[si + 2]; im.data[di + 3] = 255;
    }
  }
  g.putImageData(im, 0, 0);
  return c;
}
function drawPeek(w, h) {
  const src = frameCanvas(w, h, Math.max(1, Math.round(w / 240)));
  const c = $('peek'); c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
}
function saveFrame(w, h) {
  frameCanvas(w, h, 1).toBlob((b) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `ar-frame-${w}x${h}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }, 'image/png');
}

function showTrack() {
  const el = $('track');
  el.textContent = stat.lost ? 'Tracking lost — move slowly, show it some detail' : 'Tracking';
  el.classList.toggle('bad', stat.lost);
}
function showRate() {
  const err = (stat.fbErr ? ` · FB 0x${stat.fbErr.toString(16)}` : '') + (stat.glErr ? ` · GL 0x${stat.glErr.toString(16)}` : '');
  const depth = !depthOn ? 'depth off' : stat.depthSeen ? `depth ${stat.depthPts} pts` : 'depth on (no data yet)';
  $('rate').textContent = paused ? 'Paused' : `cam ${stat.cam} · lum ${Math.round(stat.lum)}${err} · ${depth} · detect ${Math.round(stat.ms)} ms · flip ${flipMode === null ? '?' : flipMode ? 'y' : 'n'}`;
}

// ---------------------------------------------------------------- viewer (after Stop)
let viewer = null;
function showViewer() {
  try { viewer = viewer || new Viewer($('vgl'), $('vlabels')); } catch (e) { viewer = null; }
  if (!viewer || !viewer.ok) {
    $('home').hidden = false;
    status('Stopped. The 3D viewer needs WebGL, which is not available — results are in Save.');
    return;
  }
  viewerOn = true;
  $('viewer').hidden = false;
  $('vinfo').textContent = 'Drag: orbit · pinch / wheel: zoom · two fingers or right-drag: pan';
  viewer.show(true);
  pushViewer(true);
}
function pushViewer(recentre) {
  const o = cloud.build(performance.now(), true);
  const markers = sceneMarkers();
  let centre = null, radius = 0.5;
  if (recentre) {
    if (model.markers.length) {
      centre = [0, 1, 2].map((i) => model.markers.reduce((a, m) => a + m.pos[i], 0) / model.markers.length);
      radius = Math.max(0.3, ...model.markers.map((m) => Math.hypot(...m.pos.map((v, i) => v - centre[i]))));
    } else if (cloud.size) {
      centre = cloud.centroid();
      let s2 = 0; const N = o.count, c = o;
      for (let i = 0; i < N; i += Math.max(1, Math.floor(N / 2000))) s2 += (c.pos[3 * i] - centre[0]) ** 2 + (c.pos[3 * i + 1] - centre[1]) ** 2 + (c.pos[3 * i + 2] - centre[2]) ** 2;
      radius = Math.max(0.5, 1.5 * Math.sqrt(s2 / Math.ceil(N / Math.max(1, Math.floor(N / 2000)))));
    } else { centre = [0, 0, -1]; }
  }
  viewer.setData({ cloud: o, markers, vehicle: model.vehicle, path, labels: model.labels, centre, radius });
  if (recentre) viewer.fit(); else viewer.requestDraw();
}
$('vsave').addEventListener('click', save);
$('vreset').addEventListener('click', () => viewer?.fit());
$('vnew').addEventListener('click', () => {
  viewerOn = false; viewer?.show(false);
  newScan();
  $('viewer').hidden = true; $('home').hidden = false;
  status('Scan cleared. Start AR to begin a new one.');
});

// ---------------------------------------------------------------- save
function results() {
  buildModel();
  const f = model.frame, ins = model.ins;
  const k = Math.max(1, Math.ceil(cloud.size / SAVE_CLOUD_MAX)), c = cloud.build(performance.now(), true);
  const cpos = [], ccol = [];
  if (c) for (let i = 0; i < c.count; i += k) { for (let j = 0; j < 3; j++) { cpos.push(mm(c.pos[3 * i + j]) / 1000); ccol.push(c.col[3 * i + j]); } }
  return {
    app: 'Offset AR markers test 0.5', when: new Date().toISOString(), settings: { ...settings }, depthOn, imageFlipY: flipMode,
    frame: 'WebXR local space: metres, y up; x/z follow the phone heading at the start of the session. vehicle = INS marker axes in that space (X fwd, Y right, Z down); vehicleMm = marker offset from INS along them',
    vehicle: f ? { fwd: f.fwd, right: f.right, down: f.down, tiltDeg: f.tiltDeg, headingSdDeg: ins.axes.headingSdDeg, steep: f.steep, up: f.up } : null,
    markers: model.markers.map((m) => ({ id: m.id, name: m.name, pos: m.pos, sd: m.sd, n: m.n, agree: m.agree, axes: m.axes, vehicleMm: m.vehicleMm,
      samples: store.samples(m.id).map((s) => ({ cands: s.cands, at: s.at, dist: s.dist, facing: s.facing, reprojPx: s.reprojPx })) })),
    path: path.map((p) => p.map((v) => mm(v) / 1000)),
    cloud: { count: cpos.length / 3, pos: cpos, col: ccol },
  };
}
function save() {
  const blob = new Blob([JSON.stringify(results())], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `markers-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------------------------------------------------------------- photo check (no AR)
$('photo').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (!f || !detector) return;
  const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
  const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0, w, h);
  const K = AP.intrinsicsFromFov(w, h, Number($('fov').value) || 65);
  const dets = detector.detect(g.getImageData(0, 0, w, h).data, w, h, K, settings.markerMm / 1000);
  g.lineWidth = Math.max(3, w / 300); g.font = `bold ${Math.round(w / 25)}px system-ui`; g.textAlign = 'center';
  for (const d of dets) {
    g.strokeStyle = '#19c25a'; g.beginPath(); d.corners.forEach(([u, v], i) => (i ? g.lineTo(u, v) : g.moveTo(u, v))); g.closePath(); g.stroke();
    const cx = d.corners.reduce((a, q) => a + q[0], 0) / 4, cy = d.corners.reduce((a, q) => a + q[1], 0) / 4;
    g.fillStyle = '#c8102e'; g.fillText(String(d.id), cx, cy);
  }
  const out = $('photoOut'); out.innerHTML = '';
  out.appendChild(c);
  const pre = document.createElement('pre');
  pre.textContent = dets.length ? dets.map((d) => `ID ${d.id}: ${Math.round(d.dist * 1000)} mm from the camera (guessed lens), corner fit ${d.reprojPx.toFixed(1)} px`).join('\n') : 'No 4×4 markers found.';
  out.appendChild(pre);
  URL.revokeObjectURL(img.src);
});
