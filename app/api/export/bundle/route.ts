import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "@/config";
import { getGraph, listChats, readExamAttempts, readSettingsRecord, stores } from "@/src/server";

function readFlashcardsSnapshot(): unknown | null {
	const candidates = [
		path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data", "flashcards", "flashcards.json"),
		path.join(/* turbopackIgnore: true */ PATHS.data, "plugins", "flashcards", "data", "flashcards.json"),
	];
	for (const candidate of candidates) {
		if (!fs.existsSync(candidate)) continue;
		try {
			return JSON.parse(fs.readFileSync(candidate, "utf-8"));
		} catch {
			return null;
		}
	}
	return null;
}

/** Portable JSON bundle export of all non-secret learning data (sessions, graph, sources, settings, flashcards, exams). */
export async function GET() {
	const summaries = listChats();
	const chats = summaries
		.map((s) => stores.chatStore.getChat(s.id))
		.filter((c) => c !== null)
		.map(({ imageSnapshots: _img, ...rest }) => rest);
	const graph = getGraph(stores.graphStore);
	const sources = stores.graphStore.readSources();
	const settings = readSettingsRecord();
	const flashcards = readFlashcardsSnapshot();
	const exams = readExamAttempts();
	const payload = {
		exportedAt: new Date().toISOString(),
		format: "learnharness-export-v1",
		settings,
		graph,
		sources,
		chats,
		flashcards,
		exams,
	};
	return new Response(JSON.stringify(payload, null, 2), {
		status: 200,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Content-Disposition": `attachment; filename="learnharness-export-${new Date().toISOString().slice(0, 10)}.json"`,
		},
	});
}
