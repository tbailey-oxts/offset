// A tiny WebGL renderer for the marker scene: point cloud, marker squares, vehicle axes, links, phone path.
// GLSL ES 1.00 only, so the same code runs on the WebXR context (webgl or webgl2) and on a normal canvas.

// ---- 4x4 matrix helpers (column-major arrays, like WebGL / XRRigidTransform.matrix)
export function multiply(a, b) { // a * b
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
}
export function perspective(fovyRad, aspect, near, far) {
  const f = 1 / Math.tan(fovyRad / 2), nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}
// World -> eye matrix for a camera at `eye` looking at `target`.
export function lookAt(eye, target, up = [0, 1, 0]) {
  let z = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
  const zl = Math.hypot(...z) || 1; z = z.map((v) => v / zl);
  let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(...x) || 1; x = x.map((v) => v / xl);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
    -(x[0] * eye[0] + x[1] * eye[1] + x[2] * eye[2]), -(y[0] * eye[0] + y[1] * eye[1] + y[2] * eye[2]), -(z[0] * eye[0] + z[1] * eye[1] + z[2] * eye[2]), 1];
}
export function invert(m) {
  const a = m, inv = new Array(16);
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (!det) return null;
  return inv.map((v) => v / det);
}
// Homogeneous result [x, y, z, w] of m * (p, 1).
export function transformPoint(m, p) {
  return [0, 1, 2, 3].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
}
// World point -> CSS pixels on a W x H screen with viewProj = projection * view; null when behind the camera.
export function projectToScreen(vp, p, W, H) {
  const c = transformPoint(vp, p);
  if (!(c[3] > 1e-4)) return null;
  return [(c[0] / c[3] * 0.5 + 0.5) * W, (0.5 - c[1] / c[3] * 0.5) * H];
}

export function parseColour(c) {
  if (Array.isArray(c)) return c;
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c || '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : [1, 1, 1];
}

