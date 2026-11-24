import { compileSessionToTextbookMarkdown } from "@/src/core";
import { getGraph, stores } from "@/src/server";

/**
 * GET /api/chats/[id]/compile-notes
 *
 * Compiles a session + its extracted knowledge graph nodes/chains into a
 * structured Obsidian-ready Markdown textbook chapter.
 */
export async function GET(
	_req: Request,
	context: { params: Promise<{ id: string }> },
) {
	const { id } = await context.params;
	const chat = stores.chatStore.getChat(id);
	if (!chat) {
		return Response.json({ error: "Session not found." }, { status: 404 });
	}
	const graph = getGraph(stores.graphStore);
	const compiled = compileSessionToTextbookMarkdown(chat, graph);
	return Response.json(compiled);
}
