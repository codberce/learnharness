import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPropositionCandidateSearch } from "../src/core/proposition-candidates.ts";
import { editGraphNode, mergeGraphNodes, type GraphMutationStore } from "../src/core/graph-mutations.ts";
import { findCrossSessionBridgeCandidates } from "../src/agent/subagents/bridge-synthesizer.ts";
import { graphQueryTools, practiceGraphTools } from "../src/agent/tools/graph.ts";
import { createTeacherTools } from "../src/agent/tools.ts";
import type { GraphChain, GraphNode, Position } from "../src/core/contracts.ts";
import type { ChatStore, GraphStore, JobStore } from "../src/core/ports.ts";

function memoryGraphStore(initialNodes: GraphNode[], initialChains: GraphChain[]): GraphMutationStore & GraphStore {
	let nodes = [...initialNodes];
	let chains = [...initialChains];
	let positions: Record<string, Position> = Object.fromEntries(nodes.map((n, i) => [n.id, { x: i * 10, y: 0 }]));
	return {
		readNodes: () => [...nodes],
		readChains: () => [...chains],
		readCheckpoints: () => [],
		readCoverage: () => [],
		readSources: () => [],
		readPositions: () => ({ ...positions }),
		writePositions: (p: Record<string, Position>) => { positions = { ...p }; },
		appendNodes: (ns: GraphNode[]) => { nodes.push(...ns); },
		appendChains: (cs: GraphChain[]) => { chains.push(...cs); },
		appendCheckpoint: () => {},
		appendCoverage: () => {},
		upsertSource: () => {},
		removeSource: () => false,
		rewriteLedgers: (next: { nodes?: GraphNode[]; chains?: GraphChain[] }) => {
			if (next.nodes) nodes = [...next.nodes];
			if (next.chains) chains = [...next.chains];
		},
	} as unknown as GraphMutationStore & GraphStore;
}

