/**
 * Derived Epistemic State Engine (pure, browser-safe).
 *
 * Preserves LearnHarness's foundational invariant: the Knowledge Graph
 * (nodes.jsonl / chains.jsonl) remains 100% objective world-knowledge with
 * ZERO mastery scalars stored in it. All learner epistemic state is derived
 * at read time by joining:
 *   1. Teaching check outcomes (verdict, confidence, dontKnow, timestamps)
 *   2. Practice conclude traces (outcome, hint rung R0-R5, missClass, retest)
 *   3. Flashcards FSRS-6 memory schedules (stability, difficulty, lapses, due)
 *
 * Propagates fragility along conjunctive reasoning chains [A, B] => C to
 * compute each proposition's Epistemic Blast Radius: how many downstream
 * conclusions stand on sand when a premise decays or is misconceived.
 */

import type { GraphChain, GraphNode } from "./contracts/graph.ts";
import type { LhMessage } from "./native-messages.ts";

// FSRS-6 decay constants (matching plugins/flashcards/src/scheduler.cjs)
const FSRS_DECAY = -0.1542;
const FSRS_FACTOR = Number((Math.exp(Math.pow(FSRS_DECAY, -1) * Math.log(0.9)) - 1).toFixed(8));
const DAY_MS = 86_400_000;

export type EpistemicStatus =
	| "untested"
	| "misconceived"
	| "fragile"
	| "decaying"
	| "lesson-active"
	| "retrievable"
	| "solid";

export interface FlashcardScheduleSnapshot {
	propositionId: string;
	stability: number;
	difficulty: number;
	reps: number;
	lapses: number;
	state: number; // 0=New, 1=Learning, 2=Review, 3=Relearning
	due: number;
	lastReview: number | null;
	cueCount: number;
	suspended?: boolean;
}

export interface PracticeEvidence {
	chatId: string;
	targetIds: string[];
	outcome: "solved" | "solvedWithHints" | "movedOn" | "surrendered" | "dismissed";
	rung: "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;
	missClass: "cue" | "discrimination" | "execution" | "careless" | "structural" | null;
	retest: boolean;
	at: number;
}

export interface TeachingCheckEvidence {
	chatId: string;
	messageId?: string;
	/** ID of the assistant message whose toolCall posed this check. */
	assistantMessageId?: string;
	/** Ordered index of the posing assistant message in the chat transcript. */
	assistantMessageIndex?: number;
	correct: boolean;
	dontKnow: boolean;
	confidence?: number;
	at: number;
}

export interface NodeEpistemicState {
	nodeId: string;
	name: string;
	status: EpistemicStatus;
	/** Estimated current retrievability in [0, 1]. */
	retrievability: number;
	/** Number of downstream conclusions whose derivations depend on this node. */
	downstreamCount: number;
	/** Upstream premise IDs that are currently misconceived, fragile, or decaying. */
	sandFoundations: string[];
	/** Risk score = (1 - R) * (1 + downstreamCount) + misconception/fragility weight. */
	blastRadius: number;
	/** Centrality (total chains referencing this node as a premise). */
	premiseLoad: number;
	/** Latest observed timestamp across teaching, practice, and flashcards. */
	lastSeenAt: number | null;
	practiceStats: {
		attempts: number;
		cleanSolves: number;
		hintedSolves: number;
		misses: number;
		lastMissClass: PracticeEvidence["missClass"];
		lastRung: PracticeEvidence["rung"];
	};
	flashcardStats: {
		hasCards: boolean;
		cueCount: number;
		stability: number;
		lapses: number;
		due: boolean;
		leech: boolean;
	};
	teachingStats: {
		sessionCount: number;
		checkPasses: number;
		checkMisses: number;
	};
}

export interface DailyPracticePick {
	nodeId: string;
	name: string;
	statement: string;
	reason: "blast-radius" | "cold-transfer" | "misconception" | "decaying";
	priority: number;
	status: EpistemicStatus;
	retrievability: number;
	downstreamCount: number;
}

export interface EpistemicSnapshot {
	computedAt: string;
	totalNodes: number;
	counts: Record<EpistemicStatus, number>;
	averageRetrievability: number;
	dueFlashcardsCount: number;
	/** Total flashcards ready to review right now (due reviews + available new cards across all decks). */
	readyFlashcardsCount?: number;
	leechCount: number;
	nodes: Record<string, NodeEpistemicState>;
	topFragile: NodeEpistemicState[];
	dailyQueue: DailyPracticePick[];
}

