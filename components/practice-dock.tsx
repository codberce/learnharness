"use client";

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ViewReaderRef } from "./session-view-readers";
import { CameraIcon, ChevronRightIcon, ImagePlusIcon, XIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits, useEnterSubmitsThinking } from "@/components/enter-submits";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { PathInput } from "@/components/path-input";
import type { PrepareThinkingSubmission } from "./plugin-submission-adapters";
import { MAX_CAPTURED_IMAGES, normalizeImageFiles, type CapturedImage } from "@/lib/image-capture";
import { countWords, detectWordCountTarget } from "@/src/core";
import { cn } from "@/lib/utils";

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * There are no lanes — whether a submission claims an answer is apparent
 * from the thinking itself; the agent reads it. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only, and the expanded form stays MOUNTED while
 * collapsed (hidden) so a half-written trace survives scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement is the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	viewReader?: ViewReaderRef<string>;
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	/** The pose's arguments — only the statement is the learner's (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string };
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** text + optional work photos — POST {type:"thinking"} (one lane; the register is read from the text). */
	onSubmit: (text: string, images?: CapturedImage[]) => void;
	onPrepareSubmission?: PrepareThinkingSubmission;
	/** Host-owned alternative editor. The native statement/thinking/controls stay shared. */
	customInput?: {
		editor: ReactNode;
		thinking: string;
		onThinkingChange(value: string): void;
		ready: boolean;
		prepare: PrepareThinkingSubmission;
	};
	hasPendingInput?: boolean;
	preparing?: boolean;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
}

