"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ArrowRightIcon, CameraIcon, ImagePlusIcon, CornerDownLeftIcon, SquareIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PathInput } from "@/components/path-input";
import { AttachFilesButton } from "@/components/attach-files-button";
import { normalizeImageFiles, type CapturedImage } from "@/lib/image-capture";
import { countWords } from "@/src/core";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";

/**
 * The chat composer — content row ONLY (the persistent rounded shell lives in
 * the chat view's overlay, so the shell can later morph chat → question
 * without remounting).
 *
 * Corner-radius math (concentric with the shell): shell rounded-2xl (16px) −
 * row padding p-1.5 (6px) = button rounded-[10px] = 25% of the 40px button.
 */
/** What one Enter press does, in precedence order: stop a busy stream,
 *  otherwise send the message, otherwise — practice sessions only — fire
 *  the next-problem signal while the between-problems pause is live
 *  (owner round 16: Enter on an EMPTY composer is the go-ahead; typing
 *  anything makes Enter a send again). Pure so the static-render harness
 *  can pin the decision (key events can't be simulated in
 *  renderToStaticMarkup). */
export function enterAction(state: {
	busy: boolean;
	canSend: boolean;
	/** The between-problems pause is live: practice session, nothing
	 *  active, no turn/compaction in flight (the caller's fold). */
	nextProblem?: boolean;
}): "stop" | "send" | "next" | "none" {
	// Composer steering (owner arc 2026-10-03): while a turn runs, typed
	// text makes Enter a STEER (the queue-and-redirect send); Enter with
	// an empty composer stays the stop shortcut. The button itself keeps
	// the square — Stop stays one click away at all times.
	if (state.busy) return state.canSend ? "send" : "stop";
	if (state.canSend) return "send";
	if (state.nextProblem) return "next";
	return "none";
}

/**
 * Session composer with local keystroke state. The owning Chat keeps the
 * current draft in a ref for send/dictation, so typing doesn't rerender the
 * transcript; revision signals explicit parent-driven draft resets.
 */
export function ChatSessionComposer({
	busy,
	value,
	revision,
	onChange,
	onSend,
	onStop,
	sendAllowed,
	dictationActive,
	autoFocus,
	inputRef,
	onEscape,
	placeholder,
	nextProblem,
	onNext,
	pendingInput = false,
	capturedImages = [],
	onCaptureImage,
	onRemoveImage,
	allowRemoteUpload = false,
}: {
	busy: boolean;
	value: string;
	revision: number;
	onChange: (value: string) => void;
	onSend: () => void;
	onStop: () => void;
	sendAllowed: boolean;
	dictationActive: boolean;
	autoFocus?: boolean;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	placeholder?: string;
	nextProblem?: boolean;
	onNext?: () => void;
	pendingInput?: boolean;
	capturedImages?: ReadonlyArray<{ type: "image"; data: string; mimeType: string }>;
	onCaptureImage?: (image: { type: "image"; data: string; mimeType: string }) => void;
	onRemoveImage?: (index: number) => void;
	allowRemoteUpload?: boolean;
}) {
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const canSend = sendAllowed && (draft.trim().length > 0 || dictationActive || pendingInput || capturedImages.length > 0);
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);

	return (
		<Composer
			busy={busy}
			value={draft}
			onChange={applyDraft}
			onSend={onSend}
			onStop={onStop}
			canSend={canSend}
			autoFocus={autoFocus}
			inputRef={inputRef}
			onEscape={onEscape}
			placeholder={placeholder}
			nextProblem={nextProblem}
			onNext={onNext}
			capturedImages={capturedImages}
			onCaptureImage={onCaptureImage}
			onRemoveImage={onRemoveImage}
			allowRemoteUpload={allowRemoteUpload}
		/>
	);
}

