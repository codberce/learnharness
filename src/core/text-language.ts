/**
 * Context-aware natural-language detection for text-box spellchecking and
 * browser/Electron input corrections.
 *
 * Pure and dependency-free: strips code fences, inline code, LaTeX math,
 * URLs, file paths, and citation links so technical tokens never confuse
 * language detection, then scores Romanian (with AND without diacritics),
 * English, French, German, Spanish, and Italian.
 */

export type SpellcheckLanguage = "ro" | "en" | "fr" | "de" | "es" | "it";

/** Electron / Chromium Hunspell spellchecker locale tags per short code. */
export const SPELLCHECK_LOCALE_BY_LANG: Readonly<Record<SpellcheckLanguage, string>> = {
	ro: "ro",
	en: "en-US",
	fr: "fr-FR",
	de: "de-DE",
	es: "es-ES",
	it: "it-IT",
};

export interface TextLanguageDetection {
	primary: SpellcheckLanguage | null;
	secondary: SpellcheckLanguage | null;
	bilingual: boolean;
	scores: Record<SpellcheckLanguage, number>;
}

export interface SpellcheckTarget {
	/** Short BCP-47 language code for HTML `lang` attributes (e.g. `"ro"`, `"en"`). */
	lang: SpellcheckLanguage;
	/** Ordered Chromium/Electron spellchecker locales (most relevant first). */
	languages: string[];
}

// High-confidence Romanian words (both diacritic-stripped & canonical forms).
// Deliberately excludes short words shared with English/French (e.g. "in", "care", "de", "la").
const RO_STRONG = new Set([
	"este", "sunt", "pentru", "despre", "vreau", "poti", "poți", "fara", "fără",
	"intr", "într", "prin", "daca", "dacă", "cand", "când", "unde", "ceea",
	"acest", "aceasta", "această", "aceste", "acestor", "acela", "aceea",
	"intre", "între", "dupa", "după", "foarte", "nici", "doar", "toate", "toți", "toti",
	"fost", "fiind", "trebuie", "inseamna", "înseamnă", "explica", "explică",
	"demonstreaza", "demonstrează", "calculam", "calculăm", "calculeaza", "calculează",
	"functia", "funcția", "functie", "funcție", "derivata", "derivată", "integrala", "integrală",
	"ecuatia", "ecuația", "ecuatie", "ecuație", "personajul", "personaj", "comentariu",
	"subiectul", "subiect", "exercitiul", "exercițiul", "exercitii", "exerciții",
	"algoritmul", "vectorul", "matricea", "graful", "lectia", "lecția", "lectie", "lecție",
	"notite", "notițe", "caiet", "caietul", "teorema", "teoremă", "limita", "limită",
	"sirul", "șirul", "siruri", "șiruri", "bacalaureat", "romana", "română", "română",
	"matematica", "matematică", "informatica", "informatică", "istoria", "biologia",
	"fizica", "chimia", "invat", "învăț", "invata", "învață", "invatam", "învățăm",
	"inteleg", "înțeleg", "intelege", "înțelege", "raspuns", "răspuns", "raspunsul", "răspunsul",
	"intrebare", "întrebare", "intrebarea", "întrebarea", "rezolva", "rezolvă",
	"rezolvare", "problema", "problemă", "probleme", "exemplu", "exemple",
	"asupra", "deci", "adica", "adică", "aici", "acolo", "acum", "atunci",
	"mereu", "niciodata", "niciodată", "totusi", "totuși", "astfel", "deoarece",
	"fiindca", "fiindcă", "desigur", "buna", "bună", "salut", "multumesc", "mulțumesc",
	"spune", "scrie", "scriu", "scriem", "citeste", "citește", "citesc", "verifica", "verifică",
	"corect", "gresit", "greșit", "adevarat", "adevărat", "fals", "rezultatul",
	"valoare", "valoarea", "numar", "număr", "numere", "multime", "mulțime",
	"intervalul", "punctul", "dreapta", "planul", "triunghiul", "cercul",
	"narator", "naratorul", "caracterizare", "caracterizarea", "viziunea", "tema",
	"simbolul", "metafora", "epitetul", "romanul", "nuvela", "poezia", "basmul",
	"stiu", "știu", "stii", "știi", "cred", "crezi", "putem", "puteti", "puteți",
	"avem", "aveti", "aveți", "avea", "aveam", "face", "facem", "faceti", "faceți",
	"merge", "mergem", "ajuta", "ajută", "arata", "arată", "folosim", "foloseste", "folosește",
	"pentru", "catre", "către", "langa", "lângă", "inainte", "înainte", "inapoi", "înapoi",
	"cel", "cea", "cei", "cele", "unui", "unei", "unor", "nicio", "niciun",
	"meu", "mea", "mei", "mele", "tau", "tău", "lor", "noastra", "noastră", "voastra", "voastră",
]);

