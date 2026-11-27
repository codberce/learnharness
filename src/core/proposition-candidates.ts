import type { GraphNode } from "./contracts/graph.ts";

/** Retrieval only: scores rank lexical candidates, never decide identity. */
export interface CandidateProposition {
	id: string;
	name: string;
	statement: string;
	aliases: readonly string[];
}

export interface CandidateRequest {
	id: string;
	hints?: readonly string[];
	offset?: number;
}

export interface CandidateBatch {
	matches: Array<{
		propositionId: string;
		candidateIds: string[];
		offset: number;
		totalCandidates: number;
		hasMore: boolean;
		nextOffset: number | null;
	}>;
	candidates: Array<{
		id: string;
		name: string;
		statement: string;
		matchedAliases: string[];
		sessions: string[];
	}>;
}

export const CANDIDATE_PAGE_SIZE = 5;

// Keep negation and domain vocabulary. These are only common English function
// words; Unicode words (including mathematical symbols expressed as letters)
// remain searchable, with no English-only stemming or substring/glob syntax.
const STOP_WORDS = new Set((
	"a an the and or of to in on at by for from with as is are was were be been being " +
	"it its this that these those which who whose their them they we our you your " +
	"can could may might must will would should has have had does do did " +
	"such than then when where each every any all also into through"
).split(" "));

/** Formatting-only LaTeX macros that add high-IDF noise without semantic meaning. */
const LATEX_NOISE_MACROS = new Set([
	"frac", "dfrac", "tfrac", "mathrm", "mathbf", "mathit", "mathcal", "mathbb", "text", "textbf", "textit",
	"left", "right", "big", "Big", "bigg", "Bigg", "quad", "qquad", "displaystyle", "limits", "operatorname",
	"begin", "end", "aligned", "align", "pmatrix", "bmatrix", "vmatrix", "cases", "cdot", "times",
]);

/** Expand common math symbols and LaTeX operators into canonical searchable tokens
 *  so `$F = ma$` shares signal with `"Force equals mass times acceleration"`. */
function normalizeMathAndLatex(raw: string): string {
	return raw
		.replace(/\\(frac|dfrac|tfrac|mathrm|mathbf|mathit|mathcal|mathbb|text|textbf|textit|left|right|big|Big|bigg|Bigg|quad|qquad|displaystyle|limits|operatorname|begin|end)\b/g, " ")
		.replace(/\\implies\b|⇒|=>/g, " implies ")
		.replace(/\\iff\b|⇔|<=>/g, " iff equivalent ")
		.replace(/\\leq?\b|≤/g, " leq ")
		.replace(/\\geq?\b|≥/g, " geq ")
		.replace(/\\neq?\b|≠/g, " neq ")
		.replace(/\\approx\b|≈/g, " approx ")
		.replace(/\\sum\b|∑/g, " sum ")
		.replace(/\\prod\b|∏/g, " product ")
		.replace(/\\int\b|∫/g, " integral ")
		.replace(/\\partial\b|∂/g, " partial derivative ")
		.replace(/\\nabla\b|∇/g, " gradient nabla ")
		.replace(/\\infty\b|∞/g, " infinity ")
		.replace(/\\in\b|∈/g, " element in ")
		.replace(/\\subset(?:eq)?\b|⊆|⊂/g, " subset ")
		.replace(/\\forall\b|∀/g, " forall ")
		.replace(/\\exists\b|∃/g, " exists ")
		.replace(/=/g, " equals ")
		.replace(/\\([a-zA-Z]+)/g, " $1 ");
}

const IRREGULAR_STEMS: Record<string, string> = {
	matrices: "matrix",
	indices: "index",
	vertices: "vertex",
	axes: "axis",
	bases: "basis",
	theses: "thesis",
	analyses: "analysis",
	hypotheses: "hypothesis",
	criteria: "criterion",
	phenomena: "phenomenon",
	eigenvalues: "eigenvalue",
	eigenvectors: "eigenvector",
	derivatives: "derivative",
	integrals: "integral",
	differentiates: "differentiate",
	differentiating: "differentiate",
	differentiated: "differentiate",
	differentiation: "differentiate",
};