/** Exact FSRS-6 retrievability R(t, S) in [0, 1]. */
export function fsrsRetrievability(elapsedDays: number, stability: number): number {
	if (!(stability > 0)) return 0;
	if (elapsedDays <= 0) return 1;
	const val = Math.pow(1 + (FSRS_FACTOR * elapsedDays) / stability, FSRS_DECAY);
	return Math.max(0, Math.min(1, Number(val.toFixed(4))));
}

/** Extract all practice conclude events (paired with their preceding accepted problem targets) from chat messages. */
export function extractPracticeEvidence(chatId: string, messages: readonly LhMessage[]): PracticeEvidence[] {
	const erroredCallIds = new Set<string>();
	for (const m of messages) {
		if (m.role === "toolResult" && m.isError === true && typeof (m as { toolCallId?: unknown }).toolCallId === "string") {
			erroredCallIds.add((m as { toolCallId: string }).toolCallId);
		}
	}
	const out: PracticeEvidence[] = [];
	let currentTargets: string[] = [];
	for (const m of messages) {
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		const ts = typeof m.timestamp === "number" ? m.timestamp : Date.now();
		for (const block of m.content) {
			if (block.type !== "toolCall") continue;
			if (typeof block.id === "string" && erroredCallIds.has(block.id)) continue;
			if (block.name === "problem" || block.name === "coding_problem" || block.name === "sketch_problem" || block.name === "derivation_problem") {
				const args = (block.arguments ?? {}) as { target?: unknown };
				currentTargets = Array.isArray(args.target)
					? args.target.filter((t): t is string => typeof t === "string" && t.length > 0)
					: [];
			} else if (block.name === "conclude" && currentTargets.length > 0) {
				const args = (block.arguments ?? {}) as Partial<PracticeEvidence>;
				if (args.outcome && args.outcome !== "dismissed") {
					out.push({
						chatId,
						targetIds: [...currentTargets],
						outcome: args.outcome,
						rung: args.rung ?? null,
						missClass: args.missClass ?? null,
						retest: Boolean(args.retest),
						at: ts,
					});
				}
				currentTargets = [];
			}
		}
	}
	return out;
}

/** Extract teaching check outcomes from chat messages, linked back to the posing assistant message. */
export function extractTeachingChecks(chatId: string, messages: readonly LhMessage[]): TeachingCheckEvidence[] {
	const callToAssistant = new Map<string, { id?: string; index: number }>();
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const block of m.content) {
			if (block.type === "toolCall" && typeof block.id === "string") {
				callToAssistant.set(block.id, { id: m.id, index: i });
			}
		}
	}
	const out: TeachingCheckEvidence[] = [];
	for (const m of messages) {
		if (m.role !== "toolResult") continue;
		if (m.toolName !== "quiz" && m.toolName !== "probe" && m.toolName !== "explain" && m.toolName !== "recall") continue;
		const details = (m as { details?: Record<string, unknown> }).details;
		if (!details) continue;
		const dontKnow = Boolean(details.dontKnow);
		const isCorrect =
			typeof details.correct === "boolean"
				? details.correct
				: typeof details.isCorrect === "boolean"
					? details.isCorrect
					: !dontKnow;
		const confidence = typeof details.confidence === "number" ? details.confidence : undefined;
		const callId = (m as { toolCallId?: string }).toolCallId;
		const origin = typeof callId === "string" ? callToAssistant.get(callId) : undefined;
		out.push({
			chatId,
			messageId: m.id,
			...(origin?.id ? { assistantMessageId: origin.id } : {}),
			...(origin !== undefined ? { assistantMessageIndex: origin.index } : {}),
			correct: isCorrect && !dontKnow,
			dontKnow,
			confidence,
			at: typeof m.timestamp === "number" ? m.timestamp : Date.now(),
		});
	}
	return out;
}

