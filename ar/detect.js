// ArUco detection and marker pose with OpenCV.js (4.x, self-hosted in ar/lib so the page needs no outside server).
import { markerCorners, project, viewQuality } from './arpose.js';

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
//            reprojPx, dist, facing, sidePx, method (the solvePnP flag that gave the pose) }]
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
      const obj = markerCorners(sizeM);
      const objM = cv.matFromArray(4, 1, cv.CV_32FC3, obj.flat());
      const camM = cv.matFromArray(3, 3, cv.CV_64F, [K.fx, 0, K.cx, 0, K.fy, K.cy, 0, 0, 1]);
      const distM = cv.Mat.zeros(4, 1, cv.CV_64F);
      const rvec = new cv.Mat(), tvec = new cv.Mat(), Rm = new cv.Mat();
      try {
        for (let i = 0; i < ids.rows; i++) {
          const c = corners.get(i);
          const px = Array.from(c.data32F);
          const pts = [0, 1, 2, 3].map((k) => [px[2 * k], px[2 * k + 1]]);
          // Pose solvers, best fit wins. IPPE_SQUARE is meant for exactly this (one square marker), but in this OpenCV.js
          // build it returns a mirror-image pose (tens of pixels off) for some views, e.g. a marker turned about its
          // vertical axis, even with exact corners; the general iterative solver gets those right. So all three run
          // (well under a millisecond) and the pose that fits the corners best while facing the camera is kept.
          const solve = (method) => {
            if (!cv.solvePnP(objM, c, camM, distM, rvec, tvec, false, method)) return null;
            cv.Rodrigues(rvec, Rm);
            const R = Array.from(Rm.data64F), t = Array.from(tvec.data64F);
            if (!t.every(Number.isFinite) || t[2] <= 0) return null;
            let e2 = 0; // how well the pose explains the corners (pixels, RMS)
            obj.forEach((p, k) => {
              const q = [0, 1, 2].map((r) => R[3 * r] * p[0] + R[3 * r + 1] * p[1] + R[3 * r + 2] * p[2] + t[r]);
              const [u, v] = project(K, q);
              e2 += (u - pts[k][0]) ** 2 + (v - pts[k][1]) ** 2;
            });
            return { R, t, reprojPx: Math.sqrt(e2 / 4), ...viewQuality(t, R), method };
          };
          let best = null;
          for (const m of [cv.SOLVEPNP_IPPE_SQUARE, cv.SOLVEPNP_IPPE, cv.SOLVEPNP_ITERATIVE]) {
            const r = solve(m);
            if (r && r.facing > 0 && (!best || r.reprojPx < best.reprojPx)) best = r;
          }
          c.delete();
          if (!best) continue;
          const side = [0, 1, 2, 3].map((k) => Math.hypot(pts[k][0] - pts[(k + 1) % 4][0], pts[k][1] - pts[(k + 1) % 4][1]));
          out.push({ id: ids.data32S[i], corners: pts, sidePx: Math.min(...side), ...best });
        }
      } finally { [objM, camM, distM, rvec, tvec, Rm].forEach((x) => x.delete()); }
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
