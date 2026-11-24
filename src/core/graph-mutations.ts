/**
 * Pure graph mutation primitives: edit canonical phrasing, merge duplicate
 * propositions cleanly across chains/provenance/positions, and re-simplify.
 */

import type { GraphChain, GraphNode, Position } from "./contracts/graph.ts";
import { chainKey, getGraph, simplifyChains } from "./graph.ts";

export interface GraphMutationStore {
	readNodes(): GraphNode[];
	readChains(): GraphChain[];
	readPositions(): Record<string, Position>;
	writePositions(positions: Record<string, Position>): void;
	rewriteLedgers(next: { nodes?: GraphNode[]; chains?: GraphChain[] }): void;
}

export interface EditNodeResult {
	node: GraphNode;
}

/** Update a node's canonical name and/or statement, demoting the previous
 *  canonical statement into `aliases` so no historical phrasing is lost. */
export function editGraphNode(
	graphStore: GraphMutationStore,
	nodeId: string,
	patch: { name?: string; statement?: string },
): EditNodeResult | null {
	const rawNodes = graphStore.readNodes();
	const firstIdx = rawNodes.findIndex((n) => n.id === nodeId);
	if (firstIdx === -1) return null;

	const first = rawNodes[firstIdx]!;
	const nextName = typeof patch.name === "string" && patch.name.trim() ? patch.name.trim() : first.name;
	const nextStatement =
		typeof patch.statement === "string" && patch.statement.trim() ? patch.statement.trim() : first.statement;

	const nextAliases = [...first.aliases];
	if (nextStatement !== first.statement && first.statement && !nextAliases.includes(first.statement)) {
		nextAliases.push(first.statement);
	}

	const updatedNodes = rawNodes.map((line, idx) =>
		idx === firstIdx
			? { ...line, name: nextName, statement: nextStatement, aliases: nextAliases }
			: line,
	);
	graphStore.rewriteLedgers({ nodes: updatedNodes });
	const merged = getGraph(graphStore).nodes.find((n) => n.id === nodeId);
	return merged ? { node: merged } : null;
}

export interface MergeNodesResult {
	keptNode: GraphNode;
	mergedCount: number;
	chainsRewired: number;
	chainsDropped: number;
}

/** Merge one or more duplicate propositions (`mergeIds`) into `keepId`.
 *  Unions aliases and provenance, rewires every chain premise/conclusion,
 *  removes degenerate self-loops, simplifies redundant chains, and cleans positions. */
export function mergeGraphNodes(
	graphStore: GraphMutationStore,
	keepId: string,
	mergeIds: readonly string[],
): MergeNodesResult | null {
	const toMerge = new Set(mergeIds.filter((id) => id && id !== keepId));
	if (toMerge.size === 0) return null;

	const rawNodes = graphStore.readNodes();
	const keepIdx = rawNodes.findIndex((n) => n.id === keepId);
	if (keepIdx === -1) return null;

	const existingMerged = new Set<string>();
	const extraAliases: string[] = [];
	const extraProvenance: GraphNode["provenance"] = [];

	for (const line of rawNodes) {
		if (!toMerge.has(line.id)) continue;
		existingMerged.add(line.id);
		if (line.statement) extraAliases.push(line.statement);
		for (const a of line.aliases) extraAliases.push(a);
		for (const p of line.provenance) extraProvenance.push(p);
	}
	if (existingMerged.size === 0) return null;

	const updatedNodes: GraphNode[] = [];
	for (let i = 0; i < rawNodes.length; i++) {
		const line = rawNodes[i]!;
		if (existingMerged.has(line.id)) continue;
		if (i === keepIdx) {
			const aliasSet = new Set(line.aliases);
			for (const a of extraAliases) {
				if (a && a !== line.statement) aliasSet.add(a);
			}
			const provKey = (p: { chatId: string; messageId: string }) => `${p.chatId}::${p.messageId}`;
			const seenProv = new Set(line.provenance.map(provKey));
			const mergedProv = [...line.provenance];
			for (const p of extraProvenance) {
				const k = provKey(p);
				if (!seenProv.has(k)) {
					seenProv.add(k);
					mergedProv.push(p);
				}
			}
			updatedNodes.push({ ...line, aliases: [...aliasSet], provenance: mergedProv });
		} else {
			updatedNodes.push(line);
		}
	}

	const rawChains = graphStore.readChains();
	let chainsRewired = 0;
	const rewiredChains: GraphChain[] = [];
	const seenChainKeys = new Set<string>();

	for (const c of rawChains) {
		const mappedConclusion = existingMerged.has(c.conclusion) ? keepId : c.conclusion;
		const mappedPremises = [...new Set(c.premises.map((p) => (existingMerged.has(p) ? keepId : p)))].filter(
			(p) => p !== mappedConclusion,
		);
		const touched = mappedConclusion !== c.conclusion || c.premises.some((p) => existingMerged.has(p));
		if (touched) chainsRewired++;
		if (mappedPremises.length === 0) continue; // collapsed into self-loop
		const key = `${chainKey(mappedPremises, mappedConclusion)}::${c.provenance[0]?.chatId ?? ""}`;
		if (seenChainKeys.has(key)) continue;
		seenChainKeys.add(key);
		rewiredChains.push({ ...c, premises: mappedPremises, conclusion: mappedConclusion });
	}

	const simplified = simplifyChains(rewiredChains);
	graphStore.rewriteLedgers({ nodes: updatedNodes, chains: simplified });

	const positions = graphStore.readPositions();
	const pruned = Object.fromEntries(Object.entries(positions).filter(([id]) => !existingMerged.has(id)));
	if (Object.keys(pruned).length !== Object.keys(positions).length) {
		graphStore.writePositions(pruned);
	}

	const keptNode = getGraph(graphStore).nodes.find((n) => n.id === keepId)!;
	return {
		keptNode,
		mergedCount: existingMerged.size,
		chainsRewired,
		chainsDropped: rawChains.length - simplified.length,
	};
}