const RO_WEAK = new Set([
	"si", "și", "sa", "să", "in", "în", "cu", "pe", "la", "din", "de", "nu",
	"ca", "că", "ce", "mai", "dar", "sau", "cum", "care", "cine", "cat", "cât",
	"un", "o", "al", "ai", "ale", "te", "rog", "mi", "ti", "ne", "va", "se", "am", "au", "ar",
]);

const EN_STRONG = new Set([
	"the", "and", "that", "with", "this", "from", "have", "would", "should", "could",
	"about", "which", "there", "their", "where", "what", "when", "because", "explain",
	"between", "through", "does", "doesn", "don", "isn", "aren", "won", "wasn", "weren",
	"your", "you", "they", "them", "these", "those", "into", "also", "only", "very",
	"just", "like", "some", "more", "most", "then", "than", "been", "being", "were",
	"will", "each", "other", "how", "why", "who", "please", "understand", "understanding",
	"problem", "question", "answer", "function", "derivative", "integral", "prove",
	"solve", "learn", "learning", "study", "session", "notes", "today", "next", "help",
	"write", "check", "think", "know", "want", "need", "make", "work", "works", "working",
	"something", "anything", "everything", "nothing", "always", "never", "still", "already",
	"before", "after", "while", "during", "without", "using", "instead", "actually",
	"probably", "maybe", "wrong", "right", "correct", "incorrect", "because", "therefore",
	"however", "although", "though", "since", "until", "whether", "different", "same",
]);

const EN_WEAK = new Set([
	"is", "are", "was", "be", "to", "of", "in", "it", "for", "on", "as", "at", "by", "or", "an", "if", "so", "we", "my", "do", "not", "but", "can", "all",
]);

const FR_STRONG = new Set([
	"avec", "pour", "dans", "mais", "comme", "cette", "sont", "être", "avoir", "faire",
	"nous", "vous", "elle", "elles", "leur", "leurs", "aussi", "très", "plus", "moins",
	"donc", "alors", "quand", "pourquoi", "comment", "parce", "quelque", "toujours",
	"jamais", "peut", "peux", "veux", "voudrais", "explique", "comprendre", "exercice",
]);

const DE_STRONG = new Set([
	"und", "oder", "aber", "nicht", "auch", "noch", "schon", "sehr", "mehr", "wenn",
	"weil", "dass", "wird", "werden", "haben", "hatte", "kann", "können", "muss", "müssen",
	"soll", "sollen", "möchte", "erkläre", "verstehen", "aufgabe", "beispiel", "zwischen",
	"durch", "ohne", "gegen", "über", "unter", "wieder", "immer", "etwas", "nichts",
]);

const ES_STRONG = new Set([
	"para", "como", "pero", "porque", "también", "tambien", "donde", "dónde", "cuando",
	"cuándo", "quien", "quién", "este", "esta", "estos", "estas", "todo", "todos",
	"puede", "puedo", "quiero", "tengo", "tiene", "tienen", "hacer", "explica", "entender",
	"ejercicio", "respuesta", "pregunta", "siempre", "nunca", "entonces", "además",
]);

