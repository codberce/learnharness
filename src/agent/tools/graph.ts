import { Type } from "typebox";
import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { getGraph, graphSessionIndex, graphSessionPropositions } from "../../core/graph.ts";
import type { ChatStore, GraphStore } from "../../core/ports.ts";
import { folderPathForSource, type SourceOrganization } from "../../core/source-organization.ts";
import { foldDiacritics } from "../../core/epistemic-state.ts";
import { createPropositionCandidateSearch, propositionCandidateBatch, type CandidateBatch, type CandidateProposition, type CandidateRequest } from "../../core/proposition-candidates.ts";

/**
 * THE PROBER'S GRAPH TOOLS (wave 7, owner-locked 2026-09-23): context
 * injection is dead — zero configuration beyond chat models. The prober
 * reads the learner's persistent knowledge map through two tools instead,
 * replacing the old injected block with on-demand eyes.
 *
 * Names + levels + dating ONLY — no statement text, no session contents
 * (owner ruling: the map's ORGANIZATION is the prober's business, its
 * prose is not). The data comes from Platform's pure core seams
 * (graphSessionIndex / graphSessionPropositions) over the same ports the
 * snapshot reads, so the prober and the learner's graph view can never
 * disagree.
 *
 * Registered on the prober ONLY when the settings gate opens
 * (graphToolsEnabled — the graph master switch AND the agent.graphTools
 * toggle); the composition root decides, the factory just receives the
 * store (absent = the gate is closed, no map tools — tests drive this).
 */

/** What the graph tools close over: the stores the session views read. */
export interface GraphToolContext {
	chatStore: ChatStore;
	graphStore: GraphStore;
	/** Optional read-only derived epistemic state provider (server injects). */
	epistemicOf?: (nodeId: string) => {
		status: string;
		retrievability: number;
		downstreamCount: number;
		lapses: number;
		practiceAttempts: number;
	} | undefined;
	/** Optional folder organization reader so sessions and graph searches expose subject folders. */
	sourceOrganization?: () => SourceOrganization;
}

const listSessionsInput = Type.Object({});

const listPropositionsInput = Type.Object({
	session: Type.String({
		minLength: 1,
		description: "The session's id exactly as list_sessions reported it (a chat id or a notes source id)",
	}),
});

const searchGraphInput = Type.Object({
	query: Type.String({ minLength: 1, description: "Natural-language or mathematical query to search propositions across the knowledge graph." }),
	folder: Type.Optional(Type.String({ minLength: 1, description: "Optional subject or folder name filter (case- and diacritic-insensitive substring match against folder path, e.g. 'Matematică' or 'Română')." })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Maximum matching propositions to return (default 8)." })),
});

const inspectNodesInput = Type.Object({
	ids: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 12, description: "Proposition IDs (n_...) to inspect in full." }),
});

const tracePrerequisitesInput = Type.Object({
	id: Type.String({ minLength: 1, description: "Proposition ID (n_...) whose upstream premises and downstream conclusions to trace." }),
	depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 5, description: "Max hops to walk upstream and downstream (default 3)." })),
});

