/**
 * Pure parsers, validators, and safe math evaluator for LearnHarness's
 * instant inline visual blocks (`svg`, `compare`, `timeline`, `passage`, `plot`).
 * Zero DOM or Node-only dependencies — safe in SSR, browser, and tests.
 */

export const EDITORIAL_TONES = ["indigo", "emerald", "sky", "amber", "rose"] as const;
export type EditorialTone = (typeof EDITORIAL_TONES)[number];

export const INLINE_VISUAL_LANGUAGES = new Set(["svg", "compare", "timeline", "passage", "plot"]);

const TONE_ALIASES: Record<string, EditorialTone> = {
	indigo: "indigo",
	violet: "indigo",
	purple: "indigo",
	emerald: "emerald",
	green: "emerald",
	teal: "emerald",
	sky: "sky",
	blue: "sky",
	cyan: "sky",
	amber: "amber",
	yellow: "amber",
	orange: "amber",
	rose: "rose",
	red: "rose",
	coral: "rose",
	pink: "rose",
};

export function normalizeEditorialTone(raw: unknown, fallbackIndex = 0): EditorialTone {
	if (typeof raw === "string") {
		const hit = TONE_ALIASES[raw.trim().toLowerCase()];
		if (hit) return hit;
	}
	return EDITORIAL_TONES[((fallbackIndex % EDITORIAL_TONES.length) + EDITORIAL_TONES.length) % EDITORIAL_TONES.length]!;
}

// ─── 1. Inline Safe SVG Validator ───────────────────────────────────────────

export type InlineSvgValidation = { ok: true; svg: string } | { ok: false; error: string };

