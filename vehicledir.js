// Which way the vehicle faces, for any INS mount (flat or on its side), from gravity plus one direction.
// Frames (all right-handed):
//  device: the phone's own axes - x right edge, y top, z out of the screen. In the cradle these are fixed to the
//          INS: phone y = INS X (forward arrow), phone x = INS Y, screen out = INS -Z (up when the INS is flat).
//  level:  what every result is given in (processing.js levelFrame) - x, y horizontal, z = world up; rows in device
//          coordinates. y is the phone's top flattened to horizontal (or the back of the phone if the top points up).
//  INS:    OXTS axes - X forward arrow, Y right, Z down.
//  dial:   angle clockwise from level y, seen from above: what the Guided dial shows.
const V = new URL(import.meta.url).searchParams.get('v') || Date.now();
const { levelFrame, stillnessOf } = await import(`./processing.js?v=${V}`);

const D = 180 / Math.PI;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const n = norm(a); return n > 0 ? a.map((v) => v / n) : [0, 0, 1]; };
const okVec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) && norm(v) > 0.1;

export const FLAT_UP = [0, 0, 1];
export const devToIns = (v) => [v[1], v[0], -v[2]];
// Level frame rows for a world-up direction in device coordinates (flat if unknown).
export const rowsFromUp = (up) => levelFrame(unit(okVec(up) ? up : FLAT_UP)).rows;
// 'flat' (screen up), 'side', or 'down' (screen facing down).
export const mountKind = (up) => { const u = unit(okVec(up) ? up : FLAT_UP); return u[2] > 0.8 ? 'flat' : u[2] < -0.8 ? 'down' : 'side'; };

// Level-frame point -> device (= INS-fixed) axes, same x right / y top / z screen convention as before.
export function toBody(p, rows) {
  return [0, 1, 2].map((i) => p[0] * rows[0][i] + p[1] * rows[1][i] + p[2] * rows[2][i]);
}
// Per-axis accuracy carried through the same rotation (exact for a 90-degree turn, ~unchanged for a small tilt).
export function accToBody(acc, rows) {
  return [0, 1, 2].map((i) => Math.hypot(acc[0] * rows[0][i], acc[1] * rows[1][i], acc[2] * rows[2][i]));
}

// Dial angle <-> horizontal direction in device coordinates.
export function dialToDev(deg, rows) {
  const r = deg / D;
  return [0, 1, 2].map((i) => Math.cos(r) * rows[1][i] + Math.sin(r) * rows[0][i]);
}
// NaN when the direction is close to vertical in this frame (set with the phone in another position).
export function devToDial(f, rows) {
  const a = dot(f, rows[0]), b = dot(f, rows[1]);
  if (Math.hypot(a, b) < 0.5 * norm(f)) return NaN;
  return Math.atan2(a, b) * D;
}

// Square (multiple of 90) when within tol degrees, else whole degrees; -179..180.
export function squareDeg(d, tol = 8) {
  const sq = Math.round(d / 90) * 90;
  let h = Math.abs(d - sq) <= tol ? sq : Math.round(d);
  h = ((h + 180) % 360 + 360) % 360 - 180;
  return h === -180 ? 180 : h;
}

// The vehicle (level, front at dial angle deg) relative to the INS: heading, pitch, roll (degrees, OXTS .vat order),
// as Z-Y-X Euler angles of the vehicle's axes expressed in INS axes. Flat INS: [deg, 0, 0].
export function vehicleAttitude(rows, deg) {
  const fI = devToIns(dialToDev(deg, rows));
  const dI = devToIns(rows[2].map((v) => -v));
  const rI = cross(dI, fI);
  return [Math.atan2(fI[1], fI[0]) * D, Math.asin(Math.max(-1, Math.min(1, -fI[2]))) * D, Math.atan2(rI[2], dI[2]) * D];
}

// Phone outline seen from above (level x, y; mm) for the dial. Thickness exaggerated so an edge-on phone shows.
const PH = { w: 72, h: 150, t: 26 };
export function phoneOutline(rows) {
  const proj = (c) => [dot(c, rows[0]), dot(c, rows[1])];
  const corners = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push([x * PH.w / 2, y * PH.h / 2, z * PH.t / 2]);
  const screen = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => proj([x * PH.w / 2, y * PH.h / 2, PH.t / 2]));
  return { hull: hull(corners.map(proj)), screen, notch: proj([0, PH.h / 2 - 10, PH.t / 2]), normal: proj([0, 0, 1]) };
}
function hull(pts) { // monotone chain
  const p = pts.map((q) => [Math.round(q[0] * 100) / 100, Math.round(q[1] * 100) / 100]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

// "Point the phone" backup: still in the cradle, then lifted out and laid flat with its top towards the front of
// the vehicle. The gyro tracks the turn between the two, so the front is known in cradle (device) axes.
const STILL_S = 1.0;
export class PointTracker {
  constructor() { this.state = 'cradle'; this.buf = []; this.R = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; this.moved = false; this.stillFor = 0; this.result = null; this.error = ''; }
  add(s) {
    this.buf.push(s);
    while (this.buf.length && this.buf[0].t < s.t - STILL_S - 0.3) this.buf.shift();
    const win = this.buf.filter((q) => q.t >= s.t - STILL_S);
    const full = win.length >= 5 && win[win.length - 1].t - win[0].t >= STILL_S * 0.9;
    const still = full && stillnessOf(win).still;
    if (this.state === 'cradle') {
      this.stillFor = still ? STILL_S : 0;
      if (still) {
        const m = (k) => win.reduce((t, q) => t + q[k], 0) / win.length;
        this.bias = [m('gx'), m('gy'), m('gz')];
        this.up0 = unit([m('ax'), m('ay'), m('az')]);
        this.g = norm([m('ax'), m('ay'), m('az')]);
        this.state = 'moving'; this.lastT = s.t; this.error = '';
      }
      return this.state;
    }
    if (this.state !== 'moving') return this.state;
    const dt = Math.min(0.1, Math.max(0, s.t - this.lastT));
    this.lastT = s.t;
    const w = [s.gx - this.bias[0], s.gy - this.bias[1], s.gz - this.bias[2]];
    if (norm(w) > 0.5 || Math.abs(norm([s.ax, s.ay, s.az]) - this.g) > 1.5) this.moved = true;
    this.R = mul(this.R, expo(w, dt));
    if (!this.moved) { this.stillFor = 0; return this.state; }
    if (!still) { this.stillFor = 0; return this.state; }
    this.stillFor = STILL_S;
    const m = (k) => win.reduce((t, q) => t + q[k], 0) / win.length;
    const upEnd = unit([m('ax'), m('ay'), m('az')]);
    if (upEnd[2] < 0.8) { this.error = 'Lay the phone flat, screen up, with its top pointing to the front of the vehicle.'; this.moved = false; return this.state; }
    const top = unit([0, 1, 0].map((v, i) => v - upEnd[1] * upEnd[i])); // phone top, flattened
    this.result = { fDev: unit(this.R.map((row) => dot(row, top))), up0: this.up0 };
    this.state = 'done';
    return this.state;
  }
}
function mul(A, B) { return A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j])); }
function expo(w, dt) { // rotation matrix for angular rate w (rad/s) over dt (Rodrigues)
  const a = norm(w) * dt;
  if (a < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const [x, y, z] = w.map((v) => v / norm(w)), c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
