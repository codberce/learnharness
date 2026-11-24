/**
 * Interactive Proof / Derivation Builder (pure, browser-safe).
 *
 * Lets learners assemble a logical proof or mathematical derivation step-by-step
 * by ordering shuffled steps (and optionally filtering out distractor steps).
 */

export interface DerivationStep {
	id: string;
	text: string;
	justification?: string;
	distractor?: boolean;
}

export interface DerivationExercise {
	title: string;
	goal: string;
	steps: DerivationStep[];
	/** Canonical ordered step IDs (excluding distractors). */
	correctOrder: string[];
}

export interface DerivationGrade {
	exact: boolean;
	score: number; // 0..1
	firstWrongIndex: number | null;
	missingIds: string[];
	distractorIds: string[];
	feedback: string;
}

/** Deterministic Fisher-Yates shuffle seeded by a string key (so SSR & client agree). */
export function shuffleDerivationSteps(steps: readonly DerivationStep[], seedKey: string): DerivationStep[] {
	const arr = [...steps];
	let h = 2166136261;
	for (let i = 0; i < seedKey.length; i++) {
		h ^= seedKey.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	const nextRand = () => {
		h = (Math.imul(h, 1664525) + 1013904223) >>> 0;
		return h / 0x100000000;
	};
	for (let i = arr.length - 1; i > 0; i--) {
		const j = Math.floor(nextRand() * (i + 1));
		[arr[i], arr[j]] = [arr[j]!, arr[i]!];
	}
	return arr;
}

/** Grade a learner's ordered step IDs against the canonical derivation order. */
export function gradeDerivationOrder(
	submittedIds: readonly string[],
	exercise: Pick<DerivationExercise, "steps" | "correctOrder">,
): DerivationGrade {
	const distractorSet = new Set(exercise.steps.filter((s) => s.distractor).map((s) => s.id));
	const distractorIds = submittedIds.filter((id) => distractorSet.has(id));
	const submittedSet = new Set(submittedIds);
	const missingIds = exercise.correctOrder.filter((id) => !submittedSet.has(id));

	let firstWrongIndex: number | null = null;
	const minLen = Math.min(submittedIds.length, exercise.correctOrder.length);
	let exactMatches = 0;
	for (let i = 0; i < minLen; i++) {
		if (submittedIds[i] === exercise.correctOrder[i]) {
			exactMatches++;
		} else if (firstWrongIndex === null) {
			firstWrongIndex = i;
		}
	}
	if (firstWrongIndex === null && submittedIds.length !== exercise.correctOrder.length) {
		firstWrongIndex = minLen;
	}

	const exact =
		distractorIds.length === 0 &&
		missingIds.length === 0 &&
		submittedIds.length === exercise.correctOrder.length &&
		firstWrongIndex === null;

	const denom = Math.max(1, exercise.correctOrder.length + distractorIds.length);
	const score = exact ? 1 : Number((exactMatches / denom).toFixed(3));

	let feedback: string;
	if (exact) {
		feedback = "Valid derivation! Every step follows in logical order.";
	} else if (distractorIds.length > 0) {
		feedback = `Included ${distractorIds.length} invalid distractor ${distractorIds.length === 1 ? "step" : "steps"}.`;
	} else if (missingIds.length > 0) {
		feedback = `Missing ${missingIds.length} required ${missingIds.length === 1 ? "step" : "steps"} in the derivation.`;
	} else {
		feedback = `Step ${(firstWrongIndex ?? 0) + 1} is out of logical order.`;
	}

	return { exact, score, firstWrongIndex, missingIds, distractorIds, feedback };
}
