"use client";

import { useContext, useMemo, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, CheckCircle2Icon, PlusIcon, RotateCcwIcon, SendIcon, XCircleIcon, XIcon } from "lucide-react";
import {
	gradeDerivationOrder,
	shuffleDerivationSteps,
	type ArtifactPartProps,
	type DerivationExercise,
	type DerivationGrade,
} from "@/src/core";
import { ChatActionsContext } from "@/components/chat";
import { ToolContentResponse } from "@/components/ai-elements/message";

const DERIVATION_TEXT =
	"[--font-prose:var(--font-ui)] [--lh-prose-size:var(--text-xs)] [--lh-prose-leading:1.5] " +
	"[&_[data-streamdown=inline-code]]:[font-size:inherit] [&_[data-streamdown=inline-code]]:[color:inherit]";

/**
 * Interactive Proof / Derivation Builder card (v0.8):
 * Displays shuffled derivation steps (plus optional distractors). Learners pick
 * and reorder steps into a logical chain, check their proof locally, and submit
 * the assembled derivation to the teacher/practitioner for discussion.
 */
export function DerivationBuilderCard({
	exercise,
	seedKey,
}: {
	exercise: DerivationExercise;
	seedKey: string;
}) {
	const actions = useContext(ChatActionsContext);
	const shuffled = useMemo(() => shuffleDerivationSteps(exercise.steps, seedKey), [exercise.steps, seedKey]);
	const stepById = useMemo(() => new Map(exercise.steps.map((s) => [s.id, s])), [exercise.steps]);
	const [assembled, setAssembled] = useState<string[]>([]);
	const [grade, setGrade] = useState<DerivationGrade | null>(null);
	const [submitted, setSubmitted] = useState(false);

	const pool = shuffled.filter((s) => !assembled.includes(s.id));

	const addStep = (id: string) => {
		setGrade(null);
		setAssembled((prev) => [...prev, id]);
	};
	const removeStep = (id: string) => {
		setGrade(null);
		setAssembled((prev) => prev.filter((item) => item !== id));
	};
	const moveStep = (index: number, delta: -1 | 1) => {
		const target = index + delta;
		if (target < 0 || target >= assembled.length) return;
		setGrade(null);
		setAssembled((prev) => {
			const next = [...prev];
			[next[index], next[target]] = [next[target]!, next[index]!];
			return next;
		});
	};
	const reset = () => {
		setAssembled([]);
		setGrade(null);
		setSubmitted(false);
	};
	const checkOrder = () => {
		setGrade(gradeDerivationOrder(assembled, exercise));
	};
	const submitToChat = () => {
		const res = gradeDerivationOrder(assembled, exercise);
		setGrade(res);
		setSubmitted(true);
		if (!actions) return;
		const lines = assembled.map((id, i) => `${i + 1}. ${stepById.get(id)?.text ?? id}`).join("\n");
		actions.sendText(
			`My assembled derivation for "${exercise.title}" (score: ${Math.round(res.score * 100)}% — ${res.feedback}):\n${lines}`,
		);
	};

	return (
		<div data-testid="derivation-builder" className="my-2 rounded-xl border bg-card p-4 text-card-foreground shadow-xs">
			<div className="flex items-start justify-between gap-2">
				<div>
					<div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: "var(--lh-tone-indigo)" }}>
						Sequence / Derivation Builder
					</div>
					<h3 className="text-sm font-semibold">{exercise.title}</h3>
					<div className="mt-0.5 flex items-baseline gap-1 text-xs text-muted-foreground">
						<span className="shrink-0">Goal:</span>
						<ToolContentResponse mode="static" className={`${DERIVATION_TEXT} min-w-0 flex-1 text-muted-foreground`}>
							{exercise.goal}
						</ToolContentResponse>
					</div>
				</div>
				<button
					type="button"
					onClick={reset}
					title="Reset proof"
					className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<RotateCcwIcon className="size-3.5" />
				</button>
			</div>

			<div className="mt-3 grid gap-3 md:grid-cols-2">
				{/* Available Pool */}
				<div className="rounded-lg border bg-background/60 p-2.5">
					<div className="mb-2 text-[11px] font-medium text-muted-foreground">
						Available steps ({pool.length})
					</div>
					<div className="flex flex-col gap-1.5">
						{pool.length === 0 ? (
							<div className="py-3 text-center text-[11px] text-muted-foreground">All steps placed</div>
						) : (
							pool.map((step) => (
								<button
									key={step.id}
									type="button"
									onClick={() => addStep(step.id)}
									className="flex items-start gap-2 rounded-lg border bg-card px-2.5 py-2 text-left text-xs transition-colors hover:border-primary/60 hover:bg-accent/50"
								>
									<PlusIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
									<ToolContentResponse mode="static" className={`${DERIVATION_TEXT} min-w-0 flex-1`}>
										{step.text}
									</ToolContentResponse>
								</button>
							))
						)}
					</div>
				</div>

				{/* Assembled Proof */}
				<div className="rounded-lg border bg-background/60 p-2.5">
					<div className="mb-2 text-[11px] font-medium text-muted-foreground">
						Your derivation ({assembled.length}/{exercise.correctOrder.length} required)
					</div>
					<div className="flex flex-col gap-1.5">
						{assembled.length === 0 ? (
							<div className="py-3 text-center text-[11px] text-muted-foreground">
								Select steps to assemble your derivation in logical order.
							</div>
						) : (
							assembled.map((id, index) => {
								const step = stepById.get(id);
								if (!step) return null;
								const isWrong = grade && grade.firstWrongIndex === index;
								return (
									<div
										key={id}
										className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs ${
											isWrong
												? "border-destructive/60 bg-destructive/10"
												: "bg-card"
										}`}
									>
										<span className="mt-0.5 shrink-0 font-mono text-[11px] text-muted-foreground">
											{index + 1}.
										</span>
										<div className="min-w-0 flex-1">
											<ToolContentResponse mode="static" className={DERIVATION_TEXT}>
												{step.text}
											</ToolContentResponse>
											{step.justification && (
												<div className="mt-0.5 flex items-baseline gap-1 text-[10px] text-muted-foreground">
													<span className="shrink-0">Because:</span>
													<ToolContentResponse mode="static" className={`${DERIVATION_TEXT} [--lh-prose-size:10px] [--lh-prose-leading:1.4] min-w-0 flex-1 text-muted-foreground`}>
														{step.justification}
													</ToolContentResponse>
												</div>
											)}
										</div>
										<div className="flex shrink-0 items-center gap-0.5">
											<button
												type="button"
												disabled={index === 0}
												onClick={() => moveStep(index, -1)}
												aria-label="Move step up"
												className="rounded p-0.5 text-muted-foreground hover:bg-accent disabled:opacity-30"
											>
												<ArrowUpIcon className="size-3" />
											</button>
											<button
												type="button"
												disabled={index === assembled.length - 1}
												onClick={() => moveStep(index, 1)}
												aria-label="Move step down"
												className="rounded p-0.5 text-muted-foreground hover:bg-accent disabled:opacity-30"
											>
												<ArrowDownIcon className="size-3" />
											</button>
											<button
												type="button"
												onClick={() => removeStep(id)}
												aria-label="Remove step"
												className="rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
											>
												<XIcon className="size-3" />
											</button>
										</div>
									</div>
								);
							})
						)}
					</div>
				</div>
			</div>

			{grade && (
				<div
					className={`mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
						grade.exact
							? "border-success/40 bg-success/10 text-success"
							: "border-warning/40 bg-warning/10 text-warning"
					}`}
				>
					{grade.exact ? <CheckCircle2Icon className="size-4 shrink-0" /> : <XCircleIcon className="size-4 shrink-0" />}
					<span>{grade.feedback}</span>
				</div>
			)}

			<div className="mt-3 flex items-center justify-end gap-2">
				<button
					type="button"
					disabled={assembled.length === 0}
					onClick={checkOrder}
					className="rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-accent disabled:opacity-50"
				>
					Check order
				</button>
				{actions && (
					<button
						type="button"
						disabled={assembled.length === 0 || submitted}
						onClick={submitToChat}
						className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
					>
						<SendIcon className="size-3" />
						{submitted ? "Submitted" : "Submit to tutor"}
					</button>
				)}
			</div>
		</div>
	);
}

export function DerivationArtifactCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return null;
	let raw: unknown = part.output;
	if (typeof raw === "string") {
		try { raw = JSON.parse(raw); } catch { raw = undefined; }
	}
	const exercise = (raw ?? part.input) as DerivationExercise | undefined;
	if (!exercise || !Array.isArray(exercise.steps) || !Array.isArray(exercise.correctOrder)) return null;
	return <DerivationBuilderCard exercise={exercise} seedKey={part.toolCallId || exercise.title} />;
}