/** Compute downstream transitive dependents and premise-load counts over conjunctive chains. */
export function computeGraphDependence(
	nodes: readonly GraphNode[],
	chains: readonly GraphChain[],
): {
	downstreamOf: Map<string, Set<string>>;
	upstreamOf: Map<string, Set<string>>;
	premiseLoad: Map<string, number>;
} {
	const children = new Map<string, Set<string>>();
	const parents = new Map<string, Set<string>>();
	const premiseLoad = new Map<string, number>();

	for (const c of chains) {
		for (const p of c.premises) {
			premiseLoad.set(p, (premiseLoad.get(p) ?? 0) + 1);
			let ch = children.get(p);
			if (!ch) children.set(p, (ch = new Set()));
			ch.add(c.conclusion);

			let pa = parents.get(c.conclusion);
			if (!pa) parents.set(c.conclusion, (pa = new Set()));
			pa.add(p);
		}
	}

	const walk = (start: string, adj: Map<string, Set<string>>): Set<string> => {
		const visited = new Set<string>();
		const stack = [...(adj.get(start) ?? [])];
		while (stack.length > 0) {
			const cur = stack.pop()!;
			if (cur === start || visited.has(cur)) continue;
			visited.add(cur);
			for (const nxt of adj.get(cur) ?? []) {
				if (!visited.has(nxt)) stack.push(nxt);
			}
		}
		return visited;
	};

	const downstreamOf = new Map<string, Set<string>>();
	const upstreamOf = new Map<string, Set<string>>();
	for (const n of nodes) {
		downstreamOf.set(n.id, walk(n.id, children));
		upstreamOf.set(n.id, walk(n.id, parents));
	}
	return { downstreamOf, upstreamOf, premiseLoad };
}

export interface DeriveEpistemicInput {
	nodes: readonly GraphNode[];
	chains: readonly GraphChain[];
	practice: readonly PracticeEvidence[];
	teachingChecksByChat: ReadonlyMap<string, readonly TeachingCheckEvidence[]>;
	flashcards: ReadonlyMap<string, FlashcardScheduleSnapshot>;
	now?: number;
	leechThreshold?: number;
	/** Optional subset of proposition IDs (e.g. from selected subject folders) to scope snapshot aggregates and dailyQueue while still computing blast radius on the full dependency graph. */
	scopedNodeIds?: ReadonlySet<string>;
}