export function PracticeDock({ viewReader, problemCallId, input, expanded, onExpand, onSubmit, onPrepareSubmission, customInput, hasPendingInput = false, preparing = false, onEscape, compactionRunning = false }: PracticeDockProps) {
	const controller = useOptionalInteractionLayers();
	const enterSubmitsThinking = useEnterSubmitsThinking();
	const rootRef = useRef<HTMLElement>(null);
	const [nativeThinking, setNativeThinking] = useState("");
	const [dockImages, setDockImages] = useState<CapturedImage[]>([]);
	const dockImagesRef = useRef<CapturedImage[]>(dockImages);
	dockImagesRef.current = dockImages;
	const cameraInputRef = useRef<HTMLInputElement>(null);
	const photoInputRef = useRef<HTMLInputElement>(null);
	const handleImageFiles = async (files: FileList | File[] | null) => {
		if (!files || files.length === 0) return;
		const normalized = await normalizeImageFiles(files, dockImagesRef.current.length);
		if (normalized.length > 0) {
			setDockImages((prev) => {
				const next = [...prev, ...normalized].slice(0, MAX_CAPTURED_IMAGES);
				dockImagesRef.current = next;
				return next;
			});
		}
	};
	const custom = useRef(customInput); custom.current = customInput;
	const thinking = customInput ? customInput.thinking : nativeThinking;
	const setThinking = (value: string) => { if (custom.current) custom.current.onThinkingChange(value); else setNativeThinking(value); };
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef(thinking); thinkingRef.current = thinking;
	const editRevision = useRef(0);
	useLayoutEffect(() => {
		if (!viewReader) return;
		const read = () => thinkingRef.current;
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	}, [viewReader]);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v; editRevision.current++;
				setThinking(v);
			},
			[],
		),
		true,
	);

	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, thinking]);
	const submit = () => {
		if (compactionRunning || preparing) return;
		const prepare = customInput?.prepare ?? onPrepareSubmission;
		if (prepare) {
			if (customInput ? !customInput.ready : (!thinkingRef.current.trim() && !hasPendingInput && dockImagesRef.current.length === 0)) return;
			let capturedRevision = editRevision.current;
			const capturedImages = customInput ? [] : [...dockImagesRef.current];
			prepare(
				() => { capturedRevision = editRevision.current; return customInput ? thinkingRef.current : thinkingRef.current.trim(); },
				captured => {
					if (editRevision.current === capturedRevision && (customInput ? thinkingRef.current : thinkingRef.current.trim()) === captured) {
						thinkingRef.current = "";
						setThinking("");
					}
					if (!customInput && capturedImages.length > 0) {
						dockImagesRef.current = [];
						setDockImages([]);
					}
				},
				customInput ? undefined : () => capturedImages,
			);
			return;
		}
		const text = thinkingRef.current.trim();
		const images = dockImagesRef.current;
		if (text.length === 0 && images.length === 0) return;
		thinkingRef.current = "";
		setThinking("");
		dockImagesRef.current = [];
		setDockImages([]);
		onSubmit(text, images.length > 0 ? images : undefined);
	};

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(submit, rootRef);

	/* ── the collapsed bar ── */
	const bar = (
			<button
				ref={element => { if (!customInput) rootRef.current = element; }}
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{input.statement}</span>
			</button>
		);
	if (!expanded && !customInput) return bar;

	/* ── the expanded form ── */
	return (
		<div ref={element => { rootRef.current = element; }} data-testid="practice-dock" data-problem={problemCallId}>
			{!expanded && bar}
			<div hidden={!expanded}>
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<div data-dock-scroll-area="" className="max-h-[var(--dock-max-h,40vh)] overflow-y-auto px-4 pt-3 pb-2">
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
			</div>

			{customInput?.editor}

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			<div
				data-testid="practice-thinking-field"
				className="m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
				onPaste={(e) => {
					if (customInput) return;
					const imageFiles = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
					if (imageFiles.length > 0) {
						e.preventDefault();
						void handleImageFiles(imageFiles);
					}
				}}
			>
				<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					YOUR THINKING
				</div>
				{!customInput && dockImages.length > 0 && (
					<div className="flex flex-wrap gap-1.5 px-2.5 pt-1.5" data-testid="practice-dock-images">
						{dockImages.map((img, idx) => (
							<div key={idx} className="relative">
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img
									src={`data:${img.mimeType};base64,${img.data}`}
									alt={`Attached work photo ${idx + 1}`}
									className="size-12 rounded-md border object-cover"
								/>
								<button
									type="button"
									aria-label="Remove photo"
									onClick={() => {
										setDockImages((prev) => {
											const next = prev.filter((_, i) => i !== idx);
											dockImagesRef.current = next;
											return next;
										});
									}}
									className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border bg-card text-foreground shadow-xs hover:bg-accent"
								>
									<XIcon className="size-2.5" />
								</button>
							</div>
						))}
					</div>
				)}
				<PathInput
					value={thinking}
					onValueChange={(value) => {
						thinkingRef.current = value; editRevision.current++;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// Esc ends dictation — stopPropagation claims it (the
						// keyboard machine) so the window chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Honors general.enterSubmitsThinking (default false so Enter inserts
						// paragraph newlines in long proofs/essays; ⌘/Ctrl+Enter always submits).
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey || (enterSubmitsThinking && !e.shiftKey))) {
							e.preventDefault();
							submit();
						}
					}}
					placeholder="Work here, think out loud."
					className={cn(
						"field-sizing-content lh-input max-h-96 min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
				    question dock's — hint left, the SAME Button (h-9, px-3.5),
				    one p-1 row. Corner radii concentric: shell 16 − m-1.5 (6) =
				    field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<div className="flex items-center gap-1">
						{!customInput && (
							<>
								<input
									ref={cameraInputRef}
									type="file"
									accept="image/*"
									capture="environment"
									className="hidden"
									data-testid="practice-camera-input"
									onChange={(e) => {
										void handleImageFiles(e.target.files);
										e.target.value = "";
									}}
								/>
								<button
									type="button"
									aria-label="Take photo of work"
									title="Take photo of work"
									data-testid="practice-photo-camera"
									disabled={compactionRunning || preparing}
									onClick={() => cameraInputRef.current?.click()}
									className="hidden max-md:flex [@media(pointer:coarse)]:flex size-8 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
								>
									<CameraIcon className="size-4" />
								</button>
								<input
									ref={photoInputRef}
									type="file"
									accept="image/*"
									multiple
									className="hidden"
									onChange={(e) => {
										void handleImageFiles(e.target.files);
										e.target.value = "";
									}}
								/>
								<button
									type="button"
									aria-label="Upload photo of work"
									title="Upload photo of work"
									data-testid="practice-photo-upload"
									disabled={compactionRunning || preparing}
									onClick={() => photoInputRef.current?.click()}
									className="flex size-8 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
								>
									<ImagePlusIcon className="size-4" />
								</button>
							</>
						)}
						<span aria-hidden className={cn("pl-0.5 text-xs text-muted-foreground", !compactionRunning && "hidden sm:inline")}>
							{compactionRunning
								? "compacting session…"
								: enterSubmitsThinking
									? "↵ submits · ⇧↵ newline"
									: "⌘↵ submits · ↵ newline"}
						</span>
						{!customInput && (() => {
							const words = countWords(thinking);
							const target = detectWordCountTarget(input.statement);
							if (words < 10 && target === null) return null;
							const met = target !== null && words >= target;
							return (
								<span
									data-testid="practice-word-count"
									className={cn(
										"pl-1.5 text-xs tabular-nums",
										met ? "text-success" : "text-muted-foreground",
									)}
								>
									{target !== null ? `${words} / ${target} words` : `${words} words`}
								</span>
							);
						})()}
					</div>
					<Button
						type="button"
						data-testid="practice-send"
						disabled={(customInput ? !customInput.ready : (!thinking.trim() && !hasPendingInput && dockImages.length === 0)) || compactionRunning || preparing}
						onClick={() => submit()}
						className="ml-auto h-9 rounded-[6px] px-3.5 text-sm font-medium"
					>
						{customInput ? "Submit" : "Submit thinking"}
					</Button>
				</div>
			</div>
			</div>
		</div>
	);
}
