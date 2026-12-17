// Guided setup: a step-by-step walkthrough on top of the same capture and processing as Advanced.
// The pure decisions (run problems, completion rule, auto-stop, wording) are exported so they can be tested;
// initGuided() wires the screens to app.js through a small `api` object.
const V = new URL(import.meta.url).searchParams.get('v') || Date.now();
const { summarize } = await import(`./session.js?v=${V}`);
const { buildOxtsFiles } = await import(`./oxtsexport.js?v=${V}`);
const VD = await import(`./vehicledir.js?v=${V}`);
const { Capture } = await import(`./capture.js?v=${V}`);

export const GOOD_ENOUGH_MM = 150;   // every axis of every antenna: suggested accuracy at or below this (1 antenna)
export const DUAL_GOOD_ENOUGH_MM = 200; // the same for 2-antenna runs: a longer route, harder to get as tight
export const limitMm = (nAntennas) => (nAntennas >= 2 ? DUAL_GOOD_ENOUGH_MM : GOOD_ENOUGH_MM);
export const MIN_RUNS = 3;           // runs needed before an accuracy figure exists
export const MAX_RUNS = 5;           // give up (honestly) after this many good runs
export const AUTO_STOP_STILL_S = 2;  // still back at the cradle for this long -> stop by itself
export const AGREE_MM = 50;          // two runs agreeing this closely on every axis confirm each other

// One loop run's own accuracy estimate (mm, 95%) from its loop gap: the gap is the drift the run removed,
// and what is left grows with it; 80 mm floor = error no single run can see (e.g. distance reading long).
// Fitted 2026-12-16 on 8 scored loop runs (gaps 66-782 mm), all covered; one route, one phone.
export const runEstimateMm = (gapMm) => (Number.isFinite(gapMm) ? Math.hypot(80, 0.4 * gapMm) : NaN);

// A summary shaped like session.js summarize() from runs that confirm each other on their own estimates:
// mean of the runs; accuracy per axis = the worse of the runs' estimates and their disagreement.
function estimateSummary(runs) {
  const est = Math.max(...runs.map((r) => runEstimateMm(r.gapMm)));
  const points = runs[0].points.map((_, p) => [0, 1, 2].map((a) => {
    const xs = runs.map((r) => r.points[p][a]);
    const mean = xs.reduce((t, x) => t + x, 0) / xs.length;
    return { n: xs.length, mean, suggested: Math.max(est, Math.max(...xs) - Math.min(...xs)) };
  }));
  return { runs: runs.length, used: runs.map((r) => r.id), outliers: [], points, baselines: [] };
}

// runs: [{ id, points: [[x,y,z] mm, ...], baselines, gapMm }] (good runs only).
// 1 run: done when its own estimate (loop gap) is within the target (limitMm: 150 mm for 1 antenna, 200 mm for 2). 2 runs: done when both estimates
// pass and they agree within AGREE_MM on every axis. From 3 runs: the session statistics, as before.
// -> { status: 'done' | 'more' | 'giveup', runs, used, worstMm, sum, basis: 'estimate' | 'repeat' }
export function guidedVerdict(runs) {
  const lim = limitMm(runs.length ? runs[0].points.length : 1);
  if (runs.length >= 1 && runs.length <= 2) {
    const ests = runs.map((r) => runEstimateMm(r.gapMm));
    const agree = runs.length === 1 || runs[0].points.every((p, i) => p.every((x, a) => Math.abs(x - runs[1].points[i][a]) <= AGREE_MM));
    if (ests.every((e) => Number.isFinite(e) && e <= lim) && agree) {
      const sum = estimateSummary(runs);
      const worstMm = Math.max(...sum.points.flat().map((s) => s.suggested));
      if (worstMm <= lim) return { status: 'done', runs: runs.length, used: runs.length, worstMm, sum, basis: 'estimate', limitMm: lim };
    }
  }
  const sum = summarize(runs);
  const sug = sum.points.flat().map((s) => s.suggested);
  const worstMm = sug.length ? Math.max(...sug) : NaN;
  const tight = sum.used.length >= MIN_RUNS && sum.points.length > 0 && sug.every((v) => Number.isFinite(v) && v <= lim);
  const status = tight ? 'done' : runs.length >= MAX_RUNS ? 'giveup' : 'more';
  return { status, runs: runs.length, used: sum.used.length, worstMm, sum, basis: 'repeat', limitMm: lim };
}

// st: tracker state ({ count, stillFor }); N: antennas. Holds are counted in order: N antenna holds,
// then the rest back at the cradle (hold N + 1). Never true before every antenna hold exists.
export function autoStopReady(st, N, needS = AUTO_STOP_STILL_S) {
  return st.count >= N + 1 && st.stillFor >= needS;
}

// Why a processed run (app.js currentRun) should be redone, in plain words; null when it is fine.
export function runProblem(run, N) {
  if (!run) return 'The recording could not be processed.';
  const w = run.warnings || [];
  if (!run.hasLoop || run.values.points.length !== N) {
    return N === 1 ? 'The hold at the antenna was not detected. Hold the phone completely still for a second there, and again back at the cradle.'
      : 'Not every antenna hold was detected. Hold the phone completely still for a second at each antenna, and again back at the cradle.';
  }
  // A loop that missed by more than the usual 150 mm warning is still fine when its own estimate is within
  // the target (2-antenna loops are longer and drift more); tilt/heading warnings always mean a redo.
  const gapOk = runEstimateMm(run.loopGapMm) <= limitMm(N);
  const loopWarn = w.filter((x) => /^(Loop closure|Survey):/.test(x) && !(gapOk && /loop missed by/.test(x)));
  if (loopWarn.length) return loopWarn.map((x) => x.replace(/^(Loop closure|Survey):\s*/, '')).slice(0, 2).join(' ');
  if (run.quality === 'poor') return w.length ? w.slice(0, 2).join(' ') : 'The run was too unsteady to trust.';
  return null;
}

