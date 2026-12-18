// Voxel point cloud: points from the depth image land in 2 cm voxels; each voxel keeps the running mean position and
// colour of everything that fell into it, so the cloud stays bounded and tidy however long the scan runs.
export class VoxelCloud {
  constructor({ voxelM = 0.02, maxVoxels = 80000, minIntervalMs = 500 } = {}) {
    this.v = voxelM; this.max = maxVoxels; this.minMs = minIntervalMs;
    this.clear();
  }
  clear() {
    this.map = new Map();
    this.sum = new Float64Array(this.max * 6); // x y z r g b (sums)
    this.cnt = new Uint32Array(this.max);
    this.n = 0; this.dirty = true; this.lastBuild = 0; this.out = null;
  }
  get size() { return this.n; }
  // p: [x, y, z] metres; rgb: [r, g, b] 0..255
  add(p, rgb) {
    const v = this.v, ix = Math.floor(p[0] / v), iy = Math.floor(p[1] / v), iz = Math.floor(p[2] / v);
    if (Math.abs(ix) > 4000 || Math.abs(iy) > 4000 || Math.abs(iz) > 4000) return;
    const key = ((ix + 4096) * 8192 + (iy + 4096)) * 8192 + (iz + 4096);
    let i = this.map.get(key);
    if (i === undefined) {
      if (this.n >= this.max) return; // full: no new voxels
      i = this.n++; this.map.set(key, i);
    }
    const s = this.sum, o = i * 6;
    s[o] += p[0]; s[o + 1] += p[1]; s[o + 2] += p[2]; s[o + 3] += rgb[0]; s[o + 4] += rgb[1]; s[o + 5] += rgb[2];
    this.cnt[i]++;
    this.dirty = true;
  }
  // { pos: Float32Array (xyz...), col: Uint8Array (rgb...), count }. Without force: rebuilt at most every minIntervalMs,
  // and null when nothing changed since the last build (so the caller need not re-upload). With force: always the
  // current cloud (rebuilt if it changed).
  build(now = performance.now(), force = false) {
    if (force) { if (this.dirty || !this.out) this._rebuild(now); return this.out; }
    if (!this.dirty && this.out) return null;
    if (this.out && now - this.lastBuild < this.minMs) return null;
    this._rebuild(now);
    return this.out;
  }
  _rebuild(now) {
    const n = this.n, pos = new Float32Array(n * 3), col = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      const c = this.cnt[i], o = i * 6;
      for (let k = 0; k < 3; k++) { pos[3 * i + k] = this.sum[o + k] / c; col[3 * i + k] = Math.round(this.sum[o + 3 + k] / c); }
    }
    this.out = { pos, col, count: n }; this.dirty = false; this.lastBuild = now;
  }
  centroid() {
    if (!this.n) return null;
    const c = [0, 0, 0]; let w = 0;
    for (let i = 0; i < this.n; i++) { const k = this.cnt[i]; for (let j = 0; j < 3; j++) c[j] += this.sum[i * 6 + j]; w += k; }
    return c.map((x) => x / w);
  }
}