/** Strict XSS validator for inline ```svg blocks rendered via SvgImage. */
export function validateInlineSvg(raw: string): InlineSvgValidation {
	const trimmed = raw.trim();
	if (!/^<svg\b[\s\S]*<\/svg>$/i.test(trimmed)) {
		return { ok: false, error: "Expected a complete <svg>…</svg> block." };
	}
	if (/<!doctype/i.test(trimmed) || /<\?xml-stylesheet/i.test(trimmed)) {
		return { ok: false, error: "SVG must not contain DOCTYPE or xml-stylesheet directives." };
	}
	if (/<\s*(script|foreignobject|iframe|object|embed)\b/i.test(trimmed)) {
		return { ok: false, error: "SVG must not contain active or embedded elements." };
	}
	if (/\bon[a-z]+\s*=/i.test(trimmed)) {
		return { ok: false, error: "SVG must not contain inline event handlers." };
	}
	if (/\b(?:xlink:)?href\s*=\s*["']\s*(?:javascript:|data:\s*text\/html|https?:|\/\/)/i.test(trimmed)) {
		return { ok: false, error: "SVG must not reference javascript:, HTML data URIs, or external URLs." };
	}
	return { ok: true, svg: trimmed };
}

// ─── JSON helper ────────────────────────────────────────────────────────────

function parseJsonObject(raw: string): Record<string, unknown> | null {
	try {
		const parsed = JSON.parse(raw.trim());
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function cleanStr(v: unknown, maxLen = 800): string | undefined {
	if (typeof v !== "string") return undefined;
	const s = v.trim();
	return s.length > 0 ? s.slice(0, maxLen) : undefined;
}

// ─── 2. Compare Card ────────────────────────────────────────────────────────

export interface CompareColumn {
	title: string;
	subtitle?: string;
	tone: EditorialTone;
	points: string[];
}

export interface CompareRow {
	aspect: string;
	values: string[];
}

export interface CompareSpec {
	title?: string;
	subtitle?: string;
	columns: CompareColumn[];
	rows?: CompareRow[];
}

export function parseCompareBlock(raw: string): CompareSpec | null {
	const obj = parseJsonObject(raw);
	if (!obj || !Array.isArray(obj.columns) || obj.columns.length < 2 || obj.columns.length > 4) return null;

	const columns: CompareColumn[] = [];
	for (let i = 0; i < obj.columns.length; i++) {
		const c = obj.columns[i];
		if (!c || typeof c !== "object") return null;
		const rec = c as Record<string, unknown>;
		const title = cleanStr(rec.title, 120);
		if (!title) return null;
		const points = Array.isArray(rec.points)
			? rec.points.map((p) => cleanStr(p, 400)).filter((p): p is string => Boolean(p))
			: [];
		columns.push({
			title,
			subtitle: cleanStr(rec.subtitle, 160),
			tone: normalizeEditorialTone(rec.tone, i),
			points,
		});
	}

	let rows: CompareRow[] | undefined;
	if (Array.isArray(obj.rows) && obj.rows.length > 0) {
		const parsedRows: CompareRow[] = [];
		for (const r of obj.rows) {
			if (!r || typeof r !== "object") continue;
			const rec = r as Record<string, unknown>;
			const aspect = cleanStr(rec.aspect, 120);
			const rawVals = rec.values;
			if (!aspect || !Array.isArray(rawVals)) continue;
			const values = columns.map((_, idx) => cleanStr(rawVals[idx], 400) ?? "—");
			parsedRows.push({ aspect, values });
		}
		if (parsedRows.length > 0) rows = parsedRows;
	}

	if (!rows && columns.every((c) => c.points.length === 0)) return null;

	return {
		title: cleanStr(obj.title, 160),
		subtitle: cleanStr(obj.subtitle, 240),
		columns,
		...(rows ? { rows } : {}),
	};
}

// ─── 3. Timeline / Sequence Flow ────────────────────────────────────────────

export interface TimelineItem {
	label: string;
	title: string;
	detail?: string;
	tone: EditorialTone;
}

export interface TimelineSpec {
	title?: string;
	subtitle?: string;
	items: TimelineItem[];
}

export function parseTimelineBlock(raw: string): TimelineSpec | null {
	const obj = parseJsonObject(raw);
	if (!obj || !Array.isArray(obj.items) || obj.items.length < 2 || obj.items.length > 16) return null;

	const items: TimelineItem[] = [];
	for (let i = 0; i < obj.items.length; i++) {
		const rawItem = obj.items[i];
		if (!rawItem || typeof rawItem !== "object") continue;
		const rec = rawItem as Record<string, unknown>;
		const title = cleanStr(rec.title, 160);
		if (!title) continue;
		const label = cleanStr(rec.label ?? rec.date ?? rec.step, 80) ?? `${i + 1}`;
		items.push({
			label,
			title,
			detail: cleanStr(rec.detail ?? rec.description, 500),
			tone: normalizeEditorialTone(rec.tone, i),
		});
	}
	if (items.length < 2) return null;
	return {
		title: cleanStr(obj.title, 160),
		subtitle: cleanStr(obj.subtitle, 240),
		items,
	};
}

// ─── 4. Annotated Passage / Literary Quote Card ─────────────────────────────

export interface PassageAnnotation {
	quote: string;
	label: string;
	note: string;
	tone: EditorialTone;
}

export interface PassageSpec {
	title?: string;
	source?: string;
	text: string;
	annotations: PassageAnnotation[];
}

export interface PassageSegment {
	text: string;
	annotationIndex: number | null;
}

export function parsePassageBlock(raw: string): PassageSpec | null {
	const obj = parseJsonObject(raw);
	if (!obj) return null;
	const text = cleanStr(obj.text, 4000);
	if (!text) return null;

	const annotations: PassageAnnotation[] = [];
	if (Array.isArray(obj.annotations)) {
		for (let i = 0; i < obj.annotations.length; i++) {
			const item = obj.annotations[i];
			if (!item || typeof item !== "object") continue;
			const rec = item as Record<string, unknown>;
			const quote = cleanStr(rec.quote ?? rec.match, 300);
			const label = cleanStr(rec.label, 80);
			const note = cleanStr(rec.note ?? rec.comment, 500);
			if (!quote || !note) continue;
			annotations.push({
				quote,
				label: label ?? `#${annotations.length + 1}`,
				note,
				tone: normalizeEditorialTone(rec.tone, annotations.length),
			});
		}
	}
	if (annotations.length === 0) return null;
	return {
		title: cleanStr(obj.title, 160),
		source: cleanStr(obj.source ?? obj.author, 160),
		text,
		annotations,
	};
}

/** Splits passage text into plain and highlighted non-overlapping spans. */
export function segmentAnnotatedPassage(
	text: string,
	annotations: readonly PassageAnnotation[],
): PassageSegment[] {
	const matches: Array<{ start: number; end: number; idx: number }> = [];
	const lowerText = text.toLocaleLowerCase();

	for (let i = 0; i < annotations.length; i++) {
		const q = annotations[i]!.quote;
		let start = text.indexOf(q);
		if (start === -1) start = lowerText.indexOf(q.toLocaleLowerCase());
		if (start === -1) continue;
		const end = start + q.length;
		// Skip overlapping spans so every character belongs to at most one highlight.
		if (matches.some((m) => start < m.end && end > m.start)) continue;
		matches.push({ start, end, idx: i });
	}
	matches.sort((a, b) => a.start - b.start);

	const segments: PassageSegment[] = [];
	let cursor = 0;
	for (const m of matches) {
		if (m.start > cursor) {
			segments.push({ text: text.slice(cursor, m.start), annotationIndex: null });
		}
		segments.push({ text: text.slice(m.start, m.end), annotationIndex: m.idx });
		cursor = m.end;
	}
	if (cursor < text.length) {
		segments.push({ text: text.slice(cursor), annotationIndex: null });
	}
	return segments;
}

// ─── 5. Safe Inline 2D Math & Data Plotter ──────────────────────────────────

export interface PlotFunction {
	expr: string;
	label?: string;
	tone: EditorialTone;
	dashed?: boolean;
	domain?: [number, number];
}

export interface PlotPoint {
	x: number;
	y: number;
	label?: string;
	tone: EditorialTone;
}

export interface PlotVerticalLine {
	x: number;
	label?: string;
	tone: EditorialTone;
}

export interface PlotShadedRegion {
	expr: string;
	from: number;
	to: number;
	label?: string;
	tone: EditorialTone;
}

export interface PlotBarItem {
	label: string;
	value: number;
	tone: EditorialTone;
}

export interface PlotSpec {
	title?: string;
	xLabel?: string;
	yLabel?: string;
	xDomain: [number, number];
	yDomain?: [number, number];
	functions: PlotFunction[];
	points: PlotPoint[];
	verticalLines: PlotVerticalLine[];
	shaded: PlotShadedRegion[];
	bars: PlotBarItem[];
}

type MathToken =
	| { kind: "num"; value: number }
	| { kind: "id"; value: string }
	| { kind: "op"; value: string }
	| { kind: "lparen" }
	| { kind: "rparen" }
	| { kind: "comma" };

const MATH_FNS: Record<string, (...args: number[]) => number> = {
	sin: Math.sin,
	cos: Math.cos,
	tan: Math.tan,
	asin: Math.asin,
	acos: Math.acos,
	atan: Math.atan,
	sinh: Math.sinh,
	cosh: Math.cosh,
	tanh: Math.tanh,
	exp: Math.exp,
	ln: Math.log,
	log: Math.log,
	log10: Math.log10,
	log2: Math.log2,
	sqrt: Math.sqrt,
	cbrt: Math.cbrt,
	abs: Math.abs,
	floor: Math.floor,
	ceil: Math.ceil,
	round: Math.round,
	sign: Math.sign,
	min: Math.min,
	max: Math.max,
	pow: Math.pow,
};

function tokenizeMath(raw: string): MathToken[] | null {
	const s = raw.replace(/\s+/g, "").replace(/\*\*/g, "^");
	if (s.length === 0 || s.length > 200) return null;
	const tokens: MathToken[] = [];
	let i = 0;
	while (i < s.length) {
		const ch = s[i]!;
		if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < s.length && s[i + 1]! >= "0" && s[i + 1]! <= "9")) {
			let j = i;
			let seenDot = false;
			while (j < s.length && ((s[j]! >= "0" && s[j]! <= "9") || (!seenDot && s[j] === "."))) {
				if (s[j] === ".") seenDot = true;
				j++;
			}
			const num = Number(s.slice(i, j));
			if (!Number.isFinite(num)) return null;
			tokens.push({ kind: "num", value: num });
			i = j;
			continue;
		}
		if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
			let j = i;
			while (j < s.length && /[a-zA-Z0-9_]/.test(s[j]!)) j++;
			tokens.push({ kind: "id", value: s.slice(i, j).toLowerCase() });
			i = j;
			continue;
		}
		if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
			tokens.push({ kind: "op", value: ch });
			i++;
			continue;
		}
		if (ch === "(") { tokens.push({ kind: "lparen" }); i++; continue; }
		if (ch === ")") { tokens.push({ kind: "rparen" }); i++; continue; }
		if (ch === ",") { tokens.push({ kind: "comma" }); i++; continue; }
		return null;
	}

	// Insert implicit multiplication: `2x`, `2(x+1)`, `x(x+1)`, `)x`, `)(`, `2sin(x)`
	const out: MathToken[] = [];
	for (let k = 0; k < tokens.length; k++) {
		const prev = out[out.length - 1];
		const curr = tokens[k]!;
		if (prev) {
			const prevIsVal = prev.kind === "num" || prev.kind === "rparen" || (prev.kind === "id" && !(prev.value in MATH_FNS));
			const currStartsVal = curr.kind === "id" || curr.kind === "lparen" || curr.kind === "num";
			if (prevIsVal && currStartsVal) {
				out.push({ kind: "op", value: "*" });
			}
		}
		out.push(curr);
	}
	return out;
}