// Which phone edge points to the front of the vehicle, with the phone seated in its cradle (top of the phone along
// the INS X arrow, screen up) -> the vehicle's heading in INS axes (the .vat heading): 0 = INS X, 90 = INS right.
// The dial sets any heading; these are the square ones (also how sessions saved by v0.26 stored it).
export const VEHICLE_FWD = { top: 0, right: 90, bottom: 180, left: -90 };
// For now the vehicle must sit square to the INS (OXTS software needs extra features for other angles), so the dial
// only takes the four square directions. Set SNAP_DEG below 45 to allow any whole degree again (square within it).
export const SNAP_DEG = 45;
// Finger angle on the dial (0 = top of the phone, clockwise) -> heading: -179..180, square within SNAP_DEG.
export function dialHeading(deg) {
  let h = Math.round(deg);
  const sq = Math.round(deg / 90) * 90;
  if (Math.abs(deg - sq) <= SNAP_DEG) h = sq;
  h = ((h + 180) % 360 + 360) % 360 - 180;
  return h === -180 ? 180 : h;
}
// .vaa heading accuracy: a square mount is usually exact; a dial estimate is not.
export const headingAccDeg = (h) => (h % 90 === 0 ? 5 : 10);

// Level-frame point (x right, y forward, z up, as the runs give it) -> the vehicle's own axes, given the dial angle
// (vehicle front, clockwise from level y; for a flat INS that is the heading in INS axes).
export function toVehicle(p, headingDeg = 0) {
  const r = headingDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const X = p[1], Y = p[0]; // INS forward, INS right
  const round = (v) => Math.round(v * 1e6) / 1e6;
  return [round(-X * s + Y * c), round(X * c + Y * s), p[2]];
}

const m2 = (mm) => (Math.abs(mm) / 1000).toFixed(2);
// One antenna in plain words, relative to the INS along the vehicle's axes. p: [x right, y forward, z up] mm, level frame;
// accMm: worst-axis accuracy; headingDeg: dial angle of the vehicle front (VEHICLE_FWD for square ones).
export function describePoint(p, accMm, headingDeg = 0) {
  const [x, y, z] = toVehicle(p, headingDeg);
  return `${m2(y)} m ${y >= 0 ? 'ahead' : 'behind'} · ${m2(x)} m ${x >= 0 ? 'right' : 'left'} · ${m2(z)} m ${z >= 0 ? 'up' : 'down'}`
    + (Number.isFinite(accMm) ? ` (±${Math.round(accMm)} mm)` : '');
}

// Files for the export from a verdict: primary = antenna 1, secondary = antenna 2 when measured.
// vehicle: { fwd: front of the vehicle in phone (= INS-fixed) axes, up: world up in phone axes during the runs },
// or a plain dial angle for a flat INS. Points come out of the runs level; the files need them in INS axes, so
// they are turned by the measured tilt (a flat INS: a small correction; on its side: a quarter turn), and .vat
// gets the vehicle's heading, pitch and roll relative to the INS (vehicle assumed level when measured).
export function guidedExport(sum, vehicle = 0) {
  const v = typeof vehicle === 'number' ? { fwd: VD.dialToDev(vehicle, VD.rowsFromUp(VD.FLAT_UP)), up: VD.FLAT_UP } : vehicle || {};
  const rows = VD.rowsFromUp(v.up);
  const deg = Array.isArray(v.fwd) ? VD.devToDial(v.fwd, rows) : 0;
  if (!Number.isFinite(deg)) throw new Error('The vehicle direction was set with the phone in a different position — set it again with the phone in its cradle.');
  const dial = dialHeading(deg);
  const pts = sum.points.map((ax) => ax.map((s) => s.mean));
  const acc = sum.points.map((ax) => ax.map((s) => s.suggested));
  const body = pts.map((p) => VD.toBody(p, rows)), bodyAcc = acc.map((a) => VD.accToBody(a, rows));
  const att = SNAP_DEG >= 45 ? VD.squareAttitude(rows, dial) : VD.vehicleAttitude(rows, dial).map((a) => VD.squareDeg(a));
  return { pts, acc, deg: dial, mount: VD.mountKind(v.up), att,
    built: buildOxtsFiles({ primary: body[0], primaryAccMm: bodyAcc[0], secondary: body[1] || null, vehicleAttDeg: att, vehicleHeadingAccDeg: headingAccDeg(Math.round(dial)) }) };
}

// ---------------------------------------------------------------- UI
const UI_KEY = 'offsetUiMode';
const SESS_KEY = 'offsetGuidedSession';
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

