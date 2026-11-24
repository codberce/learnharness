/**
 * Cross-Session Bridge Synthesizer: discovers semantically related propositions
 * born in DIFFERENT sessions/domains that have no direct reasoning chain yet,
 * and optionally asks the cheap model slot to validate & mint genuine unifying
 * derivations ([Session A: P] => [Session B: Q]) — engineering "the click"
 * across subjects.
 */

import { Type } from "typebox";
import { randomBytes } from "node:crypto";
import type { GraphChain, GraphNode } from "../../core/contracts/graph.ts";
import type { GraphStore } from "../../core/ports.ts";
import { chainKey, getGraph, simplifyChains } from "../../core/graph.ts";
import { createPropositionCandidateSearch } from "../../core/proposition-candidates.ts";
import type { PiEngine } from "../models.ts";
import { runSubmitAgent } from "./submit-agent.ts";

export interface CrossSessionPair {
	sourceNode: { id: string; name: string; statement: string; birthSession: string };
	targetNode: { id: string; name: string; statement: string; birthSession: string };
	affinity: number;
}

export interface BridgeSynthesisResult {
	candidatesExamined: number;
	bridgesMinted: number;
	chains: Array<{ id: string; premises: string[]; conclusion: string; rationale: string }>;
}

/** Pure deterministic discovery of top unlinked cross-session proposition pairs. */
export function findCrossSessionBridgeCandidates(
	nodes: readonly GraphNode[],
	chains: readonly GraphChain[],
	limit = 15,
): CrossSessionPair[] {
	if (nodes.length < 2) return [];
	const connected = new Set<string>();
	for (const c of chains) {
		for (const p of c.premises) {
			connected.add(`${p}::${c.conclusion}`);
			connected.add(`${c.conclusion}::${p}`);
		}
	}

	const birthOf = (n: GraphNode) => n.provenance[0]?.chatId ?? "unknown";
	const search = createPropositionCandidateSearch(nodes);
	const seenPairs = new Set<string>();
	const pairs: CrossSessionPair[] = [];

	for (const node of nodes) {
		const b1 = birthOf(node);
		const hits = search({ id: node.id, name: node.name, statement: node.statement, aliases: node.aliases }).slice(0, 6);
		for (const hit of hits) {
			if (hit.node.id === node.id) continue;
			const b2 = birthOf(hit.node);
			if (b1 === b2) continue; // Only bridge DIFFERENT sessions/sources!
			if (connected.has(`${node.id}::${hit.node.id}`)) continue;
			const pairKey = node.id < hit.node.id ? `${node.id}::${hit.node.id}` : `${hit.node.id}::${node.id}`;
			if (seenPairs.has(pairKey)) continue;
			seenPairs.add(pairKey);
			pairs.push({
				sourceNode: { id: node.id, name: node.name, statement: node.statement, birthSession: b1 },
				targetNode: { id: hit.node.id, name: hit.node.name, statement: hit.node.statement, birthSession: b2 },
				affinity: Number(hit.score.toFixed(3)),
			});
		}
	}

	return pairs.sort((a, b) => b.affinity - a.affinity).slice(0, limit);
}

const bridgeSchema = Type.Object({
	bridges: Type.Array(
		Type.Object({
			premises: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
			conclusion: Type.String({ minLength: 1 }),
			rationale: Type.String(),
		}),
	),
});

const BRIDGE_INSTRUCTIONS = `You are a cross-domain knowledge synthesizer. You receive candidate pairs of true propositions
from DIFFERENT learning sessions or notes sources that have no direct reasoning chain yet.

Your job is strictly conservative: identify ONLY genuine logical derivations or structural generalizations
where one proposition (or a pair of propositions) genuinely entails or grounds another across domains.
- Do NOT link mere topic similarity or surface word overlap.
- Direction matters: premises => conclusion (from more fundamental/general to derived/specific).
- Omit weak or speculative pairs; returning an empty list "bridges": [] is completely valid.
Call submit_bridges with the verified cross-session chains.`;

/** Run model-backed cross-session bridge synthesis and persist genuine chains into graphStore. */
export async function synthesizeCrossSessionBridges(
	graphStore: GraphStore,
	engine: PiEngine,
	opts: { limit?: number; signal?: AbortSignal } = {},
): Promise<BridgeSynthesisResult> {
	const graph = getGraph(graphStore);
	const pairs = findCrossSessionBridgeCandidates(graph.nodes, graph.chains, opts.limit ?? 15);
	if (pairs.length === 0) {
		return { candidatesExamined: 0, bridgesMinted: 0, chains: [] };
	}

	const validIds = new Set(graph.nodes.map((n) => n.id));
	const prompt = [
		"Candidate cross-session proposition pairs (no existing direct chain):",
		...pairs.map(
			(p, i) =>
				`${i + 1}. [${p.sourceNode.id}] ${p.sourceNode.name}: ${p.sourceNode.statement}\n   <-> [${p.targetNode.id}] ${p.targetNode.name}: ${p.targetNode.statement}`,
		),
		"",
		"Submit only genuine entailment chains via submit_bridges.",
	].join("\n");

	const submitted = await runSubmitAgent<{ bridges: Array<{ premises: string[]; conclusion: string; rationale: string }> }>({
		role: "auditor",
		toolName: "submit_bridges",
		toolDescription: "Submit genuine cross-session reasoning chains.",
		parameters: bridgeSchema,
		fill: (raw) => raw,
		validate: (value) => {
			for (const b of value.bridges) {
				if (!validIds.has(b.conclusion)) return `Unknown conclusion id: ${b.conclusion}`;
				if (b.premises.some((p) => !validIds.has(p))) return `Unknown premise id in ${JSON.stringify(b.premises)}`;
				if (b.premises.includes(b.conclusion)) return `Self-loop on ${b.conclusion}`;
			}
			return null;
		},
		systemPrompt: BRIDGE_INSTRUCTIONS,
		prompt,
		engine,
		signal: opts.signal,
		maxTurns: 4,
		onStep: () => {},
		neverSubmitted: "Bridge synthesizer did not submit results",
	});

	const existingKeys = new Set(graph.chains.map((c) => chainKey(c.premises, c.conclusion)));
	const now = new Date().toISOString();
	const newChains: GraphChain[] = [];
	const accepted: BridgeSynthesisResult["chains"] = [];

	for (const b of submitted.bridges) {
		const premises = [...new Set(b.premises)].filter((p) => p !== b.conclusion && validIds.has(p));
		if (premises.length === 0 || !validIds.has(b.conclusion)) continue;
		const key = chainKey(premises, b.conclusion);
		if (existingKeys.has(key)) continue;
		existingKeys.add(key);
		const id = `arg_${randomBytes(6).toString("hex")}`;
		newChains.push({
			id,
			premises,
			conclusion: b.conclusion,
			createdAt: now,
			provenance: [{ chatId: "bridge_synthesizer", messageId: "" }],
		});
		accepted.push({ id, premises, conclusion: b.conclusion, rationale: b.rationale });
	}

	if (newChains.length > 0) {
		const merged = simplifyChains([...graphStore.readChains(), ...newChains]);
		graphStore.rewriteLedgers({ chains: merged });
	}

	return {
		candidatesExamined: pairs.length,
		bridgesMinted: accepted.length,
		chains: accepted,
	};
}