function lightStem(word: string): string {
	if (word.length < 4) return word;
	const irregular = IRREGULAR_STEMS[word];
	if (irregular) return irregular;
	if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
	if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
	if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
	if (word.endsWith("es") && word.length > 4 && /(s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
	if (word.endsWith("s") && !word.endsWith("ss") && word.length > 4) return word.slice(0, -1);
	return word;
}

function foldDiacritics(value: string): string {
	return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function words(text: string): string[] {
	const normalized = normalizeMathAndLatex(text.normalize("NFKC")).toLowerCase();
	const raw = (normalized.match(/[\p{L}\p{N}]+/gu) ?? []).filter(
		(word) => !STOP_WORDS.has(word) && !LATEX_NOISE_MACROS.has(word),
	);
	const out: string[] = [];
	for (const w of raw) {
		out.push(w);
		const folded = foldDiacritics(w);
		if (folded && folded !== w) out.push(folded);
		const stem = lightStem(w);
		if (stem !== w) {
			out.push(stem);
			const foldedStem = foldDiacritics(stem);
			if (foldedStem && foldedStem !== stem && foldedStem !== folded) out.push(foldedStem);
		}
	}
	return out;
}

/** Curated math/science conceptual synonym buckets so paraphrases without literal word overlap
 *  still share dense semantic projection features. */
const CONCEPT_GROUPS: readonly (readonly string[])[] = [
	["inner", "dot", "scalar", "hilbert", "projection", "orthogonal", "perpendicular"],
	["derivative", "differentiate", "gradient", "slope", "tangent", "jacobian", "rate"],
	["integral", "antiderivative", "quadrature", "area", "riemann", "lebesgue"],
	["entropy", "uncertainty", "surprise", "shannon", "information", "bits"],
	["divergence", "kullback", "leibler", "relative", "cross"],
	["eigenvalue", "eigenvector", "spectral", "diagonalize", "hermitian", "selfadjoint"],
	["matrix", "operator", "linear", "transformation", "endomorphism"],
	["fourier", "harmonic", "frequency", "spectrum", "sinusoid", "phasor", "parseval"],
	["probability", "likelihood", "distribution", "bayes", "posterior", "prior"],
	["converge", "convergence", "limit", "cauchy", "complete", "banach"],
	["convex", "jensen", "concave", "epigraph", "subgradient"],
	["force", "mass", "acceleration", "newton", "momentum", "impulse"],
	["energy", "work", "conservation", "hamiltonian", "lagrangian"],
	["electric", "charge", "gauss", "maxwell", "flux", "field"],
];

const CONCEPT_TAG = new Map<string, string>();
CONCEPT_GROUPS.forEach((group, idx) => {
	const tag = `__concept_${idx}`;
	for (const term of group) CONCEPT_TAG.set(term, tag);
});

const SEMANTIC_DIM = 192;

function fnv1a(str: string): number {
	let h = 2166136261;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h;
}

/** Deterministic, zero-dependency dense semantic projection combining concept clusters,
 *  word bigrams, and character 4-grams into a unit-normalized Float32Array. */
export function semanticVector(text: string): Float32Array {
	const vec = new Float32Array(SEMANTIC_DIM);
	const toks = words(text);
	const addFeature = (feat: string, weight: number) => {
		const h = fnv1a(feat);
		const idx = h % SEMANTIC_DIM;
		const sign = (h & 0x80000000) === 0 ? 1 : -1;
		vec[idx] = (vec[idx] ?? 0) + sign * weight;
	};
	for (let i = 0; i < toks.length; i++) {
		const t = toks[i]!;
		addFeature(`w:${t}`, 1.0);
		const tag = CONCEPT_TAG.get(t);
		if (tag) addFeature(tag, 2.2);
		if (i + 1 < toks.length) addFeature(`bg:${t}_${toks[i + 1]}`, 0.75);
		if (t.length >= 4) {
			for (let j = 0; j <= t.length - 4; j++) {
				addFeature(`c4:${t.slice(j, j + 4)}`, 0.35);
			}
		}
	}
	let norm = 0;
	for (let i = 0; i < SEMANTIC_DIM; i++) norm += vec[i]! * vec[i]!;
	if (norm > 0) {
		const inv = 1 / Math.sqrt(norm);
		for (let i = 0; i < SEMANTIC_DIM; i++) vec[i] = vec[i]! * inv;
	}
	return vec;
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
	const n = Math.min(a.length, b.length);
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < n; i++) {
		const av = a[i] ?? 0;
		const bv = b[i] ?? 0;
		dot += av * bv;
		na += av * av;
		nb += bv * bv;
	}
	if (na <= 0 || nb <= 0) return 0;
	return dot / Math.sqrt(na * nb);
}

interface TextIndex {
	terms: Map<string, number>;
	length: number;
	vector: ArrayLike<number>;
	alias?: string;
}

function indexText(text: string, alias?: string, embed?: (t: string) => ArrayLike<number>): TextIndex {
	const tokens = words(text);
	const terms = new Map<string, number>();
	for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
	return { terms, length: tokens.length, vector: embed ? embed(text) : semanticVector(text), alias };
}

/** One immutable, in-memory hybrid index per audit (BM25 lexical + dense semantic cosine
 *  fused via Reciprocal Rank Fusion). Supports optional external embedding vectors via `embed`. */
export function createPropositionCandidateSearch(
	nodes: readonly GraphNode[],
	opts?: { embed?: (text: string) => ArrayLike<number> },
) {
	const embed = opts?.embed;
	const indexed = nodes.map((node) => ({
		node,
		texts: [
			indexText(`${node.name} ${node.statement}`, undefined, embed),
			...[...new Set(node.aliases)].filter((alias) => alias !== node.statement)
				.map((alias) => indexText(`${node.name} ${alias}`, alias, embed)),
		],
	}));
	const frequency = new Map<string, number>();
	let totalLength = 0;
	let textCount = 0;
	for (const entry of indexed) {
		const nodeTerms = new Set<string>();
		for (const text of entry.texts) {
			totalLength += text.length;
			textCount++;
			for (const term of text.terms.keys()) nodeTerms.add(term);
		}
		for (const term of nodeTerms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
	}
	const averageLength = totalLength / textCount || 1;

	return (proposition: CandidateProposition, hints: readonly string[] = []) => {
		const rawQuery = [proposition.name, proposition.statement, ...proposition.aliases, ...hints].join(" ");
		const query = new Set(words(rawQuery));
		const queryVec = embed ? embed(rawQuery) : semanticVector(rawQuery);
		const lexicalHits: Array<{ node: GraphNode; score: number; matchedAlias?: string }> = [];
		const semanticHits: Array<{ node: GraphNode; score: number; matchedAlias?: string }> = [];
		for (const { node, texts } of indexed) {
			let bestLex = 0;
			let bestLexAlias: string | undefined;
			let bestSem = 0;
			let bestSemAlias: string | undefined;
			for (const text of texts) {
				let score = 0;
				for (const term of query) {
					const tf = text.terms.get(term) ?? 0;
					if (tf === 0) continue;
					const df = frequency.get(term)!;
					const idf = Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5));
					score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * text.length / averageLength));
				}
				if (score > bestLex) {
					bestLex = score;
					bestLexAlias = text.alias && words(text.alias).some((term) => query.has(term)) ? text.alias : undefined;
				}
				const cos = cosineSimilarity(queryVec, text.vector);
				if (cos > bestSem) {
					bestSem = cos;
					bestSemAlias = text.alias;
				}
			}
			if (bestLex > 0) lexicalHits.push({ node, score: bestLex, matchedAlias: bestLexAlias });
			// Only admit pure-semantic matches when cosine similarity is strongly above random noise.
			if (bestSem >= 0.34) semanticHits.push({ node, score: bestSem, matchedAlias: bestSemAlias });
		}
		lexicalHits.sort((a, b) => b.score - a.score || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0));
		semanticHits.sort((a, b) => b.score - a.score || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0));

		const fused = new Map<string, { node: GraphNode; score: number; matchedAlias?: string }>();
		lexicalHits.forEach((hit, rank) => {
			const rrf = 1 / (60 + rank + 1) + hit.score * 0.001;
			fused.set(hit.node.id, { node: hit.node, score: rrf, matchedAlias: hit.matchedAlias });
		});
		semanticHits.forEach((hit, rank) => {
			const semRrf = 0.65 / (60 + rank + 1) + hit.score * 0.0005;
			const existing = fused.get(hit.node.id);
			if (existing) {
				existing.score += semRrf;
				if (!existing.matchedAlias && hit.matchedAlias) existing.matchedAlias = hit.matchedAlias;
			} else {
				fused.set(hit.node.id, { node: hit.node, score: semRrf, matchedAlias: hit.matchedAlias });
			}
		});
		return [...fused.values()].sort(
			(a, b) => b.score - a.score || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0),
		);
	};
}

