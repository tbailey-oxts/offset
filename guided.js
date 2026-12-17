// Guided setup: a step-by-step walkthrough on top of the same capture and processing as Advanced.
// The pure decisions (run problems, completion rule, auto-stop, wording) are exported so they can be tested;
// initGuided() wires the screens to app.js through a small `api` object.
const V = new URL(import.meta.url).searchParams.get('v') || Date.now();
const { summarize } = await import(`./session.js?v=${V}`);
const { buildOxtsFiles } = await import(`./oxtsexport.js?v=${V}`);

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
export const SNAP_DEG = 6; // the dial clicks to a square direction within this
// Finger angle on the dial (0 = top of the phone, clockwise) -> heading: whole degrees, -179..180, square when close.
export function dialHeading(deg) {
  let h = Math.round(deg);
  const sq = Math.round(h / 90) * 90;
  if (Math.abs(h - sq) <= SNAP_DEG) h = sq;
  h = ((h + 180) % 360 + 360) % 360 - 180;
  return h === -180 ? 180 : h;
}
// .vaa heading accuracy: a square mount is usually exact; a dial estimate is not.
export const headingAccDeg = (h) => (h % 90 === 0 ? 5 : 10);

// Offset point (INS axes: x right, y forward, z up) -> the vehicle's own axes, given the vehicle heading in INS axes.
export function toVehicle(p, headingDeg = 0) {
  const r = headingDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const X = p[1], Y = p[0]; // INS forward, INS right
  const round = (v) => Math.round(v * 1e6) / 1e6;
  return [round(-X * s + Y * c), round(X * c + Y * s), p[2]];
}

const m2 = (mm) => (Math.abs(mm) / 1000).toFixed(2);
// One antenna in plain words, relative to the INS along the vehicle's axes. p: [x right, y forward, z up] mm in INS axes;
// accMm: worst-axis accuracy; headingDeg: the vehicle's heading in INS axes (VEHICLE_FWD).
export function describePoint(p, accMm, headingDeg = 0) {
  const [x, y, z] = toVehicle(p, headingDeg);
  return `${m2(y)} m ${y >= 0 ? 'ahead' : 'behind'} · ${m2(x)} m ${x >= 0 ? 'right' : 'left'} · ${m2(z)} m ${z >= 0 ? 'up' : 'down'}`
    + (Number.isFinite(accMm) ? ` (±${Math.round(accMm)} mm)` : '');
}

// Files for the export from a verdict: primary = antenna 1, secondary = antenna 2 when measured.
export function guidedExport(sum, headingDeg = 0) {
  const pts = sum.points.map((ax) => ax.map((s) => s.mean));
  const acc = sum.points.map((ax) => ax.map((s) => s.suggested));
  return { pts, acc, built: buildOxtsFiles({ primary: pts[0], primaryAccMm: acc[0], secondary: pts[1] || null, vehicleHeadingDeg: headingDeg, vehicleHeadingAccDeg: headingAccDeg(headingDeg) }) };
}

// ---------------------------------------------------------------- UI
const UI_KEY = 'offsetUiMode';
const SESS_KEY = 'offsetGuidedSession';
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