/** Rich read-only graph query toolset shared by Prober, Teacher, and Practitioner. */
export function graphQueryTools(ctx: GraphToolContext): Record<string, AgentTool<any>> {
	return {
		search_graph: {
			name: "search_graph",
			label: "search_graph",
			description:
				"Search the learner's persistent knowledge graph for propositions matching a concept, formula, or phrase. " +
				"Returns proposition IDs, names, full statements, and derived retention/epistemic state when available.",
			parameters: searchGraphInput,
			execute: serverExecute("search_graph", searchGraphInput, async ({ query, folder, limit }): Promise<string> => {
				const graph = getGraph(ctx.graphStore);
				if (graph.nodes.length === 0) return "The knowledge graph is empty.";
				let pool = graph.nodes;
				const org = ctx.sourceOrganization?.();
				if (folder && org) {
					const needle = foldDiacritics(folder.trim());
					pool = graph.nodes.filter((node) =>
						node.provenance.some((p) => {
							const fp = folderPathForSource(org, p.chatId);
							return fp !== null && foldDiacritics(fp).includes(needle);
						}),
					);
					if (pool.length === 0) return `No propositions found in folder matching "${folder}".`;
				}
				const search = createPropositionCandidateSearch(pool);
				const hits = search({ id: "_query", name: query, statement: query, aliases: [] }).slice(0, limit ?? 8);
				if (hits.length === 0) return `No propositions matched "${query}"${folder ? ` in folder "${folder}"` : ""}.`;
				const lines = hits.map(({ node }) => {
					const ep = ctx.epistemicOf?.(node.id);
					const fp = org ? node.provenance.map((p) => folderPathForSource(org, p.chatId)).find(Boolean) : null;
					const folderTag = fp ? ` {${fp}}` : "";
					const tag = ep ? ` [${ep.status}, R=${Math.round(ep.retrievability * 100)}%, dependents=${ep.downstreamCount}]` : "";
					return `- [${node.id}] ${node.name}${folderTag}${tag}: ${node.statement}`;
				});
				return `${hits.length} matching proposition(s):\n${lines.join("\n")}`;
			}),
		},
		inspect_nodes: {
			name: "inspect_nodes",
			label: "inspect_nodes",
			description:
				"Inspect one or more knowledge-graph propositions by ID: full canonical statement, aliases, incoming premises, " +
				"outgoing conclusions, and derived retention/practice evidence.",
			parameters: inspectNodesInput,
			execute: serverExecute("inspect_nodes", inspectNodesInput, async ({ ids }): Promise<string> => {
				const graph = getGraph(ctx.graphStore);
				const byId = new Map(graph.nodes.map((n) => [n.id, n]));
				const sections: string[] = [];
				for (const id of ids) {
					const node = byId.get(id);
					if (!node) {
						sections.push(`- [${id}] (not found)`);
						continue;
					}
					const incoming = graph.chains.filter((c) => c.conclusion === id);
					const outgoing = graph.chains.filter((c) => c.premises.includes(id));
					const ep = ctx.epistemicOf?.(id);
					const lines = [
						`### [${node.id}] ${node.name}`,
						`Statement: ${node.statement}`,
					];
					if (node.aliases.length > 0) lines.push(`Aliases: ${node.aliases.slice(0, 4).join(" | ")}`);
					if (ep) {
						lines.push(`Epistemic state: ${ep.status} (retrievability ${Math.round(ep.retrievability * 100)}%, downstream dependents: ${ep.downstreamCount}, practice attempts: ${ep.practiceAttempts}, flashcard lapses: ${ep.lapses})`);
					}
					if (incoming.length > 0) {
						lines.push("Derived from:");
						for (const c of incoming.slice(0, 6)) {
							const pStr = c.premises.map((p) => `[${p}] ${byId.get(p)?.name ?? p}`).join(" ∧ ");
							lines.push(`  - ${pStr} ⟹ ${node.name}`);
						}
					}
					if (outgoing.length > 0) {
						lines.push("Supports / entails:");
						for (const c of outgoing.slice(0, 6)) {
							const pStr = c.premises.map((p) => byId.get(p)?.name ?? p).join(" ∧ ");
							const conc = byId.get(c.conclusion);
							lines.push(`  - ${pStr} ⟹ [${c.conclusion}] ${conc?.name ?? c.conclusion}`);
						}
					}
					sections.push(lines.join("\n"));
				}
				return sections.join("\n\n");
			}),
		},
		trace_prerequisites: {
			name: "trace_prerequisites",
			label: "trace_prerequisites",
			description:
				"Trace upstream prerequisite chains and downstream consequences around one proposition up to N hops.",
			parameters: tracePrerequisitesInput,
			execute: serverExecute("trace_prerequisites", tracePrerequisitesInput, async ({ id, depth }): Promise<string> => {
				const graph = getGraph(ctx.graphStore);
				const byId = new Map(graph.nodes.map((n) => [n.id, n]));
				const root = byId.get(id);
				if (!root) return `Proposition "${id}" not found in the knowledge graph.`;
				const maxDepth = depth ?? 3;
				const upstream = new Map<string, number>();
				const downstream = new Map<string, number>();

				const upQueue: Array<[string, number]> = [[id, 0]];
				while (upQueue.length > 0) {
					const [cur, d] = upQueue.shift()!;
					if (d >= maxDepth) continue;
					for (const c of graph.chains) {
						if (c.conclusion !== cur) continue;
						for (const p of c.premises) {
							if (p !== id && !upstream.has(p)) {
								upstream.set(p, d + 1);
								upQueue.push([p, d + 1]);
							}
						}
					}
				}
				const downQueue: Array<[string, number]> = [[id, 0]];
				while (downQueue.length > 0) {
					const [cur, d] = downQueue.shift()!;
					if (d >= maxDepth) continue;
					for (const c of graph.chains) {
						if (!c.premises.includes(cur)) continue;
						if (c.conclusion !== id && !downstream.has(c.conclusion)) {
							downstream.set(c.conclusion, d + 1);
							downQueue.push([c.conclusion, d + 1]);
						}
					}
				}
				const fmt = (nid: string, hop: number) => {
					const n = byId.get(nid);
					const ep = ctx.epistemicOf?.(nid);
					const tag = ep ? ` [${ep.status}, R=${Math.round(ep.retrievability * 100)}%]` : "";
					return `  (hop ${hop}) [${nid}] ${n?.name ?? nid}${tag}: ${n?.statement ?? ""}`;
				};
				const lines = [`Target: [${root.id}] ${root.name}: ${root.statement}`];
				lines.push(upstream.size > 0
					? `Upstream foundations (${upstream.size}):\n${[...upstream.entries()].map(([nid, h]) => fmt(nid, h)).join("\n")}`
					: "Upstream foundations: none (root proposition in current graph).");
				lines.push(downstream.size > 0
					? `Downstream consequences (${downstream.size}):\n${[...downstream.entries()].map(([nid, h]) => fmt(nid, h)).join("\n")}`
					: "Downstream consequences: none.");
				return lines.join("\n\n");
			}),
		},
	};
}