/** Pure derivation of the full Epistemic State Snapshot. */
export function deriveEpistemicSnapshot(input: DeriveEpistemicInput): EpistemicSnapshot {
	const now = input.now ?? Date.now();
	const leechThreshold = input.leechThreshold ?? 3;
	const { downstreamOf, upstreamOf, premiseLoad } = computeGraphDependence(input.nodes, input.chains);

	// Group practice events by target proposition ID
	const practiceByNode = new Map<string, PracticeEvidence[]>();
	for (const ev of input.practice) {
		for (const id of ev.targetIds) {
			let list = practiceByNode.get(id);
			if (!list) practiceByNode.set(id, (list = []));
			list.push(ev);
		}
	}
	for (const list of practiceByNode.values()) list.sort((a, b) => a.at - b.at);

	const nodeStates: Record<string, NodeEpistemicState> = {};
	const counts: Record<EpistemicStatus, number> = {
		untested: 0,
		misconceived: 0,
		fragile: 0,
		decaying: 0,
		"lesson-active": 0,
		retrievable: 0,
		solid: 0,
	};

	let dueFlashcardsCount = 0;
	let leechCount = 0;

	for (const node of input.nodes) {
		const pEvents = practiceByNode.get(node.id) ?? [];
		const fc = input.flashcards.get(node.id);

		// Teaching session provenance stats: prefer message-anchored check attribution
		// when provenance carries messageIds; fall back to session-wide checks otherwise.
		const sessionIds = new Set(node.provenance.map((p) => p.chatId).filter((id) => !id.startsWith("src_")));
		const provenanceMsgIdsByChat = new Map<string, Set<string>>();
		for (const p of node.provenance) {
			if (p.chatId.startsWith("src_")) continue;
			if (p.messageId) {
				let set = provenanceMsgIdsByChat.get(p.chatId);
				if (!set) provenanceMsgIdsByChat.set(p.chatId, (set = new Set()));
				set.add(p.messageId);
			}
		}
		let checkPasses = 0;
		let checkMisses = 0;
		let latestTeachingAt: number | null = null;
		for (const cid of sessionIds) {
			const checks = input.teachingChecksByChat.get(cid) ?? [];
			const anchoredIds = provenanceMsgIdsByChat.get(cid);
			let matched = checks;
			if (anchoredIds && anchoredIds.size > 0) {
				const direct = checks.filter((chk) => chk.assistantMessageId && anchoredIds.has(chk.assistantMessageId));
				if (direct.length > 0) matched = direct;
			}
			for (const chk of matched) {
				if (chk.correct) checkPasses++;
				else checkMisses++;
				if (latestTeachingAt === null || chk.at > latestTeachingAt) latestTeachingAt = chk.at;
			}
		}

		// Practice stats
		let cleanSolves = 0;
		let hintedSolves = 0;
		let misses = 0;
		for (const ev of pEvents) {
			const lowHint = ev.rung === null || ev.rung === "R0" || ev.rung === "R1";
			if (ev.outcome === "solved" && lowHint) cleanSolves++;
			else if (ev.outcome === "solved" || ev.outcome === "solvedWithHints") hintedSolves++;
			else misses++;
		}
		const latestPractice = pEvents.length > 0 ? pEvents[pEvents.length - 1]! : null;

		// Flashcard stats
		const hasCards = Boolean(fc && fc.cueCount > 0);
		const fcDue = Boolean(fc && !fc.suspended && fc.state !== 0 && fc.due <= now);
		const fcLeech = Boolean(fc && fc.lapses >= leechThreshold);
		if (fcDue) dueFlashcardsCount++;
		if (fcLeech) leechCount++;

		// Compute retrievability R(t) from the strongest available signal
		const createdAtMs = Date.parse(node.createdAt) || now;
		let retrievability = 0.45; // untested baseline
		let lastSeenAt: number | null = latestTeachingAt;

		if (fc && fc.stability > 0 && fc.lastReview !== null) {
			const elapsedDays = Math.max(0, (now - fc.lastReview) / DAY_MS);
			retrievability = fsrsRetrievability(elapsedDays, fc.stability);
			lastSeenAt = Math.max(lastSeenAt ?? 0, fc.lastReview);
		} else if (latestPractice) {
			const elapsedDays = Math.max(0, (now - latestPractice.at) / DAY_MS);
			const pseudoStability = cleanSolves >= 2 ? 21 : cleanSolves === 1 ? 8 : hintedSolves > 0 ? 4 : 1.5;
			retrievability = fsrsRetrievability(elapsedDays, pseudoStability);
			lastSeenAt = Math.max(lastSeenAt ?? 0, latestPractice.at);
		} else if (latestTeachingAt !== null) {
			const elapsedDays = Math.max(0, (now - latestTeachingAt) / DAY_MS);
			retrievability = fsrsRetrievability(elapsedDays, 3.0);
		} else {
			const elapsedDays = Math.max(0, (now - createdAtMs) / DAY_MS);
			retrievability = Math.max(0.25, fsrsRetrievability(elapsedDays, 2.0));
		}

		// Boost slightly if recent clean practice beat an older card review
		if (latestPractice && latestPractice.outcome === "solved" && (latestPractice.rung === null || latestPractice.rung === "R0" || latestPractice.rung === "R1")) {
			const pElapsed = Math.max(0, (now - latestPractice.at) / DAY_MS);
			const pR = fsrsRetrievability(pElapsed, 14);
			if (pR > retrievability) retrievability = pR;
		}

		// Classify epistemic status
		let status: EpistemicStatus = "untested";
		const unresolvedStructural =
			latestPractice?.missClass === "structural" &&
			(latestPractice.outcome === "surrendered" || latestPractice.outcome === "movedOn" || latestPractice.retest);
		if (unresolvedStructural) {
			status = "misconceived";
		} else if (fcLeech || (latestPractice && (latestPractice.outcome === "surrendered" || latestPractice.rung === "R4" || latestPractice.rung === "R5")) || (pEvents.length > 0 || (fc && fc.reps > 0)) && retrievability < 0.70) {
			status = "fragile";
		} else if ((pEvents.length > 0 || (fc && fc.reps > 0)) && retrievability < 0.85) {
			status = "decaying";
		} else if ((fc && fc.stability >= 14 && retrievability >= 0.85) || (cleanSolves >= 2 && retrievability >= 0.85)) {
			status = "solid";
		} else if (cleanSolves >= 1 || hintedSolves >= 1 || (fc && fc.reps > 0 && retrievability >= 0.85)) {
			status = "retrievable";
		} else if (sessionIds.size > 0 && (checkPasses > 0 || checkMisses > 0)) {
			status = "lesson-active";
		} else {
			status = "untested";
		}

		const downstreamCount = downstreamOf.get(node.id)?.size ?? 0;
		const statusWeight =
			status === "misconceived" ? 2.5 :
			status === "fragile" ? 1.8 :
			status === "decaying" ? 1.2 :
			status === "lesson-active" ? 0.6 : 0;
		const blastRadius = Number((((1 - retrievability) * (1 + downstreamCount)) + statusWeight * (1 + downstreamCount * 0.25)).toFixed(2));

		counts[status]++;
		nodeStates[node.id] = {
			nodeId: node.id,
			name: node.name,
			status,
			retrievability: Number(retrievability.toFixed(3)),
			downstreamCount,
			sandFoundations: [],
			blastRadius,
			premiseLoad: premiseLoad.get(node.id) ?? 0,
			lastSeenAt,
			practiceStats: {
				attempts: pEvents.length,
				cleanSolves,
				hintedSolves,
				misses,
				lastMissClass: latestPractice?.missClass ?? null,
				lastRung: latestPractice?.rung ?? null,
			},
			flashcardStats: {
				hasCards,
				cueCount: fc?.cueCount ?? 0,
				stability: fc?.stability ?? 0,
				lapses: fc?.lapses ?? 0,
				due: fcDue,
				leech: fcLeech,
			},
			teachingStats: {
				sessionCount: sessionIds.size,
				checkPasses,
				checkMisses,
			},
		};
	}

	// Second pass: populate sandFoundations (upstream premises that are misconceived/fragile/decaying)
	for (const node of input.nodes) {
		const upstream = upstreamOf.get(node.id);
		if (!upstream) continue;
		const sand: string[] = [];
		for (const uid of upstream) {
			const st = nodeStates[uid]?.status;
			if (st === "misconceived" || st === "fragile" || st === "decaying") {
				sand.push(uid);
			}
		}
		nodeStates[node.id]!.sandFoundations = sand;
	}

	// Optional subject/folder scoping: preserve full-graph blast radius & sandFoundations
	// while filtering counts, averages, topFragile, and dailyQueue to scopedNodeIds.
	const scope = input.scopedNodeIds;
	const scopedNodes = scope ? input.nodes.filter((n) => scope.has(n.id)) : input.nodes;
	const scopedNodeStates: Record<string, NodeEpistemicState> = scope
		? Object.fromEntries(scopedNodes.map((n) => [n.id, nodeStates[n.id]!]))
		: nodeStates;

	const scopedCounts: Record<EpistemicStatus, number> = scope
		? { untested: 0, misconceived: 0, fragile: 0, decaying: 0, "lesson-active": 0, retrievable: 0, solid: 0 }
		: counts;
	let scopedDue = dueFlashcardsCount;
	let scopedLeeches = leechCount;
	if (scope) {
		scopedDue = 0;
		scopedLeeches = 0;
		for (const st of Object.values(scopedNodeStates)) {
			scopedCounts[st.status]++;
			if (st.flashcardStats.due) scopedDue++;
			if (st.flashcardStats.leech) scopedLeeches++;
		}
	}

	const allStates = Object.values(scopedNodeStates);
	const averageRetrievability = allStates.length > 0
		? Number((allStates.reduce((acc, s) => acc + s.retrievability, 0) / allStates.length).toFixed(3))
		: 0;

	const topFragile = allStates
		.filter((s) => s.status === "misconceived" || s.status === "fragile" || s.status === "decaying" || s.blastRadius >= 1.5)
		.sort((a, b) => b.blastRadius - a.blastRadius)
		.slice(0, 12);

	const dailyQueue = selectDailyPracticeQueue(scopedNodes, scopedNodeStates, 12);

	return {
		computedAt: new Date(now).toISOString(),
		totalNodes: scopedNodes.length,
		counts: scopedCounts,
		averageRetrievability,
		dueFlashcardsCount: scopedDue,
		leechCount: scopedLeeches,
		nodes: scopedNodeStates,
		topFragile,
		dailyQueue,
	};
}

