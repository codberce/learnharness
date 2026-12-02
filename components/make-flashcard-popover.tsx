"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpDownIcon, CheckIcon, XIcon } from "lucide-react";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { Button } from "@/components/ui/button";

export interface MakeFlashcardDraft {
	selectedText: string;
	sessionTitle: string;
	anchor: { x: number; y: number };
	/** When present, links the new flashcard cue directly to this canonical Knowledge Graph proposition via `mint-cue` so FSRS-6 reviews update epistemic retrievability. */
	propositionId?: string;
}

interface DeckSummary {
	id: string;
	name: string;
}

async function callFlashcards<T>(operation: string, input?: unknown): Promise<T> {
	const res = await fetch("/api/plugins/flashcards/call", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ operation, ...(input === undefined ? {} : { input }) }),
	});
	const data = (await res.json().catch(() => ({}))) as { result?: T; error?: string };
	if (!res.ok) throw new Error(data.error || `Flashcards error (${res.status})`);
	return data.result as T;
}

/**
 * Quiet anchored popover launched from `SelectionToolbar` ("Make card") to turn
 * any highlighted transcript formula or explanation into a Flashcards cue in
 * two seconds — using the Flashcards plugin's public RPC directly.
 */
export function MakeFlashcardPopover({
	draft,
	onClose,
}: {
	draft: MakeFlashcardDraft;
	onClose: () => void;
}) {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const questionRef = useRef<HTMLInputElement | null>(null);
	const popupLayer = usePopoverDismiss(rootRef, true, () => onClose(), { layerRootRef: rootRef });

	const [decks, setDecks] = useState<DeckSummary[]>([]);
	const [deckId, setDeckId] = useState<string>("");
	const [loadingDecks, setLoadingDecks] = useState(true);
	const [question, setQuestion] = useState(() => {
		const clean = draft.sessionTitle.trim();
		return clean ? `From "${clean}": ` : "";
	});
	const [answer, setAnswer] = useState(draft.selectedText);
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		callFlashcards<{ decks?: DeckSummary[] }>("get-state")
			.then((state) => {
				if (cancelled) return;
				const list = Array.isArray(state?.decks) ? state.decks : [];
				setDecks(list);
				if (list.length > 0) setDeckId(list[0]!.id);
			})
			.catch((err) => {
				if (!cancelled) setError(err instanceof Error ? err.message : "Could not load decks.");
			})
			.finally(() => {
				if (!cancelled) setLoadingDecks(false);
			});
		requestAnimationFrame(() => questionRef.current?.focus({ preventScroll: true }));
		return () => {
			cancelled = true;
		};
	}, []);

	useLayoutEffect(() => {
		const el = rootRef.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		const left = Math.max(12, Math.min(draft.anchor.x - rect.width / 2, window.innerWidth - rect.width - 12));
		const top = Math.max(12, Math.min(draft.anchor.y + 8, window.innerHeight - rect.height - 12));
		el.style.left = `${left}px`;
		el.style.top = `${top}px`;
	}, [draft.anchor]);

	const swapFields = () => {
		setQuestion(answer);
		setAnswer(question);
	};

	const save = async () => {
		const q = question.trim();
		const a = answer.trim();
		const isCloze = /\{\{c\d+::/.test(q);
		if (!q || (!a && !isCloze)) {
			setError("Question and answer are required (or use {{c1::...}} cloze syntax).");
			return;
		}
		setSaving(true);
		setError(null);
		try {
			let targetDeckId = deckId;
			if (!targetDeckId) {
				const created = await callFlashcards<{ decks?: DeckSummary[] }>("create-deck", {
					name: draft.sessionTitle.trim() || "Session Notes",
				});
				const nextDecks = Array.isArray(created?.decks) ? created.decks : [];
				targetDeckId = nextDecks.at(-1)?.id ?? "";
				if (!targetDeckId) throw new Error("Could not create deck.");
			}
			const name = q.replace(/\s+/g, " ").slice(0, 72);
			let savedViaGraph = false;
			if (draft.propositionId) {
				try {
					await callFlashcards("mint-cue", {
						propositionId: draft.propositionId,
						deckId: targetDeckId,
						deckName: draft.sessionTitle.trim() || undefined,
						question: q,
						answer: a,
					});
					savedViaGraph = true;
				} catch {
					// If the proposition was removed/archived from the graph, fall back to a manual card.
				}
			}
			if (!savedViaGraph) {
				await callFlashcards("create-card", {
					deckId: targetDeckId,
					name,
					question: q,
					answer: a,
					requestId: crypto.randomUUID(),
				});
			}
			setSaved(true);
			setTimeout(() => onClose(), 550);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save flashcard.");
		} finally {
			setSaving(false);
		}
	};

	return createPortal(
		<div
			ref={rootRef}
			role="dialog"
			aria-label="Create flashcard from selection"
			data-testid="make-flashcard-popover"
			style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order, left: draft.anchor.x, top: draft.anchor.y }}
			className="fixed w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border bg-card p-3.5 text-xs text-card-foreground shadow-2xl"
			onKeyDown={(e) => {
				if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
					e.preventDefault();
					void save();
				}
			}}
		>
			<div className="mb-2.5 flex items-center justify-between gap-2">
				<span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
					Make flashcard
				</span>
				<div className="flex items-center gap-1">
					<button
						type="button"
						onClick={swapFields}
						title="Swap question and answer"
						aria-label="Swap question and answer"
						className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<ArrowUpDownIcon className="size-3.5" />
					</button>
					<button
						type="button"
						onClick={onClose}
						aria-label="Close"
						className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-3.5" />
					</button>
				</div>
			</div>

			<div className="flex flex-col gap-2">
				<label className="flex flex-col gap-1">
					<span className="text-[10px] uppercase tracking-wider text-muted-foreground">Deck</span>
					<select
						value={deckId}
						disabled={loadingDecks || saving}
						onChange={(e) => setDeckId(e.target.value)}
						className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
					>
						{loadingDecks ? (
							<option value="">Loading decks…</option>
						) : decks.length === 0 ? (
							<option value="">New deck ({draft.sessionTitle.trim() || "Session Notes"})</option>
						) : (
							decks.map((d) => (
								<option key={d.id} value={d.id}>
									{d.name}
								</option>
							))
						)}
					</select>
				</label>

				<label className="flex flex-col gap-1">
					<span className="text-[10px] uppercase tracking-wider text-muted-foreground">Question</span>
					<input
						ref={questionRef}
						type="text"
						value={question}
						disabled={saving}
						onChange={(e) => setQuestion(e.target.value)}
						placeholder="What should this card ask?"
						className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-ring"
					/>
				</label>

				<label className="flex flex-col gap-1">
					<span className="text-[10px] uppercase tracking-wider text-muted-foreground">Answer</span>
					<textarea
						rows={3}
						value={answer}
						disabled={saving}
						onChange={(e) => setAnswer(e.target.value)}
						className="resize-y rounded-md border border-border bg-background p-2 text-xs leading-relaxed text-foreground outline-none focus:border-ring"
					/>
				</label>

				{error && (
					<div role="alert" className="text-[11px] text-error">
						{error}
					</div>
				)}

				<div className="mt-1 flex items-center justify-end gap-1.5">
					<Button type="button" size="xs" variant="ghost" onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button type="button" size="xs" variant="default" onClick={() => void save()} disabled={saving || saved}>
						{saved ? (
							<>
								<CheckIcon className="size-3" />
								Saved
							</>
						) : saving ? (
							"Saving…"
						) : (
							"Save card"
						)}
					</Button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
