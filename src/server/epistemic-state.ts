/**
 * Server-side Epistemic State & Closed-Loop Bridge Service.
 *
 * Joins:
 *   - Objective knowledge graph (stores.graphStore)
 *   - Teaching & Practice session records (stores.chatStore)
 *   - Flashcards FSRS-6 plugin records (read-only by default, with explicit
 *     closed-loop bridge helpers for Practice -> FSRS credit and cue minting)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import { getGraph } from "../core/graph.ts";
import {
	deriveEpistemicSnapshot,
	extractPracticeEvidence,
	extractTeachingChecks,
	type EpistemicSnapshot,
	type FlashcardScheduleSnapshot,
	type PracticeEvidence,
	type TeachingCheckEvidence,
} from "../core/epistemic-state.ts";
import {
	computeCalibrationProfile,
	extractCalibrationSamples,
	type CalibrationProfile,
	type CalibrationSample,
} from "../core/calibration.ts";
import { emit } from "../core/events.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { stores } from "./stores.ts";

interface RawFlashcardsFile {
	version: number;
	revision: number;
	settings?: { retention?: number; dayStart?: number };
	decks: Array<{ id: string; name: string; sourceId?: string | null; propositionIds: string[] }>;
	propositions: Record<
		string,
		{
			id: string;
			version?: number;
			suspended?: boolean;
			schedule?: {
				stability?: number;
				difficulty?: number;
				reps?: number;
				lapses?: number;
				state?: number;
				due?: number;
				last_review?: number | null;
			};
			cues?: Array<{
				id: string;
				question: string;
				answer: string;
				latestRating?: number | null;
				lastReviewedAt?: number | null;
				deleted?: boolean;
			}>;
			snapshot?: { name?: string; statement?: string };
		}
	>;
	reviews?: Array<Record<string, unknown>>;
	batches?: Array<Record<string, unknown>>;
}

function locateFlashcardsFile(): string | null {
	const candidates = [
		path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data", "flashcards", "flashcards.json"),
		path.join(/* turbopackIgnore: true */ PATHS.data, "plugins", "flashcards", "data", "flashcards.json"),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return null;
}

function readFlashcardsRaw(): { file: string; data: RawFlashcardsFile } | null {
	const file = locateFlashcardsFile();
	if (!file) return null;
	try {
		const data = JSON.parse(fs.readFileSync(file, "utf-8")) as RawFlashcardsFile;
		if (!data || typeof data !== "object" || !data.propositions) return null;
		return { file, data };
	} catch {
		return null;
	}
}

export function readFlashcardSchedules(): Map<string, FlashcardScheduleSnapshot> {
	const map = new Map<string, FlashcardScheduleSnapshot>();
	const found = readFlashcardsRaw();
	if (!found) return map;
	for (const [id, prop] of Object.entries(found.data.propositions)) {
		const s = prop.schedule ?? {};
		const activeCues = (prop.cues ?? []).filter((c) => !c.deleted);
		map.set(id, {
			propositionId: id,
			stability: typeof s.stability === "number" ? s.stability : 0,
			difficulty: typeof s.difficulty === "number" ? s.difficulty : 0,
			reps: typeof s.reps === "number" ? s.reps : 0,
			lapses: typeof s.lapses === "number" ? s.lapses : 0,
			state: typeof s.state === "number" ? s.state : 0,
			due: typeof s.due === "number" ? s.due : 0,
			lastReview: typeof s.last_review === "number" ? s.last_review : null,
			cueCount: activeCues.length,
			suspended: Boolean(prop.suspended),
		});
	}
	return map;
}

export function getEpistemicSnapshot(now = Date.now()): {
	epistemic: EpistemicSnapshot;
	calibration: CalibrationProfile;
} {
	const graph = getGraph(stores.graphStore);
	const summaries = stores.chatStore.listChats();
	const practice: PracticeEvidence[] = [];
	const teachingChecksByChat = new Map<string, TeachingCheckEvidence[]>();
	const calibrationSamples: CalibrationSample[] = [];

	for (const s of summaries) {
		const rec = stores.chatStore.getChat(s.id);
		if (!rec) continue;
		if (rec.kind === "practice") {
			practice.push(...extractPracticeEvidence(rec.id, rec.messages));
		} else {
			const checks = extractTeachingChecks(rec.id, rec.messages);
			if (checks.length > 0) teachingChecksByChat.set(rec.id, checks);
			calibrationSamples.push(...extractCalibrationSamples(rec.messages));
		}
	}

	const flashcards = readFlashcardSchedules();
	const epistemic = deriveEpistemicSnapshot({
		nodes: graph.nodes,
		chains: graph.chains,
		practice,
		teachingChecksByChat,
		flashcards,
		now,
	});
	const calibration = computeCalibrationProfile(calibrationSamples);
	return { epistemic, calibration };
}