/** Build an interleaved Daily Adaptive Practice Queue spanning misconceptions,
 *  high-blast-radius decaying premises, and newly taught cold-transfer targets. */
export function selectDailyPracticeQueue(
	nodes: readonly GraphNode[],
	states: Readonly<Record<string, NodeEpistemicState>>,
	limit = 12,
): DailyPracticePick[] {
	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const candidates: Array<DailyPracticePick & { birthSource: string }> = [];

	for (const node of nodes) {
		const st = states[node.id];
		if (!st) continue;
		if (st.status === "solid" && st.retrievability >= 0.92) continue;

		let reason: DailyPracticePick["reason"] = "decaying";
		let priority = st.blastRadius;
		if (st.status === "misconceived") {
			reason = "misconception";
			priority += 5;
		} else if (st.downstreamCount > 0 && (st.status === "fragile" || st.status === "decaying")) {
			reason = "blast-radius";
			priority += 3;
		} else if (st.status === "lesson-active" || st.status === "untested") {
			reason = "cold-transfer";
			priority += st.status === "lesson-active" ? 2.5 : 0.8;
		}

		candidates.push({
			nodeId: node.id,
			name: node.name,
			statement: nodeById.get(node.id)!.statement,
			reason,
			priority: Number(priority.toFixed(2)),
			status: st.status,
			retrievability: st.retrievability,
			downstreamCount: st.downstreamCount,
			birthSource: node.provenance[0]?.chatId ?? "unknown",
		});
	}

	candidates.sort((a, b) => b.priority - a.priority);

	// Interleave across birth sources so the practice session avoids blocked repetition.
	const picked: DailyPracticePick[] = [];
	const remaining = [...candidates];
	let lastSource = "";
	while (picked.length < limit && remaining.length > 0) {
		const idx = remaining.findIndex((c) => c.birthSource !== lastSource);
		const chosen = remaining.splice(idx >= 0 ? idx : 0, 1)[0]!;
		lastSource = chosen.birthSource;
		const { birthSource: _bs, ...clean } = chosen;
		picked.push(clean);
	}
	return picked;
}

