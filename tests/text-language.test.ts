import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	detectTextLanguage,
	extractSessionLanguageSample,
	normalizeSpellcheckLanguage,
	resolveSpellcheckTarget,
	stripNonProse,
} from "../src/core/text-language.ts";

describe("dynamic text-box language detection for spellcheck", () => {
	it("detects Romanian with diacritics immediately, even on a single word", () => {
		const det = detectTextLanguage("explică");
		assert.equal(det.primary, "ro");
		assert.deepEqual(resolveSpellcheckTarget({ text: "Vreau să învăț despre funcția derivată" }), {
			lang: "ro",
			languages: ["ro"],
		});
	});

	it("detects Romanian written without diacritics", () => {
		const target = resolveSpellcheckTarget({
			text: "vreau sa invat despre ion si baltagul pentru bacalaureat",
		});
		assert.equal(target.lang, "ro");
		assert.deepEqual(target.languages, ["ro"]);
	});

	it("detects English cleanly and does not misclassify shared words like 'care' or 'in'", () => {
		assert.deepEqual(
			resolveSpellcheckTarget({ text: "Please take care in checking the derivative of this function" }),
			{ lang: "en", languages: ["en-US"] },
		);
	});

	it("supports genuine bilingual Romanian + English sentences with primary language first", () => {
		const target = resolveSpellcheckTarget({
			text: "Explică-mi te rog despre closure și why this function should return the same value",
		});
		assert.equal(target.lang, "ro");
		assert.deepEqual(target.languages, ["ro", "en-US"]);
	});

	it("strips LaTeX math, code blocks, URLs, and file paths before scoring", () => {
		const cleaned = stripNonProse(
			"```cpp\nint main() { return 0; }\n``` $$\\int_0^1 x^2 dx$$ https://example.com/the/and ~/notes/english.pdf Vreau să calculăm limita",
		);
		assert.doesNotMatch(cleaned, /main|example|english/);
		assert.equal(detectTextLanguage(cleaned).primary, "ro");
	});

	it("falls back to session context when the input box is empty or purely mathematical", () => {
		const roSession = extractSessionLanguageSample("Comentariu Baltagul", [
			{ role: "user", parts: [{ type: "text", text: "Vreau să repet caracterizarea personajului Vitoria Lipan." }] },
			{ role: "assistant", parts: [{ type: "text", text: "Începem cu trăsăturile morale și mijloacele de caracterizare." }] },
		]);
		assert.deepEqual(resolveSpellcheckTarget({ text: "", contextText: roSession }), {
			lang: "ro",
			languages: ["ro"],
		});
		assert.deepEqual(resolveSpellcheckTarget({ text: "f'(x) = 2x + 1", contextText: roSession }), {
			lang: "ro",
			languages: ["ro"],
		});
		// Typing English inside a Romanian session switches live to English
		assert.deepEqual(
			resolveSpellcheckTarget({
				text: "Actually please explain this part in English instead",
				contextText: roSession,
			}),
			{ lang: "en", languages: ["en-US"] },
		);
	});

	it("uses dictation preference when both draft and session context are empty", () => {
		assert.equal(normalizeSpellcheckLanguage("ro-RO"), "ro");
		assert.equal(normalizeSpellcheckLanguage("auto"), null);
		assert.deepEqual(resolveSpellcheckTarget({ text: "", contextText: "", preferredLanguage: "ro" }), {
			lang: "ro",
			languages: ["ro"],
		});
		assert.deepEqual(resolveSpellcheckTarget({ text: "", contextText: "", preferredLanguage: "auto" }), {
			lang: "en",
			languages: ["en-US"],
		});
	});
});
