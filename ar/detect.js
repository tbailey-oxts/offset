// ArUco detection and marker pose with OpenCV.js (4.x, self-hosted in ar/lib so the page needs no outside server).
import { ippeSquare, viewQuality } from './arpose.js?v=0.5';

// Load ar/lib/opencv.js once; resolves to the ready cv object.
let loading = null;
export function loadCv(src = new URL('./lib/opencv.js', import.meta.url).href) {
  if (loading) return loading;
  loading = (async () => {
    if (!window.cv) {
      await new Promise((ok, fail) => {
        const s = document.createElement('script');
        s.src = src; s.async = true; s.onload = ok;
        s.onerror = () => fail(new Error('Could not load the marker detector (opencv.js).'));
        document.head.appendChild(s);
      });
    }
    const t0 = performance.now();
    for (;;) {
      let c = window.cv;
      if (c instanceof Promise) { c = await c; window.cv = c; }
      if (c && c.Mat && c.aruco_ArucoDetector) {
        // The Emscripten module has its own then(); returned from an async function as it is, it would be
        // unwrapped again and again for ever and freeze the page. Take then() off once it is ready.
        if (typeof c.then === 'function') { try { delete c.then; } catch { /* */ } if (typeof c.then === 'function') c.then = undefined; }
        return c;
      }
      if (performance.now() - t0 > 60000) throw new Error('The marker detector did not start.');
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  return loading;
}

// Finds markers in an RGBA image and works out each one's pose.
//   rgba: Uint8Array/Uint8ClampedArray, w x h; flipY: rows are bottom-up (WebGL readPixels).
//   K: lens parameters for this image (arpose.js); sizeM: printed black-square size, metres.
// Returns [{ id, corners:[[u,v]x4], R (row-major 3x3, marker->camera), t (metres, OpenCV camera axes),
//            reprojPx, dist, facing, sidePx, alt: the other possible pose { R, t, reprojPx, dist, facing } or null }]
export class Detector {
  constructor(cv, dict = 'DICT_4X4_50') {
    this.cv = cv;
    const params = new cv.aruco_DetectorParameters();
    params.cornerRefinementMethod = cv.CORNER_REFINE_SUBPIX; // sub-pixel corners: better pose
    this.det = new cv.aruco_ArucoDetector(cv.getPredefinedDictionary(cv[dict]), params, new cv.aruco_RefineParameters(10, 3, true));
    this.mats = null;
  }

  detect(rgba, w, h, K, sizeM, { flipY = false } = {}) {
    const cv = this.cv;
    const m = this._mats(w, h);
    m.rgba.data.set(rgba.subarray ? rgba.subarray(0, w * h * 4) : rgba);
    cv.cvtColor(m.rgba, m.gray, cv.COLOR_RGBA2GRAY);
    if (flipY) cv.flip(m.gray, m.gray, 0);
    return this.detectGray(m.gray, K, sizeM);
  }

  // gray: a cv.Mat (CV_8UC1), top row first.
  detectGray(gray, K, sizeM) {
    const cv = this.cv;
    const corners = new cv.MatVector(), ids = new cv.Mat(), rejected = new cv.MatVector();
    const out = [];
    try {
      this.det.detectMarkers(gray, corners, ids, rejected);
      if (!ids.rows) return out;
      for (let i = 0; i < ids.rows; i++) {
        const c = corners.get(i);
        const px = Array.from(c.data32F);
        c.delete();
        const pts = [0, 1, 2, 3].map((k) => [px[2 * k], px[2 * k + 1]]);
        // Both possible poses (arpose.js ippeSquare), best corner fit first; the AR page decides between them over
        // many sightings. A pose that would put the marker's back towards the camera is dropped.
        const sols = ippeSquare(pts, K, sizeM).map((x) => ({ ...x, ...viewQuality(x.t, x.R) })).filter((x) => x.facing > 0);
        if (!sols.length) continue;
        const side = [0, 1, 2, 3].map((k) => Math.hypot(pts[k][0] - pts[(k + 1) % 4][0], pts[k][1] - pts[(k + 1) % 4][1]));
        out.push({ id: ids.data32S[i], corners: pts, sidePx: Math.min(...side), ...sols[0], alt: sols[1] || null });
      }
    } finally { corners.delete(); ids.delete(); rejected.delete(); }
    return out;
  }

  _mats(w, h) {
    if (!this.mats || this.mats.w !== w || this.mats.h !== h) {
      if (this.mats) { this.mats.rgba.delete(); this.mats.gray.delete(); }
      this.mats = { w, h, rgba: new this.cv.Mat(h, w, this.cv.CV_8UC4), gray: new this.cv.Mat(h, w, this.cv.CV_8UC1) };
    }
    return this.mats;
  }
}