export interface RetrievalWarmupCandidate {
	nodeId: string;
	name: string;
	statement: string;
	status: EpistemicStatus;
	retrievability: number;
	downstreamCount: number;
}

/** Fold Unicode diacritics/accents to base letters so multilingual queries
 *  match reliably whether or not diacritics are typed. */
export function foldDiacritics(text: string): string {
	return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Select up to `maxItems` decaying/fragile prior propositions relevant to a new session's opening topic
 *  for a quick retrieval check before introducing new material. */
export function selectRetrievalWarmupCandidates(
	topicText: string,
	epistemic: EpistemicSnapshot,
	nodes: readonly GraphNode[],
	maxItems = 3,
): RetrievalWarmupCandidate[] {
	const topicTokens = new Set(
		foldDiacritics(topicText)
			.split(/[^\p{L}\p{N}]+/u)
			.filter((w) => w.length >= 3),
	);
	if (topicTokens.size === 0 || nodes.length === 0) return [];
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const scored: Array<{ candidate: RetrievalWarmupCandidate; score: number }> = [];
	for (const st of Object.values(epistemic.nodes)) {
		const isAtRisk =
			st.status === "decaying" ||
			st.status === "fragile" ||
			st.status === "misconceived" ||
			(st.retrievability != null && st.retrievability < 0.85);
		if (!isAtRisk) continue;
		const node = byId.get(st.nodeId);
		if (!node) continue;
		const haystack = foldDiacritics(`${node.name} ${node.statement} ${node.aliases.join(" ")}`);
		let overlap = 0;
		for (const tok of topicTokens) {
			if (haystack.includes(tok)) overlap++;
		}
		if (overlap === 0) continue;
		const urgency =
			st.status === "misconceived" ? 2.5 : st.status === "fragile" ? 2.0 : st.status === "decaying" ? 1.4 : 1.0;
		const score = overlap * urgency + st.blastRadius * 0.25;
		scored.push({
			score,
			candidate: {
				nodeId: node.id,
				name: node.name,
				statement: node.statement,
				status: st.status,
				retrievability: st.retrievability ?? 0.5,
				downstreamCount: st.downstreamCount,
			},
		});
	}
	return scored
		.sort((a, b) => b.score - a.score)
		.slice(0, maxItems)
		.map((s) => s.candidate);
}

export function formatRetrievalWarmupPrompt(candidates: readonly RetrievalWarmupCandidate[]): string | undefined {
	if (candidates.length === 0) return undefined;
	const lines = candidates.map(
		(c) =>
			`- **${c.name}** (${c.status}, R≈${Math.round(c.retrievability * 100)}%${c.downstreamCount > 0 ? `, ${c.downstreamCount} dependents` : ""}): ${c.statement}`,
	);
	return [
		"## Related Prior Propositions (Fading / Fragile)",
		"The learner has related prior propositions whose memory trace is fading or fragile:",
		...lines,
		"Only fold in one brief active-recall check if one of these is a direct, genuinely useful prerequisite for the learner's stated goal — never add extra turns or quiz cold when the learner uploaded fresh lesson notes/pages or a problem set.",
	].join("\n");
}
