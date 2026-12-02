/**
 * Lightweight Exam Simulation (Simulare) Score & Deduction Ledger (pure, browser-safe).
 *
 * Tracks full-paper mock exam attempts graded against an official rubric / barem
 * so learners and agents see actual score progression (e.g. 72 -> 84 -> 91 / 100)
 * and the most expensive recurring deduction patterns per subject.
 */

export interface ExamSectionScore {
	name: string;
	score: number;
	maxScore: number;
}

export interface ExamDeduction {
	criterion: string;
	pointsLost: number;
	topic: string;
	missType?: "concept" | "justification" | "calculation" | "rubric-omission" | "time" | "complexity" | "word-count" | "careless";
}

export interface ExamAttempt {
	id: string;
	/** ISO timestamp when graded/recorded. */
	recordedAt: string;
	/** Exam/subject label, e.g. "Matematică M1", "Română", "Informatică C++". */
	subject: string;
	/** Variant or paper title, e.g. "Simulare 2024", "Varianta 2023 Iunie". */
	title: string;
	/** Points scored (e.g. 84 out of 100, including 10p din oficiu if applicable). */
	score: number;
	maxScore: number;
	/** Optional elapsed duration in minutes (e.g. 180). */
	durationMinutes?: number;
	sections?: ExamSectionScore[];
	deductions: ExamDeduction[];
	/** Source session ID where the paper was graded. */
	chatId?: string;
	notes?: string;
}

export interface ExamSubjectSummary {
	subject: string;
	attempts: number;
	latestScore: number;
	latestMaxScore: number;
	averagePercent: number;
	trendDeltaPercent: number | null;
	topDeductionTopics: Array<{ topic: string; totalPointsLost: number; occurrences: number }>;
}

/** Aggregate exam attempts per subject, sorted by most recent attempt. */
export function summarizeExamHistory(attempts: readonly ExamAttempt[]): ExamSubjectSummary[] {
	const bySubject = new Map<string, ExamAttempt[]>();
	for (const a of attempts) {
		const key = a.subject.trim() || "General";
		let list = bySubject.get(key);
		if (!list) bySubject.set(key, (list = []));
		list.push(a);
	}
	const summaries: ExamSubjectSummary[] = [];
	for (const [subject, list] of bySubject) {
		const ordered = [...list].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
		const percents = ordered.map((a) => (a.maxScore > 0 ? (a.score / a.maxScore) * 100 : 0));
		const avg = percents.reduce((s, v) => s + v, 0) / percents.length;
		const latest = ordered[ordered.length - 1]!;
		const first = ordered[0]!;
		const trend =
			ordered.length >= 2 && first.maxScore > 0 && latest.maxScore > 0
				? Number(((latest.score / latest.maxScore - first.score / first.maxScore) * 100).toFixed(1))
				: null;

		const topicAgg = new Map<string, { totalPointsLost: number; occurrences: number }>();
		for (const att of ordered) {
			for (const d of att.deductions) {
				const topic = d.topic.trim() || d.criterion.trim();
				if (!topic) continue;
				const prev = topicAgg.get(topic) ?? { totalPointsLost: 0, occurrences: 0 };
				prev.totalPointsLost = Number((prev.totalPointsLost + d.pointsLost).toFixed(2));
				prev.occurrences += 1;
				topicAgg.set(topic, prev);
			}
		}
		const topDeductionTopics = [...topicAgg.entries()]
			.map(([topic, v]) => ({ topic, ...v }))
			.sort((a, b) => b.totalPointsLost - a.totalPointsLost || b.occurrences - a.occurrences)
			.slice(0, 6);

		summaries.push({
			subject,
			attempts: ordered.length,
			latestScore: latest.score,
			latestMaxScore: latest.maxScore,
			averagePercent: Number(avg.toFixed(1)),
			trendDeltaPercent: trend,
			topDeductionTopics,
		});
	}
	return summaries.sort((a, b) => b.attempts - a.attempts || a.subject.localeCompare(b.subject));
}
