// AR marker measuring (test): WebXR immersive-ar (ARCore on Android Chrome) + raw camera access + OpenCV ArUco.
// Each camera frame read is paired with the camera pose of the same XRFrame, so every marker sighting lands in one
// world space even when markers are never in view together.
import * as AP from './arpose.js?v=0.4';
import { loadCv, Detector } from './detect.js?v=0.4';

const $ = (id) => document.getElementById(id);
const SET_KEY = 'offsetArSettings';
const DETECT_MS = 200;               // detection rate (~5 Hz); the camera keeps running in between
const MAX_REPROJ_PX = 1.5, MIN_SIDE_PX = 24, MIN_FACING = 0.25; // sightings worse than this are not used
const MAX_DIST_SIZES = 20; // ignore sightings from further than 20 marker widths (1 m for 50 mm markers): too few pixels

const settings = Object.assign({ markerMm: 40, edgeMm: 0 }, JSON.parse(localStorage.getItem(SET_KEY) || '{}'));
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

const store = new AP.MarkerStore(400);
let cv = null, detector = null, origin = null, paused = false;
let lastSeen = new Map(); // id -> time last used
// Which way up the camera image arrives from WebGL is not pinned down by the spec. Upside down, a marker reads as
// its mirror image and is not found, so until it is clear both ways are tried; 3 frames that only work one way decide.
let flipMode = null; const flipVotes = { yes: 0, no: 0 };
const status = (t) => { $('status').textContent = t; };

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

// ---------------------------------------------------------------- AR session
let session = null, gl = null, refSpace = null, binding = null, fb = null, buf = null, lastDetect = 0;
let stat = { frames: 0, ms: 0, t0: performance.now(), lost: false, cam: '', lum: 0, fbErr: 0, glErr: 0 };
let peekOn = false, snapWanted = false;

$('start').addEventListener('click', async () => {
  try {
    session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local', 'camera-access'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: $('ui') },
    });
  } catch (e) {
    status(`Could not start AR: ${e.message || e}. ` + (e.name === 'NotSupportedError' ? 'This phone or Chrome version may not allow camera access in AR.' : ''));
    return;
  }
  const canvas = document.createElement('canvas');
  gl = canvas.getContext('webgl2', { xrCompatible: true, alpha: true }) || canvas.getContext('webgl', { xrCompatible: true, alpha: true });
  await gl.makeXRCompatible?.();
  session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl) });
  refSpace = await session.requestReferenceSpace('local');
  binding = new XRWebGLBinding(session, gl);
  fb = gl.createFramebuffer();
  document.body.classList.add('ar');
  $('home').hidden = true; $('live').hidden = false;
  if (!session.domOverlayState) $('hintLive').textContent = 'No overlay support: results show after Exit.';
  session.addEventListener('end', onEnd);
  session.requestAnimationFrame(onFrame);
  renderList();
});

function onEnd() {
  session = null;
  document.body.classList.remove('ar');
  $('home').hidden = false; $('live').hidden = true;
  status(store.ids().length ? `Stopped. ${store.ids().length} marker(s) kept — Start AR again to add more, or Save.` : '');
}

function onFrame(t, frame) {
  const s = frame.session;
  s.requestAnimationFrame(onFrame);
  const layer = s.renderState.baseLayer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  const pose = frame.getViewerPose(refSpace);
  const lost = !pose || pose.emulatedPosition;
  if (lost !== stat.lost) { stat.lost = lost; showTrack(); }
  if (!pose || paused || t - lastDetect < DETECT_MS) return;
  const view = pose.views[0];
  if (!view.camera) return;
  lastDetect = t;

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

  const K = AP.intrinsicsFromProjection(view.projectionMatrix, w, h);
  const camToWorld = Array.from(view.transform.matrix);
  const t0 = performance.now();
  const mm = settings.markerMm / 1000;
  let dets = detector.detect(buf, w, h, K, mm, { flipY: flipMode ?? true });
  if (flipMode === null) {
    if (dets.length) flipVotes.yes++;
    else { const alt = detector.detect(buf, w, h, K, mm, { flipY: false }); if (alt.length) { flipVotes.no++; dets = alt; } }
    if (flipVotes.yes >= 3) flipMode = true; else if (flipVotes.no >= 3) flipMode = false;
  }
  stat.ms = 0.8 * stat.ms + 0.2 * (performance.now() - t0); stat.frames++;

  const used = [];
  for (const d of dets) {
    const ok = !lost && d.reprojPx <= MAX_REPROJ_PX && d.sidePx >= MIN_SIDE_PX && d.facing >= MIN_FACING && d.dist <= MAX_DIST_SIZES * mm;
    if (ok) {
      // keep both possible poses (the second only if it explains the corners nearly as well); the store votes
      const cands = [d, d.alt].filter((x) => x && x.reprojPx <= Math.max(MAX_REPROJ_PX, 2 * d.reprojPx)).map((x) => {
        const wp = AP.markerToWorld(x.R, x.t, camToWorld);
        return { centre: wp.centre, normal: wp.axes[2] };
      });
      store.add(d.id, cands, { at: Date.now(), dist: d.dist, facing: d.facing, reprojPx: d.reprojPx });
      lastSeen.set(d.id, performance.now());
    }
    used.push({ ...d, ok });
  }
  drawMarks(used, w, h);
  renderList();
  showRate();
}

