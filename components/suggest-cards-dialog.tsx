"use client";

import { useEffect, useId, useState } from "react";
import { CheckIcon, Loader2Icon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import type { SuggestedFlashcard } from "@/src/core";

interface DeckSummary {
	id: string;
	name: string;
}

interface EditableCard extends SuggestedFlashcard {
	selected: boolean;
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
 * Session-end Flashcard Suggestions dialog:
 * Pulls deterministic candidate cues from this session's graph propositions,
 * checks, and definitions so the learner can pick & save them in one click.
 */
export function SuggestCardsDialog({
	open,
	chatId,
	sessionTitle,
	onClose,
}: {
	open: boolean;
	chatId: string;
	sessionTitle: string;
	onClose: () => void;
}) {
	const headingId = useId();
	const [loading, setLoading] = useState(false);
	const [cards, setCards] = useState<EditableCard[]>([]);
	const [decks, setDecks] = useState<DeckSummary[]>([]);
	const [deckId, setDeckId] = useState("");
	const [saving, setSaving] = useState(false);
	const [savedCount, setSavedCount] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		let cancelled = false;
		setLoading(true);
		setError(null);
		setSavedCount(null);
		Promise.all([
			fetch(`/api/chats/${encodeURIComponent(chatId)}/suggest-cards`, { cache: "no-store" })
				.then((r) => (r.ok ? (r.json() as Promise<{ suggestions?: SuggestedFlashcard[] }>) : { suggestions: [] })),
			callFlashcards<{ decks?: DeckSummary[] }>("get-state").catch(() => ({ decks: [] })),
		])
			.then(([sug, fc]) => {
				if (cancelled) return;
				const list = Array.isArray(sug.suggestions) ? sug.suggestions : [];
				setCards(list.map((c) => ({ ...c, selected: true })));
				const deckList = Array.isArray(fc?.decks) ? fc.decks : [];
				setDecks(deckList);
				setDeckId(deckList[0]?.id ?? "");
			})
			.catch((err) => {
				if (!cancelled) setError(err instanceof Error ? err.message : "Could not load suggestions.");
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [open, chatId]);

	const selectedCards = cards.filter((c) => c.selected && c.question.trim() && c.answer.trim());

	const saveSelected = async () => {
		if (selectedCards.length === 0 || saving) return;
		setSaving(true);
		setError(null);
		try {
			let targetDeckId = deckId;
			if (!targetDeckId) {
				const created = await callFlashcards<{ decks?: DeckSummary[] }>("create-deck", {
					name: sessionTitle.trim() || "Session Notes",
				});
				targetDeckId = created?.decks?.at(-1)?.id ?? "";
				if (!targetDeckId) throw new Error("Could not create deck.");
			}
			for (const card of selectedCards) {
				await callFlashcards("create-card", {
					deckId: targetDeckId,
					name: card.name.trim() || card.question.trim().slice(0, 72),
					question: card.question.trim(),
					answer: card.answer.trim(),
					requestId: crypto.randomUUID(),
				});
			}
			setSavedCount(selectedCards.length);
			setTimeout(() => onClose(), 700);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save flashcards.");
		} finally {
			setSaving(false);
		}
	};

	return (
		<HostDialog
			open={open}
			onClose={() => {
				onClose();
				return "closed";
			}}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "suggest-cards-dialog",
				className: "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 backdrop-blur-[1px]",
			}}
			frame={
				<div
					className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border bg-card shadow-2xl"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			<div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
				<div>
					<h2 id={headingId} className="text-sm font-medium text-card-foreground">
						Suggested flashcards
					</h2>
					<p className="text-[11px] text-muted-foreground">
						Drafted from this session&apos;s extracted concepts, checks, and definitions.
					</p>
				</div>
				<button
					type="button"
					onClick={onClose}
					aria-label="Close"
					className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<XIcon className="size-4" />
				</button>
			</div>

			<div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-xs">
				{loading ? (
					<div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
						<Loader2Icon className="size-4 animate-spin" />
						<span>Drafting cards…</span>
					</div>
				) : cards.length === 0 ? (
					<div className="py-8 text-center text-muted-foreground">
						No candidate concepts or definitions found in this session yet. You can also highlight any passage in the transcript and choose <strong>Make card</strong>.
					</div>
				) : (
					<>
						<label className="flex items-center gap-2">
							<span className="text-[10px] uppercase tracking-wider text-muted-foreground">Deck</span>
							<select
								value={deckId}
								disabled={saving}
								onChange={(e) => setDeckId(e.target.value)}
								className="h-7 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
							>
								{decks.length === 0 ? (
									<option value="">New deck ({sessionTitle.trim() || "Session Notes"})</option>
								) : (
									decks.map((d) => (
										<option key={d.id} value={d.id}>
											{d.name}
										</option>
									))
								)}
							</select>
						</label>

						<div className="flex flex-col gap-2.5">
							{cards.map((card, idx) => (
								<div key={card.id} className="rounded-lg border border-border/80 bg-background/60 p-3">
									<div className="mb-2 flex items-center justify-between gap-2">
										<label className="flex cursor-pointer items-center gap-2">
											<input
												type="checkbox"
												checked={card.selected}
												disabled={saving}
												onChange={(e) =>
													setCards((prev) =>
														prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item)),
													)
												}
												className="accent-primary"
											/>
											<span className="font-medium text-foreground">{card.name}</span>
										</label>
										<span className="rounded border border-border/60 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
											{card.source}
										</span>
									</div>
									<div className="flex flex-col gap-1.5">
										<input
											type="text"
											value={card.question}
											disabled={saving || !card.selected}
											onChange={(e) =>
												setCards((prev) =>
													prev.map((item, i) => (i === idx ? { ...item, question: e.target.value } : item)),
												)
											}
											aria-label="Question"
											className="h-7 rounded-md border border-border/70 bg-card px-2 text-xs text-foreground outline-none focus:border-ring disabled:opacity-50"
										/>
										<textarea
											rows={2}
											value={card.answer}
											disabled={saving || !card.selected}
											onChange={(e) =>
												setCards((prev) =>
													prev.map((item, i) => (i === idx ? { ...item, answer: e.target.value } : item)),
												)
											}
											aria-label="Answer"
											className="resize-y rounded-md border border-border/70 bg-card p-2 text-xs text-foreground outline-none focus:border-ring disabled:opacity-50"
										/>
									</div>
								</div>
							))}
						</div>
					</>
				)}

				{error && (
					<div role="alert" className="text-error">
						{error}
					</div>
				)}
			</div>

			<div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
				<span className="text-[11px] text-muted-foreground tabular-nums">
					{selectedCards.length} selected
				</span>
				<div className="flex items-center gap-1.5">
					<Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={saving}>
						Close
					</Button>
					<Button
						type="button"
						size="sm"
						variant="default"
						disabled={saving || selectedCards.length === 0 || savedCount !== null}
						onClick={() => void saveSelected()}
					>
						{savedCount !== null ? (
							<>
								<CheckIcon className="size-3.5" />
								Saved {savedCount}
							</>
						) : saving ? (
							"Saving…"
						) : (
							`Save ${selectedCards.length || ""} ${selectedCards.length === 1 ? "card" : "cards"}`
						)}
					</Button>
				</div>
			</div>
		</HostDialog>
	);
}