const IT_STRONG = new Set([
	"anche", "come", "perché", "perche", "quindi", "allora", "sempre", "questo", "questa",
	"questi", "queste", "sono", "siamo", "essere", "avere", "fare", "può", "posso",
	"voglio", "spiega", "capire", "esercizio", "risposta", "domanda", "molto", "senza",
]);

// Characters uniquely characteristic of Romanian vs other Latin scripts.
const RO_UNIQUE_DIACRITICS = /[ășțşţĂȘȚŞŢ]/;
const RO_CIRCUMFLEX_DIACRITICS = /[âîÂÎ]/;
const FR_UNIQUE_CHARS = /[çœæÇŒÆ]/;
const DE_UNIQUE_CHARS = /[ßäöüÄÖÜ]/;
const ES_UNIQUE_CHARS = /[ñ¿¡Ñ]/;

/** Remove code blocks, inline code, LaTeX math, URLs, file paths, and citation links. */
export function stripNonProse(text: string): string {
	return text
		// Fenced code blocks
		.replace(/```[\s\S]*?```/g, " ")
		// Inline code
		.replace(/`[^`\n]*`/g, " ")
		// Display math $$...$$ and \[...\]
		.replace(/\$\$[\s\S]*?\$\$/g, " ")
		.replace(/\\\[[\s\S]*?\\\]/g, " ")
		// Inline math $...$ and \(...\)
		.replace(/\$[^$\n]+\$/g, " ")
		.replace(/\\\([^)\n]+\\\)/g, " ")
		// Citation markdown links [label](lh-cite:...) → keep label only
		.replace(/\[([^\]]+)\]\(lh-cite:[^)]+\)/g, " $1 ")
		// URLs
		.replace(/https?:\/\/\S+/gi, " ")
		// File paths (/foo/bar.ts, ~/notes.pdf, C:\foo)
		.replace(/(?:~|\/|\b[A-Za-z]:\\)[^\s"'`<>|]+/g, " ");
}

/** Detect natural language from prose text with Romanian (accented or unaccented) + English priority. */
export function detectTextLanguage(text: string): TextLanguageDetection {
	const scores: Record<SpellcheckLanguage, number> = { ro: 0, en: 0, fr: 0, de: 0, es: 0, it: 0 };
	const prose = stripNonProse(text);
	if (!prose.trim()) return { primary: null, secondary: null, bilingual: false, scores };

	const rawWords = prose.match(/[\p{L}]+/gu) ?? [];
	for (const raw of rawWords) {
		const word = raw.toLowerCase();
		if (RO_UNIQUE_DIACRITICS.test(raw)) scores.ro += 3;
		else if (RO_CIRCUMFLEX_DIACRITICS.test(raw)) {
			// î/â appear in Romanian (very frequent) and occasionally in French.
			scores.ro += 1.5;
		}
		if (FR_UNIQUE_CHARS.test(raw)) scores.fr += 2.5;
		if (DE_UNIQUE_CHARS.test(raw)) scores.de += 2.5;
		if (ES_UNIQUE_CHARS.test(raw)) scores.es += 2.5;

		if (RO_STRONG.has(word)) scores.ro += 2;
		else if (RO_WEAK.has(word)) scores.ro += 0.5;

		if (EN_STRONG.has(word)) scores.en += 2;
		else if (EN_WEAK.has(word)) scores.en += 0.5;

		if (FR_STRONG.has(word)) scores.fr += 2;
		if (DE_STRONG.has(word)) scores.de += 2;
		if (ES_STRONG.has(word)) scores.es += 2;
		if (IT_STRONG.has(word)) scores.it += 2;
	}

	const ranked = (Object.keys(scores) as SpellcheckLanguage[])
		.map((lang) => ({ lang, score: scores[lang] }))
		.sort((a, b) => b.score - a.score);

	const top = ranked[0]!;
	const second = ranked[1]!;

	if (top.score < 2) {
		return { primary: null, secondary: null, bilingual: false, scores };
	}

	// If there is a clear tie at the threshold, stay undecided so context breaks the tie.
	if (top.score === second.score && top.score < 4) {
		return { primary: null, secondary: null, bilingual: false, scores };
	}

	// Genuine bilingual sentence (e.g., Romanian explanation with substantial English prose).
	const bilingual = second.score >= 3 && second.score >= top.score * 0.35;
	return {
		primary: top.lang,
		secondary: bilingual ? second.lang : null,
		bilingual,
		scores,
	};
}