// fwd: front of the vehicle in phone axes (set on the dial); fwdUp: world up in phone axes when it was set.
const blank = (fwd = null, fwdUp = null) => ({ n: 0, fwd, fwdUp, runs: [], nextId: 1 });
const okV3 = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
function loadSession() {
  try {
    const o = JSON.parse(lsGet(SESS_KEY));
    const okPt = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
    // v0.26 stored an edge name, v0.27 a dial angle (flat INS); both become a direction in phone axes.
    const old = !o ? null : Number.isFinite(o.fwd) ? o.fwd : o.fwd in VEHICLE_FWD ? VEHICLE_FWD[o.fwd] : null;
    const fwd = !o ? null : okV3(o.fwd) ? o.fwd : old !== null ? VD.dialToDev(old, VD.rowsFromUp(VD.FLAT_UP)) : null;
    const fwdUp = o && okV3(o.fwdUp) ? o.fwdUp : null;
    if (!o || (o.n !== 1 && o.n !== 2) || !Array.isArray(o.runs)) return blank(fwd, fwdUp);
    const runs = o.runs.filter((r) => r && Number.isFinite(r.id) && Array.isArray(r.points) && r.points.length === o.n && r.points.every(okPt))
      .map((r) => ({ id: r.id, time: +r.time || 0, points: r.points, baselines: Array.isArray(r.baselines) ? r.baselines : [], quality: String(r.quality || ''), gapMm: Number.isFinite(r.gapMm) ? r.gapMm : null, up: okV3(r.up) ? r.up : null }));
    return { n: o.n, fwd, fwdUp, runs, nextId: Math.max(+o.nextId || 1, ...runs.map((r) => r.id + 1), 1) };
  } catch { return blank(); }
}

