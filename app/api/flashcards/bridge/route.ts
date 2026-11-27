import { chainsForSelection, emit, formatChainLine, newGraphContextMessage, type GraphContextPick } from "@/src/core";
import { createChat, creditFlashcardsFromPractice, extraction, getGraph, mintFlashcardCue, readSettingsRecord, sourceDirectory, stores } from "@/src/server";
import { MAX_IMPORT_BYTES } from "@/lib/notes-import-limits.ts";

/** Closed-loop bridge between Flashcards, Practice, and Teaching:
 *  - action: "mint-cue"             -> mint a new Flashcard cue from a Practice cue miss
 *  - action: "practice-credit"      -> record implicit FSRS credit after clean Practice solve
 *  - action: "repair-session"       -> launch a surgical Teaching or Practice repair session
 *                                      pre-seeded with a leech proposition + its premises/conclusions
 *  - action: "import-file-to-graph" -> feed a Flashcards uploaded Markdown/PDF file into the
 *                                      core Knowledge Graph extraction pipeline
 */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
	const action = typeof body.action === "string" ? body.action : "";

	if (action === "mint-cue") {
		const propositionId = typeof body.propositionId === "string" ? body.propositionId : "";
		const question = typeof body.question === "string" ? body.question : "";
		const answer = typeof body.answer === "string" ? body.answer : "";
		const res = await mintFlashcardCue({ propositionId, question, answer });
		if (!res.ok) return Response.json({ error: res.error }, { status: 400 });
		return Response.json(res);
	}

	if (action === "practice-credit") {
		const ids = Array.isArray(body.propositionIds)
			? body.propositionIds.filter((id): id is string => typeof id === "string")
			: [];
		const rating = body.rating === 4 ? 4 : 3;
		const credited = await creditFlashcardsFromPractice(ids, rating);
		return Response.json({ ok: true, credited });
	}

	if (action === "repair-session") {
		const propositionId = typeof body.propositionId === "string" ? body.propositionId : "";
		const mode = body.mode === "practice" ? "practice" : "teach";
		const graph = getGraph(stores.graphStore);
		const byId = new Map(graph.nodes.map((n) => [n.id, n]));
		const target = byId.get(propositionId);
		if (!target) return Response.json({ error: `Unknown proposition: ${propositionId}` }, { status: 404 });

		// Pull the proposition plus its 1-hop premise & conclusion neighborhood.
		const neighborhoodIds = new Set<string>([target.id]);
		for (const c of graph.chains) {
			if (c.conclusion === target.id || c.premises.includes(target.id)) {
				neighborhoodIds.add(c.conclusion);
				for (const p of c.premises) neighborhoodIds.add(p);
			}
		}
		const picks: GraphContextPick[] = [...neighborhoodIds]
			.map((id) => byId.get(id))
			.filter((n): n is NonNullable<typeof n> => n !== undefined)
			.slice(0, 24)
			.map((n) => ({ id: n.id, name: n.name, statement: n.statement }));

		const title = `Repair: ${target.name}`;
		const chat = createChat(title, mode === "practice" ? "practice" : undefined);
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
		return Response.json({ id: chat.id, title: chat.title, mode, targetId: target.id, count: picks.length });
	}

	if (action === "import-file-to-graph") {
		const rawName = typeof body.name === "string" ? body.name.trim() : "";
		const markdown = typeof body.markdown === "string" ? body.markdown : "";
		if (!rawName || !markdown.trim()) {
			return Response.json({ error: "Both file name and markdown text are required." }, { status: 400 });
		}
		if (Buffer.byteLength(markdown, "utf8") > MAX_IMPORT_BYTES) {
			return Response.json({ error: "File exceeds maximum import size." }, { status: 413 });
		}
		// Normalize to a safe relative file path under flashcards/
		const safeBase = rawName.replace(/[\\/:*?"<>|\0]+/g, "_").replace(/^\.+/, "") || "notes.md";
		const filePath = safeBase.endsWith(".md") ? safeBase : `${safeBase}.md`;
		try {
			sourceDirectory.registerImport(filePath);
			const stats = await extraction.importNotes({ filePath, text: markdown });
			return Response.json({ ok: true, filePath, stats });
		} catch (err) {
			return Response.json(
				{ ok: false, filePath, error: err instanceof Error ? err.message : String(err) },
				{ status: 500 },
			);
		} finally {
			emit("sources-changed", {});
		}
	}

	return Response.json({ error: `Unknown bridge action: ${action}` }, { status: 400 });
}
