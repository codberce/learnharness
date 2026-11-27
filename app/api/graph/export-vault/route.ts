import { buildZipArchive, compileGraphToObsidianVault } from "@/src/core";
import { getGraph, stores } from "@/src/server";

/**
 * GET /api/graph/export-vault
 *
 * Exports the entire Knowledge Graph as an Obsidian-ready `.zip` archive of
 * Markdown notes linked by `[[wikilinks]]`, complete with an `_Index.md` MOC.
 */
export async function GET() {
	const graph = getGraph(stores.graphStore);
	const chats = stores.chatStore.listChats();
	const titles: Record<string, string> = {};
	for (const c of chats) titles[c.id] = c.title;
	const files = compileGraphToObsidianVault(graph, titles);
	const archive = buildZipArchive(files);
	const body = new Uint8Array(archive.byteLength);
	body.set(archive);
	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "application/zip",
			"Content-Disposition": 'attachment; filename="learnharness-vault.zip"',
			"Cache-Control": "no-store",
		},
	});
}
