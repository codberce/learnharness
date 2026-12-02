import { chainsForSelection, formatChainLine, newGraphContextMessage, type GraphContextPick } from "@/src/core";
import { createChat, getEpistemicSnapshot, getGraph, listChats, readSettingsRecord, stores } from "@/src/server";

function localDayKey(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Preview the prioritized Daily Adaptive Practice Queue (optionally scoped to subject folders) without creating a chat yet. */
export async function GET(req: Request) {
	const url = new URL(req.url);
	const limitRaw = Number(url.searchParams.get("limit") ?? 12);
	const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.floor(limitRaw), 1), 32) : 12;
	const rawFolders = url.searchParams.get("folderIds");
	const folderIds = rawFolders ? rawFolders.split(",").map((s) => s.trim()).filter(Boolean) : [];
	const { epistemic } = getEpistemicSnapshot(Date.now(), folderIds.length > 0 ? { folderIds } : undefined);
	return Response.json({
		queue: epistemic.dailyQueue.slice(0, limit),
		total: epistemic.dailyQueue.length,
	});
}

/** 1-Click Autonomous Daily Adaptive Practice Queue:
 *  Supports optional folder/subject scoping (`folderIds`, `folderLabel`) so distinct
 *  exam subjects never mix into one daily session. Reuses today's daily session per
 *  scope unless `fresh: true` or explicit `nodeIds` were requested. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as {
		limit?: unknown;
		nodeIds?: unknown;
		folderIds?: unknown;
		folderLabel?: unknown;
		title?: unknown;
		fresh?: unknown;
	};
	const limit = typeof body.limit === "number" && Number.isFinite(body.limit) ? Math.min(Math.max(Math.floor(body.limit), 1), 32) : 12;
	const explicitNodes = Array.isArray(body.nodeIds) && body.nodeIds.length > 0;
	const folderIds = Array.isArray(body.folderIds)
		? [...new Set(body.folderIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim()))].sort()
		: [];
	const folderLabel = typeof body.folderLabel === "string" && body.folderLabel.trim() ? body.folderLabel.trim() : null;
	const dailyScope = folderIds.length > 0 ? `folders:${folderIds.join(",")}` : undefined;
	const fresh = body.fresh === true;

	// Reuse today's daily practice session for the SAME scope unless explicit nodes or fresh=true were requested.
	if (!explicitNodes && !fresh) {
		const todayKey = localDayKey(new Date());
		const existing = listChats().find(
			(c) =>
				c.daily === true &&
				c.kind === "practice" &&
				(c.dailyScope ?? undefined) === dailyScope &&
				localDayKey(new Date(c.createdAt)) === todayKey,
		);
		if (existing) {
			return Response.json({
				id: existing.id,
				title: existing.title,
				count: existing.messageCount,
				resumed: true,
			});
		}
	}

	const graph = getGraph(stores.graphStore);
	const byId = new Map(graph.nodes.map((n) => [n.id, n]));

	let picks: GraphContextPick[] = [];
	if (explicitNodes) {
		for (const id of body.nodeIds as unknown[]) {
			if (typeof id !== "string") continue;
			const node = byId.get(id);
			if (node) picks.push({ id: node.id, name: node.name, statement: node.statement });
		}
	} else {
		const { epistemic } = getEpistemicSnapshot(Date.now(), folderIds.length > 0 ? { folderIds } : undefined);
		picks = epistemic.dailyQueue.slice(0, limit).map((item) => ({
			id: item.nodeId,
			name: item.name,
			statement: item.statement,
		}));
	}

	if (picks.length === 0) {
		return Response.json(
			{
				error: folderIds.length > 0
					? "No graph propositions are available in the selected folder(s) yet. Complete a teaching session or import notes in this folder first."
					: "No graph propositions are available for adaptive practice yet. Complete a teaching session or import notes first.",
			},
			{ status: 400 },
		);
	}

	const dateLabel = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
	const title =
		typeof body.title === "string" && body.title.trim()
			? body.title.trim()
			: folderLabel
				? `Daily Practice · ${folderLabel} · ${dateLabel}`
				: `Daily Practice · ${dateLabel}`;
	const chat = createChat(title, "practice", { daily: !explicitNodes, ...(dailyScope ? { dailyScope } : {}) });
	const strong = readSettingsRecord()?.models?.strong;
	if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}

	const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
	const chainLines = chainsForSelection(pickedNodes, graph.chains).map((c) =>
		formatChainLine(c, Object.fromEntries(byId)),
	);
	stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);

	return Response.json({ id: chat.id, title: chat.title, count: picks.length, picks, resumed: false });
}
