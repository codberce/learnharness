"use client";

import { useCallback, useEffect, useId, useState } from "react";
import Link from "next/link";
import { CheckIcon, Loader2Icon, SparklesIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";

interface SessionProposition {
	id: string;
	name: string;
	statement: string;
	existingCueCount: number;
	selected: boolean;
}

interface PreflightResult {
	id: string;
	chunkCount: number;
	propositionCount: number;
	estimatedTokens: number;
	modelLabel: string;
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
 * Unified Session Flashcards Generator dialog:
 * Scopes Flashcards' canonical model-based graph card worker (`preflight` +
 * `start-generation`) directly to this session's extracted Knowledge Graph
 * propositions so generated cues stay linked to canonical graph IDs and close
 * the FSRS ↔ Epistemic ↔ Practice loop.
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
	const [propositions, setPropositions] = useState<SessionProposition[]>([]);
	const [uncoveredTokens, setUncoveredTokens] = useState(0);
	const [extracting, setExtracting] = useState(false);
	const [generating, setGenerating] = useState(false);
	const [started, setStarted] = useState<{ count: number; modelLabel: string } | null>(null);
	const [error, setError] = useState<string | null>(null);

	const loadSessionNodes = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [graphRes, chatRes, fcState] = await Promise.all([
				fetch("/api/graph", { cache: "no-store" }).then((r) =>
					r.ok
						? (r.json() as Promise<{
								propositions?: Array<{
									id: string;
									name: string;
									statement: string;
									provenance?: Array<{ chatId: string }>;
								}>;
							}>)
						: { propositions: [] },
				),
				fetch(`/api/chats/${encodeURIComponent(chatId)}`, { cache: "no-store" }).then(
					(r): Promise<{ coverage?: { uncoveredTokens?: number } }> =>
						r.ok ? (r.json() as Promise<{ coverage?: { uncoveredTokens?: number } }>) : Promise.resolve({}),
				),
				callFlashcards<{
					propositions?: Array<{ id: string; cues?: Array<{ deleted?: boolean }> }>;
				}>("get-state").catch(() => ({ propositions: [] })),
			]);

			const cueCountById = new Map<string, number>();
			for (const p of fcState?.propositions ?? []) {
				cueCountById.set(p.id, (p.cues ?? []).filter((c) => !c.deleted).length);
			}

			const ours = (graphRes.propositions ?? []).filter((n) =>
				(n.provenance ?? []).some((p) => p.chatId === chatId),
			);
			const anyWithoutCues = ours.some((n) => (cueCountById.get(n.id) ?? 0) === 0);
			setPropositions(
				ours.map((n) => {
					const existingCueCount = cueCountById.get(n.id) ?? 0;
					return {
						id: n.id,
						name: n.name,
						statement: n.statement,
						existingCueCount,
						selected: anyWithoutCues ? existingCueCount === 0 : true,
					};
				}),
			);
			setUncoveredTokens(chatRes?.coverage?.uncoveredTokens ?? 0);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not load session concepts.");
		} finally {
			setLoading(false);
		}
	}, [chatId]);

	useEffect(() => {
		if (!open) return;
		setStarted(null);
		setExtracting(false);
		setGenerating(false);
		void loadSessionNodes();
	}, [open, loadSessionNodes]);

	const triggerExtraction = async () => {
		if (extracting) return;
		setExtracting(true);
		setError(null);
		try {
			const res = await fetch("/api/graph/coverage/extract", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ chatId }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => ({}))) as { error?: string };
				throw new Error(data.error || `Extraction failed (${res.status})`);
			}
			// Poll briefly for newly extracted propositions (up to ~20s).
			let found = false;
			for (let i = 0; i < 10; i++) {
				await new Promise((r) => setTimeout(r, 2000));
				const graphRes = await fetch("/api/graph", { cache: "no-store" });
				if (!graphRes.ok) continue;
				const g = (await graphRes.json()) as {
					propositions?: Array<{ id: string; provenance?: Array<{ chatId: string }> }>;
				};
				if ((g.propositions ?? []).some((n) => (n.provenance ?? []).some((p) => p.chatId === chatId))) {
					found = true;
					await loadSessionNodes();
					break;
				}
			}
			if (!found) {
				await loadSessionNodes();
				setError("Extraction is still running in the background — check the Activity bar and reopen once it finishes.");
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start extraction.");
		} finally {
			setExtracting(false);
		}
	};

	const selectedIds = propositions.filter((p) => p.selected).map((p) => p.id);

	const generateSelected = async () => {
		if (selectedIds.length === 0 || generating) return;
		setGenerating(true);
		setError(null);
		try {
			const preflight = await callFlashcards<PreflightResult>("preflight", {
				propositionIds: selectedIds,
			});
			await callFlashcards("start-generation", {
				preflightId: preflight.id,
				requestId: crypto.randomUUID(),
			});
			setStarted({ count: preflight.propositionCount, modelLabel: preflight.modelLabel });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start flashcard generation.");
		} finally {
			setGenerating(false);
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
					<h2 id={headingId} className="text-sm font-medium text-foreground">
						Generate flashcards
					</h2>
					<p className="text-[11px] text-muted-foreground">
						Uses Flashcards&apos; graph-linked card generator for <strong>{sessionTitle || "this session"}</strong>.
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
						<span>Loading extracted concepts…</span>
					</div>
				) : started ? (
					<div className="flex flex-col items-center gap-3 py-6 text-center">
						<div className="flex size-9 items-center justify-center rounded-full bg-success/15 text-success">
							<CheckIcon className="size-4" />
						</div>
						<div className="space-y-1">
							<p className="text-sm font-medium text-foreground">
								Generating flashcards for {started.count} {started.count === 1 ? "concept" : "concepts"}
							</p>
							<p className="text-muted-foreground">
								Running in the background with {started.modelLabel}. Cards will appear in your Flashcards library once ready.
							</p>
						</div>
						<Link
							href="/plugins/flashcards/library"
							onClick={onClose}
							className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
						>
							Open Flashcards
						</Link>
					</div>
				) : propositions.length === 0 ? (
					<div className="flex flex-col items-center gap-3 py-6 text-center text-muted-foreground">
						<p>No concepts have been extracted from this session to the Knowledge Graph yet.</p>
						{uncoveredTokens > 0 ? (
							<Button
								type="button"
								size="sm"
								variant="default"
								disabled={extracting}
								onClick={() => void triggerExtraction()}
							>
								{extracting ? (
									<>
										<Loader2Icon className="size-3.5 animate-spin" />
										Extracting concepts…
									</>
								) : (
									<>
										<SparklesIcon className="size-3.5" />
										Extract session to graph first
									</>
								)}
							</Button>
						) : (
							<p className="text-[11px]">
								Finish a teaching explanation first, or highlight any passage in the transcript and choose <strong>Make card</strong>.
							</p>
						)}
					</div>
				) : (
					<>
						<div className="flex items-center justify-between text-[11px] text-muted-foreground">
							<span>Select concepts to generate retrieval cues for:</span>
							<button
								type="button"
								className="text-foreground underline-offset-2 hover:underline"
								onClick={() => {
									const allSelected = propositions.every((p) => p.selected);
									setPropositions((prev) => prev.map((p) => ({ ...p, selected: !allSelected })));
								}}
							>
								{propositions.every((p) => p.selected) ? "Clear all" : "Select all"}
							</button>
						</div>

						<div className="flex flex-col gap-2">
							{propositions.map((prop, idx) => (
								<label
									key={prop.id}
									className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/80 bg-background/60 p-3 transition-colors hover:border-border"
								>
									<input
										type="checkbox"
										checked={prop.selected}
										disabled={generating}
										onChange={(e) =>
											setPropositions((prev) =>
												prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item)),
											)
										}
										className="mt-0.5 accent-primary"
									/>
									<div className="min-w-0 flex-1">
										<div className="flex items-center justify-between gap-2">
											<span className="font-medium text-foreground">{prop.name}</span>
											<span className="shrink-0 rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground tabular-nums">
												{prop.existingCueCount === 0
													? "no cards"
													: `${prop.existingCueCount} ${prop.existingCueCount === 1 ? "card" : "cards"}`}
											</span>
										</div>
										<p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{prop.statement}</p>
									</div>
								</label>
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
					{started ? "Queued" : `${selectedIds.length} selected`}
				</span>
				<div className="flex items-center gap-1.5">
					<Button type="button" size="sm" variant="ghost" onClick={onClose} disabled={generating}>
						Close
					</Button>
					{!started && propositions.length > 0 && (
						<Button
							type="button"
							size="sm"
							variant="default"
							disabled={generating || selectedIds.length === 0}
							onClick={() => void generateSelected()}
						>
							{generating ? (
								<>
									<Loader2Icon className="size-3.5 animate-spin" />
									Starting…
								</>
							) : (
								`Generate for ${selectedIds.length} ${selectedIds.length === 1 ? "concept" : "concepts"}`
							)}
						</Button>
					)}
				</div>
			</div>
		</HostDialog>
	);
}
