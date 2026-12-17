// Build OXTS NAVconfig "mobile.*" files from Offset lever-arm points, and pack them in a ZIP.
// Offset frame (mm): X right, Y forward, Z up. OXTS files (m): X forward, Y right, Z down.
const D2R = Math.PI / 180;
const fin = (p) => Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every(Number.isFinite);

// Number -> "1.150000"; never "-0.000000".
export function fmt6(v) {
  const s = v.toFixed(6);
  return /^-0\.0+$/.test(s) ? s.slice(1) : s;
}
const file = (vals) => vals.map(fmt6).join('\r\n') + '\r\n';
const wrap180 = (d) => { const w = ((d + 180) % 360 + 360) % 360 - 180; return w === -180 ? 180 : w; };
const toIns = (p) => [p[1] / 1000, p[0] / 1000, -p[2] / 1000];

// Points are in INS-fixed axes (x right, y forward arrow, z up from the INS top) in mm.
// vehicleHeadingDeg: where the vehicle's front points in INS axes (0 = INS X, 90 = INS right, -90 = INS left, 180 = behind);
// NAVconfig stores it as the .vat heading (a real export with the INS turned left has -90 there).
// vehicleAttDeg: [heading, pitch, roll] of the vehicle relative to the INS, for an INS not mounted flat (overrides heading).
export function buildOxtsFiles({ primary, primaryAccMm, secondary = null, rearAxle = null, frontAxle = null, vehicleHeadingDeg = 0, vehicleHeadingAccDeg = 5, vehicleAttDeg = null } = {}) {
  if (!fin(primary)) throw new Error('Primary antenna position is missing');
  const acc = fin(primaryAccMm) ? primaryAccMm : [150, 150, 150];
  const P = toIns(primary);
  const files = {
    'mobile.gap': file(P),
    'mobile.gpa': file([Math.abs(acc[1]) / 1000, Math.abs(acc[0]) / 1000, Math.abs(acc[2]) / 1000]),
    'mobile.vat': file(Array.isArray(vehicleAttDeg) && vehicleAttDeg.length === 3 && vehicleAttDeg.every(Number.isFinite)
      ? [wrap180(vehicleAttDeg[0]), vehicleAttDeg[1], wrap180(vehicleAttDeg[2])]
      : [wrap180(Number.isFinite(vehicleHeadingDeg) ? vehicleHeadingDeg : 0), 0, 0]),
    'mobile.vaa': file([Number.isFinite(vehicleHeadingAccDeg) ? vehicleHeadingAccDeg : 5, 5, 5]),
  };
  let separationM = null, heightDiffM = null, pitchDeg = null, pitchWarn = false;
  if (fin(secondary)) {
    const d = toIns(secondary).map((v, i) => v - P[i]);
    const horiz = Math.hypot(d[0], d[1]);
    separationM = Math.hypot(d[0], d[1], d[2]);
    heightDiffM = -d[2]; // up is positive
    pitchDeg = Math.atan2(Math.abs(d[2]), horiz) / D2R * Math.sign(heightDiffM || 1);
    if (heightDiffM === 0) pitchDeg = 0;
    pitchWarn = Math.abs(pitchDeg) > 15;
    // Baseline pitch in INS axes is 0 for a flat INS ("antennas level"); an INS on its side gives a steep one.
    const insPitch = Math.atan2(-d[2], horiz) / D2R;
    files['mobile.att'] = file([Math.atan2(d[1], d[0]) / D2R, Math.abs(insPitch) > 15 ? Math.round(insPitch * 10) / 10 : 0]);
    files['mobile.ata'] = file([5, separationM <= 0.1 ? 90 : Math.asin(0.1 / separationM) / D2R]);
  }
  const ninety = [0.1, 0.1, 0.1];
  if (fin(rearAxle)) {
    const R = toIns(rearAxle);
    files['mobile.nsp'] = file(R);
    files['mobile.nsa'] = file(ninety);
    if (fin(frontAxle)) {
      const F = toIns(frontAxle);
      files['mobile.nvsp'] = file(R.map((v, i) => (v + F[i]) / 2));
      files['mobile.nvsa'] = file(ninety);
    }
  }
  return { files, separationM, heightDiffM, pitchDeg, pitchWarn };
}

let crcTable = null;
export function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

// files: { name: string }. Returns a store-only ZIP as a Uint8Array.
export function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const entries = Object.entries(files).map(([name, text]) => {
    const nameB = enc.encode(name), data = enc.encode(text);
    return { nameB, data, crc: crc32(data) };
  });
  let size = 22;
  for (const e of entries) size += 30 + e.nameB.length + e.data.length + 46 + e.nameB.length;
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  let o = 0;
  const u16 = (v) => { dv.setUint16(o, v, true); o += 2; };
  const u32 = (v) => { dv.setUint32(o, v, true); o += 4; };
  const bytes = (b) => { out.set(b, o); o += b.length; };
  for (const e of entries) {
    e.offset = o;
    u32(0x04034b50); u16(20); u16(0x0800); u16(0); u16(time); u16(date);
    u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.nameB.length); u16(0);
    bytes(e.nameB); bytes(e.data);
  }
  const cdStart = o;
  for (const e of entries) {
    u32(0x02014b50); u16(20); u16(20); u16(0x0800); u16(0); u16(time); u16(date);
    u32(e.crc); u32(e.data.length); u32(e.data.length); u16(e.nameB.length);
    u16(0); u16(0); u16(0); u16(0); u32(0); u32(e.offset);
    bytes(e.nameB);
  }
  const cdSize = o - cdStart;
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length); u32(cdSize); u32(cdStart); u16(0);
  return out;
}

// Save the files as mobile.zip: the Android app writes it to Download/Offset/, a browser downloads it.
// Returns { ok: true, path } (path only on Android) or { ok: false, error } with a message ready to show.
export function saveZipFile(files, name = 'mobile.zip') {
  const zip = makeZip(files);
  if (window.AndroidOffset) {
    if (typeof window.AndroidOffset.saveBase64 !== 'function') return { ok: false, error: 'Update the Offset app to export OXTS files.' };
    try {
      let bin = '';
      for (let i = 0; i < zip.length; i += 0x8000) bin += String.fromCharCode.apply(null, zip.subarray(i, i + 0x8000));
      const r = JSON.parse(window.AndroidOffset.saveBase64(name, btoa(bin), 'application/zip'));
      return r.ok ? { ok: true, path: r.path } : { ok: false, error: 'Could not save OXTS config: ' + (r.error || 'unknown error') };
    } catch (err) { return { ok: false, error: 'Could not save OXTS config: ' + (err.message || err) }; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return { ok: true, path: null };
}
