// Pure maths for the AR marker page (no OpenCV, no WebXR objects), so it can be tested offline.
//
// Frames
//   OpenCV camera: x right, y down, z forward (out of the lens). Pixel u right, v down, origin top-left.
//   WebXR camera ("view" space): x right, y up, z backwards (the camera looks along -z).
//   World: the WebXR 'local' reference space. ARCore keeps y up (against gravity); x/z are wherever the phone
//   pointed when the session started.
//   Marker: x right, y up as printed, z out of the marker face (towards whoever reads it). Corners in OpenCV's
//   order: top-left, top-right, bottom-right, bottom-left. Units: metres.

// Camera lens parameters (pinhole, pixels; image origin top-left, rows top to bottom) from a WebXR projection
// matrix (column-major) and the camera image size. A point (X, Y, Z) in the OpenCV camera frame lands at
// u = fx X/Z + cx, v = fy Y/Z + cy. Derived from NDC: x_ndc = P0 x/(-z) - P8, y_ndc = P5 y/(-z) - P9 with
// (x, y, z) in WebXR camera axes; the image is read bottom-up from WebGL and flipped, hence the + P9.
export function intrinsicsFromProjection(P, w, h) {
  return { fx: P[0] * w / 2, fy: P[5] * h / 2, cx: (1 - P[8]) * w / 2, cy: (1 + P[9]) * h / 2, w, h };
}

// The other way round (for tests and the photo mode): a projection matrix for given lens parameters.
export function projectionFromIntrinsics({ fx, fy, cx, cy, w, h }, near = 0.05, far = 100) {
  const P = new Array(16).fill(0);
  P[0] = 2 * fx / w; P[5] = 2 * fy / h; P[8] = 1 - 2 * cx / w; P[9] = 2 * cy / h - 1;
  P[10] = -(far + near) / (far - near); P[11] = -1; P[14] = -2 * far * near / (far - near);
  return P;
}

// Lens parameters for a still photo: a guessed horizontal field of view, centred.
export function intrinsicsFromFov(w, h, hfovDeg = 65) {
  const f = (w / 2) / Math.tan(hfovDeg * Math.PI / 360);
  return { fx: f, fy: f, cx: w / 2, cy: h / 2, w, h };
}

// Project a point in OpenCV camera axes to pixels.
export function project(K, p) { return [K.fx * p[0] / p[2] + K.cx, K.fy * p[1] / p[2] + K.cy]; }

// Marker corners in marker axes (metres), in OpenCV's corner order (IPPE_SQUARE needs exactly this).
export function markerCorners(sizeM) {
  const s = sizeM / 2;
  return [[-s, s, 0], [s, s, 0], [s, -s, 0], [-s, -s, 0]];
}

const F = [1, -1, -1]; // OpenCV camera axes <-> WebXR camera axes (a half turn about x)
export const mat3Vec = (R, v) => [0, 1, 2].map((i) => R[3 * i] * v[0] + R[3 * i + 1] * v[1] + R[3 * i + 2] * v[2]);
const col = (R, j) => [R[j], R[3 + j], R[6 + j]];
// Column-major 4x4 (XRRigidTransform.matrix) applied to a point / a direction.
export const m4Point = (M, p) => [0, 1, 2].map((i) => M[i] * p[0] + M[4 + i] * p[1] + M[8 + i] * p[2] + M[12 + i]);
export const m4Dir = (M, d) => [0, 1, 2].map((i) => M[i] * d[0] + M[4 + i] * d[1] + M[8 + i] * d[2]);

// A marker pose from OpenCV (R: row-major 3x3 marker->camera, t: marker centre in camera, metres) and the camera's
// pose in the world (column-major 4x4, camera->world) -> marker centre and axes in the world.
export function markerToWorld(R, t, camToWorld) {
  const toXr = (v) => v.map((x, i) => x * F[i]);
  const centre = m4Point(camToWorld, toXr(t));
  const axes = [0, 1, 2].map((j) => m4Dir(camToWorld, toXr(col(R, j)))); // marker x, y, z (normal) in world
  return { centre, axes };
}

// Centre of a cube whose faces all carry the marker: half an edge behind the face, along the face normal.
// edgeM = 0 gives the face centre itself.
export function cubeCentre({ centre, axes }, edgeM) {
  return centre.map((c, i) => c - axes[2][i] * edgeM / 2);
}

// Distance from the camera and how square-on the marker is seen (1 = face-on), for weighting/rejecting sightings.
export function viewQuality(t, R) {
  const d = Math.hypot(t[0], t[1], t[2]);
  const n = col(R, 2); // marker normal in OpenCV camera axes; faces the camera when n·t < 0
  return { dist: d, facing: -(n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) / d };
}

const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };

// Robust summary of many position sightings: per-axis median, and a spread (1.4826 x median absolute deviation,
// which equals the standard deviation for clean normal data but ignores a few wild sightings).
export function summarise(points) {
  const m = [0, 1, 2].map((i) => median(points.map((p) => p[i])));
  const sd = [0, 1, 2].map((i) => 1.4826 * median(points.map((p) => Math.abs(p[i] - m[i]))));
  return { pos: m, sd, n: points.length };
}

// Offset of one item from the origin, in world axes with y up: level distance, height, straight-line distance.
// The level direction is not tied to the vehicle yet (that needs the origin cube's face IDs).
export function relative(origin, item) {
  const d = item.map((v, i) => v - origin[i]);
  return { d, level: Math.hypot(d[0], d[2]), up: d[1], total: Math.hypot(d[0], d[1], d[2]) };
}

// Keeps the sightings for each marker ID (bounded), and summarises them.
export class MarkerStore {
  constructor(maxPerId = 300) { this.max = maxPerId; this.byId = new Map(); }
  add(id, p, info = {}) {
    if (!this.byId.has(id)) this.byId.set(id, []);
    const a = this.byId.get(id);
    a.push({ p, ...info });
    if (a.length > this.max) a.shift();
  }
  clear(id) { if (id === undefined) this.byId.clear(); else this.byId.delete(id); }
  ids() { return [...this.byId.keys()].sort((a, b) => a - b); }
  summary(id) { const a = this.byId.get(id); return a && a.length ? summarise(a.map((s) => s.p)) : null; }
  samples(id) { return this.byId.get(id) || []; }
}