/** Practice-specific graph tools: returns canonical IDs, full statements, and chains
 *  so pickless practice sessions can ground problems and Composition chains properly. */
export function practiceGraphTools(ctx: GraphToolContext): Record<string, AgentTool<any>> {
	const deps = { chatStore: ctx.chatStore, graphStore: ctx.graphStore };
	const base = proberGraphTools(ctx);
	return {
		...base,
		list_propositions: {
			name: "list_propositions",
			label: "list_propositions",
			description:
				"List propositions born in one session with their canonical IDs, full statements, and reasoning chains so you can target and compose practice problems.",
			parameters: listPropositionsInput,
			execute: serverExecute("list_propositions", listPropositionsInput, async ({ session }): Promise<string> => {
				const propositions = graphSessionPropositions(deps, session);
				if (propositions.length === 0) {
					return `No propositions born in session "${session}". Call list_sessions for the current ids.`;
				}
				const graph = getGraph(deps.graphStore);
				const byId = new Map(graph.nodes.map((n) => [n.id, n]));
				const ids = new Set(propositions.map((p) => p.nodeId));
				const lines = propositions.map((p) => {
					const node = byId.get(p.nodeId);
					const ep = ctx.epistemicOf?.(p.nodeId);
					const tag = ep ? ` [${ep.status}, R=${Math.round(ep.retrievability * 100)}%]` : "";
					return `- [${p.nodeId}] ${p.name}${tag}: ${node?.statement ?? ""}`;
				});
				const sessionChains = graph.chains.filter((c) => ids.has(c.conclusion) || c.premises.some((p) => ids.has(p)));
				if (sessionChains.length > 0) {
					lines.push("", "Reasoning chains:");
					for (const c of sessionChains.slice(0, 30)) {
						const pStr = c.premises.map((p) => `[${p}] ${byId.get(p)?.name ?? p}`).join(" ∧ ");
						lines.push(`  ${pStr} ⟹ [${c.conclusion}] ${byId.get(c.conclusion)?.name ?? c.conclusion}`);
					}
				}
				return `${propositions.length} proposition(s) in this session:\n${lines.join("\n")}`;
			}),
		},
		...graphQueryTools(ctx),
	};
}

