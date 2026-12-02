"use client";

import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { ClipboardCheckIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import type { ExamAttempt, ExamSubjectSummary } from "@/src/core";

interface ExamHistoryPayload {
	attempts: ExamAttempt[];
	summaries: ExamSubjectSummary[];
}

export interface ExamHistoryDialogProps {
	open: boolean;
	onClose: () => void;
}

function formatDate(iso: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
	return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatTrend(delta: number | null): string | null {
	if (delta === null) return null;
	if (delta > 0) return `+${delta.toFixed(1)}%`;
	if (delta < 0) return `${delta.toFixed(1)}%`;
	return "0.0%";
}

/**
 * Quiet on-demand viewer for `GET /api/exams` opened via Command Palette (`⌘P`).
 * Shows per-subject mock exam progression, top recurring deduction topics, and
 * recent graded attempts with zero permanent chrome on the Home surface.
 */
export function ExamHistoryDialog({ open, onClose }: ExamHistoryDialogProps) {
	const router = useRouter();
	const headingId = useId();
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [data, setData] = useState<ExamHistoryPayload | null>(null);

	useEffect(() => {
		if (!open) return;
		const controller = new AbortController();
		setLoading(true);
		setError(null);
		fetch("/api/exams", { cache: "no-store", signal: controller.signal })
			.then(async (res) => {
				if (!res.ok) throw new Error(`Failed to load exam history (${res.status})`);
				return (await res.json()) as ExamHistoryPayload;
			})
			.then((payload) => {
				if (controller.signal.aborted) return;
				setData({
					attempts: Array.isArray(payload.attempts) ? payload.attempts : [],
					summaries: Array.isArray(payload.summaries) ? payload.summaries : [],
				});
			})
			.catch((err) => {
				if (controller.signal.aborted) return;
				setError(err instanceof Error ? err.message : "Could not load exam history.");
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [open]);

	return (
		<HostDialog
			open={open}
			onClose={() => {
				onClose();
				return "closed";
			}}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "exam-history-dialog",
				className: "fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-3 pt-[10vh] backdrop-blur-[1px]",
			}}
			frame={
				<div
					className="flex max-h-[76vh] w-full max-w-[38rem] flex-col overflow-hidden rounded-xl border bg-card shadow-2xl"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			<div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
				<div className="flex items-center gap-2">
					<ClipboardCheckIcon className="size-4 text-muted-foreground" aria-hidden />
					<h2 id={headingId} className="text-sm font-medium text-foreground">
						Exam simulation history
					</h2>
				</div>
				<button
					type="button"
					onClick={onClose}
					aria-label="Close exam simulation history"
					className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-4" />
				</button>
			</div>

			<div className="overflow-y-auto px-4 py-3.5 text-xs">
				{loading ? (
					<div className="py-8 text-center text-muted-foreground">Loading exam history…</div>
				) : error ? (
					<div className="py-6 text-center text-destructive">{error}</div>
				) : !data || data.attempts.length === 0 ? (
					<div className="space-y-1.5 py-8 text-center text-muted-foreground">
						<p className="text-foreground/85">No mock exam attempts recorded yet.</p>
						<p>
							After grading a timed paper in a practice or teaching session, the tutor can log your score and barem
							deductions with <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">record_exam_result</code>.
						</p>
					</div>
				) : (
					<div className="space-y-4">
						<section className="space-y-2">
							<div className="text-[10px] font-medium uppercase tracking-widest text-muted-foreground/75">
								By subject
							</div>
							<div className="space-y-2">
								{data.summaries.map((s) => {
									const trend = formatTrend(s.trendDeltaPercent);
									return (
										<div key={s.subject} className="rounded-lg border border-border/80 bg-background/60 p-3">
											<div className="flex flex-wrap items-baseline justify-between gap-2">
												<div className="text-[13px] font-medium text-foreground">{s.subject}</div>
												<div className="flex items-center gap-2 tabular-nums">
													<span className="font-mono text-foreground">
														{s.latestScore}/{s.latestMaxScore}
													</span>
													<span className="text-muted-foreground">avg {s.averagePercent}%</span>
													{trend && (
														<span
															className={
																s.trendDeltaPercent && s.trendDeltaPercent > 0
																	? "font-medium text-emerald-600 dark:text-emerald-400"
																	: s.trendDeltaPercent && s.trendDeltaPercent < 0
																		? "font-medium text-amber-600 dark:text-amber-400"
																		: "text-muted-foreground"
															}
														>
															{trend}
														</span>
													)}
													<span className="text-muted-foreground">
														· {s.attempts} {s.attempts === 1 ? "paper" : "papers"}
													</span>
												</div>
											</div>
											{s.topDeductionTopics.length > 0 && (
												<div className="mt-2 flex flex-wrap gap-1.5">
													{s.topDeductionTopics.map((t) => (
														<span
															key={t.topic}
															className="rounded border border-border/70 bg-muted/50 px-1.5 py-0.5 text-[11px] text-muted-foreground"
														>
															{t.topic} (−{t.totalPointsLost}p)
														</span>
													))}
												</div>
											)}
										</div>
									);
								})}
							</div>
						</section>

						<section className="space-y-2">
							<div className="text-[10px] font-medium uppercase tracking-widest text-muted-foreground/75">
								Recent attempts
							</div>
							<div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-background/40">
								{data.attempts.slice(0, 20).map((a) => (
									<div key={a.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
										<div className="min-w-0 space-y-0.5">
											<div className="flex flex-wrap items-center gap-1.5">
												<span className="font-medium text-foreground">{a.title}</span>
												<span className="text-muted-foreground">· {a.subject}</span>
											</div>
											<div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
												<span>{formatDate(a.recordedAt)}</span>
												{typeof a.durationMinutes === "number" && <span>· {a.durationMinutes} min</span>}
												{a.sections && a.sections.length > 0 && (
													<span>
														· {a.sections.map((sec) => `${sec.name} ${sec.score}/${sec.maxScore}`).join(", ")}
													</span>
												)}
											</div>
											{a.deductions.length > 0 && (
												<div className="pt-0.5 text-[11px] text-muted-foreground/90">
													Leaks:{" "}
													{a.deductions
														.slice(0, 4)
														.map((d) => `${d.topic || d.criterion} (−${d.pointsLost}p)`)
														.join("; ")}
												</div>
											)}
										</div>
										<div className="flex shrink-0 items-center gap-2">
											<span className="font-mono text-[13px] font-medium tabular-nums text-foreground">
												{a.score}/{a.maxScore}
											</span>
											{a.chatId && (
												<button
													type="button"
													onClick={() => {
														onClose();
														router.push(`/chat/${a.chatId}`);
													}}
													title="Open graded session"
													aria-label={`Open graded session for ${a.title}`}
													className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
												>
													<ExternalLinkIcon className="size-3.5" />
												</button>
											)}
										</div>
									</div>
								))}
							</div>
						</section>
					</div>
				)}
			</div>
		</HostDialog>
	);
}
