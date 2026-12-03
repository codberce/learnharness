/**
 * Pure domain types, deterministic shufflers, and local graders for diverse
 * interactive evaluation exercises (`cloze_exercise`, `match_exercise`,
 * `critique_exercise`). Browser- and server-safe.
 */

function hashSeed(seed: string): number {
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

export function deterministicShuffle<T>(items: readonly T[], seed: string): T[] {
	const copy = [...items];
	let state = hashSeed(seed || "lh-exercise");
	for (let i = copy.length - 1; i > 0; i--) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		const j = state % (i + 1);
		[copy[i], copy[j]] = [copy[j]!, copy[i]!];
	}
	return copy;
}

/** Diacritic-tolerant normalization for Romanian & general text comparison. */
export function normalizeExerciseAnswer(raw: string): string {
	return raw
		.trim()
		.replace(/\s+/g, " ")
		.replace(/[şș]/gi, "s")
		.replace(/[ţț]/gi, "t")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLocaleLowerCase();
}

// ─── 1. Cloze / Fill-in-the-Blank Exercise ──────────────────────────────────

export interface ClozeBlank {
	id: string;
	answer: string;
	accepted?: string[];
	hint?: string;
}

export interface ClozeExercise {
	title: string;
	instruction?: string;
	/** Text/formula/quote containing `{{blankId}}` placeholders. */
	template: string;
	blanks: ClozeBlank[];
	/** Optional shuffled pool of candidate chips (including optional distractors). */
	wordBank?: string[];
}

export interface ClozeBlankResult {
	id: string;
	given: string;
	expected: string;
	correct: boolean;
}

export interface ClozeGrade {
	correct: boolean;
	score: number;
	results: ClozeBlankResult[];
	feedback: string;
}

export function gradeClozeAnswers(
	exercise: ClozeExercise,
	responses: Record<string, string>,
): ClozeGrade {
	const results: ClozeBlankResult[] = exercise.blanks.map((blank) => {
		const given = (responses[blank.id] ?? "").trim();
		const normGiven = normalizeExerciseAnswer(given);
		const candidates = [blank.answer, ...(blank.accepted ?? [])];
		const ok = normGiven.length > 0 && candidates.some((c) => normalizeExerciseAnswer(c) === normGiven);
		return { id: blank.id, given, expected: blank.answer, correct: ok };
	});
	const rightCount = results.filter((r) => r.correct).length;
	const total = Math.max(1, results.length);
	const score = rightCount / total;
	const allRight = rightCount === results.length && results.length > 0;
	const feedback = allRight
		? `All ${results.length} blanks correct.`
		: `${rightCount}/${results.length} blanks correct — review the highlighted slots.`;
	return { correct: allRight, score, results, feedback };
}

// ─── 2. Match & Categorize Exercise ─────────────────────────────────────────

export interface MatchPair {
	id: string;
	left: string;
	right: string;
	explanation?: string;
}

export interface MatchExercise {
	title: string;
	instruction?: string;
	pairs: MatchPair[];
	/** Optional extra decoy right-hand items that match nothing. */
	distractorRights?: string[];
}

export interface MatchRightOption {
	key: string;
	text: string;
	isDistractor: boolean;
}

export interface MatchPairResult {
	id: string;
	left: string;
	chosenRight: string | null;
	expectedRight: string;
	correct: boolean;
	explanation?: string;
}

export interface MatchGrade {
	correct: boolean;
	score: number;
	results: MatchPairResult[];
	feedback: string;
}

export function shuffleMatchRights(exercise: MatchExercise, seed: string): MatchRightOption[] {
	const all: MatchRightOption[] = [
		...exercise.pairs.map((p) => ({ key: `pair:${p.id}`, text: p.right, isDistractor: false })),
		...(exercise.distractorRights ?? []).map((text, i) => ({ key: `dist:${i}`, text, isDistractor: true })),
	];
	return deterministicShuffle(all, seed);
}

export function gradeMatchPairs(
	exercise: MatchExercise,
	selections: Record<string, string>,
): MatchGrade {
	const results: MatchPairResult[] = exercise.pairs.map((pair) => {
		const chosen = selections[pair.id] ?? null;
		const ok = chosen !== null && normalizeExerciseAnswer(chosen) === normalizeExerciseAnswer(pair.right);
		return {
			id: pair.id,
			left: pair.left,
			chosenRight: chosen,
			expectedRight: pair.right,
			correct: ok,
			explanation: pair.explanation,
		};
	});
	const rightCount = results.filter((r) => r.correct).length;
	const total = Math.max(1, results.length);
	const score = rightCount / total;
	const allRight = rightCount === results.length && results.length > 0;
	const feedback = allRight
		? `All ${results.length} pairs matched accurately.`
		: `${rightCount}/${results.length} pairs matched correctly.`;
	return { correct: allRight, score, results, feedback };
}

// ─── 3. Spot-the-Error / Critique Exercise ──────────────────────────────────

export interface CritiqueSegment {
	id: string;
	label?: string;
	text: string;
	isFlawed: boolean;
	explanation: string;
}

export interface CritiqueExercise {
	title: string;
	instruction?: string;
	kind?: "proof" | "code" | "essay" | "argument";
	segments: CritiqueSegment[];
}

export interface CritiqueGrade {
	correct: boolean;
	score: number;
	truePositives: string[];
	falsePositives: string[];
	missedFlaws: string[];
	feedback: string;
}

export function gradeCritiqueSelection(
	exercise: CritiqueExercise,
	selectedIds: readonly string[],
): CritiqueGrade {
	const chosen = new Set(selectedIds);
	const flawed = exercise.segments.filter((s) => s.isFlawed);
	const flawedIds = new Set(flawed.map((s) => s.id));

	const truePositives = flawed.filter((s) => chosen.has(s.id)).map((s) => s.id);
	const missedFlaws = flawed.filter((s) => !chosen.has(s.id)).map((s) => s.id);
	const falsePositives = exercise.segments
		.filter((s) => !s.isFlawed && chosen.has(s.id))
		.map((s) => s.id);

	const exact = missedFlaws.length === 0 && falsePositives.length === 0 && flawed.length > 0;
	const denom = Math.max(1, flawedIds.size + falsePositives.length);
	const score = truePositives.length / denom;

	const feedback = exact
		? `Spotted ${truePositives.length === 1 ? "the flaw" : `all ${truePositives.length} flaws`} cleanly.`
		: [
				`Found ${truePositives.length}/${flawed.length} flaw(s)`,
				missedFlaws.length > 0 ? `missed ${missedFlaws.length}` : null,
				falsePositives.length > 0 ? `flagged ${falsePositives.length} sound item(s)` : null,
			]
				.filter(Boolean)
				.join(" · ");

	return { correct: exact, score, truePositives, falsePositives, missedFlaws, feedback };
}