/** Normalize a BCP-47 / dictation language tag (e.g. `"ro"`, `"ro-RO"`, `"en-US"`) to a supported short code. */
export function normalizeSpellcheckLanguage(tag: string | null | undefined): SpellcheckLanguage | null {
	if (!tag || typeof tag !== "string") return null;
	const base = tag.trim().toLowerCase().split(/[-_]/)[0];
	if (base === "ro" || base === "en" || base === "fr" || base === "de" || base === "es" || base === "it") {
		return base;
	}
	return null;
}

/** Resolve the active spellcheck target for a text box from live draft, session context, and user preference. */
export function resolveSpellcheckTarget(input: {
	text?: string;
	contextText?: string;
	preferredLanguage?: string | null;
}): SpellcheckTarget {
	const draft = input.text ? detectTextLanguage(input.text) : null;
	if (draft?.primary) {
		const languages = [SPELLCHECK_LOCALE_BY_LANG[draft.primary]];
		if (draft.bilingual && draft.secondary) {
			languages.push(SPELLCHECK_LOCALE_BY_LANG[draft.secondary]);
		}
		return { lang: draft.primary, languages };
	}

	const ctx = input.contextText ? detectTextLanguage(input.contextText) : null;
	if (ctx?.primary) {
		return { lang: ctx.primary, languages: [SPELLCHECK_LOCALE_BY_LANG[ctx.primary]] };
	}

	const pref = normalizeSpellcheckLanguage(input.preferredLanguage);
	if (pref) {
		return { lang: pref, languages: [SPELLCHECK_LOCALE_BY_LANG[pref]] };
	}

	return { lang: "en", languages: [SPELLCHECK_LOCALE_BY_LANG.en] };
}

/** Extract a compact sample of recent session text (title + last several messages) for language detection. */
export function extractSessionLanguageSample(
	title: string | null | undefined,
	messages: ReadonlyArray<{ role?: string; parts?: ReadonlyArray<{ type?: string; text?: string; input?: unknown }> }>,
	maxChars = 2400,
): string {
	const chunks: string[] = [];
	let total = 0;
	const push = (value: unknown) => {
		if (typeof value !== "string") return;
		const trimmed = value.trim();
		if (!trimmed || total >= maxChars) return;
		const slice = trimmed.slice(0, maxChars - total);
		chunks.push(slice);
		total += slice.length + 1;
	};

	// Recent messages carry the strongest signal for the language active RIGHT NOW.
	for (let i = messages.length - 1; i >= 0 && total < maxChars; i--) {
		const msg = messages[i];
		if (!msg?.parts) continue;
		for (let j = msg.parts.length - 1; j >= 0 && total < maxChars; j--) {
			const part = msg.parts[j];
			if (!part) continue;
			if (part.type === "text") push(part.text);
			else if (part.input && typeof part.input === "object") {
				const rec = part.input as Record<string, unknown>;
				if (typeof rec.question === "string") push(rec.question);
				else if (typeof rec.prompt === "string") push(rec.prompt);
				else if (typeof rec.statement === "string") push(rec.statement);
			}
		}
	}

	// Title fills in when a brand-new or short session has little message text yet.
	if (title && title !== "New session") push(title);
	return chunks.join("\n");
}
