/**
 * Metacognitive Calibration Engine (pure, browser-safe).
 *
 * Computes running Brier Score, Expected Calibration Error (ECE),
 * over/under-confidence bias, and per-bucket accuracy curves across all
 * explicitly calibrated select-question answers.
 */

import type { LhMessage } from "./native-messages.ts";

export interface CalibrationSample {
	/** Stated probability in [0, 1] (from 0..100 confidence slider). */
	confidence: number;
	correct: boolean;
	at: number;
}

export interface CalibrationBucket {
	label: string;
	min: number;
	max: number;
	count: number;
	meanConfidence: number;
	accuracy: number;
}

export interface CalibrationProfile {
	sampleCount: number;
	accuracy: number;
	meanConfidence: number;
	/** Positive = overconfident (stated > actual), negative = underconfident. */
	bias: number;
	/** Mean squared error (p - y)^2; 0 = perfect, 0.25 = coin flip. */
	brierScore: number;
	/** Weighted average |accuracy - confidence| across buckets. */
	ece: number;
	buckets: CalibrationBucket[];
	summary: string;
}

/** Extract explicitly calibrated samples from saved chat transcripts.
 *  Skips `dontKnow` and explicitly untouched default-50% sliders (`confidenceTouched === false`). */
export function extractCalibrationSamples(messages: readonly LhMessage[]): CalibrationSample[] {
	const out: CalibrationSample[] = [];
	for (const m of messages) {
		if (m.role !== "toolResult") continue;
		if (m.toolName !== "quiz" && m.toolName !== "probe") continue;
		const details = (m as { details?: Record<string, unknown> }).details;
		if (!details) continue;
		if (details.dontKnow === true) continue;
		if (details.confidenceTouched === false) continue;
		if (typeof details.confidence !== "number" || !Number.isFinite(details.confidence)) continue;
		const correct =
			typeof details.correct === "boolean"
				? details.correct
				: typeof details.isCorrect === "boolean"
					? details.isCorrect
					: undefined;
		if (correct === undefined) continue;
		out.push({
			confidence: Math.max(0, Math.min(1, details.confidence / 100)),
			correct,
			at: typeof m.timestamp === "number" ? m.timestamp : Date.now(),
		});
	}
	return out;
}

const BUCKET_DEFS = [
	{ label: "0–30%", min: 0, max: 0.35 },
	{ label: "50%", min: 0.35, max: 0.6 },
	{ label: "70%", min: 0.6, max: 0.8 },
	{ label: "90%", min: 0.8, max: 0.95 },
	{ label: "100%", min: 0.95, max: 1.01 },
] as const;

export function computeCalibrationProfile(samples: readonly CalibrationSample[]): CalibrationProfile {
	const buckets: CalibrationBucket[] = BUCKET_DEFS.map((def) => {
		const inBucket = samples.filter((s) => s.confidence >= def.min && s.confidence < def.max);
		const count = inBucket.length;
		const meanConfidence = count > 0 ? inBucket.reduce((a, s) => a + s.confidence, 0) / count : 0;
		const accuracy = count > 0 ? inBucket.filter((s) => s.correct).length / count : 0;
		return {
			label: def.label,
			min: def.min,
			max: def.max,
			count,
			meanConfidence: Number(meanConfidence.toFixed(3)),
			accuracy: Number(accuracy.toFixed(3)),
		};
	});

	const n = samples.length;
	if (n === 0) {
		return {
			sampleCount: 0,
			accuracy: 0,
			meanConfidence: 0,
			bias: 0,
			brierScore: 0,
			ece: 0,
			buckets,
			summary: "No calibrated confidence checks recorded yet.",
		};
	}

	const accuracy = samples.filter((s) => s.correct).length / n;
	const meanConfidence = samples.reduce((a, s) => a + s.confidence, 0) / n;
	const bias = meanConfidence - accuracy;
	const brierScore = samples.reduce((a, s) => a + Math.pow(s.confidence - (s.correct ? 1 : 0), 2), 0) / n;
	const ece = buckets.reduce((a, b) => a + (b.count / n) * Math.abs(b.accuracy - b.meanConfidence), 0);

	const biasPp = Math.round(Math.abs(bias) * 100);
	let summary: string;
	if (n < 5) {
		summary = `${n} calibrated checks so far (accuracy ${Math.round(accuracy * 100)}%, mean confidence ${Math.round(meanConfidence * 100)}%).`;
	} else if (bias >= 0.12) {
		summary = `Overconfident by +${biasPp}pp across ${n} checks (mean confidence ${Math.round(meanConfidence * 100)}% vs ${Math.round(accuracy * 100)}% accuracy; Brier ${brierScore.toFixed(2)}). Probe high-confidence picks for hidden misconceptions.`;
	} else if (bias <= -0.12) {
		summary = `Underconfident by -${biasPp}pp across ${n} checks (mean confidence ${Math.round(meanConfidence * 100)}% vs ${Math.round(accuracy * 100)}% accuracy; Brier ${brierScore.toFixed(2)}). Learner often understands more than they trust.`;
	} else {
		summary = `Well-calibrated across ${n} checks (${Math.round(accuracy * 100)}% accuracy vs ${Math.round(meanConfidence * 100)}% confidence; Brier ${brierScore.toFixed(2)}).`;
	}

	return {
		sampleCount: n,
		accuracy: Number(accuracy.toFixed(3)),
		meanConfidence: Number(meanConfidence.toFixed(3)),
		bias: Number(bias.toFixed(3)),
		brierScore: Number(brierScore.toFixed(3)),
		ece: Number(ece.toFixed(3)),
		buckets,
		summary,
	};
}