export function proberGraphTools(ctx: GraphToolContext): Record<string, AgentTool<any>> {
	const deps = { chatStore: ctx.chatStore, graphStore: ctx.graphStore };
	return {
		list_sessions: {
			name: "list_sessions",
			label: "list_sessions",
			description:
				"List the sessions of the learner's persistent knowledge graph — every chat or imported-notes file that ever contributed a proposition, most recent first. The map is organized into birth-session clusters (propositions grouped by the session they were first learned in), and session names are those clusters' labels. " +
				"Each line: the session's name, kind (chat/file), how many propositions were born in it, its dates, and its id — use that id with list_propositions. " +
				"Reading this first shows what he has already covered and when, before you probe anything.",
			parameters: listSessionsInput,
			execute: serverExecute("list_sessions", listSessionsInput, async (): Promise<string> => {
				const sessions = graphSessionIndex(deps);
				if (sessions.length === 0) return "The knowledge graph is empty — no session has contributed propositions yet.";
				const org = ctx.sourceOrganization?.();
				const lines = sessions.map((s, i) => {
					const fp = org ? folderPathForSource(org, s.id) : null;
					const folderPart = fp ? ` [${fp}]` : "";
					return `${i + 1}. ${s.name}${folderPart} (${s.kind}, ${s.propositions} proposition${s.propositions === 1 ? "" : "s"}, ` +
						`born ${s.createdAt ?? "unknown date"}${s.updatedAt ? `, last active ${s.updatedAt}` : ""}) — id: ${s.id}`;
				});
				return `${sessions.length} session(s) in the knowledge graph, most recent first:\n${lines.join("\n")}`;
			}),
		},
		list_propositions: {
			name: "list_propositions",
			label: "list_propositions",
			description:
				"List the propositions BORN in one knowledge-graph session — what was covered there. " +
				"Names only — no statement text, no session contents (owner ruling 2026-09-23: the map's ORGANIZATION is your business, its prose is not).",
			parameters: listPropositionsInput,
			execute: serverExecute("list_propositions", listPropositionsInput, async ({ session }): Promise<string> => {
				const propositions = graphSessionPropositions(deps, session);
				if (propositions.length === 0) {
					return `No propositions born in session "${session}". Call list_sessions for the current ids.`;
				}
				const lines = propositions.map((p) => `- ${p.name}`);
				return `${propositions.length} proposition(s) covered in this session:\n${lines.join("\n")}`;
			}),
		},
	};
}

// ─── the auditor's graph tools (2026-09-27 relink) ───────────────────────────

/**
 * THE AUDITOR'S TOOLSET — the extraction auditor explores the graph to
 * place new propositions instead of receiving it injected (owner ruling
 * 2026-09-27: a full-graph dump bloats context as the graph grows; the
 * auditor looks up identity candidates itself). Auditor-specific
 * versions, deliberately different from the prober's:
 *
 *   find_candidates   batched, ranked lexical lookup using the proposed
 *                     findings themselves; five candidates per finding,
 *                     explicit pagination, full statements and matched
 *                     aliases, deduplicated within the returned batch.
 *   list_sessions     the birth-session index, no timestamps.
 *   list_propositions full proposition text (optional exploration fallback).
 *
 * No timestamps anywhere: identity work needs content, not chronology.
 * Read-only, pure core seams, same ports the snapshot reads.
 */

export interface AuditorCandidateBatch {
	matches: Array<{ propositionId: string; candidateIds: string[]; nextCursor: string | null }>;
	candidates: CandidateBatch["candidates"];
}

interface CandidateLookup {
	id: string;
	hints?: readonly string[];
	cursor?: string;
}

/** Prepare the first page in code, and keep all continuations bound to this
 * audit's immutable queries. A new search cannot accidentally inherit an old
 * offset. Tokens are opaque, per-audit and stable when a request is repeated;
 * none of this suppresses previously returned records. */
