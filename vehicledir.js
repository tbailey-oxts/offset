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

// As vehicleAttitude, but the vehicle is taken to sit square to the INS: its front and down are each snapped to the
// nearest INS axis, so heading, pitch and roll are all multiples of 90 (also when the vehicle front is along INS Z).
export function squareAttitude(rows, deg) {
  const near = (v, skip) => {
    let k = -1;
    for (let i = 0; i < 3; i++) if (i !== skip && (k < 0 || Math.abs(v[i]) > Math.abs(v[k]))) k = i;
    const a = [0, 0, 0]; a[k] = v[k] < 0 ? -1 : 1; return [a, k];
  };
  const [f, kf] = near(devToIns(dialToDev(deg, rows)), -1);
  const [d] = near(devToIns(rows[2].map((v) => -v)), kf);
  const r = cross(d, f);
  const att = Math.abs(f[2]) === 1
    ? [Math.atan2(-r[0], r[1]) * D, -f[2] * 90, 0] // front along INS Z: pitch ±90, roll folded into heading
    : [Math.atan2(f[1], f[0]) * D, 0, Math.atan2(r[2], d[2]) * D];
  return att.map((a) => squareDeg(a) + 0);
}

// The vehicle (level, front at dial angle deg) relative to the INS: heading, pitch, roll (degrees, OXTS .vat order),
// as Z-Y-X Euler angles of the vehicle's axes expressed in INS axes. Flat INS: [deg, 0, 0].
export function vehicleAttitude(rows, deg) {
  const fI = devToIns(dialToDev(deg, rows));
  const dI = devToIns(rows[2].map((v) => -v));
  const rI = cross(dI, fI);
  return [Math.atan2(fI[1], fI[0]) * D, Math.asin(Math.max(-1, Math.min(1, -fI[2]))) * D, Math.atan2(rI[2], dI[2]) * D];
}

// ---- The simple dial (v0.28 look): a circle seen from above with the phone outline and a red arrow.
// Phone outline seen from above (level x, y; mm). Thickness exaggerated so an edge-on phone shows.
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
export function simpleDialScene(up, deg) {
  const o = phoneOutline(rowsFromUp(up)), k = 0.62;
  const P = ([u, v]) => `${(150 + k * u).toFixed(1)},${(150 - k * v).toFixed(1)}`;
  const side = mountKind(up) !== 'flat';
  let h = `<circle cx="150" cy="150" r="124" fill="var(--canvas)" stroke="var(--grid)" stroke-width="3"/>`;
  h += [0, 90, 180, 270].map((a) => `<line x1="150" y1="30" x2="150" y2="42" stroke="var(--muted)" stroke-width="3" transform="rotate(${a} 150 150)"/>`).join('');
  h += `<polygon points="${o.hull.map(P).join(' ')}" fill="var(--panel)" stroke="var(--text)" stroke-width="3" stroke-linejoin="round"/>`;
  h += `<polygon points="${o.screen.map(P).join(' ')}" fill="none" stroke="${side ? 'var(--accent)' : 'var(--text)'}" stroke-width="${side ? 5 : 1.5}" stroke-linejoin="round"/>`;
  if (side) {
    const n = Math.hypot(o.normal[0], o.normal[1]) || 1, c = o.screen.reduce((t, q) => [t[0] + q[0] / 4, t[1] + q[1] / 4], [0, 0]);
    const [lx, ly] = P([c[0] + 75 * o.normal[0] / n, c[1] + 75 * o.normal[1] / n]).split(',');
    h += `<text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle" font-size="15" font-weight="700" fill="var(--accent)">screen</text>`;
  }
  const [nx, ny] = P(o.notch).split(',');
  h += `<circle cx="${nx}" cy="${ny}" r="4" fill="var(--text)"/>`;
  h += `<g transform="rotate(${deg} 150 150)"><line x1="150" y1="150" x2="150" y2="58" stroke="var(--accent)" stroke-width="7" stroke-linecap="round"/>
    <path d="M150 22 L170 52 H130 Z" fill="var(--accent)"/><circle cx="150" cy="150" r="9" fill="var(--accent)"/></g>`;
  return h;
}
// Simple dial: angle of a point (viewBox units) around the centre; NaN near the centre.
export function simpleDialPick(sx, sy) {
  const dx = sx - 150, dy = sy - 150;
  return Math.hypot(dx, dy) > 8 ? Math.atan2(dx, -dy) * 180 / Math.PI : NaN;
}