export function Composer({
	busy,
	value,
	onChange,
	onSend,
	onStop,
	canSend,
	autoFocus,
	inputRef,
	onEscape,
	placeholder = "Ask, answer, or steer the lesson…",
	nextProblem = false,
	onNext,
	defaultDropTarget = true,
	fileInsertion = true,
	capturedImages = [],
	onCaptureImage,
	onRemoveImage,
	allowRemoteUpload = false,
}: {
	busy: boolean;
	value: string;
	onChange: (v: string) => void;
	onSend: () => void;
	onStop: () => void;
	canSend: boolean;
	autoFocus?: boolean;
	/** The page's handle to the textarea — the dictation-end focus (owner,
	 *  2026-10-01): a run ending hands the cursor to the bare composer. */
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Escape while a dictation runs stops it (STT wave, 2026-09-17). No-op
	 *  when absent — Esc otherwise means nothing in the composer. */
	onEscape?: () => void;
	/** The textarea's placeholder (owner refinement round, 2026-09-24):
	 *  active sessions read "Ask, answer, or steer the lesson…"; the fresh
	 *  new-session page asks the graph view's opening question instead. */
	placeholder?: string;
	/** The practice pause is live (owner round 16): Enter on the empty
	 *  composer fires the next-problem signal instead of doing nothing —
	 *  the keyboard-first move-on. */
	nextProblem?: boolean;
	/** The signal's dispatcher (send({type:"next"})) — the chip and the
	 *  empty-Enter share it. */
	onNext?: () => void;
	/** Neutral plugin composers opt out without changing core defaults. */
	defaultDropTarget?: boolean;
	fileInsertion?: boolean;
	capturedImages?: ReadonlyArray<{ type: "image"; data: string; mimeType: string }>;
	onCaptureImage?: (image: { type: "image"; data: string; mimeType: string }) => void;
	onRemoveImage?: (index: number) => void;
	allowRemoteUpload?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const act = () => {
		const action = enterAction({ busy, canSend, nextProblem });
		if (action === "stop") onStop();
		else if (action === "send") onSend();
		else if (action === "next") onNext?.();
	};
	const ownInputRef = useRef<HTMLDivElement>(null);
	const editorRef = inputRef ?? ownInputRef;
	const cameraCaptureRef = useRef<HTMLInputElement>(null);
	const photoPickerRef = useRef<HTMLInputElement>(null);
	const handleImageFiles = async (fileList: FileList | null) => {
		if (!fileList || fileList.length === 0 || !onCaptureImage) return;
		const normalized = await normalizeImageFiles(fileList, capturedImages.length);
		for (const img of normalized) onCaptureImage(img);
	};
	return (
		<form
			data-testid="composer"
			className="flex flex-col gap-1 p-1.5 sm:flex-row sm:items-end sm:gap-1.5"
			onSubmit={(e) => {
				e.preventDefault();
				act();
			}}
		>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				{capturedImages.length > 0 && (
					<div className="flex flex-wrap gap-1.5 px-2 pt-1" data-testid="composer-captured-images">
						{capturedImages.map((img, idx) => (
							<div key={idx} className="relative">
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img
									src={`data:${img.mimeType};base64,${img.data}`}
									alt={`Captured work photo ${idx + 1}`}
									className="size-12 rounded-md border object-cover"
								/>
								{onRemoveImage && (
									<button
										type="button"
										aria-label="Remove photo"
										onClick={() => onRemoveImage(idx)}
										className="absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full border bg-card text-foreground shadow-xs hover:bg-accent"
									>
										<XIcon className="size-2.5" />
									</button>
								)}
							</div>
						))}
					</div>
				)}
			<PathInput
				ref={editorRef}
				value={value}
				onValueChange={onChange}
				defaultDropTarget={defaultDropTarget}
				fileInsertion={fileInsertion}
				onKeyDown={(e) => {
					if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
					// Esc ends dictation before anything else Esc might someday mean
					// here (the dictate decisions: click-again or Esc to stop).
					// stopPropagation claims the Esc (keyboard wave A): the
					// window-level chain must not also abort a turn under us.
					if (e.key === "Escape" && onEscape) {
						controller?.claimEscape(e);
						e.preventDefault();
						e.stopPropagation();
						onEscape();
						return;
					}
					// Chat convention: Enter sends, Shift+Enter is a newline.
					// ⌘/Ctrl+Enter also sends — the universal submit shortcut
					// across every input in the app (thinking field, answers).
					if (e.key === "Enter" && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
						e.preventDefault();
						act();
					}
				}}
				placeholder={placeholder}
				autoFocus={autoFocus}
				className="field-sizing-content lh-input max-h-80 min-h-10 flex-1 resize-none bg-transparent px-2.5 py-2 outline-none placeholder:text-muted-foreground"
			/>
			{countWords(value) >= 10 && (
				<span
					data-testid="composer-word-count"
					className="self-end px-2.5 pb-0.5 text-[11px] tabular-nums text-muted-foreground/75"
				>
					{countWords(value)} words
				</span>
			)}
			</div>
			<div className="flex items-center justify-between gap-1.5 sm:contents">
				<div className="flex items-center gap-1 sm:contents">
			{onCaptureImage && (
				<>
					<input
						ref={cameraCaptureRef}
						type="file"
						accept="image/*"
						capture="environment"
						className="hidden"
						data-testid="composer-camera-input"
						onChange={(e) => {
							void handleImageFiles(e.target.files);
							e.target.value = "";
						}}
					/>
					<button
						type="button"
						data-testid="composer-take-photo"
						aria-label="Take photo"
						title="Take photo"
						onClick={() => cameraCaptureRef.current?.click()}
						className="hidden max-md:flex [@media(pointer:coarse)]:flex size-9 sm:size-10 shrink-0 items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<CameraIcon className="size-4" />
					</button>
					<input
						ref={photoPickerRef}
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
						data-testid="mobile-camera-capture"
						aria-label="Upload photos or images"
						title="Upload photos or images (up to 20)"
						onClick={() => photoPickerRef.current?.click()}
						className="flex size-9 sm:size-10 shrink-0 items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ImagePlusIcon className="size-4" />
					</button>
				</>
			)}
			<AttachFilesButton editorRef={editorRef} allowRemoteUpload={allowRemoteUpload} />
				</div>
			{/* The button follows the text (owner report 2026-10-03): while
				 a turn runs WITH text typed it stays the SEND affordance
				 (click = steer — steering must be clickable, not Enter-only);
				 only an empty composer morphs it to Stop. ESC keeps its
				 confirm-popup abort in every state, so stop is never
				 unreachable. No tooltip — the ↵ glyph is the affordance
				 (owner, subtlety round 2026-09-25).

				 THE NEXT MORPH (owner round 16 refinement, 2026-10-06): an
				 empty composer in the practice pause morphs the button into
				 a wide green NEXT PROBLEM — the affordance IS the button
				 (click and Enter share one lane), and typing anything
				 returns the regular send. The green is the app's correct-
				 answer register (answered-card's success token). */}
				{nextProblem && !busy && !canSend ? (
					<button
						type="submit"
						data-testid="next-problem-button"
						aria-label="Next problem"
						className="flex h-9 sm:h-10 shrink-0 items-center justify-center gap-1.5 rounded-[10px] bg-success px-3.5 sm:px-4 font-ui text-xs font-medium uppercase tracking-wide text-background transition-colors hover:bg-success/85"
					>
						Next problem
						<ArrowRightIcon className="size-4" />
					</button>
				) : (
					<button
						type="submit"
						aria-label={busy && !canSend ? "Stop" : "Send"}
						disabled={!busy && !canSend}
						className={cn(
							"flex size-9 sm:size-10 shrink-0 items-center justify-center rounded-[10px] transition-colors",
							busy && !canSend
								? "bg-secondary text-foreground hover:bg-accent"
								: "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40",
						)}
					>
						{busy && !canSend ? <SquareIcon className="size-4" /> : <CornerDownLeftIcon className="size-5" />}
					</button>
				)}
			</div>
		</form>
	);
}
