"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
	ArchiveIcon,
	BookOpenIcon,
	ClipboardCheckIcon,
	DumbbellIcon,
	FileDownIcon,
	GitBranchIcon,
	KeyboardIcon,
	LayersIcon,
	ListChecksIcon,
	MessageSquareIcon,
	NetworkIcon,
	PlusIcon,
	SearchIcon,
	SettingsIcon,
	SparklesIcon,
	TimerIcon,
	WaypointsIcon,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { ExamHistoryDialog } from "@/components/exam-history-dialog";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { usePlugins } from "@/components/plugins";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { readStoredFolderScope } from "@/components/graph-folder-filter";
import type { ChatListItem } from "@/src/core";
import { cn } from "@/lib/utils";

interface FullTextHit {
	kind: "session" | "proposition";
	id: string;
	title: string;
	snippet: string;
	rank: number;
}

interface PaletteItem {
	id: string;
	group: "Actions" | "Sessions" | "In transcripts" | "Knowledge graph";
	title: string;
	subtitle?: string;
	shortcut?: string;
	icon: React.ReactNode;
	run: () => void;
}

function stripMarks(snippet: string): string {
	return snippet.replace(/<\/?mark>/g, "").replace(/\s+/g, " ").trim();
}

function foldPaletteText(s: string): string {
	return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[şș]/gi, "s").replace(/[ţț]/gi, "t").toLowerCase();
}

function fuzzyMatch(text: string, query: string): boolean {
	const q = foldPaletteText(query).trim();
	if (!q) return true;
	const hay = foldPaletteText(text);
	if (hay.includes(q)) return true;
	let i = 0;
	for (const ch of hay) {
		if (ch === q[i]) {
			i++;
			if (i === q.length) return true;
		}
	}
	return false;
}