export function prepareAuditorReview(ctx: GraphToolContext, propositions: readonly CandidateProposition[] = []): {
	initialCandidates: AuditorCandidateBatch;
	tools: Record<string, AgentTool<any>>;
} {
	const deps = { chatStore: ctx.chatStore, graphStore: ctx.graphStore };
	const findInput = Type.Object({
		propositions: Type.Array(Type.Object({
			id: Type.String({ minLength: 1, description: "An id from the proposed findings. Its name, statement and aliases are searched automatically." }),
			hints: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
				description: "Optional alternative words or phrases to add to the search. Plain text, not glob patterns.",
			})),
			cursor: Type.Optional(Type.String({ minLength: 1, description: "Continue a previous query with its nextCursor. Do not supply hints with a cursor; its query is already fixed. Omit cursor to start a new search at its first page." })),
		}, { additionalProperties: false }), { minItems: 1, description: "Look up only findings needing a specific additional search. Include each id once." }),
	}, { additionalProperties: false });
	let search: ReturnType<typeof createPropositionCandidateSearch> | undefined;
	const continuations = new Map<string, CandidateRequest>();
	const tokens = new Map<string, string>();
	function lookup(requests: readonly CandidateLookup[]): AuditorCandidateBatch {
		const queries = requests.map((request): CandidateRequest => {
			if (request.cursor === undefined) return { id: request.id, hints: request.hints ? [...request.hints] : undefined };
			if (request.hints !== undefined) throw new Error("A continuation already fixes its query. Omit hints, or omit cursor to start a new search.");
			const query = continuations.get(request.cursor);
			if (!query || query.id !== request.id) throw new Error("Unknown cursor for this finding and audit. Start a fresh lookup without cursor.");
			return query;
		});
		search ??= createPropositionCandidateSearch(getGraph(deps.graphStore).nodes);
		const batch = propositionCandidateBatch(search, propositions, queries);
		return {
			matches: batch.matches.map((match, index) => {
				let nextCursor: string | null = null;
				if (match.nextOffset !== null) {
					const query = { ...queries[index]!, offset: match.nextOffset };
					const key = JSON.stringify([query.id, query.hints ?? [], query.offset]);
					nextCursor = tokens.get(key) ?? randomUUID();
					tokens.set(key, nextCursor);
					continuations.set(nextCursor, query);
				}
				return { propositionId: match.propositionId, candidateIds: match.candidateIds, nextCursor };
			}),
			candidates: batch.candidates,
		};
	}
	const initialCandidates = lookup([...new Set(propositions.map((proposition) => proposition.id))].map((id) => ({ id })));
	const tools: Record<string, AgentTool<any>> = {
		find_candidates: {
			name: "find_candidates",
			label: "find_candidates",
			description:
				"Find existing proposition candidates for a batch of proposed ids, using their full text and optional hints. " +
				"Ranks word overlap across names, statements and aliases, not exact phrases or glob patterns. " +
				"The first page is already in your input. A new search returns five ranked candidates; nextCursor continues that exact query. " +
				"Each candidate's full statement and relevant matched aliases appear once in candidates; matches lists its ids per finding. " +
				"An unmatched finding can remain new; a continuation is an option, not a requirement to keep searching. " +
				"There is no cross-call suppression: repeating a request returns its full page again.",
			parameters: findInput,
			execute: serverExecute("find_candidates", findInput, async (input) => lookup(input.propositions)),
		},
		list_sessions: {
			name: "list_sessions",
			label: "list_sessions",
			description:
				"List the knowledge graph's birth sessions — every chat or imported-notes file that ever contributed a proposition. " +
				"Each line: name, kind, proposition count, id. Use the id with list_propositions to see what a session covered.",
			parameters: Type.Object({}),
			execute: serverExecute("list_sessions", Type.Object({}), async (): Promise<string> => {
				const sessions = graphSessionIndex(deps);
				if (sessions.length === 0) return "The knowledge graph is empty — no session has contributed propositions yet.";
				const lines = sessions.map((s, i) => `${i + 1}. ${s.name} (${s.kind}, ${s.propositions} proposition${s.propositions === 1 ? "" : "s"}) — id: ${s.id}`);
				return `${sessions.length} session(s):\n${lines.join("\n")}`;
			}),
		},
		list_propositions: {
			name: "list_propositions",
			label: "list_propositions",
			description:
				"List the propositions BORN in one session, with FULL statement text — the content-level view for identity work " +
				"(deciding whether a new proposition is really one of these).",
			parameters: listPropositionsInput,
			execute: serverExecute("list_propositions", listPropositionsInput, async ({ session }): Promise<string> => {
				const propositions = graphSessionPropositions(deps, session);
				if (propositions.length === 0) return `No propositions born in session "${session}". Call list_sessions for the current ids.`;
				const nodes = new Map(getGraph(deps.graphStore).nodes.map((n) => [n.id, n]));
				const lines = propositions.map((p) => {
					const node = nodes.get(p.nodeId);
					return `- ${p.nodeId} :: ${p.name}\n  statement: ${node?.statement ?? "(unknown)"}`;
				});
				return `${propositions.length} proposition(s) born in this session:\n${lines.join("\n")}`;
			}),
		},
	};
	return { initialCandidates, tools };
}
