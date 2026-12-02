import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { ExamAttempt } from "../core/exam-log.ts";

/** Append-only JSONL store for timed mock exam (Simulare) scores and barem deductions. */
export function examsLedgerPath(dataDir = PATHS.data): string {
	return path.join(/* turbopackIgnore: true */ dataDir, "exams.jsonl");
}

export function readExamAttempts(ledgerFile = examsLedgerPath()): ExamAttempt[] {
	try {
		const raw = fs.readFileSync(ledgerFile, "utf8");
		const out: ExamAttempt[] = [];
		for (const line of raw.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			try {
				const parsed = JSON.parse(trimmed) as ExamAttempt;
				if (parsed && typeof parsed.id === "string" && typeof parsed.subject === "string" && typeof parsed.score === "number") {
					out.push(parsed);
				}
			} catch {
				// Skip malformed line without corrupting ledger
			}
		}
		return out;
	} catch {
		return [];
	}
}

export function appendExamAttempt(attempt: ExamAttempt, ledgerFile = examsLedgerPath()): ExamAttempt {
	fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
	fs.appendFileSync(ledgerFile, JSON.stringify(attempt) + "\n", "utf8");
	return attempt;
}
