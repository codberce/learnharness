import { suggestFlashcardsFromSession } from "@/src/core";
import { getGraph, stores } from "@/src/server";

/**
 * GET /api/chats/[id]/suggest-cards
 *
 * Deterministically drafts high-signal Q/A flashcards from this session's
 * extracted knowledge-graph propositions, check questions, and definitions.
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
	const suggestions = suggestFlashcardsFromSession(chat, graph);
	return Response.json({ title: chat.title, suggestions });
}
