'use strict';

const { DEFAULT_WEIGHTS, decayAndFactor, studyDay } = require('./scheduler.cjs');

const DAY = 86400000;
const clamp = (v, min, max) => Math.min(Math.max(v, min), max);
const round4 = (v) => +v.toFixed(4);

// Parameter bounds from FSRS-6 specification to keep stability and difficulty well-behaved.
const BOUNDS = [
  [0.01, 100], // w0: initial stability Again
  [0.01, 100], // w1: initial stability Hard
  [0.01, 100], // w2: initial stability Good
  [0.01, 100], // w3: initial stability Easy
  [1.0, 10.0], // w4: initial difficulty
  [0.01, 5.0], // w5: difficulty decay
  [0.01, 5.0], // w6: difficulty delta
  [0.001, 0.75], // w7: mean reversion
  [0.0, 4.5], // w8: stability growth exponent
  [0.0, 0.8], // w9: stability damping
  [0.01, 3.5], // w10: retrievability factor
  [0.01, 5.0], // w11: forget stability base
  [0.001, 0.5], // w12: forget difficulty exp
  [0.001, 0.9], // w13: forget stability exp
  [0.0, 4.0], // w14: forget retrievability exp
  [0.1, 1.0], // w15: hard penalty
  [1.0, 6.0], // w16: easy bonus
  [0.0, 2.0], // w17: short-term stability scale
  [0.0, 2.0], // w18: short-term offset
  [0.0, 0.8], // w19: short-term damping
  [0.08, 0.8], // w20: power-law decay (-DECAY)
];

// High-leverage subset of FSRS-6 weights for fast coordinate descent.
const TUNABLE_INDICES = [0, 1, 2, 3, 4, 6, 8, 9, 10, 11, 14, 15, 16, 20];

function ordinalDay(ms, dayStart) {
  const key = studyDay(ms, dayStart);
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY;
}

/** Group raw review rows into chronological per-proposition histories. */
function buildHistories(reviews, dayStart = 4) {
  const byProp = new Map();
  for (const row of reviews || []) {
    if (!row || typeof row.propositionId !== 'string') continue;
    if (!Number.isInteger(row.rating) || row.rating < 1 || row.rating > 4) continue;
    if (!Number.isFinite(row.at)) continue;
    let list = byProp.get(row.propositionId);
    if (!list) {
      list = [];
      byProp.set(row.propositionId, list);
    }
    list.push({ rating: row.rating, at: row.at, day: ordinalDay(row.at, dayStart) });
  }
  for (const list of byProp.values()) {
    list.sort((a, b) => a.at - b.at);
  }
  return [...byProp.values()];
}

/** Evaluate binary cross-entropy log-loss, RMSE, and L2-regularized objective. */
function evaluateWeights(histories, w, l2Lambda = 0.01) {
  const { decay, factor } = decayAndFactor(w);
  let n = 0;
  let logLossSum = 0;
  let sqErrSum = 0;

  for (const history of histories) {
    let s = 0;
    let d = 0;
    let lastDay = null;
    for (let i = 0; i < history.length; i++) {
      const { rating, day } = history[i];
      if (i === 0) {
        s = Math.max(w[rating - 1], 0.1);
        d = clamp(w[4] - Math.exp((rating - 1) * w[5]) + 1, 1, 10);
        lastDay = day;
        continue;
      }
      const elapsed = Math.max(0, day - lastDay);
      if (elapsed > 0 && s > 0) {
        const r = clamp(Math.pow(1 + (factor * elapsed) / s, decay), 1e-6, 1 - 1e-6);
        const y = rating > 1 ? 1 : 0;
        logLossSum += -(y * Math.log(r) + (1 - y) * Math.log(1 - r));
        sqErrSum += (y - r) * (y - r);
        n++;
        // Update stability for inter-day review
        if (rating === 1) {
          const forgotten = clamp(
            w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]),
            0.001,
            36500,
          );
          s = clamp(s / Math.exp(w[17] * w[18]), 0.001, forgotten);
        } else {
          const hard = rating === 2 ? w[15] : 1;
          const easy = rating === 4 ? w[16] : 1;
          s = clamp(
            s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp((1 - r) * w[10]) - 1) * hard * easy),
            0.001,
            36500,
          );
        }
      } else if (s > 0) {
        // Same-day short-term stability update
        const increase = Math.pow(s, -w[19]) * Math.exp(w[17] * (rating - 3 + w[18]));
        s = clamp(s * (rating >= 3 ? Math.max(increase, 1) : increase), 0.001, 36500);
      }
      const delta = (-w[6] * (rating - 3) * (10 - d)) / 9;
      const initD4 = w[4] - Math.exp(3 * w[5]) + 1;
      d = clamp(w[7] * initD4 + (1 - w[7]) * (d + delta), 1, 10);
      lastDay = day;
    }
  }

  if (n === 0) return { sampleCount: 0, logLoss: 0, rmse: 0, objective: 0 };
  const logLoss = logLossSum / n;
  const rmse = Math.sqrt(sqErrSum / n);
  let reg = 0;
  for (let i = 0; i < w.length; i++) {
    const diff = w[i] - DEFAULT_WEIGHTS[i];
    const scale = Math.max(DEFAULT_WEIGHTS[i] * DEFAULT_WEIGHTS[i], 0.04);
    reg += (diff * diff) / scale;
  }
  return { sampleCount: n, logLoss, rmse, objective: logLoss + l2Lambda * (reg / w.length) };
}

