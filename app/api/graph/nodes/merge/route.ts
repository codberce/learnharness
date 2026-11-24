import { emit } from "@/src/core";
import { mergeGraphNodes, stores } from "@/src/server";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { keepId?: unknown; mergeIds?: unknown };
	const keepId = typeof body.keepId === "string" ? body.keepId : "";
	const mergeIds = Array.isArray(body.mergeIds)
		? body.mergeIds.filter((id): id is string => typeof id === "string" && id.length > 0)
		: [];
	if (!keepId || mergeIds.length === 0) {
		return Response.json({ error: "keepId and at least one mergeId are required" }, { status: 400 });
	}
	const result = mergeGraphNodes(stores.graphStore, keepId, mergeIds);
	if (!result) return Response.json({ error: "Nodes not found or nothing to merge" }, { status: 404 });
	emit("activity-changed", {});
	return Response.json({ ok: true, ...result });
}
