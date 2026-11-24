import type { GraphChain, GraphNode, Position } from "./contracts.ts";
import { incrementalLayout } from "./layout.ts";
import type { GraphRenderSettings } from "./render-settings.ts";
import { attachImpToCommunities, birthSessionPartition } from "./session-clusters.ts";
import { deriveView, getGraph } from "./graph.ts";

/**
 * The merge-time settle: recompute the resting layout from the CURRENT
 * graph + the positions ledger, and replace the ledger. Called by the
 * extraction pipeline after every merge (the sole writer) and by the
 * positions-commit endpoint when the graph grew under a live-physics
 * commit (client positions become the anchor set). Synchronous — it must
 * finish before the next /api/graph fetch reflects the change.
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): the settle lays out the DERIVED
 * view — propositions AND the derived implication nodes (one per chain,
 * arg_ ids) over the derived untyped arrows — so positions exist for
 * every node the canvas renders. Implication nodes participate in the
 * physics as regular nodes (rendering specialization comes later).
 *
 * SPLIT FROM layout.ts deliberately (2026-09-13): layout.ts is in the
 * browser barrel, and the settle needs the cluster partition for the
 * cluster centroid pull — this module must not ship in the client bundle.
 * Server code imports it DIRECTLY; it is never re-exported through
 * src/core/index.ts.
 */
export function settleGraphLayout(
	graphStore: {
		readNodes(): GraphNode[];
		readChains(): GraphChain[];
		readPositions(): Record<string, Position>;
		writePositions(positions: Record<string, Position>): void;
	},
	renderSettings?: Pick<GraphRenderSettings, "physics">,
): void {
	const graph = getGraph(graphStore);
	if (graph.nodes.length === 0) return;
	const view = deriveView(graph);
	const previous = new Map(Object.entries(graphStore.readPositions()));
	const communities = birthSessionPartition(graph.nodes);
	attachImpToCommunities(communities, graph.nodes, graph.chains);
	const phys = renderSettings?.physics;
	const depthAnchor =
		phys && phys.depthMode !== "off"
			? {
				mode: phys.depthMode,
				strength: phys.depthStrength,
				spacing: phys.depthSpacing,
				baseRadius: phys.depthBaseRadius,
			}
			: undefined;
	const next = incrementalLayout(view.nodes, view.edges, previous, {
		clusters: communities,
		logicalEdges: view.logicalEdges,
		impLinks: view.impLinks,
		...(phys ? { gravityStrength: phys.gravity, clusterPullStrength: phys.clusterPull } : {}),
		...(depthAnchor ? { depthAnchor } : {}),
	});
	graphStore.writePositions(Object.fromEntries(next));
}