const blank = (fwd = null) => ({ n: 0, fwd, runs: [], nextId: 1 });
function loadSession() {
  try {
    const o = JSON.parse(lsGet(SESS_KEY));
    const okPt = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
    const fwd = !o ? null : Number.isFinite(o.fwd) ? o.fwd : o.fwd in VEHICLE_FWD ? VEHICLE_FWD[o.fwd] : null;
    if (!o || (o.n !== 1 && o.n !== 2) || !Array.isArray(o.runs)) return blank(fwd);
    const runs = o.runs.filter((r) => r && Number.isFinite(r.id) && Array.isArray(r.points) && r.points.length === o.n && r.points.every(okPt))
      .map((r) => ({ id: r.id, time: +r.time || 0, points: r.points, baselines: Array.isArray(r.baselines) ? r.baselines : [], quality: String(r.quality || ''), gapMm: Number.isFinite(r.gapMm) ? r.gapMm : null }));
    return { n: o.n, fwd, runs, nextId: Math.max(+o.nextId || 1, ...runs.map((r) => r.id + 1), 1) };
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
// The dial: the phone in the middle (top = notch), an arrow to the rim the user drags round.
const dialSvg = (deg) => `<svg id="gDial" class="g-dial" viewBox="0 0 300 300" role="slider" aria-label="Direction of the front of the vehicle" tabindex="0">
  <circle cx="150" cy="150" r="124" fill="var(--canvas)" stroke="var(--grid)" stroke-width="3"/>
  ${[0, 90, 180, 270].map((a) => `<line x1="150" y1="30" x2="150" y2="42" stroke="var(--muted)" stroke-width="3" transform="rotate(${a} 150 150)"/>`).join('')}
  <rect x="124" y="104" width="52" height="92" rx="9" fill="var(--panel)" stroke="var(--text)" stroke-width="3"/>
  <rect x="141" y="110" width="18" height="5" rx="2.5" fill="var(--text)"/>
  <g id="gDialArrow" transform="rotate(${deg} 150 150)">
    <line x1="150" y1="150" x2="150" y2="58" stroke="var(--accent)" stroke-width="7" stroke-linecap="round"/>
    <path d="M150 22 L170 52 H130 Z" fill="var(--accent)"/>
    <circle cx="150" cy="150" r="9" fill="var(--accent)"/>
  </g>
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
  const heading = () => (Number.isFinite(session.fwd) ? session.fwd : 0);
  let dialDeg = 0;
  const attemptSteps = ['seat', 'calib', 'move', 'bad'];

  // ---- screens
  function dotsHtml() {
    const done = session.runs.length;
    const K = Math.max(1, done + (step === 'done' || step === 'giveup' ? 0 : 1));
    const items = [{ label: 'Setup', st: session.n && Number.isFinite(session.fwd) ? 'done' : 'cur' }];
    for (let i = 1; i <= K; i++) items.push({ label: `Run ${i}`, st: i <= done ? 'done' : i === done + 1 && attemptSteps.includes(step) ? 'cur' : '' });
    items.push({ label: 'Done', st: step === 'done' ? 'cur' : '' });
    return items.map((d) => `<li class="${d.st}"><i></i><span>${d.label}</span></li>`).join('');
  }
  const btn = (act, label, cls = 'g-primary') => `<button type="button" class="${cls}" data-g="${act}">${label}</button>`;
  const link = (act, label) => `<button type="button" class="g-link" data-g="${act}">${label}</button>`;

  function cancelHtml() {
    if (!confirmCancel) return link('cancel', 'Cancel');
    return `<div class="g-confirm"><p>Discard your ${session.runs.length} saved run${session.runs.length === 1 ? '' : 's'} and start again?</p>
      <div class="g-row">${btn('cancelYes', 'Yes, start again', 'g-sec danger')}${btn('cancelNo', 'Keep going', 'g-sec')}</div></div>`;
  }

  function render() {
    dots.innerHTML = dotsHtml();
    const n = N(), run = session.runs.length + 1;
    let h = '', actions = '';
    const busy = step === 'calib' || step === 'move';
    if (step === 'vehicle') {
      dialDeg = heading();
      h = `<h2>Which way is the front of the vehicle?</h2><p>With the phone in its cradle on the INS, drag the arrow to point at the <b>front of the vehicle</b>. Roughly is fine.</p>
        <div class="g-dial-box">${dialSvg(dialDeg)}</div>`;
      actions = btn('fwdOk', 'Next');
    } else if (step === 'antennas') {
      h = `<div class="g-ill-box">${carSvg(2, 0)}</div><h2>How many GNSS antennas?</h2><p>Count the antennas connected to the INS.</p>`;
      actions = `<div class="g-row">${btn('ant1', '1 antenna')}${btn('ant2', '2 antennas')}</div>` + link('vehicle', `Vehicle front ${miniArrow(heading())} · change`);
    } else if (step === 'seat') {
      h = `<div class="g-ill-box">${seatSvg}</div><h2>Seat the phone in the INS cradle</h2>
        <p>Square to the INS, screen up, top of the phone pointing to the INS's forward (X) arrow.</p>
        ${lastErr ? `<p class="g-err">${esc(lastErr)}</p>` : ''}`;
      actions = btn('start', `Start run ${run}`) + cancelHtml();
    } else if (step === 'calib') {
      h = `<div class="g-ill-box">${seatSvg}</div><h2 id="gCalMsg">Hold still…</h2><p>Keep the phone perfectly still in the cradle.</p>
        <div class="bar g-bar"><div id="gCalBar" class="g-barfill"></div></div>`;
      actions = cancelHtml();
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
      actions = btn('stop', 'Stop', 'g-sec') + cancelHtml();
    } else if (step === 'good') {
      h = `<div class="g-ill-box">${tickSvg}</div><h2>Run ${session.runs.length} ✓</h2><p>${session.runs.length === 1 ? 'This run alone can\'t confirm the accuracy — one more run to check it.' : 'The runs don\'t agree closely enough yet — one more run to settle it.'}</p>`;
      actions = btn('next', 'Next run');
    } else if (step === 'more') {
      h = `<div class="g-ill-box">${tickSvg}</div><h2>Run ${session.runs.length} ✓</h2><p><b>Nearly there</b> — one more run to tighten it up.</p>`;
      actions = btn('next', 'Next run');
    } else if (step === 'bad') {
      h = `<div class="g-ill-box">${crossSvg}</div><h2>That run didn't work — let's redo it</h2><p>${esc(badReason)}</p>`;
      actions = btn('retry', 'Try again') + cancelHtml();
    } else if (step === 'giveup') {
      h = `<div class="g-ill-box">${warnSvg}</div><h2>Not as tight as we'd like</h2>
        <p>After ${session.runs.length} runs the accuracy is about <b>±${Math.round(verdict.worstMm)} mm</b>, worse than the ${verdict.limitMm} mm target. You can save it as it is, or start again.</p>`;
      actions = `<div class="g-row">${btn('exportAnyway', 'Export anyway')}${btn('again', 'Start again', 'g-sec')}</div>`;
    } else if (step === 'done') {
      h = `<div class="g-ill-box">${tickSvg}</div><h2>All done</h2>${doneHtml()}`;
      actions = btn('again', 'Measure another vehicle') + `<div class="g-row">${btn('save', 'Save again', 'g-sec')}${btn('confirm', 'Confirm with another run', 'g-sec')}</div>`;
    }
    body.innerHTML = `<div class="g-main">${h}</div><div class="g-actions">${actions}</div>`;
    foot.innerHTML = busy ? '' : link('advanced', 'Switch to Advanced');
    if (step === 'move') updateMove(lastState);
    if (step === 'vehicle') wireDial();
  }

  function wireDial() {
    const svg = $('gDial'), arrow = $('gDialArrow');
    if (!svg) return;
    const set = (deg) => {
      const h = dialHeading(deg);
      if (h % 90 === 0 && h !== dialDeg) { try { navigator.vibrate?.(15); } catch { /* optional */ } }
      dialDeg = h; arrow.setAttribute('transform', `rotate(${h} 150 150)`);
    };
    const fromPointer = (e) => {
      const r = svg.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      if (Math.hypot(dx, dy) > 8) set(Math.atan2(dx, -dy) * 180 / Math.PI);
    };
    svg.addEventListener('pointerdown', (e) => { svg.setPointerCapture(e.pointerId); fromPointer(e); });
    svg.addEventListener('pointermove', (e) => { if (svg.hasPointerCapture(e.pointerId)) fromPointer(e); });
    svg.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (d) { e.preventDefault(); const w = (((dialDeg + d * (e.shiftKey ? 15 : 1)) + 180) % 360 + 360) % 360 - 180; dialDeg = w === -180 ? 180 : w; arrow.setAttribute('transform', `rotate(${dialDeg} 150 150)`); }
    });
  }

  function doneHtml() {
    const sum = verdict.sum, ex = guidedExport(sum, heading());
    let h = '<ul class="g-ants">';
    ex.pts.forEach((p, i) => { h += `<li><b>Antenna ${i + 1}:</b> ${esc(describePoint(p, Math.max(...ex.acc[i]), heading()))}</li>`; });
    h += '</ul>';
    h += `<p class="g-note">Vehicle front ${miniArrow(heading())} ${link('vehicle', 'change')}</p>`;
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

  function go(next) { step = next; confirmCancel = false; if (next !== 'move') { curCount = 0; flashK = 0; } render(); }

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
    session.runs.push({ id: session.nextId++, time: Date.now(), points: run.values.points, baselines: run.values.baselines, quality: run.quality, gapMm: run.loopGapMm });
    save();
    verdict = guidedVerdict(session.runs);
    if (verdict.status === 'done') enterDone(true);
    else if (verdict.status === 'more' && session.runs.length < MIN_RUNS) go('good');
    else if (verdict.status === 'giveup') go('giveup');
    else go('more');
  }

  function doExport() {
    try { exportMsg = api.saveZip(guidedExport(verdict.sum, heading()).built.files); }
    catch (e) { exportMsg = { ok: false, error: 'Could not build the config files: ' + (e.message || e) }; }
  }
  function enterDone(auto) {
    exportMsg = null;
    if (auto) doExport();
    go('done');
  }

  function resetAll() { session = blank(); save(); lastErr = ''; go('vehicle'); }

  root.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-g]')?.dataset.g;
    if (!act) return;
    if (act === 'fwdOk') {
      session.fwd = dialHeading(dialDeg); save();
      if (!session.n) go('antennas');
      else if (session.runs.length) { verdict = guidedVerdict(session.runs); if (verdict.status === 'done') enterDone(true); else go(verdict.status === 'giveup' ? 'giveup' : 'seat'); }
      else go('seat');
    }
    else if (act === 'vehicle') go('vehicle');
    else if (act === 'ant1' || act === 'ant2') { session = { ...blank(session.fwd), n: act === 'ant1' ? 1 : 2 }; save(); go('seat'); }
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
      if (!Number.isFinite(session.fwd)) step = 'vehicle';
      else if (session.n && session.runs.length) {
        verdict = guidedVerdict(session.runs);
        if (verdict.status === 'done') { exportMsg = null; step = 'done'; }
        else if (verdict.status === 'giveup') step = 'giveup';
        else step = 'seat';
      } else step = session.n ? 'seat' : 'antennas';
      confirmCancel = false; curCount = 0; flashK = 0;
      render();
    } else {
      api.restore();
    }
  }
  $('toGuided').addEventListener('click', () => { if (!api.isBusy()) setMode('guided'); });
  chooser.addEventListener('click', (e) => {
    const m = e.target.closest('[data-ui]')?.dataset.ui;
    if (m) setMode(m);
  });

  const saved = lsGet(UI_KEY);
  if (saved === 'guided' || saved === 'advanced') setMode(saved, false);
  else { chooser.hidden = false; document.body.classList.add('g-open'); $('toGuided').hidden = false; }
  return hooks;
}