const carSvg = (n, target, doneK = 0) => {
  const xs = n === 1 ? [80] : [62, 98];
  const col = (k) => (target === k ? 'var(--accent)' : k <= doneK ? 'var(--ok)' : 'var(--muted)');
  return `<svg class="g-ill" viewBox="0 0 160 150" role="img" aria-label="Top view of a vehicle with the INS and antennas">
    <rect x="45" y="8" width="70" height="134" rx="24" fill="var(--canvas)" stroke="var(--muted)" stroke-width="3"/>
    <path d="M80 2 L72 12 H88 Z" fill="var(--muted)"/>
    <rect x="68" y="92" width="24" height="24" rx="4" fill="${target === 'cradle' ? 'var(--accent)' : 'var(--panel)'}" stroke="${target === 'cradle' ? 'var(--accent)' : 'var(--text)'}" stroke-width="2.5"/>
    <text x="80" y="108" text-anchor="middle" font-size="10" font-weight="700" fill="${target === 'cradle' ? '#fff' : 'var(--text)'}">INS</text>
    ${xs.map((x, i) => `<circle cx="${x}" cy="46" r="10" fill="${col(i + 1)}"/><text x="${x}" y="50" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">${i + 1}</text>`).join('')}
  </svg>`;
};
const seatSvg = `<svg class="g-ill" viewBox="0 0 160 150" role="img" aria-label="Phone seated in the INS cradle, top of the phone towards the forward X arrow">
  <rect x="30" y="50" width="100" height="92" rx="10" fill="var(--canvas)" stroke="var(--muted)" stroke-width="3"/>
  <path d="M80 48 V12 M80 8 L70 24 H90 Z" stroke="var(--accent)" stroke-width="5" fill="var(--accent)" stroke-linejoin="round"/>
  <text x="96" y="26" font-size="16" font-weight="700" fill="var(--accent)">X</text>
  <rect x="55" y="66" width="50" height="64" rx="8" fill="var(--panel)" stroke="var(--text)" stroke-width="3"/>
  <rect x="71" y="72" width="18" height="5" rx="2.5" fill="var(--text)"/>
</svg>`;
// Small arrow for "Vehicle front" lines (no numbers on purpose: it is an estimate).
const miniArrow = (deg) => `<svg class="g-mini" viewBox="0 0 40 40" aria-hidden="true" style="transform:rotate(${deg}deg)"><path d="M20 4 L34 20 H25 V36 H15 V20 H6 Z" fill="currentColor"/></svg>`;
// Two looks for the dial, switchable at the bottom of the screen (kept between visits) to try both on people.
const DIAL_KEY = 'offsetDialStyle';
const simpleNote = (up) => (VD.mountKind(up) === 'flat'
  ? 'With the phone in its cradle on the INS, drag the arrow to point at the <b>front of the vehicle</b>. It clicks to the four sides of the INS.'
  : 'The INS is on its side, so this is a <b>view from above</b> — the red edge is the phone\'s screen. Hold the phone in its cradle and drag the arrow to point at the <b>front of the vehicle</b>.');
const carNote = (up) => (VD.mountKind(up) === 'flat'
  ? 'With the phone in its cradle on the INS, drag round the circle until the <b>red arrow and the car point to the front of the vehicle</b>. It clicks to the four sides of the INS.'
  : 'The INS is on its side. The picture is drawn as you see it through the phone\'s screen. Hold the phone in its cradle and drag round the circle until the <b>red arrow and the car point to the front of the vehicle</b>.');

// The dial: the INS with the phone on it, a faint car and the red front arrow, all turning with your finger.
const scene = (simple, up, deg) => (simple ? VD.simpleDialScene(up, deg) : VD.dialScene(up, deg));
const dialSvg = (simple, deg, up) => `<svg id="gDial" class="g-dial" viewBox="0 0 300 300" role="slider" aria-label="Direction of the front of the vehicle" tabindex="0"><g id="gScene">${scene(simple, up, deg)}</g></svg>`;
// Helper picture for "point the phone": faint car from above, two axles with wheels, the phone square to them.
const axleSvg = `<svg class="g-ill" viewBox="0 0 160 170" role="img" aria-label="Car from above with two axles; the phone lies on its centre line, top towards the front, square to the axles">
  <rect x="42" y="22" width="76" height="140" rx="26" fill="none" stroke="var(--muted)" stroke-opacity=".45" stroke-width="2.5"/>
  ${[52, 132].map((y) => `<line x1="30" y1="${y}" x2="130" y2="${y}" stroke="var(--text)" stroke-opacity=".6" stroke-width="3"/>
    <rect x="22" y="${y - 14}" width="12" height="28" rx="3" fill="var(--text)" fill-opacity=".7"/><rect x="126" y="${y - 14}" width="12" height="28" rx="3" fill="var(--text)" fill-opacity=".7"/>`).join('')}
  <line x1="80" y1="30" x2="80" y2="156" stroke="var(--muted)" stroke-opacity=".5" stroke-width="1.5" stroke-dasharray="4 4"/>
  <path d="M80 132 h8 v-8" fill="none" stroke="var(--muted)" stroke-width="1.5"/>
  <rect x="67" y="70" width="26" height="48" rx="5" fill="#27313d" stroke="var(--text)" stroke-width="2"/>
  <circle cx="80" cy="75" r="2" fill="#fff"/>
  <path d="M80 68 V18 M80 6 L71 20 H89 Z" stroke="var(--accent)" stroke-width="4" fill="var(--accent)" stroke-linejoin="round"/>
  <text x="96" y="16" font-size="12" font-weight="700" fill="var(--accent)">FRONT</text>
</svg>`;
const tickSvg = '<svg class="g-ill g-small" viewBox="0 0 100 100" role="img" aria-label="Success"><circle cx="50" cy="50" r="44" fill="var(--ok)"/><path d="M28 52 L44 68 L74 34" stroke="#fff" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const crossSvg = '<svg class="g-ill g-small" viewBox="0 0 100 100" role="img" aria-label="Problem"><circle cx="50" cy="50" r="44" fill="var(--bad)"/><path d="M33 33 L67 67 M67 33 L33 67" stroke="#fff" stroke-width="9" fill="none" stroke-linecap="round"/></svg>';
const warnSvg = '<svg class="g-ill g-small" viewBox="0 0 100 100" role="img" aria-label="Warning"><circle cx="50" cy="50" r="44" fill="var(--warn)"/><path d="M50 26 V56 M50 68 V72" stroke="#fff" stroke-width="10" fill="none" stroke-linecap="round"/></svg>';

// api: { isBusy, getState, configure(points), restore(), startRun(), finishRun(), abort(), getCurrentRun(), saveZip(files) }
export function initGuided(api) {
  const $ = (id) => document.getElementById(id);
  const chooser = $('chooser'), root = $('guided'), body = $('gBody'), dots = $('gDots'), foot = $('gFoot');
  let active = false, step = 'antennas', session = loadSession();
  let curCount = 0, flashK = 0, flashTimer = null, lastErr = '', badReason = '', confirmCancel = false, exportMsg = null;
  let verdict = null, finishing = false;
  const save = () => lsSet(SESS_KEY, JSON.stringify(session));
  const N = () => session.n || 1;
  // World up during the runs (mean of the runs), else when the direction was set, else flat.
  const runsUp = () => {
    const ups = session.runs.map((r) => r.up).filter(okV3);
    if (!ups.length) return okV3(session.fwdUp) ? session.fwdUp : VD.FLAT_UP;
    return [0, 1, 2].map((i) => ups.reduce((t, u) => t + u[i], 0) / ups.length);
  };
  const vehicle = () => ({ fwd: session.fwd, up: runsUp() });
  const heading = () => { const d = okV3(session.fwd) ? VD.devToDial(session.fwd, VD.rowsFromUp(runsUp())) : 0; return Number.isFinite(d) ? d : 0; };
  let ft = null, senseMsg = '', senseT0 = 0, dialDeg = 0, dialUp = VD.FLAT_UP, liveUp = null, pointed = null, sense = null, tracker = null, pointMsg = '';
  const attemptSteps = ['seat', 'calib', 'move', 'bad'];

  // ---- screens
  function dotsHtml() {
    const done = session.runs.length;
    const K = Math.max(1, done + (step === 'done' || step === 'giveup' ? 0 : 1));
    const items = [{ label: 'Setup', st: session.n && okV3(session.fwd) ? 'done' : 'cur' }];
    for (let i = 1; i <= K; i++) items.push({ label: `Run ${i}`, st: i <= done ? 'done' : i === done + 1 && attemptSteps.includes(step) ? 'cur' : '' });
    items.push({ label: 'Done', st: step === 'done' ? 'cur' : '' });
    return items.map((d) => `<li class="${d.st}"><i></i><span>${d.label}</span></li>`).join('');
  }
  const btn = (act, label, cls = 'g-primary') => `<button type="button" class="${cls}" data-g="${act}">${label}</button>`;
  const link = (act, label) => `<button type="button" class="g-link" data-g="${act}">${label}</button>`;

  // Always at the bottom: a way back to the first screen (asks first when runs would be lost).
  function footHtml(busy) {
    if (confirmCancel) {
      return `<div class="g-confirm"><p>Discard your ${session.runs.length} saved run${session.runs.length === 1 ? '' : 's'} and start again?</p>
        <div class="g-row">${btn('cancelYes', 'Yes, start again', 'g-sec danger')}${btn('cancelNo', 'Keep going', 'g-sec')}</div></div>`;
    }
    return link('cancel', 'Start again') + (busy ? '' : link('advanced', 'Switch to Advanced'))
      + (step === 'vehicle' ? link('dialStyle', simpleDial ? 'Show 3D car view' : 'Show simple view') : '');
  }

  function render() {
    dots.innerHTML = dotsHtml();
    const n = N(), run = session.runs.length + 1;
    let h = '', actions = '';
    const busy = step === 'calib' || step === 'move';
    if (step === 'vehicle') {
      if (pointed) { dialUp = pointed.up0; dialDeg = dialHeading(VD.devToDial(pointed.fDev, VD.rowsFromUp(dialUp)) || 0); }
      else {
        dialUp = liveUp || (okV3(session.fwdUp) ? session.fwdUp : VD.FLAT_UP);
        const d = okV3(session.fwd) ? VD.devToDial(session.fwd, VD.rowsFromUp(dialUp)) : 0;
        dialDeg = Number.isFinite(d) ? dialHeading(d) : 0;
        if (!ft) ft = new VD.FrontTracker(VD.dialToDev(dialDeg, VD.rowsFromUp(dialUp)), dialUp);
        else dialUp = ft.up;
      }
      h = `<h2>Which way is the front of the vehicle?</h2><p id="gDialNote">${pointed ? 'Measured from how you turned the phone. Drag the arrow if it looks wrong, then press Next.' : dialNote(dialUp)}</p>
        <div class="g-dial-box">${dialSvg(simpleDial, dialDeg, dialUp)}</div><p id="gSenseMsg" class="g-note">${esc(senseMsg)}</p>`;
      actions = `<div class="g-row">${btn('fwdOk', 'Next')}${btn('point', 'Point the phone instead', 'g-sec')}</div>`;
    } else if (step === 'pointIntro') {
      h = `<div class="g-ill-box">${axleSvg}</div><h2>Point the phone along the vehicle</h2>
        <ol class="g-steps"><li>Seat the phone in its cradle on the INS.</li><li>Press <b>Start</b> and keep it still until it buzzes.</li>
        <li>Lift it out and lay it <b>flat, screen up</b>, top towards the <b>front</b>, square to the axles — on a seat, the floor or the dashboard.</li>
        <li>Let go. It works out the direction by itself.</li></ol>`;
      actions = btn('pointGo', 'Start') + link('pointCancel', 'Back to the dial');
    } else if (step === 'point') {
      const st = tracker ? tracker.state : 'cradle';
      h = st === 'cradle'
        ? `<div class="g-ill-box">${seatSvg}</div><h2>Hold still in the cradle…</h2><p>Reading the cradle position. Keep the phone still until it buzzes.</p>`
        : `<div class="g-ill-box">${axleSvg}</div><h2>Now lay it flat, pointing forward</h2><p>Lift the phone out and lay it <b>flat, screen up</b>, top towards the <b>front of the vehicle</b>, square to the axles. Then let go.</p>`;
      h += `<div class="bar g-bar"><div id="gPointBar" class="g-barfill"></div></div><p id="gPointMsg" class="g-hint">${esc(pointMsg || '\u00a0')}</p>`;
      actions = btn('pointCancel', 'Back to the dial', 'g-sec');
    } else if (step === 'antennas') {
      h = `<div class="g-ill-box">${carSvg(2, 0)}</div><h2>How many GNSS antennas?</h2><p>Count the antennas connected to the INS.</p>`;
      actions = `<div class="g-row">${btn('ant1', '1 antenna')}${btn('ant2', '2 antennas')}</div>` + link('vehicle', `Vehicle front ${miniArrow(heading())} · change`);
    } else if (step === 'seat') {
      h = `<div class="g-ill-box">${seatSvg}</div><h2>Seat the phone in the INS cradle</h2>
        <p>Square to the INS, top of the phone pointing to the INS's forward (X) arrow.</p>
        ${lastErr ? `<p class="g-err">${esc(lastErr)}</p>` : ''}`;
      actions = btn('start', `Start run ${run}`);
    } else if (step === 'calib') {
      h = `<div class="g-ill-box">${seatSvg}</div><h2 id="gCalMsg">Hold still…</h2><p>Keep the phone perfectly still in the cradle.</p>
        <div class="bar g-bar"><div id="gCalBar" class="g-barfill"></div></div>`;
      actions = '';
    } else if (step === 'move') {
      const c = curCount;
      let head, sub = 'Move smoothly. Don\'t pause anywhere else.';
      if (c < n) head = `Move to antenna ${c + 1} and hold still`;
      else if (c === n) head = 'Bring it back to the cradle and hold still';
      else { head = 'Back at the cradle'; sub = 'Stay still. It stops by itself in a moment.'; }
      const target = c < n ? c + 1 : 'cradle';
      h = `<div class="g-chip${flashK ? ' on' : ''}" id="gChip">${flashK ? `✓ ${flashK > n ? 'Back at the cradle' : `Antenna ${flashK} recorded`}` : '&nbsp;'}</div>
        <div class="g-ill-box">${carSvg(n, target, Math.min(c, n))}</div><h2>${head}</h2><p>${sub}</p>
        <div class="bar g-bar"><div id="gMoveBar" class="g-barfill"></div></div><p id="gMoveMsg" class="g-hint">&nbsp;</p>`;
      actions = btn('stop', 'Stop', 'g-sec');
    } else if (step === 'good') {
      h = `<div class="g-ill-box">${tickSvg}</div><h2>Run ${session.runs.length} ✓</h2><p>${session.runs.length === 1 ? 'This run alone can\'t confirm the accuracy — one more run to check it.' : 'The runs don\'t agree closely enough yet — one more run to settle it.'}</p>`;
      actions = btn('next', 'Next run');
    } else if (step === 'more') {
      h = `<div class="g-ill-box">${tickSvg}</div><h2>Run ${session.runs.length} ✓</h2><p><b>Nearly there</b> — one more run to tighten it up.</p>`;
      actions = btn('next', 'Next run');
    } else if (step === 'bad') {
      h = `<div class="g-ill-box">${crossSvg}</div><h2>That run didn't work — let's redo it</h2><p>${esc(badReason)}</p>`;
      actions = btn('retry', 'Try again');
    } else if (step === 'giveup') {
      h = `<div class="g-ill-box">${warnSvg}</div><h2>Not as tight as we'd like</h2>
        <p>After ${session.runs.length} runs the accuracy is about <b>±${Math.round(verdict.worstMm)} mm</b>, worse than the ${verdict.limitMm} mm target. You can save it as it is, or start again.</p>`;
      actions = `<div class="g-row">${btn('exportAnyway', 'Export anyway')}${btn('again', 'Start again', 'g-sec')}</div>`;
    } else if (step === 'done') {
      h = `<div class="g-ill-box">${tickSvg}</div><h2>All done</h2>${doneHtml()}`;
      actions = btn('again', 'Measure another vehicle') + `<div class="g-row">${btn('save', 'Save again', 'g-sec')}${btn('confirm', 'Confirm with another run', 'g-sec')}</div>`;
    }
    body.innerHTML = `<div class="g-main">${h}</div><div class="g-actions">${actions}</div>`;
    foot.innerHTML = footHtml(busy);
    if (step === 'move') updateMove(lastState);
    if (step === 'vehicle') wireDial();
  }

  let lastDragT = 0;
  window.addEventListener('pointerup', () => { dragging = false; });
  let dragging = false, simpleDial = lsGet(DIAL_KEY) === 'simple';
  const dialNote = (up) => (simpleDial ? simpleNote(up) : carNote(up));
  function redrawDial() { const g = $('gScene'); if (g) g.innerHTML = scene(simpleDial, dialUp, dialDeg); }
  function wireDial() {
    const svg = $('gDial');
    if (!svg) return;
    const set = (deg) => {
      const h = dialHeading(deg);
      if (h === dialDeg) return;
      if (h % 90 === 0) { try { navigator.vibrate?.(15); } catch { /* optional */ } }
      dialDeg = h; ft?.setDial(h); redrawDial();
    };
    const fromPointer = (e) => {
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      const d = simpleDial ? VD.simpleDialPick(q.x, q.y) : VD.dialPick(dialUp, q.x, q.y);
      if (Number.isFinite(d)) set(d);
    };
    // While a finger is on the dial the sensors don't move the picture. Any way the touch can end clears that,
    // and so does a second without movement, so the picture can never get stuck ignoring the phone.
    svg.addEventListener('pointerdown', (e) => { dragging = true; lastDragT = performance.now(); try { svg.setPointerCapture(e.pointerId); } catch { /* */ } fromPointer(e); });
    const end = () => { dragging = false; };
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) svg.addEventListener(ev, end);
    svg.addEventListener('pointermove', (e) => { if (dragging) { lastDragT = performance.now(); fromPointer(e); } });
    svg.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (d) { e.preventDefault(); const w = (((dialDeg + d * (e.shiftKey ? 15 : 1)) + 180) % 360 + 360) % 360 - 180; dialDeg = w === -180 ? 180 : w; ft?.setDial(dialDeg); redrawDial(); }
    });
  }

  function doneHtml() {
    const sum = verdict.sum;
    let ex;
    try { ex = guidedExport(sum, vehicle()); } catch (e) { return `<p class="g-err">${esc(e.message)}</p><p>${link('vehicle', 'Set the vehicle direction')}</p>`; }
    let h = '<ul class="g-ants">';
    ex.pts.forEach((p, i) => { h += `<li><b>Antenna ${i + 1}:</b> ${esc(describePoint(p, Math.max(...ex.acc[i]), ex.deg))}</li>`; });
    h += '</ul>';
    h += `<p class="g-note">Vehicle front ${miniArrow(ex.deg)}${ex.mount === 'side' ? ' · INS on its side' : ''} ${link('vehicle', 'change')}</p>`;
    if (ex.built.separationM != null) h += `<p class="g-sep">Antenna separation: <b>${ex.built.separationM.toFixed(3)} m</b> — check with a tape measure for NAVconfig.</p>`;
    if (verdict.status === 'done' && verdict.basis === 'estimate') h += `<p class="g-note">${verdict.runs === 1 ? 'Accuracy estimated from this run\'s loop closure.' : `Two runs agree within ${AGREE_MM} mm.`}</p>`;
    if (verdict.status !== 'done') h += `<p class="g-err">Accuracy is only about ±${Math.round(verdict.worstMm)} mm.</p>`;
    if (exportMsg) h += exportMsg.ok ? `<p class="g-saved">Saved mobile.zip ✓${exportMsg.path ? `<small>${esc(exportMsg.path)}</small>` : ''}</p>` : `<p class="g-err">${esc(exportMsg.error)}</p>`;
    return h;
  }

  let lastState = { count: 0, progress: 0, stillFor: 0, moved: false, still: false };
  function updateMove(s) {
    const bar = $('gMoveBar'), msg = $('gMoveMsg');
    if (!bar) return;
    const n = N();
    let p = s.progress;
    if (curCount > n) p = Math.min(1, s.stillFor / AUTO_STOP_STILL_S);
    bar.style.width = (p * 100).toFixed(0) + '%';
    msg.textContent = curCount > n ? 'Stay still…' : s.moved && s.still ? 'Hold still…' : '\u00a0';
  }

  function go(next) {
    const was = step;
    step = next; confirmCancel = false;
    if (next !== 'move') { curCount = 0; flashK = 0; }
    if (next === 'vehicle' && !['point', 'pointIntro', 'vehicle'].includes(was)) pointed = null;
    if (next !== 'vehicle' || was !== 'vehicle') ft = null;
    if (['vehicle', 'point', 'pointIntro'].includes(next)) startSense(); else stopSense();
    render();
  }

  // ---- live gravity (dial picture) and the "point the phone" tracker; stopped before any run starts
  let senseBuf = [], senseTimer = null;
  async function startSense() {
    if (sense) return;
    const cap = new Capture({ onSample: onSense, onError: () => stopSense() });
    sense = cap; senseBuf = []; senseT0 = performance.now(); senseMsg = '';
    try { await cap.start(); } catch {
      if (sense === cap) sense = null;
      if (step === 'point') { pointMsg = 'Couldn\'t read the motion sensors — use the dial instead.'; const m = $('gPointMsg'); if (m) m.textContent = pointMsg; }
      senseMsg = 'Motion sensors not available, so the picture won\'t follow the phone.'; const sm = $('gSenseMsg'); if (sm) sm.textContent = senseMsg;
      return;
    }
    if (sense !== cap) { cap.stop(); return; }
    senseTimer = setInterval(senseTick, 100);
  }
  function stopSense() {
    clearInterval(senseTimer); senseTimer = null;
    if (sense) { try { sense.stop(); } catch { /* ignore */ } sense = null; }
  }
  function onSense(s) {
    senseBuf.push(s);
    while (senseBuf.length && senseBuf[0].t < s.t - 0.6) senseBuf.shift();
    if (step === 'vehicle' && ft && !pointed) ft.add(s);
    if (step === 'point' && tracker) {
      const before = tracker.state;
      tracker.add(s);
      if (tracker.error !== pointMsg) { pointMsg = tracker.error; const m = $('gPointMsg'); if (m) m.textContent = pointMsg || '\u00a0'; }
      if (tracker.state !== before) {
        try { navigator.vibrate?.(60); } catch { /* optional */ }
        if (tracker.state === 'done') { pointed = tracker.result; tracker = null; go('vehicle'); } else render();
      }
    }
  }
  function senseTick() {
    if (step === 'point') {
      const bar = $('gPointBar');
      if (bar && tracker) bar.style.width = (tracker.state === 'cradle' ? Math.min(1, stillFrac()) * 100 : tracker.moved ? 100 : 0).toFixed(0) + '%';
      return;
    }
    if (dragging && performance.now() - lastDragT > 1000) dragging = false;
    if (step === 'vehicle' && !pointed) {
      const live = ft && ft.n > 0, msg = live ? 'Motion sensors live — the picture follows the phone\'s tilt.' : performance.now() - senseT0 > 2500 ? 'No motion sensor readings yet, so the picture won\'t follow the phone.' : '';
      if (msg !== senseMsg && !(senseMsg && !sense)) { senseMsg = msg; const sm = $('gSenseMsg'); if (sm) sm.textContent = msg; }
    }
    if (step !== 'vehicle' || pointed || dragging || !ft || !ft.n) return;
    // the picture follows the phone's tilt (smoothed gravity); the arrow stays where you put it on the screen
    const up = ft.up;
    liveUp = up;
    const tilt = Math.acos(Math.min(1, up[0] * dialUp[0] + up[1] * dialUp[1] + up[2] * dialUp[2])) * 180 / Math.PI;
    if (tilt < 1.5) return;
    const kindChanged = VD.mountKind(up) !== VD.mountKind(dialUp);
    dialUp = up;
    redrawDial();
    const note = $('gDialNote');
    if (note && kindChanged) note.innerHTML = dialNote(dialUp);
  }
  const stillFrac = () => { const w = senseBuf.filter((q) => q.t >= senseBuf[senseBuf.length - 1].t - 1); return w.length > 5 && w[w.length - 1].t - w[0].t > 0.5 ? (w[w.length - 1].t - w[0].t) : 0; };

  // ---- flow
  async function startRun() {
    lastErr = '';
    api.configure(N());
    curCount = 0; flashK = 0; lastState = { count: 0, progress: 0, stillFor: 0 };
    go('calib');
    await api.startRun();
  }

  function finish() {
    if (api.getState() !== 'recording') return;
    finishing = true;
    try { api.finishRun(); } finally { finishing = false; }
    window.scrollTo(0, 0); // the Advanced result scrolls the page behind the overlay
    const run = api.getCurrentRun();
    let problem = runProblem(run, N());
    if (problem && !run && lastErr) problem = lastErr;
    if (problem) { badReason = problem; go('bad'); return; }
    session.runs.push({ id: session.nextId++, time: Date.now(), points: run.values.points, baselines: run.values.baselines, quality: run.quality, gapMm: run.loopGapMm, up: run.up || null });
    save();
    verdict = guidedVerdict(session.runs);
    if (verdict.status === 'done') enterDone(true);
    else if (verdict.status === 'more' && session.runs.length < MIN_RUNS) go('good');
    else if (verdict.status === 'giveup') go('giveup');
    else go('more');
  }

  function doExport() {
    try { exportMsg = api.saveZip(guidedExport(verdict.sum, vehicle()).built.files); }
    catch (e) { exportMsg = { ok: false, error: 'Could not build the config files: ' + (e.message || e) }; }
  }
  function enterDone(auto) {
    exportMsg = null;
    if (auto) doExport();
    go('done');
  }

  function resetAll() { session = blank(); save(); lastErr = ''; tracker = null; pointed = null; pointMsg = ''; verdict = null; go('vehicle'); }

  root.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-g]')?.dataset.g;
    if (!act) return;
    if (act === 'fwdOk') {
      dialDeg = dialHeading(dialDeg);
      session.fwd = VD.dialToDev(dialDeg, VD.rowsFromUp(dialUp)).map((v) => Math.round(v * 1e5) / 1e5);
      session.fwdUp = dialUp.map((v) => Math.round(v * 1e5) / 1e5);
      pointed = null; save();
      if (!session.n) go('antennas');
      else if (session.runs.length) { verdict = guidedVerdict(session.runs); if (verdict.status === 'done') enterDone(true); else go(verdict.status === 'giveup' ? 'giveup' : 'seat'); }
      else go('seat');
    }
    else if (act === 'vehicle') go('vehicle');
    else if (act === 'dialStyle') { simpleDial = !simpleDial; lsSet(DIAL_KEY, simpleDial ? 'simple' : '3d'); render(); }
    else if (act === 'point') { tracker = null; pointMsg = ''; go('pointIntro'); }
    else if (act === 'pointGo') { tracker = new VD.PointTracker(); pointMsg = ''; pointed = null; go('point'); }
    else if (act === 'pointCancel') { tracker = null; go('vehicle'); }
    else if (act === 'ant1' || act === 'ant2') { session = { ...blank(session.fwd, session.fwdUp), n: act === 'ant1' ? 1 : 2 }; save(); go('seat'); }
    else if (act === 'start') await startRun();
    else if (act === 'stop') finish();
    else if (act === 'next' || act === 'retry' || act === 'confirm') go('seat');
    else if (act === 'cancel') { if (session.runs.length) { confirmCancel = true; render(); } else cancelNow(); }
    else if (act === 'cancelNo') { confirmCancel = false; render(); }
    else if (act === 'cancelYes') cancelNow();
    else if (act === 'again') resetAll();
    else if (act === 'exportAnyway') enterDone(true);
    else if (act === 'save') { doExport(); render(); }
    else if (act === 'advanced') setMode('advanced');
  });
  function cancelNow() {
    if (api.getState() === 'calibrating' || api.getState() === 'recording' || api.getState() === 'starting') api.abort();
    resetAll();
  }

  // ---- hooks called from app.js while a run is active
  const hooks = {
    get active() { return active; },
    onError(msg) {
      lastErr = msg;
      if (active && !finishing && (step === 'calib' || step === 'move')) go('seat');
    },
    onCalib(progress, msg) {
      if (!active || step !== 'calib') return;
      const bar = $('gCalBar'), m = $('gCalMsg');
      if (bar) bar.style.width = (progress * 100).toFixed(0) + '%';
      if (m) m.textContent = msg;
    },
    onRecording() { if (active && step === 'calib') { curCount = 0; flashK = 0; lastState = { count: 0, progress: 0, stillFor: 0 }; go('move'); } },
    onCheckpoint(s) {
      if (!active || step !== 'move') return;
      lastState = s;
      if (s.count !== curCount) {
        curCount = s.count; flashK = s.count;
        if (s.registered) { try { navigator.vibrate?.(150); } catch { /* optional */ } }
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { flashK = 0; $('gChip')?.classList.remove('on'); }, 1800);
        render();
      } else updateMove(s);
      if (autoStopReady(s, N())) finish();
    },
  };

  // ---- UI mode (chooser / guided / advanced)
  // The update banner (update.js, Android app) lives in the Advanced page; show it on whichever screen is up.
  const upBox = $('update'), upHome = upBox?.parentNode, upNext = upBox?.nextSibling;
  function placeUpdate() {
    if (!upBox) return;
    const host = !root.hidden ? root.querySelector('.g-wrap') : !chooser.hidden ? chooser.querySelector('.g-wrap') : null;
    if (host) host.prepend(upBox); else upHome.insertBefore(upBox, upNext);
  }
  function setMode(mode, save = true) {
    if (save) lsSet(UI_KEY, mode);
    chooser.hidden = true;
    active = mode === 'guided';
    root.hidden = !active;
    document.body.classList.toggle('g-open', active || !chooser.hidden);
    $('toGuided').hidden = active;
    if (active) {
      session = loadSession();
      lastErr = '';
      if (!okV3(session.fwd)) step = 'vehicle';
      else if (session.n && session.runs.length) {
        verdict = guidedVerdict(session.runs);
        if (verdict.status === 'done') { exportMsg = null; step = 'done'; }
        else if (verdict.status === 'giveup') step = 'giveup';
        else step = 'seat';
      } else step = session.n ? 'seat' : 'antennas';
      confirmCancel = false; curCount = 0; flashK = 0; pointed = null; tracker = null;
      if (step === 'vehicle') startSense(); else stopSense();
      render();
    } else {
      stopSense();
      api.restore();
    }
    placeUpdate();
  }
  $('toGuided').addEventListener('click', () => { if (!api.isBusy()) setMode('guided'); });
  chooser.addEventListener('click', (e) => {
    const m = e.target.closest('[data-ui]')?.dataset.ui;
    if (m) setMode(m);
  });

  const saved = lsGet(UI_KEY);
  if (saved === 'guided' || saved === 'advanced') setMode(saved, false);
  else { chooser.hidden = false; document.body.classList.add('g-open'); $('toGuided').hidden = false; placeUpdate(); }
  return hooks;
}
