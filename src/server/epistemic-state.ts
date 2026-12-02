/**
 * Server-side Epistemic State & Closed-Loop Bridge Service.
 *
 * Joins:
 *   - Objective knowledge graph (stores.graphStore)
 *   - Teaching & Practice session records (stores.chatStore, mtime-cached)
 *   - Flashcards FSRS-6 plugin records (read-only snapshot; all mutations route
 *     through the Flashcards plugin's own RPC handlers so its in-memory store
 *     remains the single writer and never clobbers external updates)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { getGraph } from "../core/graph.ts";
import {
	deriveEpistemicSnapshot,
	extractPracticeEvidence,
	extractTeachingChecks,
	foldDiacritics,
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
import { expandFolderSubtreeIds, sourceIdsInFolders } from "../core/source-organization.ts";
import { getPluginHost } from "./plugins.ts";
import { stores } from "./stores.ts";

interface RawFlashcardsFile {
	version: number;
	revision: number;
	settings?: { retention?: number; dayStart?: number };
	decks: Array<{ id: string; name: string; sourceId?: string | null; newLimit?: number; propositionIds: string[] }>;
	propositions: Record<
		string,
		{
			id: string;
			origin?: string;
			version?: number;
			suspended?: boolean;
			buriedUntilDay?: string;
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
	reviews?: Array<{ introduced?: boolean; at?: number; deckIds?: string[] }>;
	batches?: Array<Record<string, unknown>>;
}

interface CachedChatEvidence {
	mtimeMs: number;
	kind: string;
	practice: PracticeEvidence[];
	checks: TeachingCheckEvidence[];
	calibration: CalibrationSample[];
}

const g = globalThis as typeof globalThis & {
	__lhEpistemicChatCache?: Map<string, CachedChatEvidence>;
};
function chatEvidenceCache(): Map<string, CachedChatEvidence> {
	return (g.__lhEpistemicChatCache ??= new Map());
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
		const data = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as RawFlashcardsFile;
		if (!data || typeof data !== "object" || !data.propositions) return null;
		return { file, data };
	} catch {
		return null;
	}
}

function studyDayKey(now: number, dayStart: number): { day: string; start: number; end: number } {
	const d = new Date(now);
	const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), dayStart, 0, 0, 0);
	if (now < start.getTime()) start.setDate(start.getDate() - 1);
	const end = new Date(start);
	end.setDate(end.getDate() + 1);
	const key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
	return { day: key, start: start.getTime(), end: end.getTime() };
}

/** Count all flashcards ready to review right now across every deck (due reviews +
 *  available daily new introductions up to each deck's `newLimit`). When scoped to
 *  subject folder(s), graph cards filter to `liveGraphIds` and file/manual cards
 *  only count if their deck name matches an active folder name. */
