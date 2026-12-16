// Live hold detection shared by the app and the tests.
import { calibrate, windowIsStill, STILL_WINDOW_S, CHECKPOINT_HOLD_S } from './processing.js';

export const CP_EVAL_S = 0.05; // checkpoint stillness evaluated at ~20 Hz

export function lastWindow(samples, seconds) {
  const tEnd = samples[samples.length - 1].t;
  let i = samples.length - 1;
  while (i > 0 && samples[i - 1].t >= tEnd - seconds) i--;
  return samples.slice(i);
}

// Live checkpoint detection. Drive with update(recSamples, nowT) (nowT = seconds on the sample clock).
// A checkpoint registers once the phone has moved and then stayed continuously still for CHECKPOINT_HOLD_S.
export class CheckpointTracker {
  constructor(calSamples) { this.cal = calibrate(calSamples); this.reset(); }
  reset() {
    this.count = 0; this.moved = false; // recording starts right after a still calibration hold
    this.stillSince = null; this.lastEval = -Infinity;
    this.still = false; this.progress = 0; this.registered = false;
    this.runStart = null; // start of the current continuous stillness (whether or not it counts as a hold)
  }
  // Returns { still, moved, progress (0..1), count, registered (true only on the update that registers), stillFor (s) }.
  update(samples, nowT) {
    this.registered = false;
    if (samples.length < 5 || nowT - this.lastEval < CP_EVAL_S) return this.state();
    this.lastEval = nowT;
    this.still = windowIsStill(lastWindow(samples, STILL_WINDOW_S), this.cal);
    if (this.still) { if (this.runStart === null) this.runStart = nowT - STILL_WINDOW_S; } else this.runStart = null;
    if (!this.still) {
      this.moved = true; this.stillSince = null; this.progress = 0;
    } else if (this.moved) {
      // The window being still means stillness began about one window ago.
      if (this.stillSince === null) this.stillSince = nowT - STILL_WINDOW_S;
      this.progress = Math.min(1, (nowT - this.stillSince) / CHECKPOINT_HOLD_S);
      if (this.progress >= 1) {
        this.count++; this.moved = false; this.registered = true; this.stillSince = null; this.progress = 0;
      }
    }
    return this.state();
  }
  state() {
    return { still: this.still, moved: this.moved, progress: this.progress, count: this.count, registered: this.registered,
             stillFor: this.runStart === null ? 0 : this.lastEval - this.runStart };
  }
}
