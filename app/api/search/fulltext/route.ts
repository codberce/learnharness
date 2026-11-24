import { getGraph, listChats, searchFullText, stores, syncGraphFts } from "@/src/server";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const q = (url.searchParams.get("q") ?? "").trim();
	const limitRaw = Number(url.searchParams.get("limit") ?? 25);
	const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 100) : 25;
	if (!q) return Response.json({ hits: [] });
	// Ensure indexes are warm before querying (syncGraphFts initializes index.sqlite if absent, then listChats reconciles all sessions).
	syncGraphFts(getGraph(stores.graphStore).nodes);
	listChats();
	const hits = searchFullText(q, limit);
	return Response.json({ hits });
}
