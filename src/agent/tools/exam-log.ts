import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { summarizeExamHistory, type ExamAttempt } from "../../core/exam-log.ts";
import { foldDiacritics } from "../../core/epistemic-state.ts";
import { appendExamAttempt, readExamAttempts } from "../../store/exam-log.ts";

const sectionScoreSchema = Type.Object({
	name: Type.String({ minLength: 1, description: "Section label, e.g. 'Subiectul I', 'Subiectul II', 'Subiectul III'." }),
	score: Type.Number({ minimum: 0 }),
	maxScore: Type.Number({ minimum: 1 }),
});

const deductionSchema = Type.Object({
	criterion: Type.String({ minLength: 1, description: "Exact rubric/barem criterion missed." }),
	pointsLost: Type.Number({ minimum: 0 }),
	topic: Type.String({ minLength: 1, description: "Canonical chapter/topic, e.g. 'Integrale definite', 'Eminescu - Luceafărul', 'bac.txt eficiență O(n)'." }),
	missType: Type.Optional(
		Type.Union([
			Type.Literal("concept"),
			Type.Literal("justification"),
			Type.Literal("calculation"),
			Type.Literal("rubric-omission"),
			Type.Literal("time"),
			Type.Literal("complexity"),
			Type.Literal("word-count"),
			Type.Literal("careless"),
		]),
	),
});

const recordExamInput = Type.Object({
	subject: Type.String({ minLength: 1, description: "Exam subject, e.g. 'Matematică M1', 'Limba română', 'Informatică C++'." }),
	title: Type.String({ minLength: 1, description: "Paper/variant name, e.g. 'Simulare Bac 2025' or 'Varianta Iunie 2024'." }),
	score: Type.Number({ minimum: 0, description: "Total points awarded (e.g. 84 out of 100, including din oficiu points)." }),
	maxScore: Type.Optional(Type.Number({ minimum: 1, description: "Maximum score (default 100)." })),
	durationMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 600, description: "Elapsed exam time in minutes (e.g. 180)." })),
	sections: Type.Optional(Type.Array(sectionScoreSchema, { description: "Optional breakdown per Subiect." })),
	deductions: Type.Array(deductionSchema, { description: "Itemized point deductions against the barem/rubric (pass [] if perfect score)." }),
	notes: Type.Optional(Type.String({ description: "Short summary of highest-leverage fixes before the next mock exam." })),
});

const listExamInput = Type.Object({
	subject: Type.Optional(Type.String({ minLength: 1, description: "Optional subject substring filter (case/diacritic-insensitive)." })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 30, description: "Maximum recent attempts to list (default 10)." })),
});

export interface ExamLogToolContext {
	chatId?: string;
	ledgerFile?: string;
}

export function examReadTools(ctx: ExamLogToolContext = {}): Record<string, AgentTool<any>> {
	return {
		list_exam_results: {
			name: "list_exam_results",
			label: "list_exam_results",
			description:
				"Read the learner's recorded timed mock exam (Simulare) score history, score trends, and top recurring point-loss topics per subject.",
			parameters: listExamInput,
			execute: serverExecute("list_exam_results", listExamInput, async ({ subject, limit }): Promise<string> => {
				let attempts = readExamAttempts(ctx.ledgerFile);
				if (subject) {
					const needle = foldDiacritics(subject.trim());
					attempts = attempts.filter((a) => foldDiacritics(a.subject).includes(needle));
				}
				if (attempts.length === 0) {
					return subject
						? `No mock exam attempts recorded for subject matching "${subject}" yet.`
						: "No mock exam attempts recorded yet.";
				}
				const summaries = summarizeExamHistory(attempts);
				const lines: string[] = ["## Mock Exam Score Summary"];
				for (const s of summaries) {
					const trendStr = s.trendDeltaPercent !== null ? `, trend ${s.trendDeltaPercent >= 0 ? "+" : ""}${s.trendDeltaPercent}%` : "";
					lines.push(`- **${s.subject}**: ${s.attempts} attempt(s), latest ${s.latestScore}/${s.latestMaxScore}, avg ${s.averagePercent}%${trendStr}`);
					if (s.topDeductionTopics.length > 0) {
						const top = s.topDeductionTopics.slice(0, 4).map((d) => `${d.topic} (-${d.totalPointsLost}p across ${d.occurrences}x)`).join("; ");
						lines.push(`  Top point leaks: ${top}`);
					}
				}
				const recent = [...attempts].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, limit ?? 10);
				lines.push("", "## Recent Attempts");
				for (const att of recent) {
					const sec = att.sections?.length ? ` [${att.sections.map((s) => `${s.name}: ${s.score}/${s.maxScore}`).join(", ")}]` : "";
					lines.push(`- ${att.recordedAt.slice(0, 10)} · **${att.subject}** — ${att.title}: **${att.score}/${att.maxScore}**${sec}`);
				}
				return lines.join("\n");
			}),
		},
	};
}

export function examLogTools(ctx: ExamLogToolContext = {}): Record<string, AgentTool<any>> {
	return {
		...examReadTools(ctx),
		record_exam_result: {
			name: "record_exam_result",
			label: "record_exam_result",
			description:
				"Record a completed mock exam / full-paper simulation (Simulare) graded against a rubric or official barem, persisting total score, per-section scores, and itemized deductions for trend tracking.",
			parameters: recordExamInput,
			execute: serverExecute("record_exam_result", recordExamInput, async (input): Promise<string> => {
				const maxScore = input.maxScore ?? 100;
				const attempt: ExamAttempt = {
					id: `exam_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
					recordedAt: new Date().toISOString(),
					subject: input.subject.trim(),
					title: input.title.trim(),
					score: input.score,
					maxScore,
					...(input.durationMinutes ? { durationMinutes: input.durationMinutes } : {}),
					...(input.sections?.length ? { sections: input.sections } : {}),
					deductions: input.deductions,
					...(ctx.chatId ? { chatId: ctx.chatId } : {}),
					...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
				};
				appendExamAttempt(attempt, ctx.ledgerFile);
				const pct = maxScore > 0 ? ((attempt.score / maxScore) * 100).toFixed(1) : "0";
				return `Recorded exam result [${attempt.id}]: ${attempt.subject} — ${attempt.title} = ${attempt.score}/${attempt.maxScore} (${pct}%), ${attempt.deductions.length} deduction(s) logged.`;
			}),
		},
	};
}
