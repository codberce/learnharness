import { emit } from "@/src/core";
import { deleteNodeTraces, editGraphNode, stores } from "@/src/server";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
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

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const stats = deleteNodeTraces(stores.graphStore, id);
	if (!stats) return Response.json({ error: "Node or chain not found" }, { status: 404 });
	emit("activity-changed", {});
	return Response.json({ ok: true, ...stats });
}