// Outline each marker on the screen: green = used, grey = seen but not good enough (too far, too oblique, blurred).
function drawMarks(dets, w, h) {
  const c = $('marks'), dpr = window.devicePixelRatio || 1;
  const W = window.innerWidth, H = window.innerHeight;
  if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  // The camera image fills the screen (cropped to the screen's shape, centred).
  const s = Math.max(W / w, H / h), ox = (W - w * s) / 2, oy = (H - h * s) / 2;
  for (const d of dets) {
    const p = d.corners.map(([u, v]) => [ox + u * s, oy + v * s]);
    g.lineWidth = 4; g.strokeStyle = d.ok ? '#19c25a' : 'rgba(160,160,160,.9)';
    g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.stroke();
    const cx = p.reduce((a, q) => a + q[0], 0) / 4, cy = p.reduce((a, q) => a + q[1], 0) / 4;
    g.font = 'bold 20px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 3;
    const label = String(d.id) + (d.ok ? '' : ' ?');
    g.strokeText(label, cx, cy); g.fillText(label, cx, cy);
  }
}

let lastList = 0;
function renderList(force = false) {
  const now = performance.now();
  if (!force && now - lastList < 250) return;
  lastList = now;
  const ids = store.ids();
  if (origin !== null && !ids.includes(origin)) origin = null;
  const edge = settings.edgeMm / 1000, o = origin !== null ? store.summary(origin, edge) : null;
  $('relHead').textContent = o ? `from ${origin}: level / up / total (mm)` : 'tap an ID for origin';
  const mm = (v) => Math.round(v * 1000);
  $('list').tBodies[0].innerHTML = ids.map((id) => {
    const sm = store.summary(id, edge);
    const spread = mm(Math.hypot(...sm.sd));
    let rel = '';
    if (o && id !== origin) {
      const r = AP.relative(o.pos, sm.pos);
      rel = `${mm(r.level)} / ${mm(r.up)} / <b>${mm(r.total)}</b>`;
    } else if (id === origin) rel = 'origin';
    const recent = now - (lastSeen.get(id) || 0) < 600 ? ' recent' : '';
    return `<tr class="${id === origin ? 'origin' : ''}${recent}" data-id="${id}"><td>${id}</td><td>${sm.n}</td><td>${spread}</td><td>${rel}</td>
      <td><button class="sec" data-clear="${id}" title="Forget this marker's sightings">×</button></td></tr>`;
  }).join('') || '<tr><td colspan="5">No markers yet.</td></tr>';
}

$('list').addEventListener('click', (e) => {
  const clr = e.target.closest('[data-clear]');
  if (clr) { store.clear(Number(clr.dataset.clear)); renderList(true); return; }
  const tr = e.target.closest('tr[data-id]');
  if (tr) { const id = Number(tr.dataset.id); origin = origin === id ? null : id; renderList(true); }
});
$('flip').addEventListener('click', () => { flipMode = !(flipMode ?? true); showRate(); });
$('pause').addEventListener('click', () => { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; showRate(); });
$('clearAll').addEventListener('click', () => { if (confirm('Forget all markers?')) { store.clear(); origin = null; renderList(true); } });
$('exit').addEventListener('click', () => session?.end());
$('save').addEventListener('click', save);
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
  $('rate').textContent = paused ? 'Paused' : `cam ${stat.cam} · lum ${Math.round(stat.lum)}${err} · detect ${Math.round(stat.ms)} ms · flip ${flipMode === null ? '?' : flipMode ? 'y' : 'n'}`;
}

// ---------------------------------------------------------------- save
function results() {
  const edge = settings.edgeMm / 1000, ids = store.ids(), o = origin !== null ? store.summary(origin, edge) : null;
  return {
    app: 'Offset AR markers test 0.4', when: new Date().toISOString(), settings: { ...settings }, origin, imageFlipY: flipMode,
    frame: 'WebXR local space: metres, y up; x/z follow the phone heading at the start of the session',
    markers: ids.map((id) => {
      const sm = store.summary(id, edge);
      return { id, pos: sm.pos, sd: sm.sd, n: sm.n, agree: sm.agree, fromOrigin: o && id !== origin ? AP.relative(o.pos, sm.pos) : null,
        samples: store.samples(id).map((s) => ({ cands: s.cands, at: s.at, dist: s.dist, facing: s.facing, reprojPx: s.reprojPx })) };
    }),
  };
}
function save() {
  const blob = new Blob([JSON.stringify(results(), null, 1)], { type: 'application/json' });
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
