// After-stop 3D viewer: orbit / pan / zoom around the scanned scene on a normal WebGL canvas.
import { Scene3D, perspective, lookAt, multiply } from './scene3d.js?v=0.5';
import { drawLabels } from './labels.js?v=0.5';

export class Viewer {
  constructor(glCanvas, labelCanvas) {
    this.cv = glCanvas; this.lc = labelCanvas;
    this.gl = glCanvas.getContext('webgl', { antialias: true, alpha: false });
    this.scene = this.gl ? new Scene3D(this.gl) : null;
    this.labels = []; this.target = [0, 0, 0]; this.dist = 2; this.yaw = 0.6; this.pitch = 0.5;
    this.home = null; this.queued = false; this.active = false;
    this.pts = new Map();
    const c = glCanvas;
    c.style.touchAction = 'none';
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => this._down(e));
    c.addEventListener('pointermove', (e) => this._move(e));
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) c.addEventListener(t, (e) => this._up(e));
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.dist *= Math.exp(e.deltaY * 0.0015); this._clamp(); this.requestDraw(); }, { passive: false });
    window.addEventListener('resize', () => { if (this.active) this.requestDraw(); });
  }
  get ok() { return !!this.gl; }

  // data: { cloud: {pos, col} | null, markers, vehicle: {ins, frame} | null, path, labels }
  setData({ cloud, markers, vehicle, path, labels, centre, radius }) {
    const s = this.scene; if (!s) return;
    if (cloud) s.setCloud(cloud.pos, cloud.col);
    s.setMarkers(markers); s.setVehicle(vehicle ? vehicle.ins : null, vehicle ? vehicle.frame : null); s.setPath(path || []);
    this.labels = labels || [];
    if (centre) { this.home = { target: centre.slice(), dist: Math.max(0.4, radius * 2.4) }; }
  }
  fit() {
    if (this.home) { this.target = this.home.target.slice(); this.dist = this.home.dist; }
    this.yaw = 0.6; this.pitch = 0.5; this.requestDraw();
  }
  show(on) { this.active = on; if (on) this.requestDraw(); }
  requestDraw() {
    if (this.queued || !this.active) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.draw(); });
  }
  _clamp() { this.dist = Math.min(Math.max(this.dist, 0.1), 80); this.pitch = Math.min(1.5, Math.max(-1.5, this.pitch)); }
  eye() {
    const cp = Math.cos(this.pitch);
    return [this.target[0] + this.dist * cp * Math.sin(this.yaw), this.target[1] + this.dist * Math.sin(this.pitch), this.target[2] + this.dist * cp * Math.cos(this.yaw)];
  }
  _pan(dx, dy) {
    const k = this.dist * 0.0016;
    const right = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)], e = this.eye();
    let f = this.target.map((v, i) => v - e[i]); const fl = Math.hypot(...f); f = f.map((v) => v / fl);
    const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
    for (let i = 0; i < 3; i++) this.target[i] += -right[i] * dx * k + up[i] * dy * k;
  }
  _down(e) {
    this.cv.setPointerCapture?.(e.pointerId);
    this.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.gesture = null;
  }
  _move(e) {
    const p = this.pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (this.pts.size === 1) {
      if (e.shiftKey || (e.buttons & 2)) this._pan(dx, dy);
      else { this.yaw -= dx * 0.008; this.pitch += dy * 0.008; }
      p.x = e.clientX; p.y = e.clientY;
    } else if (this.pts.size === 2) {
      const others = [...this.pts.entries()].find(([id]) => id !== e.pointerId)[1];
      const before = Math.hypot(p.x - others.x, p.y - others.y), mxb = (p.x + others.x) / 2, myb = (p.y + others.y) / 2;
      p.x = e.clientX; p.y = e.clientY;
      const after = Math.hypot(p.x - others.x, p.y - others.y), mx = (p.x + others.x) / 2, my = (p.y + others.y) / 2;
      if (before > 4 && after > 4) this.dist *= before / after;
      this._pan(mx - mxb, my - myb);
    }
    this._clamp(); this.requestDraw();
  }
  _up(e) { this.pts.delete(e.pointerId); }

  draw() {
    const cv = this.cv, lc = this.lc, dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H || !this.scene) return;
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; lc.width = pw; lc.height = ph; }
    const gl = this.gl;
    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0.07, 0.08, 0.1, 1); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const proj = perspective(50 * Math.PI / 180, W / H, Math.max(0.01, this.dist * 0.02), this.dist * 60 + 50);
    const view = lookAt(this.eye(), this.target, [0, 1, 0]);
    this.scene.draw(proj, view, { pointSize: 3 * dpr, showCloud: true, depth: true });
    const g = lc.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    drawLabels(g, this.labels, multiply(proj, view), W, H);
  }
}