export function readFlashcardReadyCount(
	now = Date.now(),
	liveGraphIds?: ReadonlySet<string>,
	scopedFolderNames?: readonly string[],
): number {
	const found = readFlashcardsRaw();
	if (!found) return 0;
	const data = found.data;
	const dayStart = typeof data.settings?.dayStart === "number" ? data.settings.dayStart : 4;
	const { day, start, end } = studyDayKey(now, dayStart);
	const decks = Array.isArray(data.decks) ? data.decks : [];
	if (decks.length === 0) return 0;

	const newUsed: Record<string, number> = {};
	for (const d of decks) newUsed[d.id] = 0;
	for (const r of data.reviews ?? []) {
		if (r?.introduced && typeof r.at === "number" && r.at >= start && r.at < end) {
			for (const did of r.deckIds ?? []) {
				if (did in newUsed) newUsed[did] = (newUsed[did] ?? 0) + 1;
			}
		}
	}

	const isScoped = Array.isArray(scopedFolderNames) && scopedFolderNames.length > 0;
	const foldedFolderNeedles = isScoped
		? scopedFolderNames.map((n) => foldDiacritics(n).trim()).filter(Boolean)
		: [];
	const deckMatchesFolder = (deckName: string | undefined): boolean => {
		if (!isScoped) return true;
		const folded = foldDiacritics(deckName ?? "").trim();
		if (!folded) return false;
		return foldedFolderNeedles.some((needle) => folded.includes(needle) || needle.includes(folded));
	};

	const isLiveProp = (p: RawFlashcardsFile["propositions"][string], deckMatches: boolean): boolean => {
		if (p.origin === "file" || p.origin === "manual") return !isScoped || deckMatches;
		return liveGraphIds ? liveGraphIds.has(p.id) : true;
	};

	const seenDue = new Set<string>();
	const seenNew = new Set<string>();
	const simUsed = { ...newUsed };

	for (const d of decks) {
		const limit = typeof d.newLimit === "number" && Number.isFinite(d.newLimit) ? d.newLimit : 20;
		const dMatch = deckMatchesFolder((d as { name?: string }).name);
		for (const pid of d.propositionIds ?? []) {
			const p = data.propositions[pid];
			if (!p || p.suspended || p.buriedUntilDay === day || !isLiveProp(p, dMatch)) continue;
			const hasCue = (p.cues ?? []).some((c) => !c.deleted);
			if (!hasCue) continue;
			const st = p.schedule?.state ?? 0;
			const due = p.schedule?.due ?? 0;
			if (st !== 0) {
				const isDue = st === 2 ? due < end : due <= now;
				if (isDue) seenDue.add(pid);
			} else if (!seenNew.has(pid) && (simUsed[d.id] ?? 0) < limit) {
				seenNew.add(pid);
				for (const other of decks) {
					if (other.propositionIds?.includes(pid)) {
						simUsed[other.id] = (simUsed[other.id] ?? 0) + 1;
					}
				}
			}
		}
	}
	return seenDue.size + seenNew.size;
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

function readChatEvidenceCached(chatId: string): CachedChatEvidence | null {
	const cache = chatEvidenceCache();
	const filePath = path.join(/* turbopackIgnore: true */ PATHS.chats, `${chatId}.json`);
	let mtimeMs = -1;
	try {
		mtimeMs = fs.statSync(filePath).mtimeMs;
	} catch {
		// Fall back to direct store read when chatStore is custom/in-memory (tests)
	}
	const cached = cache.get(chatId);
	if (cached && mtimeMs > 0 && Math.abs(cached.mtimeMs - mtimeMs) <= 0.5) {
		return cached;
	}
	const rec = stores.chatStore.getChat(chatId);
	if (!rec) {
		cache.delete(chatId);
		return null;
	}
	const kind = rec.kind ?? "teach";
	const entry: CachedChatEvidence = {
		mtimeMs: mtimeMs > 0 ? mtimeMs : Date.now(),
		kind,
		practice: kind === "practice" ? extractPracticeEvidence(rec.id, rec.messages) : [],
		checks: kind === "practice" ? [] : extractTeachingChecks(rec.id, rec.messages),
		calibration: kind === "practice" ? [] : extractCalibrationSamples(rec.messages),
	};
	if (mtimeMs > 0) cache.set(chatId, entry);
	return entry;
}

export function getEpistemicSnapshot(
	now = Date.now(),
	opts?: { folderIds?: readonly string[] },
): {
	epistemic: EpistemicSnapshot;
	calibration: CalibrationProfile;
} {
	const graph = getGraph(stores.graphStore);
	const summaries = stores.chatStore.listChats();
	const liveChatIds = new Set(summaries.map((s) => s.id));
	const cache = chatEvidenceCache();
	for (const id of cache.keys()) {
		if (!liveChatIds.has(id)) cache.delete(id);
	}

	const practice: PracticeEvidence[] = [];
	const teachingChecksByChat = new Map<string, TeachingCheckEvidence[]>();
	const calibrationSamples: CalibrationSample[] = [];

	for (const s of summaries) {
		const ev = readChatEvidenceCached(s.id);
		if (!ev) continue;
		if (ev.practice.length > 0) practice.push(...ev.practice);
		if (ev.checks.length > 0) teachingChecksByChat.set(s.id, ev.checks);
		if (ev.calibration.length > 0) calibrationSamples.push(...ev.calibration);
	}

	let scopedNodeIds: Set<string> | undefined;
	let scopedFolderNames: string[] | undefined;
	const folderIds = opts?.folderIds?.filter((id) => typeof id === "string" && id.trim().length > 0) ?? [];
	if (folderIds.length > 0) {
		try {
			const org = stores.sourceOrganizationStore.read();
			const matchingSources = sourceIdsInFolders(org, folderIds);
			const subtreeFolderIds = expandFolderSubtreeIds(org, folderIds);
			scopedFolderNames = org.folders.filter((f) => subtreeFolderIds.has(f.id)).map((f) => f.name);
			scopedNodeIds = new Set<string>();
			for (const node of graph.nodes) {
				if (node.provenance.some((p) => matchingSources.has(p.chatId))) {
					scopedNodeIds.add(node.id);
				}
			}
		} catch {
			// Fall back to unscoped snapshot if organization is unavailable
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
		...(scopedNodeIds ? { scopedNodeIds } : {}),
	});
	const liveGraphIds = scopedNodeIds ?? new Set(graph.nodes.map((n) => n.id));
	epistemic.readyFlashcardsCount = readFlashcardReadyCount(now, liveGraphIds, scopedFolderNames);
	const calibration = computeCalibrationProfile(calibrationSamples);
	return { epistemic, calibration };
}

/** Closed-loop Practice ↔ Flashcards FSRS sync:
 *  - Clean solves (rating 3 or 4) advance matching Flashcards via FSRS math.
 *  - Heavy-hint solves (rating 2) or misses/surrenders (rating 1) penalize/resurface
 *    matching Flashcards via FSRS so forgotten propositions come back for review. */
export async function creditFlashcardsFromPractice(
	propositionIds: readonly string[],
	rating: 1 | 2 | 3 | 4 = 3,
): Promise<number> {
	if (propositionIds.length === 0) return 0;
	try {
		const host = await getPluginHost();
		const res = (await host.call("flashcards", "credit-practice", {
			propositionIds: [...propositionIds],
			rating,
		})) as { credited?: number } | undefined;
		return typeof res?.credited === "number" ? res.credited : 0;
	} catch {
		// Flashcards plugin disabled or unavailable — best-effort bridge.
		return 0;
	}
}

/** Closed-loop cue minting: add a new Flashcards retrieval cue directly through
 *  the Flashcards plugin's own store so deck limits and schedules stay valid. */
export async function mintFlashcardCue(params: {
	propositionId: string;
	question: string;
	answer: string;
}): Promise<{ ok: true; cueId: string; deckId: string } | { ok: false; error: string }> {
	const question = params.question.trim();
	const answer = params.answer.trim();
	if (!question || !answer) return { ok: false, error: "Question and answer are required" };

	const graph = getGraph(stores.graphStore);
	const node = graph.nodes.find((n) => n.id === params.propositionId);
	if (!node) return { ok: false, error: `Unknown proposition: ${params.propositionId}` };

	const birthSourceId = node.provenance[0]?.chatId ?? "unassigned";
	const deckName = stores.chatStore.getChat(birthSourceId)?.title ?? "Practice Cues";

	try {
		const host = await getPluginHost();
		const res = (await host.call("flashcards", "mint-cue", {
			propositionId: node.id,
			question,
			answer,
			deckName,
		})) as { ok?: boolean; cueId?: string; deckId?: string } | undefined;
		if (res?.ok && res.cueId && res.deckId) {
			return { ok: true, cueId: res.cueId, deckId: res.deckId };
		}
		return { ok: false, error: "Flashcards plugin did not confirm cue creation." };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message : "Flashcards plugin is unavailable." };
	}
}