const VS_POINTS = `attribute vec3 aPos; attribute vec3 aCol; uniform mat4 uVP; uniform float uSize; varying vec3 vCol;
void main() { vCol = aCol; gl_Position = uVP * vec4(aPos, 1.0); gl_PointSize = uSize; }`;
const FS_POINTS = `precision mediump float; varying vec3 vCol; void main() { gl_FragColor = vec4(vCol, 1.0); }`;
const VS_FLAT = `attribute vec3 aPos; attribute vec4 aCol; uniform mat4 uVP; varying vec4 vCol;
void main() { vCol = aCol; gl_Position = uVP * vec4(aPos, 1.0); }`;
const FS_FLAT = `precision mediump float; varying vec4 vCol; void main() { gl_FragColor = vCol; }`;
// Lines as screen-space quads (GL lines are 1 px wide on most phones): each vertex knows its segment's other end.
const VS_FAT = `attribute vec3 aPos; attribute vec3 aOther; attribute float aSide; attribute vec4 aCol;
uniform mat4 uVP; uniform vec2 uViewport; uniform float uWidth; varying vec4 vCol;
void main() {
  vCol = aCol;
  vec4 a = uVP * vec4(aPos, 1.0), b = uVP * vec4(aOther, 1.0);
  if (a.w < 0.01) {
    if (b.w < 0.01) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    a = a + (b - a) * ((0.01 - a.w) / (b.w - a.w));
  }
  vec2 na = a.xy / a.w, nb = b.xy / max(b.w, 0.01);
  vec2 d = (nb - na) * uViewport;
  float l = length(d);
  d = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  vec2 off = vec2(-d.y, d.x) * aSide * uWidth / uViewport;
  gl_Position = vec4((na + off) * a.w, a.z, a.w);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
  return s;
}
function program(gl, vs, fs, attribs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  attribs.forEach((a, i) => gl.bindAttribLocation(p, i, a));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
  const u = {};
  for (const n of ['uVP', 'uSize', 'uViewport', 'uWidth']) u[n] = gl.getUniformLocation(p, n);
  return { p, u };
}

const AXIS_COL = { x: [1, 0.2, 0.2, 1], y: [0.15, 0.85, 0.3, 1], z: [0.25, 0.5, 1, 1] };
const FAT_STRIDE = 11 * 4, FLAT_STRIDE = 7 * 4;

export class Scene3D {
  constructor(gl) {
    this.gl = gl;
    this.progPts = program(gl, VS_POINTS, FS_POINTS, ['aPos', 'aCol']);
    this.progFlat = program(gl, VS_FLAT, FS_FLAT, ['aPos', 'aCol']);
    this.progFat = program(gl, VS_FAT, FS_FLAT, ['aPos', 'aOther', 'aSide', 'aCol']);
    this.bufs = { cloudPos: gl.createBuffer(), cloudCol: gl.createBuffer(), tri: gl.createBuffer(), line: gl.createBuffer(), path: gl.createBuffer() };
    this.n = { cloud: 0, tri: 0, line: 0, path: 0 };
    this.parts = { markerTri: [], markerLine: [], links: [], vehicle: [], path: [] };
    this.lineWidth = 4 * (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
  }

  setCloud(pos, col) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.cloudPos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.cloudCol); gl.bufferData(gl.ARRAY_BUFFER, col, gl.DYNAMIC_DRAW);
    this.n.cloud = pos.length / 3;
  }

  // list: [{ id, name, colour, pos, normal, yAxis, sizeM, faceM? }]; the square sits faceM along the normal from pos.
  setMarkers(list) {
    const tri = [], line = [], links = [];
    const ins = list.find((m) => m.id === 0);
    for (const m of list) {
      const c = parseColour(m.colour);
      if (m.normal && m.yAxis) {
        const n = m.normal, y = m.yAxis, x = [y[1] * n[2] - y[2] * n[1], y[2] * n[0] - y[0] * n[2], y[0] * n[1] - y[1] * n[0]];
        const o = m.pos.map((v, i) => v + n[i] * (m.faceM || 0)), s = m.sizeM / 2;
        const q = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([a, b]) => o.map((v, i) => v + x[i] * a * s + y[i] * b * s));
        for (const k of [0, 1, 2, 0, 2, 3]) tri.push(...q[k], c[0], c[1], c[2], 0.35);
        for (let k = 0; k < 4; k++) this._seg(line, q[k], q[(k + 1) % 4], [c[0], c[1], c[2], 1]);
        this._seg(line, o, o.map((v, i) => v + y[i] * s * 0.8), [1, 1, 1, 0.9]); // little "top edge" tick
      } else {
        const r = 0.02;
        for (let a = 0; a < 3; a++) {
          const d = [0, 0, 0]; d[a] = r;
          this._seg(line, m.pos.map((v, i) => v - d[i]), m.pos.map((v, i) => v + d[i]), [c[0], c[1], c[2], 1]);
        }
      }
      if (ins && m.id !== 0) this._seg(links, ins.pos, m.pos, [c[0], c[1], c[2], 0.9]);
    }
    this.parts.markerTri = tri; this.parts.markerLine = line; this.parts.links = links;
    this._upload();
  }

  // frame: { fwd, right, down } unit vectors in world; null removes the axes.
  setVehicle(insPos, frame, lenM = 0.3) {
    const v = [];
    if (insPos && frame) {
      const add = (d, c) => this._seg(v, insPos, insPos.map((p, i) => p + d[i] * lenM), c);
      add(frame.fwd, AXIS_COL.x); add(frame.right, AXIS_COL.y); add(frame.down, AXIS_COL.z);
    }
    this.parts.vehicle = v;
    this._upload();
  }

  setPath(points) {
    const v = [];
    for (let i = 1; i < (points || []).length; i++) this._seg(v, points[i - 1], points[i], [0.75, 0.75, 0.75, 0.7]);
    this.parts.path = v;
    this._upload();
  }

  _seg(out, a, b, c) { // two triangles forming a screen-space quad from a to b
    const V = [[a, b, -1], [a, b, 1], [b, a, -1], [b, a, -1], [a, b, 1], [b, a, 1]];
    for (const [p, o, s] of V) out.push(p[0], p[1], p[2], o[0], o[1], o[2], s, c[0], c[1], c[2], c[3]);
  }

  _upload() {
    const gl = this.gl, P = this.parts;
    const put = (buf, arr) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.DYNAMIC_DRAW); };
    put(this.bufs.tri, P.markerTri); this.n.tri = P.markerTri.length / 7;
    const lines = [...P.markerLine, ...P.links, ...P.vehicle];
    put(this.bufs.line, lines); this.n.line = lines.length / 11;
    put(this.bufs.path, P.path); this.n.path = P.path.length / 11;
  }

  // proj, view: column-major (view = world -> eye). opts: { pointSize (px), showCloud, depth (default true) }.
  draw(proj, view, { pointSize = 3, showCloud = true, depth = true } = {}) {
    const gl = this.gl, vp = new Float32Array(multiply(proj, view));
    const vpt = gl.getParameter(gl.VIEWPORT);
    if (depth) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied output
    gl.disable(gl.CULL_FACE);
    for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);

    if (showCloud && this.n.cloud) {
      const pr = this.progPts;
      gl.useProgram(pr.p); gl.uniformMatrix4fv(pr.u.uVP, false, vp); gl.uniform1f(pr.u.uSize, pointSize);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.cloudPos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.cloudCol); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.drawArrays(gl.POINTS, 0, this.n.cloud);
      gl.disableVertexAttribArray(0); gl.disableVertexAttribArray(1);
    }
    if (this.n.tri) {
      const pr = this.progFlat;
      gl.useProgram(pr.p); gl.uniformMatrix4fv(pr.u.uVP, false, vp);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.tri);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, FLAT_STRIDE, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, FLAT_STRIDE, 12);
      if (depth) gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLES, 0, this.n.tri);
      gl.depthMask(true);
      gl.disableVertexAttribArray(0); gl.disableVertexAttribArray(1);
    }
    const fat = (buf, n, width) => {
      if (!n) return;
      const pr = this.progFat;
      gl.useProgram(pr.p); gl.uniformMatrix4fv(pr.u.uVP, false, vp);
      gl.uniform2f(pr.u.uViewport, vpt[2], vpt[3]); gl.uniform1f(pr.u.uWidth, width);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, FAT_STRIDE, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, FAT_STRIDE, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, FAT_STRIDE, 24);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, FAT_STRIDE, 28);
      gl.drawArrays(gl.TRIANGLES, 0, n);
      for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);
    };
    fat(this.bufs.path, this.n.path, this.lineWidth * 0.5);
    fat(this.bufs.line, this.n.line, this.lineWidth);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
  }
}