/** Safe, eval-free mathematical expression compiler returning `f(x)` or null. */
export function compileMathExpression(expr: string): ((x: number) => number) | null {
	const tokens = tokenizeMath(expr);
	if (!tokens || tokens.length === 0) return null;

	// Build an AST once so plotting 200 samples is fast and pure.
	type Node = (x: number) => number;
	let pos = 0;

	const peek = () => tokens[pos];
	const consume = () => tokens[pos++];

	function parseExpr(): Node | null {
		let left: Node | null = parseTerm();
		if (!left) return null;
		while (peek()?.kind === "op" && (peek() as { kind: "op"; value: string }).value.match(/^[+-]$/)) {
			const op = (consume() as { kind: "op"; value: string }).value;
			const right = parseTerm();
			if (!right) return null;
			const l: Node = left;
			left = op === "+" ? (x: number): number => l(x) + right(x) : (x: number): number => l(x) - right(x);
		}
		return left;
	}

	function parseTerm(): Node | null {
		let left: Node | null = parsePower();
		if (!left) return null;
		while (peek()?.kind === "op" && (peek() as { kind: "op"; value: string }).value.match(/^[*/]$/)) {
			const op = (consume() as { kind: "op"; value: string }).value;
			const right = parsePower();
			if (!right) return null;
			const l: Node = left;
			left = op === "*" ? (x: number): number => l(x) * right(x) : (x: number): number => l(x) / right(x);
		}
		return left;
	}

	function parsePower(): Node | null {
		const base = parseUnary();
		if (!base) return null;
		if (peek()?.kind === "op" && (peek() as { kind: "op"; value: string }).value === "^") {
			consume();
			const exp = parsePower(); // right-associative
			if (!exp) return null;
			return (x) => Math.pow(base(x), exp(x));
		}
		return base;
	}

	function parseUnary(): Node | null {
		if (peek()?.kind === "op") {
			const op = (peek() as { kind: "op"; value: string }).value;
			if (op === "+" || op === "-") {
				consume();
				const operand = parseUnary();
				if (!operand) return null;
				return op === "-" ? (x) => -operand(x) : operand;
			}
		}
		return parsePrimary();
	}

	function parsePrimary(): Node | null {
		const tok = peek();
		if (!tok) return null;
		if (tok.kind === "num") {
			consume();
			return () => tok.value;
		}
		if (tok.kind === "lparen") {
			consume();
			const inner = parseExpr();
			if (!inner || peek()?.kind !== "rparen") return null;
			consume();
			return inner;
		}
		if (tok.kind === "id") {
			consume();
			if (tok.value === "x" || tok.value === "t") return (x) => x;
			if (tok.value === "pi") return () => Math.PI;
			if (tok.value === "e") return () => Math.E;
			const fn = MATH_FNS[tok.value];
			if (!fn) return null;
			if (peek()?.kind !== "lparen") return null;
			consume();
			const args: Node[] = [];
			if (peek()?.kind !== "rparen") {
				const first = parseExpr();
				if (!first) return null;
				args.push(first);
				while (peek()?.kind === "comma") {
					consume();
					const next = parseExpr();
					if (!next) return null;
					args.push(next);
				}
			}
			if (peek()?.kind !== "rparen" || args.length === 0) return null;
			consume();
			return (x) => fn(...args.map((a) => a(x)));
		}
		return null;
	}

	const root = parseExpr();
	if (!root || pos !== tokens.length) return null;
	return root;
}