async function downloadCompiledNotes(chatId: string): Promise<void> {
	const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/compile-notes`, { cache: "no-store" });
	if (!res.ok) return;
	const data = (await res.json()) as { filename?: string; markdown?: string };
	if (typeof data.markdown !== "string") return;
	const blob = new Blob([data.markdown], { type: "text/markdown;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = data.filename || `session-${chatId}-notes.md`;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Quiet Command Palette (⌘P / Ctrl+P):
 * Instant jump across sessions, transcript passages, knowledge-graph
 * propositions, and core actions — zero permanent chrome added to the UI.
 */
export function CommandPalette() {
	const router = useRouter();
	const pathname = usePathname();
	const { open: openSettings } = useSettingsDialog();
	const { snapshot: pluginSnapshot } = usePlugins();
	const headingId = useId();
	const inputRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	const [open, setOpen] = useState(false);
	const [examHistoryOpen, setExamHistoryOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [chats, setChats] = useState<ChatListItem[]>([]);
	const [ftsHits, setFtsHits] = useState<FullTextHit[]>([]);

	const activeChatId = useMemo(() => {
		if (!pathname.startsWith("/chat/")) return null;
		const rest = pathname.slice("/chat/".length);
		return rest && rest !== "new" ? rest : null;
	}, [pathname]);

	const flashcardsEnabled = useMemo(
		() => pluginSnapshot.plugins.some((p) => p.info.id === "flashcards" && p.info.enabled && p.phase === "active"),
		[pluginSnapshot.plugins],
	);

	// Global Mod+P / Mod+Shift+P shortcut + programmatic open event.
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.isComposing || e.defaultPrevented) return;
			const mod = e.metaKey || e.ctrlKey;
			if (mod && !e.altKey && e.key.toLowerCase() === "p") {
				e.preventDefault();
				e.stopPropagation();
				setOpen((prev) => !prev);
			}
		};
		const onOpenEvent = () => setOpen(true);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("lh:open-command-palette", onOpenEvent);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("lh:open-command-palette", onOpenEvent);
		};
	}, []);

	// Refresh session list and focus input whenever opened.
	useEffect(() => {
		if (!open) {
			setQuery("");
			setFtsHits([]);
			setActiveIndex(0);
			return;
		}
		requestAnimationFrame(() => {
			inputRef.current?.focus({ preventScroll: true });
		});
		const controller = new AbortController();
		fetch("/api/chats", { cache: "no-store", signal: controller.signal })
			.then((res) => (res.ok ? (res.json() as Promise<{ chats?: ChatListItem[] }>) : { chats: [] }))
			.then((data) => {
				if (!controller.signal.aborted && Array.isArray(data.chats)) setChats(data.chats);
			})
			.catch(() => {});
		return () => controller.abort();
	}, [open]);

	// Debounced full-text search for transcript passages & graph propositions.
	useEffect(() => {
		if (!open) return;
		const q = query.trim();
		if (q.length < 2) {
			setFtsHits([]);
			return;
		}
		const controller = new AbortController();
		const timer = setTimeout(() => {
			fetch(`/api/search/fulltext?q=${encodeURIComponent(q)}&limit=10`, {
				cache: "no-store",
				signal: controller.signal,
			})
				.then((res) => (res.ok ? (res.json() as Promise<{ hits?: FullTextHit[] }>) : { hits: [] }))
				.then((data) => {
					if (!controller.signal.aborted && Array.isArray(data.hits)) setFtsHits(data.hits);
				})
				.catch(() => {
					if (!controller.signal.aborted) setFtsHits([]);
				});
		}, 150);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [open, query]);

	const close = useCallback(() => {
		setOpen(false);
	}, []);

	const items = useMemo<PaletteItem[]>(() => {
		const q = query.trim();
		const out: PaletteItem[] = [];

		// 1. Sessions (title matches first)
		const matchedChats = chats
			.filter((c) => fuzzyMatch(c.title, q))
			.slice(0, q ? 8 : 6);
		const matchedChatIds = new Set(matchedChats.map((c) => c.id));
		for (const chat of matchedChats) {
			out.push({
				id: `session:${chat.id}`,
				group: "Sessions",
				title: chat.title,
				subtitle: (chat.kind ?? "teach") === "practice" ? "Practice" : "Teaching",
				icon:
					(chat.kind ?? "teach") === "practice" ? (
						<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground" />
					) : (
						<MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
					),
				run: () => {
					close();
					router.push(`/chat/${chat.id}`);
				},
			});
		}

		// 2. Transcript full-text hits (non-duplicate sessions)
		if (q.length >= 2) {
			const transcriptHits = ftsHits
				.filter((h) => h.kind === "session" && !matchedChatIds.has(h.id))
				.slice(0, 5);
			for (const hit of transcriptHits) {
				out.push({
					id: `transcript:${hit.id}`,
					group: "In transcripts",
					title: hit.title,
					subtitle: stripMarks(hit.snippet),
					icon: <BookOpenIcon className="size-3.5 shrink-0 text-muted-foreground" />,
					run: () => {
						close();
						router.push(`/chat/${hit.id}?find=${encodeURIComponent(q)}`);
					},
				});
			}

			// 3. Knowledge graph proposition hits
			const propHits = ftsHits.filter((h) => h.kind === "proposition").slice(0, 6);
			for (const hit of propHits) {
				out.push({
					id: `prop:${hit.id}`,
					group: "Knowledge graph",
					title: hit.title,
					subtitle: stripMarks(hit.snippet),
					icon: <WaypointsIcon className="size-3.5 shrink-0 text-muted-foreground" />,
					run: () => {
						close();
						router.push(`/?focus=${encodeURIComponent(hit.id)}`);
					},
				});
			}
		}

		// 4. Actions (contextual session actions + core app navigation)
		const actions: PaletteItem[] = [];
		if (activeChatId) {
			actions.push(
				{
					id: "action:compile-notes",
					group: "Actions",
					title: "Compile textbook notes…",
					subtitle: "Export current session + graph propositions as Markdown",
					icon: <FileDownIcon className="size-3.5 shrink-0 text-muted-foreground" />,
					run: () => {
						close();
						void downloadCompiledNotes(activeChatId);
					},
				},
				...(flashcardsEnabled
					? [
							{
								id: "action:suggest-cards",
								group: "Actions" as const,
								title: "Generate flashcards from session",
								subtitle: "Generate graph-linked retrieval cues for this session's concepts",
								icon: <SparklesIcon className="size-3.5 shrink-0 text-muted-foreground" />,
								run: () => {
									close();
									window.dispatchEvent(new CustomEvent("lh:open-suggest-cards"));
								},
							},
						]
					: []),
				{
					id: "action:branch-session",
					group: "Actions",
					title: "Branch current session",
					subtitle: "Fork this conversation into a new independent session",
					icon: <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />,
					run: () => {
						close();
						void fetch(`/api/chats/${encodeURIComponent(activeChatId)}/branch`, {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({}),
						})
							.then((res) => (res.ok ? (res.json() as Promise<{ id?: string }>) : null))
							.then((data) => {
								if (data?.id) router.push(`/chat/${data.id}`);
							})
							.catch(() => {});
					},
				},
			);
		}
		actions.push(
			{
				id: "action:new-teach",
				group: "Actions",
				title: "New teaching session",
				shortcut: "⌘N",
				icon: <PlusIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					router.push("/chat/new");
				},
			},
			{
				id: "action:new-practice",
				group: "Actions",
				title: "New practice session",
				icon: <DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					router.push("/chat/new?mode=practice");
				},
			},
			{
				id: "action:graph",
				group: "Actions",
				title: "Knowledge Graph",
				shortcut: "⌘G",
				icon: <NetworkIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					router.push("/");
				},
			},
			...(flashcardsEnabled
				? [
						{
							id: "action:flashcards",
							group: "Actions" as const,
							title: "Flashcards",
							icon: <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />,
							run: () => {
								close();
								router.push("/plugins/flashcards/library");
							},
						},
					]
				: []),
			{
				id: "action:daily-practice",
				group: "Actions",
				title: "Start daily adaptive practice",
				subtitle: "Practice high-priority fragile, decaying, and newly learned concepts",
				icon: <ListChecksIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					const activeScope = readStoredFolderScope();
					void fetch("/api/practice/daily-queue", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							limit: 8,
							...(activeScope.folderIds.length > 0 ? { folderIds: activeScope.folderIds, folderLabel: activeScope.label ?? undefined } : {}),
						}),
					})
						.then((res) => (res.ok ? (res.json() as Promise<{ id?: string; resumed?: boolean }>) : null))
						.then((data) => {
							if (data?.id) {
								if (!data.resumed) stashOpeningPrompt(data.id, "Start practice.");
								router.push(`/chat/${data.id}`);
							}
						})
						.catch(() => {});
				},
			},
			{
				id: "action:exam-history",
				group: "Actions",
				title: "Exam simulation history",
				subtitle: "Review graded mock exam scores, trends, and recurring point leaks",
				icon: <ClipboardCheckIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					setExamHistoryOpen(true);
				},
			},
			{
				id: "action:export-backup",
				group: "Actions",
				title: "Export full backup (.json)",
				subtitle: "Download chats, knowledge graph, flashcards, and exam history",
				icon: <ArchiveIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					window.location.href = "/api/export/bundle";
				},
			},
			{
				id: "action:export-vault",
				group: "Actions",
				title: "Export Obsidian vault (.zip)",
				subtitle: "Download all propositions linked with [[wikilinks]]",
				icon: <ArchiveIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					const a = document.createElement("a");
					a.href = "/api/graph/export-vault";
					a.download = "learnharness-vault.zip";
					document.body.appendChild(a);
					a.click();
					a.remove();
				},
			},
			{
				id: "action:focus-25",
				group: "Actions",
				title: "Start focus timer · 25 min",
				subtitle: "Quiet countdown in sidebar footer with gentle chime",
				icon: <TimerIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					window.dispatchEvent(new CustomEvent("lh:focus-timer-start", { detail: { minutes: 25 } }));
				},
			},
			{
				id: "action:focus-45",
				group: "Actions",
				title: "Start focus timer · 45 min",
				subtitle: "Deep study block countdown in sidebar footer",
				icon: <TimerIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					window.dispatchEvent(new CustomEvent("lh:focus-timer-start", { detail: { minutes: 45 } }));
				},
			},
			{
				id: "action:focus-180",
				group: "Actions",
				title: "Start exam timer · 180 min (3h)",
				subtitle: "Full timed written exam simulation (Bac / Simulare)",
				icon: <TimerIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					window.dispatchEvent(new CustomEvent("lh:focus-timer-start", { detail: { minutes: 180 } }));
				},
			},
			{
				id: "action:focus-stop",
				group: "Actions",
				title: "Stop focus timer",
				icon: <TimerIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					window.dispatchEvent(new CustomEvent("lh:focus-timer-stop"));
				},
			},
			{
				id: "action:settings",
				group: "Actions",
				title: "Settings",
				shortcut: "⌘,",
				icon: <SettingsIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					openSettings();
				},
			},
			{
				id: "action:shortcuts",
				group: "Actions",
				title: "Keyboard shortcuts",
				shortcut: "?",
				icon: <KeyboardIcon className="size-3.5 shrink-0 text-muted-foreground" />,
				run: () => {
					close();
					window.dispatchEvent(new CustomEvent("lh:open-cheat-sheet"));
				},
			},
		);

		for (const action of actions) {
			if (fuzzyMatch(`${action.title} ${action.subtitle ?? ""}`, q)) out.push(action);
		}
		return out;
	}, [chats, ftsHits, query, activeChatId, flashcardsEnabled, close, router, openSettings]);

	// Clamp activeIndex whenever list changes.
	useEffect(() => {
		setActiveIndex((prev) => (items.length === 0 ? 0 : Math.min(prev, items.length - 1)));
	}, [items.length]);

	// Scroll active row into view.
	useEffect(() => {
		if (!open || items.length === 0) return;
		const target = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
		target?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, open, items.length]);

	// Group items in stable display order while preserving flat indices.
	const grouped = useMemo(() => {
		const groups: Array<{ label: PaletteItem["group"]; entries: Array<{ item: PaletteItem; index: number }> }> = [];
		const byLabel = new Map<PaletteItem["group"], Array<{ item: PaletteItem; index: number }>>();
		items.forEach((item, index) => {
			let list = byLabel.get(item.group);
			if (!list) {
				list = [];
				byLabel.set(item.group, list);
				groups.push({ label: item.group, entries: list });
			}
			list.push({ item, index });
		});
		return groups;
	}, [items]);

	return (
		<>
		<HostDialog
			open={open}
			onClose={() => {
				close();
				return "closed";
			}}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "command-palette",
				className: "fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-3 pt-[12vh] backdrop-blur-[1px]",
			}}
			frame={
				<div
					className="flex max-h-[68vh] w-full max-w-[34rem] flex-col overflow-hidden rounded-xl border bg-card shadow-2xl"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			<span id={headingId} className="sr-only">
				Command palette
			</span>
			<div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
				<SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				<input
					ref={inputRef}
					data-testid="command-palette-input"
					value={query}
					onChange={(e) => {
						setQuery(e.target.value);
						setActiveIndex(0);
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing) return;
						if (e.key === "ArrowDown") {
							e.preventDefault();
							setActiveIndex((i) => (items.length ? (i + 1) % items.length : 0));
						} else if (e.key === "ArrowUp") {
							e.preventDefault();
							setActiveIndex((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
						} else if (e.key === "Enter") {
							e.preventDefault();
							items[activeIndex]?.run();
						}
					}}
					placeholder="Jump to a session, concept, or action…"
					aria-label="Jump to a session, concept, or action"
					spellCheck={false}
					className="lh-input min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/65"
				/>
				<kbd className="hidden rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
					Esc
				</kbd>
			</div>

			<div ref={listRef} className="overflow-y-auto p-1.5">
				{grouped.length === 0 ? (
					<div className="px-3 py-6 text-center text-xs text-muted-foreground">No matching results.</div>
				) : (
					grouped.map((group, gi) => (
						<div key={group.label} className={cn(gi > 0 && "mt-1.5 border-t border-border/50 pt-1.5")}>
							<div className="px-2.5 pb-1 pt-0.5 text-[10px] uppercase tracking-widest text-muted-foreground/70">
								{group.label}
							</div>
							{group.entries.map(({ item, index }) => {
								const active = index === activeIndex;
								return (
									<button
										key={item.id}
										type="button"
										data-palette-index={index}
										onMouseEnter={() => setActiveIndex(index)}
										onClick={item.run}
										className={cn(
											"flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
											active ? "bg-accent text-foreground" : "text-foreground/90 hover:bg-accent/60",
										)}
									>
										{item.icon}
										<span className="min-w-0 flex-1">
											<span className="block truncate text-xs font-medium">{item.title}</span>
											{item.subtitle && (
												<span className="block truncate text-[11px] text-muted-foreground">
													{item.subtitle}
												</span>
											)}
										</span>
										{item.shortcut && (
											<kbd className="shrink-0 rounded border border-border/80 bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
												{item.shortcut}
											</kbd>
										)}
									</button>
								);
							})}
						</div>
					))
				)}
			</div>
		</HostDialog>
		<ExamHistoryDialog open={examHistoryOpen} onClose={() => setExamHistoryOpen(false)} />
		</>
	);
}
