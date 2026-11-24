import { getGraph, listChats, readSettingsRecord, stores } from "@/src/server";

/** Portable JSON bundle export of all non-secret learning data (sessions, graph, sources, settings). */
export async function GET() {
	const summaries = listChats();
	const chats = summaries
		.map((s) => stores.chatStore.getChat(s.id))
		.filter((c) => c !== null)
		.map(({ imageSnapshots: _img, ...rest }) => rest);
	const graph = getGraph(stores.graphStore);
	const sources = stores.graphStore.readSources();
	const settings = readSettingsRecord();
	const payload = {
		exportedAt: new Date().toISOString(),
		format: "learnharness-export-v1",
		settings,
		graph,
		sources,
		chats,
	};
	return new Response(JSON.stringify(payload, null, 2), {
		status: 200,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="learnharness-export-${new Date().toISOString().slice(0, 10)}.json"`,
		},
	});
}