/** Reject bad ids/offsets before returning any part of a batch. Every call is
 * stateless: repeating a request returns the same page, never a hidden miss. */
export function propositionCandidateBatch(
	search: ReturnType<typeof createPropositionCandidateSearch>,
	propositions: readonly CandidateProposition[],
	requests: readonly CandidateRequest[],
): CandidateBatch {
	// Match mergeFindings: accepted repeated ids refer to their FIRST finding.
	// Searching the last occurrence could return a verdict for another claim.
	const byId = new Map<string, CandidateProposition>();
	for (const proposition of propositions) {
		if (!byId.has(proposition.id)) byId.set(proposition.id, proposition);
	}
	const seen = new Set<string>();
	for (const request of requests) {
		if (!byId.has(request.id)) throw new Error(`Unknown proposition id "${request.id}". Use an id from the proposed findings.`);
		if (seen.has(request.id)) throw new Error(`Repeated proposition id "${request.id}". Combine its hints in one request.`);
		if (!Number.isSafeInteger(request.offset ?? 0) || (request.offset ?? 0) < 0) throw new Error("offset must be a nonnegative safe integer.");
		seen.add(request.id);
	}
	const candidates = new Map<string, CandidateBatch["candidates"][number]>();
	const matches = requests.map((request) => {
		const hits = search(byId.get(request.id)!, request.hints);
		const offset = request.offset ?? 0;
		const page = hits.slice(offset, offset + CANDIDATE_PAGE_SIZE);
		for (const { node, matchedAlias } of page) {
			let candidate = candidates.get(node.id);
			if (!candidate) {
				candidate = {
					id: node.id, name: node.name, statement: node.statement, matchedAliases: [],
					sessions: [...new Set(node.provenance.map((point) => point.chatId))],
				};
				candidates.set(node.id, candidate);
			}
			if (matchedAlias && !candidate.matchedAliases.includes(matchedAlias)) candidate.matchedAliases.push(matchedAlias);
		}
		const hasMore = offset + page.length < hits.length;
		return {
			propositionId: request.id, candidateIds: page.map((hit) => hit.node.id), offset,
			totalCandidates: hits.length, hasMore, nextOffset: hasMore ? offset + page.length : null,
		};
	});
	return { matches, candidates: [...candidates.values()] };
}