/** Closed-loop credit: when Practice concludes cleanly (solved, rung null/R0/R1),
 *  gently advance any matching Flashcards proposition's due schedule so the
 *  learner does not waste time reviewing a fact they just deployed cold under load. */
export function creditFlashcardsFromPractice(
	propositionIds: readonly string[],
	rating: 3 | 4 = 3,
	now = Date.now(),
): number {
	const found = readFlashcardsRaw();
	if (!found || propositionIds.length === 0) return 0;
	let credited = 0;
	for (const id of propositionIds) {
		const prop = found.data.propositions[id];
		if (!prop || prop.suspended || !prop.schedule) continue;
		const s = prop.schedule;
		const prevStability = typeof s.stability === "number" && s.stability > 0 ? s.stability : 2.3;
		const multiplier = rating === 4 ? 2.2 : 1.7;
		const nextStability = Number(Math.min(3650, prevStability * multiplier).toFixed(4));
		const nextDays = Math.max(1, Math.round(nextStability));
		const before = { ...s };
		prop.schedule = {
			...s,
			stability: nextStability,
			reps: (s.reps ?? 0) + 1,
			state: 2,
			last_review: now,
			due: now + nextDays * 86_400_000,
			scheduled_days: nextDays,
		} as typeof prop.schedule;
		prop.version = (prop.version ?? 0) + 1;
		found.data.reviews ??= [];
		found.data.reviews.push({
			id: randomUUID(),
			propositionId: id,
			cueId: prop.cues?.[0]?.id ?? "practice-credit",
			rating,
			at: now,
			source: "practice-credit",
			before,
			after: prop.schedule,
		});
		credited++;
	}
	if (credited > 0) {
		found.data.revision = (found.data.revision ?? 0) + 1;
		writeFileAtomicSync(found.file, JSON.stringify(found.data), { allowInPlaceFallback: true });
		emit("plugin-message", { pluginId: "flashcards", topic: "state-changed", data: { reason: "practice-credit", credited } });
	}
	return credited;
}

/** Closed-loop cue minting: add a new Flashcards retrieval cue directly from
 *  a Practice `cue` miss (or Graph detail drawer), creating the proposition
 *  entry and deck membership cleanly if absent. */
export function mintFlashcardCue(params: {
	propositionId: string;
	question: string;
	answer: string;
}): { ok: true; cueId: string; deckId: string } | { ok: false; error: string } {
	const question = params.question.trim();
	const answer = params.answer.trim();
	if (!question || !answer) return { ok: false, error: "Question and answer are required" };

	const graph = getGraph(stores.graphStore);
	const node = graph.nodes.find((n) => n.id === params.propositionId);
	if (!node) return { ok: false, error: `Unknown proposition: ${params.propositionId}` };

	const defaultFile = path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data", "flashcards", "flashcards.json");
	const found = readFlashcardsRaw();
	const file = found?.file ?? defaultFile;
	const data: RawFlashcardsFile = found?.data ?? {
		version: 1,
		revision: 0,
		settings: { retention: 0.9, dayStart: 4 },
		decks: [],
		propositions: {},
		reviews: [],
		batches: [],
	};

	const birthSourceId = node.provenance[0]?.chatId ?? "unassigned";
	let deck = data.decks.find((d) => d.sourceId === birthSourceId);
	if (!deck) {
		const chatTitle = stores.chatStore.getChat(birthSourceId)?.title ?? "Practice Cues";
		deck = {
			id: `deck_${randomUUID().slice(0, 8)}`,
			name: chatTitle,
			sourceId: birthSourceId,
			propositionIds: [],
		};
		data.decks.push(deck);
	}
	if (!deck.propositionIds.includes(node.id)) deck.propositionIds.push(node.id);

	const cueId = `cue_${randomUUID().slice(0, 8)}`;
	const now = Date.now();
	const existing = data.propositions[node.id];
	if (existing) {
		existing.cues = [...(existing.cues ?? []), { id: cueId, question, answer, latestRating: null, lastReviewedAt: null }];
		existing.version = (existing.version ?? 0) + 1;
	} else {
		data.propositions[node.id] = {
			id: node.id,
			version: 1,
			schedule: { due: now, stability: 0, difficulty: 0, reps: 0, lapses: 0, state: 0, last_review: null },
			cues: [{ id: cueId, question, answer, latestRating: null, lastReviewedAt: null }],
			snapshot: { name: node.name, statement: node.statement },
		};
	}

	data.revision = (data.revision ?? 0) + 1;
	fs.mkdirSync(path.dirname(file), { recursive: true });
	writeFileAtomicSync(file, JSON.stringify(data), { allowInPlaceFallback: true });
	emit("plugin-message", { pluginId: "flashcards", topic: "state-changed", data: { reason: "cue-minted", propositionId: node.id, cueId } });
	return { ok: true, cueId, deckId: deck.id };
}