/**
 * Fit personalized FSRS-6 parameters to a learner's review history via
 * bounded coordinate descent with L2 regularization toward the default weights.
 */
function optimizeParameters(reviews, options = {}) {
  const minReviews = Number.isInteger(options.minReviews) && options.minReviews >= 1 ? options.minReviews : 50;
  const dayStart = Number.isInteger(options.dayStart) ? options.dayStart : 4;
  const maxPasses = Number.isInteger(options.maxPasses) && options.maxPasses >= 1 ? options.maxPasses : 4;
  const l2Lambda = typeof options.l2Lambda === 'number' && options.l2Lambda >= 0 ? options.l2Lambda : 0.008;

  const histories = buildHistories(reviews, dayStart);
  const current = [...DEFAULT_WEIGHTS];
  const baseline = evaluateWeights(histories, current, l2Lambda);

  if (baseline.sampleCount < minReviews) {
    return {
      ok: false,
      improved: false,
      sampleCount: baseline.sampleCount,
      minReviews,
      baselineLogLoss: round4(baseline.logLoss),
      optimizedLogLoss: round4(baseline.logLoss),
      baselineRmse: round4(baseline.rmse),
      optimizedRmse: round4(baseline.rmse),
      weights: [...DEFAULT_WEIGHTS],
      message: `Need at least ${minReviews} inter-day review observations to optimize (currently ${baseline.sampleCount}).`,
    };
  }

  let best = baseline;
  const steps = TUNABLE_INDICES.map((idx) => Math.max(Math.abs(current[idx]) * 0.25, 0.05));

  for (let pass = 0; pass < maxPasses; pass++) {
    let anyImproved = false;
    for (let k = 0; k < TUNABLE_INDICES.length; k++) {
      const idx = TUNABLE_INDICES[k];
      const [lo, hi] = BOUNDS[idx];
      const baseVal = current[idx];
      let localBestVal = baseVal;
      let localBest = best;

      for (const dir of [-1, 1]) {
        const candidateVal = clamp(baseVal + dir * steps[k], lo, hi);
        if (Math.abs(candidateVal - baseVal) < 1e-6) continue;
        current[idx] = candidateVal;
        const evalResult = evaluateWeights(histories, current, l2Lambda);
        if (evalResult.objective + 1e-6 < localBest.objective) {
          localBest = evalResult;
          localBestVal = candidateVal;
        }
      }
      current[idx] = localBestVal;
      if (localBest !== best) {
        best = localBest;
        anyImproved = true;
      } else {
        steps[k] *= 0.5;
      }
    }
    if (!anyImproved) {
      for (let k = 0; k < steps.length; k++) steps[k] *= 0.5;
    }
  }

  const weights = current.map(round4);
  const finalEval = evaluateWeights(histories, weights, l2Lambda);
  const improved = finalEval.logLoss + 1e-4 < baseline.logLoss;

  return {
    ok: true,
    improved,
    sampleCount: baseline.sampleCount,
    minReviews,
    baselineLogLoss: round4(baseline.logLoss),
    optimizedLogLoss: round4(improved ? finalEval.logLoss : baseline.logLoss),
    baselineRmse: round4(baseline.rmse),
    optimizedRmse: round4(improved ? finalEval.rmse : baseline.rmse),
    weights: improved ? weights : [...DEFAULT_WEIGHTS],
    message: improved
      ? `Optimized FSRS-6 weights on ${baseline.sampleCount} reviews (log-loss ${round4(baseline.logLoss)} → ${round4(finalEval.logLoss)}).`
      : `Default FSRS-6 weights are already optimal for your ${baseline.sampleCount} reviews.`,
  };
}

module.exports = { optimizeParameters, evaluateWeights, buildHistories };
