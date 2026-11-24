import { emit } from "@/src/core";
import { findCrossSessionBridgeCandidates, getGraph, resolveCheapEngine, stores, synthesizeCrossSessionBridges } from "@/src/server";

/** GET returns deterministic top cross-session candidate bridge pairs (free preview). */
export async function GET(req: Request) {
	const url = new URL(req.url);
	const limitRaw = Number(url.searchParams.get("limit") ?? 15);
	const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 40) : 15;
	const graph = getGraph(stores.graphStore);
	const candidates = findCrossSessionBridgeCandidates(graph.nodes, graph.chains, limit);
	return Response.json({ candidates });
}

/** POST runs model-backed synthesis on cross-session candidate pairs using the cheap slot. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { limit?: unknown };
	const limit = typeof body.limit === "number" && Number.isFinite(body.limit) ? Math.min(Math.max(Math.floor(body.limit), 1), 30) : 15;
	const engine = resolveCheapEngine();
	if (!engine) {
		return Response.json({ error: "Configure a Cheap model slot in Settings before running bridge synthesis." }, { status: 503 });
	}
	const result = await synthesizeCrossSessionBridges(stores.graphStore, engine, { limit });
	if (result.bridgesMinted > 0) emit("activity-changed", {});
	return Response.json({ ok: true, ...result });
}