describe("v0.8 Milestone 4 Graph Tools, Hybrid Deduplication, Mutations & Bridge Synthesizer", () => {
	it("math-aware candidate search matches LaTeX formulas to prose and stems plurals", () => {
		const nodes: GraphNode[] = [
			{
				id: "n_newton",
				name: "Newton's second law",
				statement: "Force equals mass times acceleration: $F = ma$.",
				aliases: [],
				createdAt: "2026-11-24T00:00:00Z",
				provenance: [{ chatId: "c1", messageId: "m1" }],
			},
			{
				id: "n_matrix",
				name: "Symmetric matrix",
				statement: "A real symmetric matrix has orthogonal eigenvectors.",
				aliases: [],
				createdAt: "2026-11-24T00:00:00Z",
				provenance: [{ chatId: "c1", messageId: "m2" }],
			},
		];
		const search = createPropositionCandidateSearch(nodes);
		const mathHits = search({ id: "p1", name: "Equation", statement: "$F = m a$", aliases: [] });
		assert.equal(mathHits[0]?.node.id, "n_newton");

		const stemHits = search({ id: "p2", name: "Matrices", statement: "Real symmetric matrices yield orthogonal eigenvector bases", aliases: [] });
		assert.equal(stemHits[0]?.node.id, "n_matrix");
	});

	it("editGraphNode updates canonical phrasing and preserves prior wording as an alias", () => {
		const store = memoryGraphStore(
			[{ id: "n_1", name: "Old", statement: "Rough initial wording", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "c1", messageId: "m1" }] }],
			[],
		);
		const res = editGraphNode(store, "n_1", { name: "Precise", statement: "Rigorous formal statement" });
		assert.ok(res);
		assert.equal(res.node.name, "Precise");
		assert.equal(res.node.statement, "Rigorous formal statement");
		assert.ok(res.node.aliases.includes("Rough initial wording"));
	});

	it("mergeGraphNodes merges aliases/provenance and rewires chains cleanly without self-loops", () => {
		const store = memoryGraphStore(
			[
				{ id: "n_a", name: "Energy", statement: "Energy is conserved.", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "c1", messageId: "m1" }] },
				{ id: "n_dup", name: "Conservation of energy", statement: "Total energy stays constant.", aliases: ["E = const"], createdAt: "2026-11-24T00:01:00Z", provenance: [{ chatId: "c2", messageId: "m2" }] },
				{ id: "n_b", name: "Noether", statement: "Time symmetry implies energy conservation.", aliases: [], createdAt: "2026-11-24T00:02:00Z", provenance: [{ chatId: "c2", messageId: "m3" }] },
			],
			[
				{ id: "arg_1", premises: ["n_b"], conclusion: "n_dup", createdAt: "2026-11-24T00:02:00Z", provenance: [{ chatId: "c2", messageId: "" }] },
				{ id: "arg_self", premises: ["n_a"], conclusion: "n_dup", createdAt: "2026-11-24T00:02:00Z", provenance: [{ chatId: "c2", messageId: "" }] },
			],
		);
		const merged = mergeGraphNodes(store, "n_a", ["n_dup"]);
		assert.ok(merged);
		assert.equal(merged.mergedCount, 1);
		assert.ok(merged.keptNode.aliases.includes("Total energy stays constant."));
		assert.ok(merged.keptNode.aliases.includes("E = const"));
		assert.equal(merged.keptNode.provenance.length, 2);
		const remainingChains = store.readChains();
		assert.equal(remainingChains.length, 1, "self-loop dropped, n_b => n_a rewired");
		assert.deepEqual(remainingChains[0]!.premises, ["n_b"]);
		assert.equal(remainingChains[0]!.conclusion, "n_a");
	});

	it("findCrossSessionBridgeCandidates discovers unlinked cross-session pairs and skips same-session pairs", () => {
		const nodes: GraphNode[] = [
			{ id: "n_1", name: "Hermitian operator", statement: "Hermitian operators have real eigenvalues.", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "chat_qm", messageId: "m1" }] },
			{ id: "n_2", name: "Spectral theorem", statement: "Self-adjoint Hermitian matrices have real eigenvalues and orthogonal eigenvectors.", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "chat_linalg", messageId: "m2" }] },
			{ id: "n_3", name: "QM corollary", statement: "Eigenvalues of observables are real.", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "chat_qm", messageId: "m3" }] },
		];
		const pairs = findCrossSessionBridgeCandidates(nodes, [], 5);
		assert.ok(pairs.length >= 1);
		assert.ok(pairs.some((p) => (p.sourceNode.id === "n_1" && p.targetNode.id === "n_2") || (p.sourceNode.id === "n_2" && p.targetNode.id === "n_1")));
		assert.ok(pairs.every((p) => p.sourceNode.birthSession !== p.targetNode.birthSession));
	});

	it("Teacher receives read-only graph tools and Practitioner list_propositions returns full statements + chains", async () => {
		const store = memoryGraphStore(
			[
				{ id: "n_p1", name: "Premise", statement: "Every continuous function on a compact interval is bounded.", aliases: [], createdAt: "2026-11-24T00:00:00Z", provenance: [{ chatId: "chat_calc", messageId: "m1" }] },
				{ id: "n_c1", name: "Extreme value", statement: "A continuous function on [a,b] attains its max and min.", aliases: [], createdAt: "2026-11-24T00:01:00Z", provenance: [{ chatId: "chat_calc", messageId: "m2" }] },
			],
			[{ id: "arg_1", premises: ["n_p1"], conclusion: "n_c1", createdAt: "2026-11-24T00:01:00Z", provenance: [{ chatId: "chat_calc", messageId: "" }] }],
		);
		const chatStore = {
			getChat: () => ({ id: "chat_calc", title: "Real Analysis", messages: [], tree: undefined }),
			listChats: () => [],
		} as unknown as ChatStore;
		const jobStore = {} as JobStore;

		const teacherTools = createTeacherTools({
			chatId: "chat_calc",
			chatStore,
			jobStore,
			spawn: () => {},
			graphStore: store,
		});
		assert.ok(teacherTools.search_graph && teacherTools.inspect_nodes && teacherTools.trace_prerequisites);

		const pTools = practiceGraphTools({ chatStore, graphStore: store });
		const res = await pTools.list_propositions!.execute("tc1", { session: "chat_calc" });
		const txt = (res.content[0] as { text: string }).text;
		assert.match(txt, /\[n_p1\] Premise/);
		assert.match(txt, /continuous function on a compact interval/);
		assert.match(txt, /Reasoning chains:/);

		const qTools = graphQueryTools({ chatStore, graphStore: store });
		const traced = await qTools.trace_prerequisites!.execute("tc2", { id: "n_c1", depth: 2 });
		assert.match((traced.content[0] as { text: string }).text, /Upstream foundations \(1\)/);
	});
});
