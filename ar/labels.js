// Fixed marker names and colours, and the 2D text labels drawn over the 3D views (live AR and the after-stop viewer).
import { projectToScreen } from './scene3d.js?v=0.5';

const NAMES = { 0: 'INS', 1: 'GPS1', 2: 'GPS2', 3: 'misplaced car keys' };
const COLOURS = { 0: '#ff3b30', 1: '#0a84ff', 2: '#30d158', 3: '#ffd60a' };
const EXTRA = ['#bf5af2', '#ff9f0a', '#40e0d0', '#ff6eb4', '#a2845e', '#c0ff3e', '#8e8ef0', '#ffffff'];
export const nameOf = (id) => NAMES[id] || `ID ${id}`;
export const colourOf = (id) => COLOURS[id] || EXTRA[(((id - 4) % EXTRA.length) + EXTRA.length) % EXTRA.length];
export const AXIS_LABEL_COLOURS = ['#ff4d4d', '#2fd35a', '#4d8dff'];

// Label items: markers at their positions, plus X/Y/Z at the vehicle axis tips.
// markers: [{ name, colour, pos }]; vehicle: { ins: [x,y,z], frame: {fwd,right,down} } or null.
export function labelItems(markers, vehicle, axisLenM = 0.3) {
  const items = markers.map((m) => ({ text: m.name, colour: m.colour, pos: m.pos, size: 15 }));
  if (vehicle && vehicle.frame) {
    const L = axisLenM * 1.12;
    [['X', vehicle.frame.fwd], ['Y', vehicle.frame.right], ['Z', vehicle.frame.down]].forEach(([t, d], i) => {
      items.push({ text: t, colour: AXIS_LABEL_COLOURS[i], pos: vehicle.ins.map((p, k) => p + d[k] * L), size: 13 });
    });
  }
  return items;
}

// vp = projection * view (column-major); the canvas context g must already be scaled to CSS pixels W x H.
export function drawLabels(g, items, vp, W, H) {
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  for (const it of items) {
    const p = projectToScreen(vp, it.pos, W, H);
    if (!p || p[0] < -60 || p[0] > W + 60 || p[1] < -30 || p[1] > H + 30) continue;
    g.font = `bold ${it.size || 15}px system-ui, sans-serif`;
    const tw = g.measureText(it.text).width, h = (it.size || 15) + 8, w = tw + 14;
    const x = p[0] - w / 2, y = p[1] - h - 6; // chip sits just above the point
    g.fillStyle = it.colour; g.globalAlpha = 0.85;
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, h / 2); else g.rect(x, y, w, h);
    g.fill(); g.globalAlpha = 1;
    g.lineWidth = 3.5; g.strokeStyle = 'rgba(0,0,0,.85)'; g.fillStyle = '#fff';
    g.strokeText(it.text, p[0], y + h / 2); g.fillText(it.text, p[0], y + h / 2);
  }
}
