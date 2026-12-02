/**
 * Unicode-aware word counter & Romanian/English essay word-floor detector
 * (pure, browser-safe). Used quietly in composers, practice docks, and
 * free-recall inputs so exam essays (e.g. Română Sub III ≥ 400 words)
 * never silently miss minimum word-count rubric thresholds.
 */

const WORD_RE = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;

/** Count words accurately across Romanian diacritics, hyphenated forms, and punctuation. */
export function countWords(text: string): number {
	if (!text) return 0;
	const matches = text.match(WORD_RE);
	return matches ? matches.length : 0;
}

const TARGET_PATTERNS = [
	// Romanian exam phrasing: "minimum 400 de cuvinte", "minim 150 de cuvinte", "cel puțin / cel puţin 50 de cuvinte"
	/\b(?:minim(?:um)?|cel\s+pu[țţt]in|m[ăa]car|de\s+cel\s+pu[țţt]in)\s+(\d{2,4})\s+(?:de\s+)?cuvinte\b/i,
	// English phrasing: "minimum 400 words", "at least 150 words", "min. 50 words"
	/\b(?:minimum|min\.?|at\s+least)\s+(?:of\s+)?(\d{2,4})\s+words?\b/i,
	// Symbolic phrasing: ">= 400 cuvinte", "≥ 400 words"
	/(?:>=|≥)\s*(\d{2,4})\s+(?:de\s+)?(?:cuvinte|words?)\b/i,
];

/** Extract a stated minimum word-count target from a problem/question statement, if any. */
export function detectWordCountTarget(promptText: string | undefined): number | null {
	if (!promptText) return null;
	for (const re of TARGET_PATTERNS) {
		const m = re.exec(promptText);
		if (m) {
			const n = Number(m[1]);
			if (Number.isInteger(n) && n >= 20 && n <= 5000) return n;
		}
	}
	return null;
}
