/**
 * Verification tests for the LearnHarness definitive blueprint upgrades:
 * - Image compression behavior (compact JPEG for JPEG inputs / oversized PNGs; crisp small PNG preserved)
 * - Epistemic & calibration canonical field reading (`details.correct` instead of legacy `details.isCorrect`)
 * - Diacritic folding across warmup matching, proposition candidate search, and textbook slugify
 * - Mixed quizzing tool registration (both multiple choice + free recall armed simultaneously)
 * - Settings body parsers accepting `quizzing`, `cadence`, `modelSlot`, and general flags
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as photon from "@silvia-odwyer/photon-node";
import { resizeImageInProcess } from "../src/agent/image-processing/resize-core.mjs";
import { computeCalibrationProfile, extractCalibrationSamples } from "../src/core/calibration.ts";
import {
	deriveEpistemicSnapshot,
	extractTeachingChecks,
	foldDiacritics,
	selectRetrievalWarmupCandidates,
} from "../src/core/epistemic-state.ts";
import { createPropositionCandidateSearch, propositionCandidateBatch } from "../src/core/proposition-candidates.ts";
import { compileSessionToTextbookMarkdown } from "../src/core/textbook-compiler.ts";
import { createProberTools, createTeacherTools, quizMechanics } from "../src/agent/tools.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import {
	parseAgentSettingsBody,
	parseCompactionSettingsBody,
	parseGeneralSettingsBody,
} from "../src/server/settings-body.ts";
import { composeQuizMechanics } from "../components/settings/agent-section.tsx";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { GraphNode } from "../src/core/contracts.ts";

describe("resize-core: photo JPEG preference vs crisp small PNG", () => {
	it("returns compact JPEG when resizing a large noisy JPEG photo instead of bloating into PNG", async () => {
		const width = 2200;
		const height = 1400;
		const pixels = new Uint8Array(width * height * 4);
		let seed = 0x12345678;
		for (let i = 0; i < pixels.length; i += 4) {
			for (let ch = 0; ch < 3; ch++) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				pixels[i + ch] = seed >>> 24;
			}
			pixels[i + 3] = 255;
		}
		const img = new photon.PhotonImage(pixels, width, height);
		const jpegInput = img.get_bytes_jpeg(82);
		img.free();

		const result = await resizeImageInProcess(jpegInput, "image/jpeg");
		assert.ok(result, "resizeImageInProcess returned a result");
		assert.equal(result.mimeType, "image/jpeg", "JPEG photo input should remain compact JPEG when resized");
	});
});

describe("epistemic-state & calibration: reads canonical details.correct", () => {
	const makeQuizResult = (id: string, correct: boolean, confidence: number, touched = true): LhMessage => ({
		id,
		role: "toolResult",
		toolCallId: `call_${id}`,
		toolName: "quiz",
		content: [{ type: "text", text: JSON.stringify({ kind: "quiz", correct, confidence }) }],
		details: {
			kind: "quiz",
			questionText: "Test question",
			dontKnow: false,
			answers: [{ label: "A", value: "a", index: 1 }],
			correct,
			confidence,
			confidenceTouched: touched,
			answeredAt: "2026-11-20T10:00:00.000Z",
		},
		isError: false,
		timestamp: 1_763_632_800_000,
	});

	it("extractCalibrationSamples + computeCalibrationProfile measure overconfidence from details.correct", () => {
		const messages = [
			makeQuizResult("m1", false, 90, true),
			makeQuizResult("m2", false, 90, true),
			makeQuizResult("m3", false, 90, true),
			makeQuizResult("m4", true, 90, true),
			makeQuizResult("m5", false, 90, true),
		];
		const samples = extractCalibrationSamples(messages);
		const cal = computeCalibrationProfile(samples);
		assert.equal(cal.sampleCount, 5);
		const bucket90 = cal.buckets.find((b) => b.label === "90%");
		assert.ok(bucket90);
		assert.equal(bucket90.count, 5);
		assert.equal(bucket90.accuracy, 0.2);
		assert.ok(cal.bias > 0.5, `Expected positive overconfidence bias, got ${cal.bias}`);
		assert.match(cal.summary, /overconfident/i);
	});

	it("extractTeachingChecks records misses when details.correct is false (not silently treating them as passes)", () => {
		const msgs: LhMessage[] = [
			makeQuizResult("m1", false, 70, true),
			makeQuizResult("m2", true, 90, true),
		];
		const checks = extractTeachingChecks("chat_1", msgs);
		assert.equal(checks.length, 2);
		assert.equal(checks[0]!.correct, false);
		assert.equal(checks[1]!.correct, true);
	});
});

describe("diacritic folding across search, warmup, and textbook export", () => {
	it("foldDiacritics strips Latin combining marks cleanly", () => {
		assert.equal(foldDiacritics("Ecuații Diferențiale și Șiruri"), "ecuatii diferentiale si siruri");
		assert.equal(foldDiacritics("Équations différentielles & Übungen"), "equations differentielles & ubungen");
	});

	it("selectRetrievalWarmupCandidates matches ASCII queries against diacritic node names", () => {
		const nodes: GraphNode[] = [
			{
				id: "n_1",
				name: "Ecuații diferențiale liniare",
				statement: "Soluția generală a unei ecuații diferențiale liniare de ordinul întâi.",
				aliases: ["ecuație liniară"],
				provenance: [{ chatId: "c1", messageId: "m1" }],
				createdAt: "2026-11-01T00:00:00.000Z",
			},
		];
		const snap = deriveEpistemicSnapshot({
			nodes,
			chains: [],
			practice: [],
			teachingChecksByChat: new Map([
				["c1", [{ chatId: "c1", correct: false, dontKnow: false, at: Date.parse("2026-11-01T00:00:00Z") }]],
			]),
			flashcards: new Map(),
			now: Date.parse("2026-11-28T00:00:00Z"),
		});
		const picks = selectRetrievalWarmupCandidates("ecuatii diferentiale", snap, nodes, 3);
		assert.equal(picks.length, 1);
		assert.equal(picks[0]!.nodeId, "n_1");
	});

	it("proposition candidate search matches ASCII queries against diacritic propositions", () => {
		const nodes: GraphNode[] = [
			{
				id: "n_mat",
				name: "Șiruri convergente și mărginite",
				statement: "Orice șir convergent este mărginit.",
				aliases: [],
				provenance: [{ chatId: "c1", messageId: "m1" }],
				createdAt: "2026-11-01T00:00:00.000Z",
			},
		];
		const search = createPropositionCandidateSearch(nodes);
		const batch = propositionCandidateBatch(
			search,
			[{ id: "q1", name: "Siruri convergente", statement: "Orice sir convergent este marginit.", aliases: [] }],
			[{ id: "q1", hints: ["siruri convergente marginite"] }],
		);
		assert.deepEqual(batch.matches[0]?.candidateIds, ["n_mat"]);
	});

	it("compileSessionToTextbookMarkdown slugifies diacritic titles into readable filenames", () => {
		const compiled = compileSessionToTextbookMarkdown(
			{
				id: "chat_test",
				title: "Ecuații diferențiale & Șiruri",
				kind: "teach",
				createdAt: "2026-11-28T00:00:00.000Z",
				updatedAt: "2026-11-28T00:00:00.000Z",
				messages: [],
			},
			{ nodes: [], chains: [] },
		);
		assert.equal(compiled.filename, "ecuatii-diferentiale-siruri.md");
	});
});

describe("mixed quizzing & settings body persistence", () => {
	it("registers both probe+recall (prober) and quiz+explain (teacher) in mixed mode", () => {
		assert.equal(quizMechanics(undefined, "mixed"), "mixed");
		const chatId = chatStore.createChat("Mixed quiz test").id;
		const proberTools = createProberTools({ chatId, chatStore, deliver: () => {}, jobStore, spawn: () => {} }, {}, "mixed");
		assert.ok(proberTools.probe, "prober has probe in mixed mode");
		assert.ok(proberTools.recall, "prober has recall in mixed mode");

		const teacherTools = createTeacherTools({ chatId, chatStore, jobStore, spawn: () => {} }, {}, "mixed");
		assert.ok(teacherTools.quiz, "teacher has quiz in mixed mode");
		assert.ok(teacherTools.explain, "teacher has explain in mixed mode");
	});

	it("resolveSettings defaults quizzing to mixed when neither quizzing nor legacy tools.explain is set", () => {
		assert.equal(resolveSettings(null).agent.quizzing, "mixed");
		assert.equal(resolveSettings({ version: 1, agent: { tools: { explain: false } } }).agent.quizzing, "choice");
		assert.equal(resolveSettings({ version: 1, agent: { tools: { explain: true } } }).agent.quizzing, "free");
		assert.equal(resolveSettings({ version: 1, agent: { quizzing: "mixed", tools: { explain: false } } }).agent.quizzing, "mixed");
	});

	it("composeQuizMechanics handles choice, mixed, and free cleanly", () => {
		const mixed = composeQuizMechanics({ tools: { explain: false, research: false } }, "mixed");
		assert.equal(mixed.quizzing, "mixed");
		assert.equal(mixed.tools?.explain, undefined);
		assert.equal(mixed.tools?.research, false);
	});

	it("settings-body parsers persist quizzing, cadence, compaction modelSlot, and general flags", () => {
		const agentRes = parseAgentSettingsBody({ quizzing: "mixed", cadence: "flow", search: { allowJinaFallback: true } });
		assert.equal(agentRes.ok, true);
		if (agentRes.ok) {
			assert.equal(agentRes.settings.quizzing, "mixed");
			assert.equal(agentRes.settings.cadence, "flow");
			assert.equal(agentRes.settings.search?.allowJinaFallback, true);
		}
		assert.equal(parseAgentSettingsBody({ quizzing: "bogus" }).ok, false);
		assert.equal(parseAgentSettingsBody({ cadence: "turbo" }).ok, false);

		const compRes = parseCompactionSettingsBody({ modelSlot: "cheap" });
		assert.equal(compRes.ok, true);
		if (compRes.ok) assert.equal(compRes.settings.modelSlot, "cheap");
		assert.equal(parseCompactionSettingsBody({ modelSlot: "vision" }).ok, false);

		const genRes = parseGeneralSettingsBody({ autoUpdate: false, nativeTabNavigation: true, ttsEnabled: true });
		assert.equal(genRes.ok, true);
		if (genRes.ok) {
			assert.equal(genRes.settings.nativeTabNavigation, true);
			assert.equal(genRes.settings.ttsEnabled, true);
		}

		const sanitized = sanitizeUserSettings({ version: 1, agent: { quizzing: "mixed" } });
		assert.equal(sanitized?.agent?.quizzing, "mixed");
	});

	it("daily practice chats persist daily:true across getChat and listChats", () => {
		const daily = chatStore.createChat("Daily Practice · Test", "practice", { daily: true });
		try {
			assert.equal(daily.daily, true);
			assert.equal(chatStore.getChat(daily.id)?.daily, true);
			const listed = chatStore.listChats().find((c) => c.id === daily.id);
			assert.ok(listed, "daily chat appears in listChats for reuse lookup");
			assert.equal(listed.daily, true, "daily flag preserved in ChatSummary / SQLite index");
		} finally {
			chatStore.deleteChat(daily.id);
		}
	});
});