export function evaluateMathExpression(expr: string, x: number): number | null {
	const fn = compileMathExpression(expr);
	if (!fn) return null;
	const y = fn(x);
	return Number.isFinite(y) ? y : null;
}

function parseTuple2(v: unknown): [number, number] | undefined {
	if (!Array.isArray(v) || v.length !== 2) return undefined;
	const a = Number(v[0]);
	const b = Number(v[1]);
	if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) return undefined;
	return [a, b];
}

export function parsePlotBlock(raw: string): PlotSpec | null {
	const obj = parseJsonObject(raw);
	if (!obj) return null;

	const bars: PlotBarItem[] = [];
	if (Array.isArray(obj.bars)) {
		for (let i = 0; i < obj.bars.length; i++) {
			const b = obj.bars[i];
			if (!b || typeof b !== "object") continue;
			const rec = b as Record<string, unknown>;
			const label = cleanStr(rec.label, 80);
			const value = Number(rec.value);
			if (!label || !Number.isFinite(value)) continue;
			bars.push({ label, value, tone: normalizeEditorialTone(rec.tone, i) });
		}
	}

	const functions: PlotFunction[] = [];
	if (Array.isArray(obj.functions)) {
		for (let i = 0; i < obj.functions.length; i++) {
			const f = obj.functions[i];
			if (!f || typeof f !== "object") continue;
			const rec = f as Record<string, unknown>;
			const expr = cleanStr(rec.expr ?? rec.fn, 200);
			if (!expr || !compileMathExpression(expr)) continue;
			functions.push({
				expr,
				label: cleanStr(rec.label, 80),
				tone: normalizeEditorialTone(rec.tone, i),
				dashed: rec.dashed === true,
				domain: parseTuple2(rec.domain),
			});
		}
	}

	const points: PlotPoint[] = [];
	if (Array.isArray(obj.points)) {
		for (let i = 0; i < obj.points.length; i++) {
			const p = obj.points[i];
			if (!p || typeof p !== "object") continue;
			const rec = p as Record<string, unknown>;
			const x = Number(rec.x);
			const y = Number(rec.y);
			if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
			points.push({ x, y, label: cleanStr(rec.label, 80), tone: normalizeEditorialTone(rec.tone, i) });
		}
	}

	const verticalLines: PlotVerticalLine[] = [];
	if (Array.isArray(obj.verticalLines)) {
		for (let i = 0; i < obj.verticalLines.length; i++) {
			const vl = obj.verticalLines[i];
			if (!vl || typeof vl !== "object") continue;
			const rec = vl as Record<string, unknown>;
			const x = Number(rec.x);
			if (!Number.isFinite(x)) continue;
			verticalLines.push({ x, label: cleanStr(rec.label, 80), tone: normalizeEditorialTone(rec.tone, 3) });
		}
	}

	const shaded: PlotShadedRegion[] = [];
	if (Array.isArray(obj.shaded)) {
		for (let i = 0; i < obj.shaded.length; i++) {
			const sh = obj.shaded[i];
			if (!sh || typeof sh !== "object") continue;
			const rec = sh as Record<string, unknown>;
			const expr = cleanStr(rec.expr ?? rec.fn, 200);
			const from = Number(rec.from);
			const to = Number(rec.to);
			if (!expr || !compileMathExpression(expr) || !Number.isFinite(from) || !Number.isFinite(to) || from >= to) continue;
			shaded.push({ expr, from, to, label: cleanStr(rec.label, 80), tone: normalizeEditorialTone(rec.tone, i) });
		}
	}

	if (bars.length === 0 && functions.length === 0 && points.length === 0 && shaded.length === 0) {
		return null;
	}

	const xDomain = parseTuple2(obj.xDomain ?? obj.domain) ?? [-5, 5];
	const yDomain = parseTuple2(obj.yDomain ?? obj.range);

	return {
		title: cleanStr(obj.title, 160),
		xLabel: cleanStr(obj.xLabel, 60),
		yLabel: cleanStr(obj.yLabel, 60),
		xDomain,
		...(yDomain ? { yDomain } : {}),
		functions,
		points,
		verticalLines,
		shaded,
		bars,
	};
}
