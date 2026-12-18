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

// ---- IPPE: pose of one flat square marker from its 4 corners, BOTH answers.
// A flat square seen by a camera can often be explained by two mirror-image tilts that fit the corners almost equally
// (worse when small, far or face-on). OpenCV picks one, and its JS build sometimes picks a clearly wrong one, so this
// is the method of Collins & Bartoli (2014, "Infinitesimal Plane-based Pose Estimation") written out: a homography from
// the marker plane to the image, its Jacobian at the marker centre, and the two rotations that agree with it.
// The caller decides between them (e.g. by agreement across many sightings in the AR world).

// Solve A x = b (n x n, Gaussian elimination with partial pivoting). A is an array of rows; returns null if singular.
function solveLinear(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// Homography (h22 = 1) taking plane points [x, y] to image points [u, v]; exactly 4 points.
export function homography4(src, dst) {
  const A = [], b = [];
  src.forEach(([x, y], i) => {
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  });
  const h = solveLinear(A, b);
  return h && [...h, 1];
}

const mul3 = (A, B) => [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]));

// The two rotations (row-major 3x3, plane -> OpenCV camera) consistent with Jacobian J = [[j00, j01], [j10, j11]] of
// the plane->normalised-image map at a point seen at normalised image position (p, q).
function ippeRotations(j00, j01, j10, j11, p, q) {
  // Rv turns the camera's z axis onto the line of sight (p, q, 1).
  const s = Math.hypot(p, q, 1), t = Math.hypot(p, q);
  let Rv = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (t > 1e-12) {
    const kx = -q / t, ky = p / t, c = 1 / s, sn = t / s, C = 1 - c; // axis z x (p,q,1), angle with cos 1/s
    Rv = [c + kx * kx * C, kx * ky * C, ky * sn,
      kx * ky * C, c + ky * ky * C, -kx * sn,
      -ky * sn, kx * sn, c];
  }
  // B: how a tilt in Rv's frame shows up in the image, around the line of sight.
  const b00 = Rv[0] - p * Rv[6], b01 = Rv[1] - p * Rv[7], b10 = Rv[3] - q * Rv[6], b11 = Rv[4] - q * Rv[7];
  const det = b00 * b11 - b01 * b10;
  const i00 = b11 / det, i01 = -b01 / det, i10 = -b10 / det, i11 = b00 / det;
  const a00 = i00 * j00 + i01 * j10, a01 = i00 * j01 + i01 * j11, a10 = i10 * j00 + i11 * j10, a11 = i10 * j01 + i11 * j11;
  // largest singular value of A = scale (1 / depth); A / gamma = top-left 2x2 of the rotation
  const ata00 = a00 * a00 + a10 * a10, ata01 = a00 * a01 + a10 * a11, ata11 = a01 * a01 + a11 * a11;
  const gamma = Math.sqrt(0.5 * (ata00 + ata11 + Math.sqrt((ata00 - ata11) ** 2 + 4 * ata01 * ata01)));
  const c00 = a00 / gamma, c01 = a01 / gamma, c10 = a10 / gamma, c11 = a11 / gamma;
  const b0 = Math.sqrt(Math.max(0, 1 - c00 * c00 - c10 * c10));
  let b1 = Math.sqrt(Math.max(0, 1 - c01 * c01 - c11 * c11));
  if (-c00 * c01 - c10 * c11 < 0) b1 = -b1; // columns of a rotation are orthogonal
  const Ra = [c00, c01, c10 * b1 - b0 * c11, c10, c11, b0 * c01 - c00 * b1, b0, b1, c00 * c11 - c01 * c10];
  const Rb = [c00, c01, -c10 * b1 + b0 * c11, c10, c11, -b0 * c01 + c00 * b1, -b0, -b1, c00 * c11 - c01 * c10];
  return [mul3(Rv, Ra), mul3(Rv, Rb)];
}

// Best translation for a rotation: least squares on all points (u, v normalised): [1 0 -u; 0 1 -v](R X + t) = 0.
function ippeTranslation(R, obj, nrm) {
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  obj.forEach((X, i) => {
    const [u, v] = nrm[i], RX = mat3Vec(R, X);
    for (const row of [[1, 0, -u], [0, 1, -v]]) {
      const r = row[0] * RX[0] + row[1] * RX[1] + row[2] * RX[2];
      for (let j = 0; j < 3; j++) { for (let k = 0; k < 3; k++) A[j][k] += row[j] * row[k]; b[j] -= row[j] * r; }
    }
  });
  return solveLinear(A, b);
}

