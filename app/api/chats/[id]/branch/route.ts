import { stores } from "@/src/server";
import type { LhMessage } from "@/src/core";

/**
 * POST /api/chats/[id]/branch
 *
 * Forks a conversation from any turn (`upToMessageId`) into a new independent
 * branch session, optionally editing that user message's text in the new fork.
 */
export async function POST(
	req: Request,
	context: { params: Promise<{ id: string }> },
) {
	const { id } = await context.params;
	const source = stores.chatStore.getChat(id);
	if (!source) {
		return Response.json({ error: "Session not found." }, { status: 404 });
	}
	const body = (await req.json().catch(() => ({}))) as {
		upToMessageId?: unknown;
		editedText?: unknown;
		title?: unknown;
	};
	const upToMessageId = typeof body.upToMessageId === "string" ? body.upToMessageId : undefined;
	const editedText = typeof body.editedText === "string" ? body.editedText.trim() : undefined;

	let sliced: LhMessage[] = structuredClone(source.messages);
	if (upToMessageId) {
		const idx = sliced.findIndex((m) => m.id === upToMessageId);
		if (idx < 0) {
			return Response.json({ error: "Target message not found in session." }, { status: 404 });
		}
		sliced = sliced.slice(0, idx + 1);
		if (editedText && sliced[idx]?.role === "user") {
			const target = sliced[idx] as LhMessage & { role: "user"; content: unknown };
			if (typeof target.content === "string") {
				target.content = editedText;
			} else if (Array.isArray(target.content)) {
				const nonText = target.content.filter((b: { type?: string }) => b.type !== "text");
				target.content = [{ type: "text", text: editedText }, ...nonText];
			}
		}
	}

	const title =
		typeof body.title === "string" && body.title.trim()
			? body.title.trim()
			: `${source.title} (branch)`;
	const kindArg =
		source.kind === "practice"
			? ("practice" as const)
			: source.kind === "teachback"
				? ("teachback" as const)
				: undefined;
	const branched = stores.chatStore.createChat(title, kindArg);
	if (source.settings) stores.chatStore.saveSettings(branched.id, source.settings);
	if (source.tree) stores.chatStore.saveTree(branched.id, structuredClone(source.tree));
	if (sliced.length > 0) stores.chatStore.saveMessages(branched.id, sliced);

	return Response.json({
		id: branched.id,
		title: branched.title,
		messageCount: sliced.length,
	});
}
