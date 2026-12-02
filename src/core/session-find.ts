/** Literal, case- and diacritic-insensitive session Find (owner, 2026-10-13).
 *  Folds combining diacritics (including Romanian ă/â/î/ș/ț and cedilla ş/ţ)
 *  while preserving EXACT original UTF-16 offsets (even for Turkish İ or
 *  decomposed NFD sequences). */
export interface SessionTextMatch {
	start: number;
	end: number;
}

function foldChar(ch: string): string {
	return ch
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[şș]/gi, "s")
		.replace(/[ţț]/gi, "t")
		.toLowerCase();
}

export function findSessionTextMatches(text: string, query: string): SessionTextMatch[] {
	if (!query) return [];
	const foldedQuery = foldChar(query);
	if (!foldedQuery) return [];

	// Fast-path: build folded text with exact 1-to-1 UTF-16 span mapping back to `text`.
	let foldedText = "";
	const mapStart: number[] = [];
	const mapEnd: number[] = [];
	for (let i = 0; i < text.length; ) {
		const cp = text.codePointAt(i)!;
		const ch = String.fromCodePoint(cp);
		const step = ch.length;
		const f = foldChar(ch);
		if (f.length === 0) {
			// Combining mark following a base character: extend the previous character's highlight span.
			if (mapEnd.length > 0) mapEnd[mapEnd.length - 1] = i + step;
		} else {
			foldedText += f;
			for (let k = 0; k < f.length; k++) {
				mapStart.push(i);
				mapEnd.push(i + step);
			}
		}
		i += step;
	}

	const matches: SessionTextMatch[] = [];
	let from = 0;
	while (from <= foldedText.length - foldedQuery.length) {
		const idx = foldedText.indexOf(foldedQuery, from);
		if (idx === -1) break;
		matches.push({
			start: mapStart[idx]!,
			end: mapEnd[idx + foldedQuery.length - 1]!,
		});
		from = idx + foldedQuery.length;
	}
	return matches;
}

export function stepSessionMatch(index: number, count: number, direction: 1 | -1): number {
	if (!count) return -1;
	return ((index + direction) % count + count) % count;
}