// Both poses of a square marker of side sizeM from its corners (pixels, OpenCV order TL, TR, BR, BL), lens K.
// Returns up to two { R (row-major, marker -> OpenCV camera), t (metres), reprojPx }, best fit first.
export function ippeSquare(cornersPx, K, sizeM) {
  const obj = markerCorners(sizeM);
  const nrm = cornersPx.map(([u, v]) => [(u - K.cx) / K.fx, (v - K.cy) / K.fy]);
  const H = homography4(obj.map((X) => [X[0], X[1]]), nrm);
  if (!H) return [];
  const p = H[2], q = H[5];
  const sols = ippeRotations(H[0] - p * H[6], H[1] - p * H[7], H[3] - q * H[6], H[4] - q * H[7], p, q).map((R) => {
    const t = ippeTranslation(R, obj, nrm);
    if (!t || !(t[2] > 0)) return null;
    let e2 = 0;
    obj.forEach((X, i) => {
      const [u, v] = project(K, mat3Vec(R, X).map((x, k) => x + t[k]));
      e2 += (u - cornersPx[i][0]) ** 2 + (v - cornersPx[i][1]) ** 2;
    });
    return { R, t, reprojPx: Math.sqrt(e2 / 4) };
  }).filter(Boolean);
  return sols.sort((a, b) => a.reprojPx - b.reprojPx);
}

// ---- Choosing between the two answers across many sightings.
// Each sighting keeps both answers as candidate world poses (face centre + face normal). For a cube, the cube centre
// (face centre - normal x edge/2) is the same from every face and every viewpoint for the right answers, while the
// wrong answers scatter with the viewpoint. So: try candidate centres as hypotheses, keep the one that most sightings
// agree with (within a radius), take each sighting's candidate nearest to it, then the robust summary of those.
export function voteCentres(sightings, edgeM, radiusM = Math.max(0.3 * edgeM, 0.01)) {
  const cand = sightings.map((s) => s.cands.map((c) => c.centre.map((v, i) => v - c.normal[i] * edgeM / 2)));
  if (!cand.length) return null;
  const all = cand.flat();
  const step = Math.max(1, Math.floor(all.length / 80)); // at most ~80 hypotheses
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let best = null, bestScore = -1;
  for (let i = 0; i < all.length; i += step) {
    const h = all[i];
    let score = 0;
    for (const cs of cand) if (cs.some((c) => near(c, h) <= radiusM)) score++;
    if (score > bestScore) { bestScore = score; best = h; }
  }
  const chosen = cand.map((cs) => cs.reduce((a, c) => (near(c, best) < near(a, best) ? c : a)));
  return { ...summarise(chosen), agree: bestScore / cand.length };
}

// ---- Orientation of a marker (for the vehicle axes).
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const madd = (a, b, k = 1) => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const neg3 = (a) => [-a[0], -a[1], -a[2]];

// Which way a marker faces and which way its top edge points, chosen over many sightings. Each sighting has one or two
// candidate poses (the two IPPE answers); the right ones agree on the normal from every viewpoint, the mirror answers
// scatter. Hypotheses = candidate normals; the winner is the one most sightings have a candidate within tolDeg of.
// Returns { normal, yAxis (in the marker plane, towards its top edge), n (sightings used), headingSdDeg } or null.
export function voteAxes(sightings, tolDeg = 12) {
  const per = sightings.map((s) => (s.cands || []).filter((c) => c.normal && c.yAxis && Math.hypot(...c.normal) > 0.5 && Math.hypot(...c.yAxis) > 0.5)).filter((a) => a.length);
  if (!per.length) return null;
  const cosTol = Math.cos(tolDeg * Math.PI / 180);
  const all = per.flat(), step = Math.max(1, Math.floor(all.length / 80));
  let best = null, bestScore = -1;
  for (let i = 0; i < all.length; i += step) {
    const h = unit3(all[i].normal);
    let score = 0;
    for (const a of per) if (a.some((c) => dot3(unit3(c.normal), h) >= cosTol)) score++;
    if (score > bestScore) { bestScore = score; best = h; }
  }
  const used = [];
  for (const a of per) {
    let bc = null, bd = -2;
    for (const c of a) { const d = dot3(unit3(c.normal), best); if (d > bd) { bd = d; bc = c; } }
    if (bd >= cosTol) used.push(bc);
  }
  let nSum = [0, 0, 0], ySum = [0, 0, 0];
  for (const c of used) { nSum = madd(nSum, unit3(c.normal)); ySum = madd(ySum, unit3(c.yAxis)); }
  const normal = unit3(nSum);
  const yAxis = unit3(madd(ySum, normal, -dot3(ySum, normal)));
  const e2 = cross3(normal, yAxis);
  let sc = 0, ss = 0;
  for (const c of used) { const y = unit3(c.yAxis), a = Math.atan2(dot3(y, e2), dot3(y, yAxis)); sc += Math.cos(a); ss += Math.sin(a); }
  const R = Math.min(1, Math.hypot(sc, ss) / used.length);
  const headingSdDeg = Math.sqrt(-2 * Math.log(Math.max(R, 1e-9))) * 180 / Math.PI;
  return { normal, yAxis, n: used.length, headingSdDeg };
}

