"use client";

import { Fragment, useContext, useMemo, useState } from "react";
import {
	AlertCircleIcon,
	CheckCircle2Icon,
	Link2Icon,
	RotateCcwIcon,
	SendIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import {
	deterministicShuffle,
	gradeClozeAnswers,
	gradeCritiqueSelection,
	gradeMatchPairs,
	shuffleMatchRights,
	type ArtifactPartProps,
	type ClozeExercise,
	type ClozeGrade,
	type CritiqueExercise,
	type CritiqueGrade,
	type MatchExercise,
	type MatchGrade,
} from "@/src/core";
import { ChatActionsContext } from "@/components/chat";
import { InlineRichText } from "@/components/inline-visuals";
import { useFieldSpellcheck } from "@/components/spellcheck-language";

const PAIR_TONES = [
	"var(--lh-tone-indigo)",
	"var(--lh-tone-emerald)",
	"var(--lh-tone-sky)",
	"var(--lh-tone-amber)",
	"var(--lh-tone-rose)",
];

// ─── 1. Cloze / Fill-in-the-Blank Card ──────────────────────────────────────

export function ClozeExerciseCard({
	exercise,
	seedKey,
}: {
	exercise: ClozeExercise;
	seedKey: string;
}) {
	const actions = useContext(ChatActionsContext);
	const [answers, setAnswers] = useState<Record<string, string>>({});
	const [activeBlank, setActiveBlank] = useState<string | null>(exercise.blanks[0]?.id ?? null);
	const [grade, setGrade] = useState<ClozeGrade | null>(null);
	const [submitted, setSubmitted] = useState(false);

	const blankById = useMemo(
		() => new Map(exercise.blanks.map((b) => [b.id, b])),
		[exercise.blanks],
	);
	const shuffledBank = useMemo(
		() => (exercise.wordBank?.length ? deterministicShuffle(exercise.wordBank, seedKey) : []),
		[exercise.wordBank, seedKey],
	);
	const resultById = useMemo(
		() => new Map((grade?.results ?? []).map((r) => [r.id, r])),
		[grade],
	);

	// Split template into text chunks and {{id}} slots
	const parts = useMemo(() => {
		const out: Array<{ kind: "text"; text: string } | { kind: "blank"; id: string }> = [];
		const re = /\{\{([a-zA-Z0-9_-]+)\}\}/g;
		let last = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(exercise.template)) !== null) {
			if (m.index > last) out.push({ kind: "text", text: exercise.template.slice(last, m.index) });
			const id = m[1]!;
			if (blankById.has(id)) {
				out.push({ kind: "blank", id });
			} else {
				out.push({ kind: "text", text: m[0] });
			}
			last = m.index + m[0].length;
		}
		if (last < exercise.template.length) out.push({ kind: "text", text: exercise.template.slice(last) });
		return out;
	}, [exercise.template, blankById]);

	const setBlankValue = (id: string, val: string) => {
		setGrade(null);
		setAnswers((prev) => ({ ...prev, [id]: val }));
	};

	const clozeContext = useMemo(
		() => `${exercise.title}\n${exercise.instruction ?? ""}\n${exercise.template}`,
		[exercise.title, exercise.instruction, exercise.template],
	);
	const activeBlankText = activeBlank ? (answers[activeBlank] ?? "") : "";
	const { lang: clozeLang, onSpellcheckFocus: onClozeFocus, onSpellcheckBlur: onClozeBlur } = useFieldSpellcheck(
		activeBlankText,
		clozeContext,
	);

	const pickWord = (word: string) => {
		const target =
			activeBlank ??
			exercise.blanks.find((b) => !(answers[b.id] ?? "").trim())?.id ??
			exercise.blanks[0]?.id;
		if (!target) return;
		setBlankValue(target, word);
		// Advance cursor to next unfilled blank
		const nextEmpty = exercise.blanks.find((b) => b.id !== target && !(answers[b.id] ?? "").trim());
		setActiveBlank(nextEmpty?.id ?? null);
	};

	const reset = () => {
		setAnswers({});
		setGrade(null);
		setSubmitted(false);
		setActiveBlank(exercise.blanks[0]?.id ?? null);
	};

	const check = () => setGrade(gradeClozeAnswers(exercise, answers));

	const submit = () => {
		const res = gradeClozeAnswers(exercise, answers);
		setGrade(res);
		setSubmitted(true);
		if (!actions) return;
		const summary = res.results
			.map((r) => `- ${r.id}: "${r.given || "(empty)"}" (${r.correct ? "correct" : `expected "${r.expected}"`})`)
			.join("\n");
		actions.sendText(
			`My fill-in-the-blank answers for "${exercise.title}" (${Math.round(res.score * 100)}% — ${res.feedback}):\n${summary}`,
		);
	};

	const filledCount = exercise.blanks.filter((b) => (answers[b.id] ?? "").trim().length > 0).length;

	return (
		<div
			data-testid="cloze-exercise-card"
			className="my-3 rounded-xl border bg-card/80 p-4 text-card-foreground shadow-xs"
			style={{ borderLeftWidth: "3px", borderLeftColor: "var(--lh-tone-sky)" }}
		>
			<div className="flex items-start justify-between gap-2">
				<div>
					<div
						className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
						style={{ color: "var(--lh-tone-sky)" }}
					>
						<SparklesIcon className="size-3" />
						<span>Fill in the Blank</span>
					</div>
					<h3 className="mt-0.5 text-sm font-semibold text-foreground">{exercise.title}</h3>
					{exercise.instruction && (
						<div className="mt-0.5 text-xs text-muted-foreground">
							<InlineRichText text={exercise.instruction} />
						</div>
					)}
				</div>
				<button
					type="button"
					onClick={reset}
					title="Reset blanks"
					className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<RotateCcwIcon className="size-3.5" />
				</button>
			</div>

			<div className="mt-3 rounded-lg border border-border/60 bg-background/70 px-3.5 py-3 text-[15px] leading-8 whitespace-pre-wrap text-foreground">
				{parts.map((part, idx) => {
					if (part.kind === "text") {
						return <InlineRichText key={idx} text={part.text} />;
					}
					const blank = blankById.get(part.id)!;
					const val = answers[part.id] ?? "";
					const res = resultById.get(part.id);
					const isActive = activeBlank === part.id;
					const borderColor = res
						? res.correct
							? "var(--lh-tone-emerald)"
							: "var(--lh-tone-rose)"
						: isActive
							? "var(--lh-tone-sky)"
							: "var(--border)";
					const widthCh = Math.max(8, Math.min(28, Math.max(val.length, blank.answer.length) + 3));
					return (
						<span key={idx} className="mx-1 inline-flex items-baseline gap-1 align-baseline">
							<input
								type="text"
								lang={clozeLang}
								value={val}
								onFocus={() => { setActiveBlank(part.id); onClozeFocus(); }}
								onBlur={onClozeBlur}
								onChange={(e) => setBlankValue(part.id, e.target.value)}
								placeholder={blank.hint ?? "…"}
								aria-label={`Blank ${part.id}`}
								style={{ width: `${widthCh}ch`, borderColor }}
								className="rounded-md border bg-card px-2 py-0.5 text-sm leading-tight text-foreground outline-none transition-colors"
							/>
							{res && !res.correct && (
								<span
									className="rounded px-1.5 py-0.5 font-mono text-[11px]"
									style={{
										color: "var(--lh-tone-emerald)",
										background: "color-mix(in srgb, var(--lh-tone-emerald) 12%, transparent)",
									}}
								>
									{res.expected}
								</span>
							)}
						</span>
					);
				})}
			</div>

			{shuffledBank.length > 0 && (
				<div className="mt-3 flex flex-wrap items-center gap-1.5">
					<span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Word bank:</span>
					{shuffledBank.map((word, i) => {
						const used = Object.values(answers).some((v) => v.trim() === word.trim());
						return (
							<button
								key={`${word}-${i}`}
								type="button"
								onClick={() => pickWord(word)}
								className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
									used
										? "border-border/50 bg-muted/60 text-muted-foreground"
										: "border-border bg-background text-foreground hover:border-sky-400/60 hover:bg-accent/60"
								}`}
							>
								<InlineRichText text={word} />
							</button>
						);
					})}
				</div>
			)}

			{grade && (
				<div
					className="mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
					style={{
						borderColor: grade.correct ? "var(--lh-tone-emerald)" : "var(--lh-tone-amber)",
						background: `color-mix(in srgb, ${grade.correct ? "var(--lh-tone-emerald)" : "var(--lh-tone-amber)"} 9%, transparent)`,
					}}
				>
					{grade.correct ? (
						<CheckCircle2Icon className="size-4 shrink-0" style={{ color: "var(--lh-tone-emerald)" }} />
					) : (
						<XCircleIcon className="size-4 shrink-0" style={{ color: "var(--lh-tone-amber)" }} />
					)}
					<span className="font-medium text-foreground">{grade.feedback}</span>
				</div>
			)}

			<div className="mt-3 flex flex-wrap items-center gap-2">
				<button
					type="button"
					onClick={check}
					disabled={filledCount === 0}
					className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent disabled:opacity-40"
				>
					Check ({filledCount}/{exercise.blanks.length})
				</button>
				{actions && (
					<button
						type="button"
						onClick={submit}
						disabled={filledCount === 0 || submitted}
						className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
					>
						<SendIcon className="size-3" />
						<span>{submitted ? "Sent to teacher" : "Submit to teacher"}</span>
					</button>
				)}
			</div>
		</div>
	);
}

// ─── 2. Match & Categorize Pairs Card ───────────────────────────────────────

export function MatchExerciseCard({
	exercise,
	seedKey,
}: {
	exercise: MatchExercise;
	seedKey: string;
}) {
	const actions = useContext(ChatActionsContext);
	const shuffledRights = useMemo(() => shuffleMatchRights(exercise, seedKey), [exercise, seedKey]);
	const [selectedLeft, setSelectedLeft] = useState<string | null>(exercise.pairs[0]?.id ?? null);
	const [matches, setMatches] = useState<Record<string, string>>({});
	const [grade, setGrade] = useState<MatchGrade | null>(null);
	const [submitted, setSubmitted] = useState(false);

	const pairTone = useMemo(() => {
		const map = new Map<string, string>();
		exercise.pairs.forEach((p, idx) => map.set(p.id, PAIR_TONES[idx % PAIR_TONES.length]!));
		return map;
	}, [exercise.pairs]);

	const resultById = useMemo(
		() => new Map((grade?.results ?? []).map((r) => [r.id, r])),
		[grade],
	);

	const pickRight = (rightText: string) => {
		const target =
			selectedLeft ??
			exercise.pairs.find((p) => !matches[p.id])?.id ??
			exercise.pairs[0]?.id;
		if (!target) return;
		setGrade(null);
		setMatches((prev) => {
			const next = { ...prev };
			// Keep 1-to-1 bijection by clearing any previous left item holding this rightText
			for (const [k, v] of Object.entries(next)) {
				if (v === rightText) delete next[k];
			}
			next[target] = rightText;
			return next;
		});
		const nextUnmatched = exercise.pairs.find((p) => p.id !== target && !matches[p.id]);
		setSelectedLeft(nextUnmatched?.id ?? null);
	};

	const clearLeft = (leftId: string) => {
		setGrade(null);
		setMatches((prev) => {
			const next = { ...prev };
			delete next[leftId];
			return next;
		});
		setSelectedLeft(leftId);
	};

	const reset = () => {
		setMatches({});
		setGrade(null);
		setSubmitted(false);
		setSelectedLeft(exercise.pairs[0]?.id ?? null);
	};

	const check = () => setGrade(gradeMatchPairs(exercise, matches));

	const submit = () => {
		const res = gradeMatchPairs(exercise, matches);
		setGrade(res);
		setSubmitted(true);
		if (!actions) return;
		const lines = res.results
			.map((r) => `- ${r.left} → ${r.chosenRight ?? "(unmatched)"} (${r.correct ? "correct" : `expected ${r.expectedRight}`})`)
			.join("\n");
		actions.sendText(
			`My matching answers for "${exercise.title}" (${Math.round(res.score * 100)}% — ${res.feedback}):\n${lines}`,
		);
	};

	const matchedCount = Object.keys(matches).length;

	return (
		<div
			data-testid="match-exercise-card"
			className="my-3 rounded-xl border bg-card/80 p-4 text-card-foreground shadow-xs"
			style={{ borderLeftWidth: "3px", borderLeftColor: "var(--lh-tone-emerald)" }}
		>
			<div className="flex items-start justify-between gap-2">
				<div>
					<div
						className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
						style={{ color: "var(--lh-tone-emerald)" }}
					>
						<Link2Icon className="size-3" />
						<span>Match Pairs</span>
					</div>
					<h3 className="mt-0.5 text-sm font-semibold text-foreground">{exercise.title}</h3>
					<div className="mt-0.5 text-xs text-muted-foreground">
						<InlineRichText text={exercise.instruction ?? "Tap an item on the left, then tap its match on the right."} />
					</div>
				</div>
				<button
					type="button"
					onClick={reset}
					title="Reset matches"
					className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<RotateCcwIcon className="size-3.5" />
				</button>
			</div>

			<div className="mt-3 grid gap-3 md:grid-cols-2">
				{/* Left column */}
				<div className="flex flex-col gap-2">
					{exercise.pairs.map((pair, idx) => {
						const active = selectedLeft === pair.id;
						const chosen = matches[pair.id];
						const res = resultById.get(pair.id);
						const tone = pairTone.get(pair.id)!;
						const borderColor = res
							? res.correct
								? "var(--lh-tone-emerald)"
								: "var(--lh-tone-rose)"
							: active
								? tone
								: chosen
									? `color-mix(in srgb, ${tone} 45%, var(--border))`
									: "var(--border)";
						return (
							<button
								key={pair.id}
								type="button"
								onClick={() => (chosen && !active ? clearLeft(pair.id) : setSelectedLeft(pair.id))}
								style={{
									borderColor,
									background: active
										? `color-mix(in srgb, ${tone} 11%, transparent)`
										: chosen
											? `color-mix(in srgb, ${tone} 5%, transparent)`
											: undefined,
								}}
								className="rounded-lg border px-3 py-2 text-left text-xs transition-colors"
							>
								<div className="flex items-start gap-2">
									<span
										className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold"
										style={{ background: `color-mix(in srgb, ${tone} 20%, transparent)`, color: tone }}
									>
										{idx + 1}
									</span>
									<div className="min-w-0 flex-1">
										<div className="font-medium text-foreground">
											<InlineRichText text={pair.left} />
										</div>
										{chosen && (
											<div className="mt-1 font-mono text-[11px] text-muted-foreground">
												→ <InlineRichText text={chosen} />
											</div>
										)}
										{res && !res.correct && (
											<div className="mt-1 text-[11px]" style={{ color: "var(--lh-tone-emerald)" }}>
												Expected: <InlineRichText text={res.expectedRight} />
											</div>
										)}
										{res?.explanation && (
											<div className="mt-1 text-[11px] text-muted-foreground">
												<InlineRichText text={res.explanation} />
											</div>
										)}
									</div>
								</div>
							</button>
						);
					})}
				</div>

				{/* Shuffled right column */}
				<div className="flex flex-col gap-2">
					{shuffledRights.map((opt) => {
						const ownerEntry = Object.entries(matches).find(([, v]) => v === opt.text);
						const ownerIdx = ownerEntry ? exercise.pairs.findIndex((p) => p.id === ownerEntry[0]) : -1;
						const ownerTone = ownerEntry ? pairTone.get(ownerEntry[0]) : undefined;
						return (
							<button
								key={opt.key}
								type="button"
								onClick={() => pickRight(opt.text)}
								style={
									ownerTone
										? {
												borderColor: `color-mix(in srgb, ${ownerTone} 55%, var(--border))`,
												background: `color-mix(in srgb, ${ownerTone} 8%, transparent)`,
											}
										: undefined
								}
								className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background/70 px-3 py-2 text-left text-xs transition-colors hover:bg-accent/50"
							>
								<span className="text-foreground">
									<InlineRichText text={opt.text} />
								</span>
								{ownerIdx >= 0 && ownerTone && (
									<span
										className="flex size-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold"
										style={{ background: `color-mix(in srgb, ${ownerTone} 22%, transparent)`, color: ownerTone }}
									>
										{ownerIdx + 1}
									</span>
								)}
							</button>
						);
					})}
				</div>
			</div>

			{grade && (
				<div
					className="mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
					style={{
						borderColor: grade.correct ? "var(--lh-tone-emerald)" : "var(--lh-tone-amber)",
						background: `color-mix(in srgb, ${grade.correct ? "var(--lh-tone-emerald)" : "var(--lh-tone-amber)"} 9%, transparent)`,
					}}
				>
					{grade.correct ? (
						<CheckCircle2Icon className="size-4 shrink-0" style={{ color: "var(--lh-tone-emerald)" }} />
					) : (
						<XCircleIcon className="size-4 shrink-0" style={{ color: "var(--lh-tone-amber)" }} />
					)}
					<span className="font-medium text-foreground">{grade.feedback}</span>
				</div>
			)}

			<div className="mt-3 flex flex-wrap items-center gap-2">
				<button
					type="button"
					onClick={check}
					disabled={matchedCount === 0}
					className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent disabled:opacity-40"
				>
					Check ({matchedCount}/{exercise.pairs.length})
				</button>
				{actions && (
					<button
						type="button"
						onClick={submit}
						disabled={matchedCount === 0 || submitted}
						className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
					>
						<SendIcon className="size-3" />
						<span>{submitted ? "Sent to teacher" : "Submit to teacher"}</span>
					</button>
				)}
			</div>
		</div>
	);
}

// ─── 3. Spot-the-Error / Critique Card ──────────────────────────────────────

export function CritiqueExerciseCard({ exercise }: { exercise: CritiqueExercise }) {
	const actions = useContext(ChatActionsContext);
	const [selected, setSelected] = useState<string[]>([]);
	const [reason, setReason] = useState("");
	const critiqueContext = useMemo(
		() => `${exercise.title}\n${exercise.instruction ?? ""}\n${exercise.segments.map((s) => s.text).join("\n")}`,
		[exercise.title, exercise.instruction, exercise.segments],
	);
	const { lang: critiqueLang, onSpellcheckFocus: onCritiqueFocus, onSpellcheckBlur: onCritiqueBlur } = useFieldSpellcheck(
		reason,
		critiqueContext,
	);
	const [grade, setGrade] = useState<CritiqueGrade | null>(null);
	const [submitted, setSubmitted] = useState(false);

	const toggleSegment = (id: string) => {
		setGrade(null);
		setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
	};

	const reset = () => {
		setSelected([]);
		setReason("");
		setGrade(null);
		setSubmitted(false);
	};

	const check = () => setGrade(gradeCritiqueSelection(exercise, selected));

	const submit = () => {
		const res = gradeCritiqueSelection(exercise, selected);
		setGrade(res);
		setSubmitted(true);
		if (!actions) return;
		const flagged = selected
			.map((id) => {
				const seg = exercise.segments.find((s) => s.id === id);
				return `- ${seg?.label ?? id}: ${seg?.text ?? ""}`;
			})
			.join("\n");
		actions.sendText(
			`My critique for "${exercise.title}" (${Math.round(res.score * 100)}% — ${res.feedback}):\nFlagged:\n${flagged}${reason.trim() ? `\nMy explanation: ${reason.trim()}` : ""}`,
		);
	};

	const isCode = exercise.kind === "code";

	return (
		<div
			data-testid="critique-exercise-card"
			className="my-3 rounded-xl border bg-card/80 p-4 text-card-foreground shadow-xs"
			style={{ borderLeftWidth: "3px", borderLeftColor: "var(--lh-tone-amber)" }}
		>
			<div className="flex items-start justify-between gap-2">
				<div>
					<div
						className="flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider"
						style={{ color: "var(--lh-tone-amber)" }}
					>
						<AlertCircleIcon className="size-3" />
						<span>Spot the Error</span>
					</div>
					<h3 className="mt-0.5 text-sm font-semibold text-foreground">{exercise.title}</h3>
					<div className="mt-0.5 text-xs text-muted-foreground">
						<InlineRichText text={exercise.instruction ?? "Tap the flawed line(s) or claim(s) below."} />
					</div>
				</div>
				<button
					type="button"
					onClick={reset}
					title="Reset selection"
					className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<RotateCcwIcon className="size-3.5" />
				</button>
			</div>

			<div className="mt-3 flex flex-col gap-1.5">
				{exercise.segments.map((seg, idx) => {
					const picked = selected.includes(seg.id);
					let borderColor = picked ? "var(--lh-tone-amber)" : "var(--border)";
					let bgTint = picked ? "color-mix(in srgb, var(--lh-tone-amber) 11%, transparent)" : undefined;
					if (grade) {
						if (seg.isFlawed && picked) {
							borderColor = "var(--lh-tone-emerald)";
							bgTint = "color-mix(in srgb, var(--lh-tone-emerald) 10%, transparent)";
						} else if (seg.isFlawed && !picked) {
							borderColor = "var(--lh-tone-rose)";
							bgTint = "color-mix(in srgb, var(--lh-tone-rose) 10%, transparent)";
						} else if (!seg.isFlawed && picked) {
							borderColor = "var(--lh-tone-rose)";
							bgTint = "color-mix(in srgb, var(--lh-tone-rose) 8%, transparent)";
						}
					}
					return (
						<button
							key={seg.id}
							type="button"
							onClick={() => toggleSegment(seg.id)}
							style={{ borderColor, background: bgTint }}
							className="rounded-lg border bg-background/70 px-3 py-2 text-left transition-colors hover:bg-accent/40"
						>
							<div className="flex items-start gap-2.5">
								<span className="mt-0.5 shrink-0 font-mono text-[11px] font-semibold text-muted-foreground">
									{seg.label ?? `${idx + 1}.`}
								</span>
								<div className="min-w-0 flex-1">
									<div className={isCode ? "font-mono text-xs text-foreground" : "text-sm leading-relaxed text-foreground"}>
										{isCode ? seg.text : <InlineRichText text={seg.text} />}
									</div>
									{grade && (seg.isFlawed || picked) && (
										<div
											className="mt-1.5 text-xs leading-relaxed"
											style={{ color: seg.isFlawed ? "var(--lh-tone-amber)" : "var(--muted-foreground)" }}
										>
											<strong className="font-mono text-[10px] uppercase tracking-wider">
												{seg.isFlawed ? "Flaw: " : "Actually sound: "}
											</strong>
											<InlineRichText text={seg.explanation} />
										</div>
									)}
								</div>
							</div>
						</button>
					);
				})}
			</div>

			<div className="mt-3">
				<input
					type="text"
					lang={critiqueLang}
					value={reason}
					onFocus={onCritiqueFocus}
					onBlur={onCritiqueBlur}
					onChange={(e) => setReason(e.target.value)}
					placeholder="Optional: explain in one line why it breaks…"
					className="w-full rounded-lg border border-border bg-background/70 px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-warning/70"
				/>
			</div>

			{grade && (
				<div
					className="mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
					style={{
						borderColor: grade.correct ? "var(--lh-tone-emerald)" : "var(--lh-tone-amber)",
						background: `color-mix(in srgb, ${grade.correct ? "var(--lh-tone-emerald)" : "var(--lh-tone-amber)"} 9%, transparent)`,
					}}
				>
					{grade.correct ? (
						<CheckCircle2Icon className="size-4 shrink-0" style={{ color: "var(--lh-tone-emerald)" }} />
					) : (
						<XCircleIcon className="size-4 shrink-0" style={{ color: "var(--lh-tone-amber)" }} />
					)}
					<span className="font-medium text-foreground">{grade.feedback}</span>
				</div>
			)}

			<div className="mt-3 flex flex-wrap items-center gap-2">
				<button
					type="button"
					onClick={check}
					disabled={selected.length === 0}
					className="rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent disabled:opacity-40"
				>
					Check selection
				</button>
				{actions && (
					<button
						type="button"
						onClick={submit}
						disabled={selected.length === 0 || submitted}
						className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
					>
						<SendIcon className="size-3" />
						<span>{submitted ? "Sent to teacher" : "Submit to teacher"}</span>
					</button>
				)}
			</div>
		</div>
	);
}

// ─── Artifact Part Wrappers ─────────────────────────────────────────────────

export function ClozeArtifactCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") {
		return <div className="my-2 rounded-xl border bg-card/50 p-3 text-xs text-muted-foreground">Preparing fill-in-the-blank exercise…</div>;
	}
	const ex = part.output as ClozeExercise | undefined;
	if (!ex || !Array.isArray(ex.blanks)) return null;
	return <ClozeExerciseCard exercise={ex} seedKey={part.toolCallId} />;
}

export function MatchArtifactCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") {
		return <div className="my-2 rounded-xl border bg-card/50 p-3 text-xs text-muted-foreground">Preparing matching exercise…</div>;
	}
	const ex = part.output as MatchExercise | undefined;
	if (!ex || !Array.isArray(ex.pairs)) return null;
	return <MatchExerciseCard exercise={ex} seedKey={part.toolCallId} />;
}

export function CritiqueArtifactCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") {
		return <div className="my-2 rounded-xl border bg-card/50 p-3 text-xs text-muted-foreground">Preparing diagnostic critique…</div>;
	}
	const ex = part.output as CritiqueExercise | undefined;
	if (!ex || !Array.isArray(ex.segments)) return null;
	return <CritiqueExerciseCard exercise={ex} />;
}