// ---- The dial scene: a window through the phone's screen onto the vehicle, drawn as SVG (no 3D library, works offline).
// Camera looks through the screen and a little down and from behind the phone's bottom, so a flat INS gives a near
// top-down view and an INS on its side an angled one with the ground still visible. Units: ~1 = 100 mm for the INS
// and phone (to scale), the car is shown much smaller than life so it fits.
const K = 21; // svg px per unit
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulS = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export function dialView(up) {
  const rows = rowsFromUp(up);
  const L = (v) => [dot(v, rows[0]), dot(v, rows[1]), dot(v, rows[2])];
  const zL = L([0, 0, 1]), yL = L([0, 1, 0]);
  const yh = Math.hypot(yL[0], yL[1]) > 0.2 ? unit([yL[0], yL[1], 0]) : [0, 1, 0];
  let c = unit(add(add(zL, [0, 0, 0.9]), mulS(yh, -1.1)));
  if (c[2] < 0.3) c = unit([-1.1 * yh[0], -1.1 * yh[1], 1.9]);
  let U = add(yL, mulS(c, -dot(yL, c)));
  U = norm(U) > 0.2 ? unit(U) : yh;
  const R = unit(cross(U, c));
  U = cross(c, R);
  return { rows, L, c, R, U };
}
// Device-fixed boxes (device axes, units): the INS (234 x 120 x 80 mm, connectors at the back = -y) and the phone
// in its bumpers: long edge along the INS's left side, bottom along the connector end, lying on the top.
const INS_BOX = [[-0.6, 0.6], [-1.17, 1.17], [-0.8, 0]];
const PHONE_BOX = [[-0.6, 0.12], [-1.17, 0.33], [0, 0.1]];
function boxFaces(b) {
  const P = (i, j, k) => [b[0][i], b[1][j], b[2][k]];
  return [
    { n: [0, 0, 1], q: [P(0, 0, 1), P(1, 0, 1), P(1, 1, 1), P(0, 1, 1)], top: true },
    { n: [0, 0, -1], q: [P(0, 0, 0), P(0, 1, 0), P(1, 1, 0), P(1, 0, 0)] },
    { n: [1, 0, 0], q: [P(1, 0, 0), P(1, 1, 0), P(1, 1, 1), P(1, 0, 1)] },
    { n: [-1, 0, 0], q: [P(0, 0, 0), P(0, 0, 1), P(0, 1, 1), P(0, 1, 0)] },
    { n: [0, 1, 0], q: [P(0, 1, 0), P(0, 1, 1), P(1, 1, 1), P(1, 1, 0)] },
    { n: [0, -1, 0], q: [P(0, 0, 0), P(1, 0, 0), P(1, 0, 1), P(0, 0, 1)] },
  ];
}
function sceneLevels(view) {
  let lo = Infinity, hi = -Infinity;
  for (const b of [INS_BOX, PHONE_BOX]) for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) {
    const z = view.L([b[0][i], b[1][j], b[2][k]])[2]; lo = Math.min(lo, z); hi = Math.max(hi, z);
  }
  return { zA: hi + 0.15, zG: lo - 0.9 };
}
// SVG content (viewBox 0 0 300 300) for world up `up` (phone axes) and the dial angle `deg`.
export function dialScene(up, deg) {
  const v = dialView(up), { zA, zG } = sceneLevels(v);
  const P = (p) => [150 + K * dot(p, v.R), 150 - K * dot(p, v.U)];
  const pts = (arr) => arr.map((p) => P(p).map((x) => x.toFixed(1)).join(',')).join(' ');
  const r = deg * Math.PI / 180, f = [Math.sin(r), Math.cos(r), 0], rt = [Math.cos(r), -Math.sin(r), 0];
  const C = (a, b, z) => add(add(mulS(f, a), mulS(rt, b)), [0, 0, z]); // car frame -> level
  let h = '';
  // dial ring + square ticks on the arrow plane
  const ring = []; for (let i = 0; i < 72; i++) { const a = i * 5 * Math.PI / 180; ring.push([5.6 * Math.sin(a), 5.6 * Math.cos(a), zA]); }
  h += `<polygon points="${pts(ring)}" fill="var(--canvas)" fill-opacity=".55" stroke="var(--grid)" stroke-width="2.5"/>`;
  for (const a of [0, 90, 180, 270]) { const s = Math.sin(a * Math.PI / 180), c = Math.cos(a * Math.PI / 180);
    const [p1, p2] = [P([5.25 * s, 5.25 * c, zA]), P([5.95 * s, 5.95 * c, zA])];
    h += `<line x1="${p1[0].toFixed(1)}" y1="${p1[1].toFixed(1)}" x2="${p2[0].toFixed(1)}" y2="${p2[1].toFixed(1)}" stroke="var(--muted)" stroke-width="2.5"/>`; }
  // car: faint body and cabin edges, wheels on two axles, headlights, windscreen
  const edges = (fa, fb, ra, rb, za, zb) => {
    const c8 = []; for (const a of [fa, fb]) for (const b of [ra, rb]) for (const z of [za, zb]) c8.push(C(a, b, z));
    const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    return E.map(([i, j]) => { const a = P(c8[i]), b = P(c8[j]); return `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`; }).join('');
  };
  const items = [];
  const depth = (p) => dot(p, v.c);
  for (const a of [-2.9, 2.9]) {
    const cL = C(a, -2.0, zG + 0.8), cR = C(a, 2.0, zG + 0.8);
    items.push({ d: depth(add(cL, cR).map((x) => x / 2)) - 0.01, s: `<path d="M${P(cL).join(' ')}L${P(cR).join(' ')}" stroke="var(--text)" stroke-opacity=".55" stroke-width="3"/>` });
    for (const b of [-2.0, 2.0]) {
      // tyre: a short solid box (visible from any angle), front faces only
      const wc = C(a, b, zG + 0.8), ax = [f, rt, [0, 0, 1]], hs = [0.8, 0.35, 0.8];
      let w = '';
      for (let k = 0; k < 3; k++) for (const sg of [-1, 1]) {
        const n = mulS(ax[k], sg);
        if (dot(n, v.c) <= 1e-6) continue;
        const o = [(k + 1) % 3, (k + 2) % 3], ctr = add(wc, mulS(n, hs[k]));
        const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([p1, p2]) => add(ctr, add(mulS(ax[o[0]], p1 * hs[o[0]]), mulS(ax[o[1]], p2 * hs[o[1]]))));
        w += `<polygon points="${pts(q)}" fill="#3a3f47" fill-opacity=".8" stroke="#3a3f47" stroke-width="1"/>`;
      }
      items.push({ d: depth(wc), s: w });
    }
  }
  for (const b of [-1.3, 1.3]) items.push({ d: depth(C(4.4, b, zG + 1.4)), s: (() => { const q = P(C(4.4, b, zG + 1.4)); return `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="4" fill="#f2b632"/>`; })() });
  items.sort((x, y) => x.d - y.d);
  h += `<path d="${edges(-4.4, 4.4, -2.0, 2.0, zG + 0.5, zG + 2.0)}${edges(-2.6, 1.4, -1.7, 1.7, zG + 2.0, zG + 3.2)}" stroke="var(--muted)" stroke-opacity=".7" stroke-width="1.5" fill="none"/>`;
  h += `<polygon points="${pts([C(1.4, -1.7, zG + 2.0), C(1.4, 1.7, zG + 2.0), C(1.4, 1.7, zG + 3.2), C(1.4, -1.7, zG + 3.2)])}" fill="#6aa7d8" fill-opacity=".35" stroke="#6aa7d8" stroke-width="1.5"/>`;
  h += items.map((x) => x.s).join('');
  // INS and phone (solid, back faces culled)
  const solid = (box, fill, topFill) => boxFaces(box).filter((F) => dot(v.L(F.n), v.c) > 1e-6)
    .map((F) => `<polygon points="${pts(F.q.map(v.L))}" fill="${F.top && topFill ? topFill : fill}" stroke="var(--text)" stroke-width="1.5" stroke-linejoin="round"/>`).join('');
  // INS: grey box with its name on the part the phone doesn't cover. Phone: dark body, light screen, camera at the top.
  h += solid(INS_BOX, '#8f949c', '#b9bdc4');
  if (dot(v.L([0, 0, 1]), v.c) > 0.15) {
    const t = P(v.L([0.2, 0.75, 0]));
    h += `<text x="${t[0].toFixed(1)}" y="${t[1].toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-size="11" font-weight="700" fill="#3a3f47">INS</text>`;
  }
  h += solid(PHONE_BOX, '#2b2f36', '#2b2f36');
  if (dot(v.L([0, 0, 1]), v.c) > 0.05) {
    h += `<polygon points="${pts([[-0.55, -1.1, 0.1], [0.07, -1.1, 0.1], [0.07, 0.2, 0.1], [-0.55, 0.2, 0.1]].map(v.L))}" fill="#dfe9f5"/>`;
    const a = P(v.L([-0.32, 0.27, 0.1])), b = P(v.L([-0.16, 0.27, 0.1]));
    h += `<path d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}" stroke="#dfe9f5" stroke-width="3" stroke-linecap="round"/>`;
  }
  // the front arrow, always on top
  const A = [[1.7, -0.18], [4.3, -0.18], [4.3, -0.62], [5.4, 0], [4.3, 0.62], [4.3, 0.18], [1.7, 0.18]].map(([a, b]) => C(a, b, zA));
  h += `<polygon points="${pts(A)}" fill="var(--accent)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/>`;
  return h;
}
// Where the arrow's tip is drawn for a dial angle (viewBox units) - the inverse of dialPick; for tests.
export function dialTip(up, deg) {
  const v = dialView(up), { zA } = sceneLevels(v), r = deg * Math.PI / 180, p = [5.4 * Math.sin(r), 5.4 * Math.cos(r), zA];
  return [150 + K * dot(p, v.R), 150 - K * dot(p, v.U)];
}
// Dial angle under a point of the dial picture (viewBox units), on the arrow plane; NaN if near the centre.
export function dialPick(up, sx, sy) {
  const v = dialView(up), { zA } = sceneLevels(v);
  const u = (sx - 150) / K, w = -(sy - 150) / K;
  const p0 = add(mulS(v.R, u), mulS(v.U, w)), d = mulS(v.c, -1);
  if (Math.abs(d[2]) < 0.2) return NaN;
  const p = add(p0, mulS(d, (zA - p0[2]) / d[2]));
  if (Math.hypot(p[0], p[1]) < 0.6) return NaN;
  return Math.atan2(p[0], p[1]) * 180 / Math.PI;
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
// Live phone attitude for the dial. Gravity (accelerometer, smoothed with a ~0.4 s time constant) tilts the picture.
// followTurn (off in the app: the gyro made it jittery) would also keep the front fixed in the world as the phone
// turns: the gyro turns it in phone axes, not while still (when the gyro offset is learnt).
export const GRAVITY_TAU_S = 0.4;
export class FrontTracker {
  constructor(f, up, followTurn = false) { this.up = unit(okVec(up) ? up : FLAT_UP); this.f = this.flat(f); this.followTurn = followTurn; this.bias = [0, 0, 0]; this.buf = []; this.lastT = null; this.n = 0; }
  flat(f) { const h = add(f, mulS(this.up, -dot(f, this.up))); return norm(h) > 1e-6 ? unit(h) : rowsFromUp(this.up)[1]; }
  setDial(deg) { this.f = dialToDev(deg, rowsFromUp(this.up)); }
  deg() { return devToDial(this.f, rowsFromUp(this.up)); }
  add(s) {
    this.n++;
    const a = [s.ax, s.ay, s.az], g = norm(a);
    const dt = this.lastT === null ? 0 : Math.min(0.1, Math.max(0, s.t - this.lastT));
    this.lastT = s.t;
    if (g > 5) { const k = this.n === 1 ? 1 : 1 - Math.exp(-dt / GRAVITY_TAU_S); this.up = unit(add(mulS(this.up, 1 - k), mulS(a, k / g))); }
    if (!this.followTurn) return;
    this.buf.push(s);
    while (this.buf.length && this.buf[0].t < s.t - 0.5) this.buf.shift();
    const w0 = this.buf[0];
    const still = this.buf.length >= 5 && s.t - w0.t >= 0.4 && stillnessOf(this.buf).still;
    if (still) {
      const n = this.buf.length, m = ['gx', 'gy', 'gz'].map((k) => this.buf.reduce((t, q) => t + q[k], 0) / n);
      this.bias = this.bias.map((b, i) => b * 0.98 + m[i] * 0.02);
    } else if (dt > 0) {
      const R = expo([s.gx - this.bias[0], s.gy - this.bias[1], s.gz - this.bias[2]], dt);
      this.f = [0, 1, 2].map((j) => R[0][j] * this.f[0] + R[1][j] * this.f[1] + R[2][j] * this.f[2]); // R^T f
    }
    this.f = this.flat(this.f);
  }
}
function mul(A, B) { return A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j])); }
function expo(w, dt) { // rotation matrix for angular rate w (rad/s) over dt (Rodrigues)
  const a = norm(w) * dt;
  if (a < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const [x, y, z] = w.map((v) => v / norm(w)), c = Math.cos(a), s = Math.sin(a), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