// The vehicle axes (OXTS: X forward, Y right, Z down; right-handed so fwd x right = down) in world coordinates, from
// the INS marker's averaged normal and top-edge axis (voteAxes). topEdge says where the marker's top edge points on the
// vehicle: 'forward' | 'back' | 'left' | 'right'. For a marker lying flat (normal = up), viewed from above:
//   forward: fwd = t;   back: fwd = -t;   left (t = vehicle left): fwd = t x up;   right: fwd = up x t.
// up = 'gravity': vehicle up is world +y (the vehicle is parked level) and fwd is flattened onto the horizontal plane;
// if that leaves < 0.3 of its length the marker is too steep (e.g. on a wall) and it falls back to up = 'marker'
// (vehicle up = marker normal), with steep: true. Then right = down x fwd.
export function vehicleFrame(ins, { topEdge = 'forward', up = 'gravity' } = {}) {
  const n = unit3(ins.normal), t = unit3(ins.yAxis);
  const tiltDeg = Math.acos(Math.max(-1, Math.min(1, n[1]))) * 180 / Math.PI;
  const rawFwd = (u) => (topEdge === 'back' ? neg3(t) : topEdge === 'left' ? cross3(t, u) : topEdge === 'right' ? cross3(u, t) : t);
  const flatten = (f, u) => madd(f, u, -dot3(f, u));
  let upW = up === 'gravity' ? [0, 1, 0] : n, mode = up === 'gravity' ? 'gravity' : 'marker', steep = false;
  let f = flatten(rawFwd(upW), upW);
  if (mode === 'gravity' && Math.hypot(...f) < 0.3) { steep = true; mode = 'marker'; upW = n; f = flatten(rawFwd(upW), upW); }
  const fwd = unit3(f), down = neg3(upW), right = cross3(down, fwd);
  return { fwd, right, down, tiltDeg, steep, up: mode };
}

// Position p relative to the INS position, along the vehicle axes: [x forward, y right, z down] (metres).
export function toVehicle(frame, insPos, p) {
  const d = [p[0] - insPos[0], p[1] - insPos[1], p[2] - insPos[2]];
  return [dot3(d, frame.fwd), dot3(d, frame.right), dot3(d, frame.down)];
}

// A depth-image sample -> world point. P: view projection matrix (column-major), camToWorld: view.transform.matrix,
// (x, y): normalised view coordinates (0..1, origin top-left), d: depth in metres along the camera's viewing axis.
export function unprojectDepth(P, camToWorld, x, y, d) {
  const nx = 2 * x - 1, ny = 1 - 2 * y;
  return m4Point(camToWorld, [d * (nx + P[8]) / P[0], d * (ny + P[9]) / P[5], -d]);
}

// Keeps the sightings for each marker ID (bounded), and summarises them.
// A sighting is { cands: [{ centre, normal, yAxis }, ...] (one or two world poses of the face), ...info }.
export class MarkerStore {
  constructor(maxPerId = 300) { this.max = maxPerId; this.byId = new Map(); }
  add(id, cands, info = {}) {
    if (!this.byId.has(id)) this.byId.set(id, []);
    const a = this.byId.get(id);
    a.push({ cands: Array.isArray(cands[0]) || typeof cands[0] === 'number' ? [{ centre: cands, normal: [0, 0, 0] }] : cands, ...info });
    if (a.length > this.max) a.shift();
  }
  clear(id) { if (id === undefined) this.byId.clear(); else this.byId.delete(id); }
  ids() { return [...this.byId.keys()].sort((a, b) => a - b); }
  // Position (voted cube centre) plus `axes` = voteAxes (face normal and top-edge direction), or null if none.
  summary(id, edgeM = 0) { const a = this.byId.get(id); return a && a.length ? { ...voteCentres(a, edgeM), axes: voteAxes(a) } : null; }
  samples(id) { return this.byId.get(id) || []; }
}
