import { emit } from "@/src/core";
import { deleteGraphNode, editGraphNode, stores } from "@/src/server";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => ({}))) as { name?: unknown; statement?: unknown };
	const name = typeof body.name === "string" ? body.name : undefined;
	const statement = typeof body.statement === "string" ? body.statement : undefined;
	if (!name?.trim() && !statement?.trim()) {
		return Response.json({ error: "Provide a non-empty name or statement" }, { status: 400 });
	}
	const updated = editGraphNode(stores.graphStore, id, { name, statement });
	if (!updated) return Response.json({ error: "Node not found" }, { status: 404 });
	emit("activity-changed", {});
	return Response.json({ ok: true, node: updated.node });
}

/**
 * DELETE /api/graph/nodes/[id] — single-node deletion, FULL DEATH (owner
 * ruling 2026-09-23: the user pointing at the node is intent — references
 * from other sessions do not preserve it). The node's every line, every
 * edge touching it, every quiz/observation event naming it, its mapping
 * lines, and its position die in one atomic ledger rewrite
 * (core/graph-deletion.ts deleteNodeTraces); derived data (birth
 * partition, clusters) self-heals on read.
 *
 * Guards (server/graph.ts deleteGraphNode): 409 while ANY extraction run
 * is registered — a mid-flight run holds pre-deletion findings and could
 * re-reference the dying node; the run is never aborted (its spend belongs
 * to another session), the UI retries once the dock drains. No turn/jobs
 * gates: they never write the graph ledgers, and this orchestration is
 * synchronous end to end — nothing interleaves. The response carries what
 * was removed plus the new graphRevision (the refetch signal).
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const outcome = deleteGraphNode(id);
	if (!outcome.ok) {
		return Response.json({ error: outcome.error, code: outcome.code }, { status: outcome.status });
	}
	return Response.json({ stats: outcome.stats, graphRevision: outcome.graphRevision });
}