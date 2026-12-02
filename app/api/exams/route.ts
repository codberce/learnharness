import { summarizeExamHistory } from "@/src/core";
import { readExamAttempts } from "@/src/server";
import { foldDiacritics } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(request?: Request) {
	const subject = request ? new URL(request.url).searchParams.get("subject")?.trim() : "";
	let attempts = readExamAttempts();
	if (subject) {
		const needle = foldDiacritics(subject);
		attempts = attempts.filter((a) => foldDiacritics(a.subject).includes(needle));
	}
	attempts.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
	return Response.json({
		attempts,
		summaries: summarizeExamHistory(attempts),
	});
}
