"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	AlertTriangleIcon,
	ArrowRightIcon,
	BookOpenIcon,
	BrainIcon,
	DownloadIcon,
	DumbbellIcon,
	GraduationCapIcon,
	Loader2Icon,
	SearchIcon,
	SparklesIcon,
	TargetIcon,
	WaypointsIcon,
} from "lucide-react";
import type {
	CalibrationProfile,
	ChatSummary,
	DailyPracticePick,
	EpistemicSnapshot,
	GraphSnapshot,
} from "@/src/core";

interface SearchHit {
	id: string;
	kind: "chat" | "node";
	title: string;
	snippet: string;
	chatId?: string;
}

export function StudyDashboard({
	onSwitchToGraph,
}: {
	onSwitchToGraph?: () => void;
}) {
	const router = useRouter();
	const [epistemic, setEpistemic] = useState<EpistemicSnapshot | null>(null);
	const [calibration, setCalibration] = useState<CalibrationProfile | null>(null);
	const [queue, setQueue] = useState<DailyPracticePick[]>([]);
	const [chats, setChats] = useState<ChatSummary[]>([]);
	const [graph, setGraph] = useState<GraphSnapshot | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
	const [searching, setSearching] = useState(false);
	const [startingQueue, setStartingQueue] = useState(false);

	const loadAll = useCallback(() => {
		fetch("/api/epistemic")
			.then((r) => (r.ok ? r.json() : null))
			.then((data) => {
				if (data?.epistemic) setEpistemic(data.epistemic);
				else if (data?.nodes) setEpistemic(data);
				if (data?.calibration) setCalibration(data.calibration);
			})
			.catch(() => {});
		fetch("/api/practice/daily-queue?limit=6")
			.then((r) => (r.ok ? r.json() : null))
			.then((data) => {
				if (Array.isArray(data?.queue)) setQueue(data.queue);
			})
			.catch(() => {});
		fetch("/api/chats")
			.then((r) => (r.ok ? r.json() : null))
			.then((data) => {
				if (Array.isArray(data?.chats)) setChats(data.chats);
			})
			.catch(() => {});
		fetch("/api/graph")
			.then((r) => (r.ok ? r.json() : null))
			.then((data) => {
				if (data) setGraph(data);
			})
			.catch(() => {});
	}, []);

	useEffect(() => {
		loadAll();
	}, [loadAll]);

	useEffect(() => {
		const q = searchQuery.trim();
		if (!q) {
			setSearchHits([]);
			return;
		}
		let cancelled = false;
		const timer = setTimeout(() => {
			setSearching(true);
			fetch(`/api/search/fulltext?q=${encodeURIComponent(q)}&limit=8`)
				.then((r) => (r.ok ? r.json() : { hits: [] }))
				.then((data) => {
					if (!cancelled) {
						const raw = Array.isArray(data.results) ? data.results : Array.isArray(data.hits) ? data.hits : [];
						setSearchHits(
							raw.map((item: Record<string, unknown>, idx: number) => ({
								id: String(item.id ?? idx),
								kind: item.kind === "node" || item.kind === "proposition" ? "node" : "chat",
								title: String(item.title ?? item.name ?? "Result"),
								snippet: String(item.snippet ?? item.statement ?? ""),
								chatId: typeof item.chatId === "string" ? item.chatId : typeof item.id === "string" ? item.id : undefined,
							})),
						);
					}
				})
				.catch(() => {})
				.finally(() => { if (!cancelled) setSearching(false); });
		}, 180);
		return () => { cancelled = true; clearTimeout(timer); };
	}, [searchQuery]);

	const startAdaptivePractice = async (nodeIds?: string[], label?: string) => {
		setStartingQueue(true);
		try {
			const scope = nodeIds && nodeIds.length > 0 ? nodeIds : queue.map((q) => q.nodeId);
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "practice",
					title: label ?? "Daily Adaptive Practice",
					practiceScope: scope,
				}),
			});
			const body = await res.json();
			if (res.ok && body.id) router.push(`/chat/${body.id}`);
		} finally {
			setStartingQueue(false);
		}
	};

	const startTeachBack = async (topic?: string) => {
		const res = await fetch("/api/chats", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				kind: "teachback",
				title: topic ? `Teach-Back: ${topic}` : "Feynman Teach-Back",
			}),
		});
		const body = await res.json();
		if (res.ok && body.id) router.push(`/chat/${body.id}`);
	};

	const exportBundle = () => {
		window.location.href = "/api/export/bundle";
	};

	const fragileNodes = epistemic
		? Object.values(epistemic.nodes)
				.filter((n) => n.status === "fragile" || n.status === "misconceived" || n.status === "decaying")
				.sort((a, b) => b.blastRadius - a.blastRadius)
				.slice(0, 5)
		: [];

	const dueFlashcardCount = epistemic
		? Object.values(epistemic.nodes).filter((n) => n.flashcardStats.due).length
		: 0;

	return (
		<div data-testid="study-dashboard" className="h-full overflow-y-auto px-4 pt-16 pb-24 sm:px-8 md:pb-12">
			<div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
				{/* Header + Full-Text Search */}
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div>
						<h1 className="font-title text-2xl tracking-tight text-foreground">Study Command Center</h1>
						<p className="text-xs text-muted-foreground">
							Derived epistemic health, adaptive transfer queue, and cross-session memory.
						</p>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{onSwitchToGraph && (
							<button
								type="button"
								onClick={onSwitchToGraph}
								data-testid="dashboard-open-graph"
								className="flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
							>
								<WaypointsIcon className="size-3.5 text-primary" />
								Graph Canvas
							</button>
						)}
						<button
							type="button"
							onClick={() => void startTeachBack()}
							data-testid="dashboard-start-teachback"
							className="flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
						>
							<GraduationCapIcon className="size-3.5 text-emerald-400" />
							Teach-Back
						</button>
						<button
							type="button"
							onClick={exportBundle}
							title="Export full LearnHarness backup bundle"
							className="flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<DownloadIcon className="size-3.5" />
							<span className="hidden sm:inline">Backup</span>
						</button>
					</div>
				</div>

				{/* Full-text FTS5 Search */}
				<div className="relative">
					<SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
					<input
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						placeholder="Search across all transcripts, propositions, and reasoning chains…"
						aria-label="Full-text search"
						data-testid="dashboard-fulltext-search"
						className="h-10 w-full rounded-xl border bg-card pl-10 pr-4 text-sm outline-none placeholder:text-muted-foreground focus:border-ring"
					/>
					{searching && <Loader2Icon className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
					{searchHits.length > 0 && (
						<div className="mt-1.5 flex flex-col gap-1 rounded-xl border bg-card p-2 shadow-lg">
							{searchHits.map((hit) => (
								<Link
									key={`${hit.kind}-${hit.id}`}
									href={hit.chatId ? `/chat/${hit.chatId}` : "/"}
									className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 hover:bg-accent"
								>
									<div className="flex items-center gap-2 text-xs font-medium">
										<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
											{hit.kind}
										</span>
										<span className="truncate">{hit.title}</span>
									</div>
									{hit.snippet && <p className="line-clamp-1 text-[11px] text-muted-foreground">{hit.snippet}</p>}
								</Link>
							))}
						</div>
					)}
				</div>

				{/* 4 KPI Summary Cards */}
				<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
					<div className="rounded-xl border bg-card p-3.5">
						<div className="flex items-center justify-between text-xs text-muted-foreground">
							<span>Knowledge Graph</span>
							<WaypointsIcon className="size-3.5 text-primary" />
						</div>
						<div className="mt-1.5 text-2xl font-semibold tabular-nums">
							{graph?.propositions.length ?? epistemic?.totalNodes ?? 0}
						</div>
						<div className="mt-0.5 text-[11px] text-muted-foreground">
							{graph?.chains.length ?? 0} reasoning chains
						</div>
					</div>

					<div className="rounded-xl border bg-card p-3.5">
						<div className="flex items-center justify-between text-xs text-muted-foreground">
							<span>Avg Retrievability</span>
							<BrainIcon className="size-3.5 text-emerald-400" />
						</div>
						<div className="mt-1.5 text-2xl font-semibold tabular-nums">
							{epistemic ? `${Math.round(epistemic.averageRetrievability * 100)}%` : "—"}
						</div>
						<div className="mt-0.5 text-[11px] text-muted-foreground">
							{epistemic?.counts ? `${epistemic.counts.solid ?? 0} solid · ${(epistemic.counts.fragile ?? 0) + (epistemic.counts.misconceived ?? 0)} fragile` : "Derived live"}
						</div>
					</div>

					<div className="rounded-xl border bg-card p-3.5">
						<div className="flex items-center justify-between text-xs text-muted-foreground">
							<span>Due Flashcards</span>
							<SparklesIcon className="size-3.5 text-warning" />
						</div>
						<div className="mt-1.5 text-2xl font-semibold tabular-nums">{dueFlashcardCount}</div>
						<div className="mt-0.5 text-[11px] text-muted-foreground">
							FSRS-6 scheduled memory cues
						</div>
					</div>

					<div className="rounded-xl border bg-card p-3.5">
						<div className="flex items-center justify-between text-xs text-muted-foreground">
							<span>Calibration</span>
							<TargetIcon className="size-3.5 text-sky-400" />
						</div>
						<div className="mt-1.5 text-2xl font-semibold tabular-nums">
							{calibration && calibration.sampleCount > 0 ? `${Math.round((1 - calibration.brierScore) * 100)}%` : "—"}
						</div>
						<div className="mt-0.5 text-[11px] text-muted-foreground">
							{calibration && calibration.sampleCount > 0
								? `${calibration.sampleCount} checks · ${calibration.bias > 0.08 ? "overconfident" : calibration.bias < -0.08 ? "underconfident" : "well calibrated"}`
								: "Calibrates as you rate checks"}
						</div>
					</div>
				</div>

				{/* Main Two-Column Action Area */}
				<div className="grid gap-4 lg:grid-cols-2">
					{/* Daily Adaptive Practice Queue */}
					<section className="flex flex-col rounded-xl border bg-card p-4">
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<DumbbellIcon className="size-4 text-primary" />
								<h2 className="text-sm font-semibold">Daily Adaptive Practice Queue</h2>
							</div>
							<button
								type="button"
								disabled={startingQueue || queue.length === 0}
								onClick={() => void startAdaptivePractice()}
								data-testid="dashboard-start-daily-queue"
								className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
							>
								{startingQueue ? <Loader2Icon className="size-3 animate-spin" /> : <ArrowRightIcon className="size-3" />}
								Practice all
							</button>
						</div>
						<div className="mt-3 flex flex-col gap-1.5">
							{queue.length === 0 ? (
								<p className="py-4 text-xs text-muted-foreground">
									No priority transfer targets yet. Complete a teaching session to seed your adaptive queue.
								</p>
							) : (
								queue.map((pick) => (
									<div key={pick.nodeId} className="flex items-center justify-between gap-2 rounded-lg border bg-background/60 px-3 py-2">
										<div className="min-w-0">
											<div className="truncate text-xs font-medium">{pick.name}</div>
											<div className="text-[10px] text-muted-foreground">
												{pick.reason.replace("-", " ")} · R={Math.round(pick.retrievability * 100)}%
												{pick.downstreamCount > 0 ? ` · ${pick.downstreamCount} dependents` : ""}
											</div>
										</div>
										<button
											type="button"
											onClick={() => void startAdaptivePractice([pick.nodeId], `Practice: ${pick.name}`)}
											className="shrink-0 rounded-md border px-2 py-1 text-[11px] hover:bg-accent"
										>
											Drill
										</button>
									</div>
								))
							)}
						</div>
					</section>

					{/* Top Fragile Foundations (Blast Radius) */}
					<section className="flex flex-col rounded-xl border bg-card p-4">
						<div className="flex items-center gap-2">
							<AlertTriangleIcon className="size-4 text-warning" />
							<h2 className="text-sm font-semibold">Fragile Foundations (Blast Radius)</h2>
						</div>
						<div className="mt-3 flex flex-col gap-1.5">
							{fragileNodes.length === 0 ? (
								<p className="py-4 text-xs text-muted-foreground">
									No fragile foundations detected. Your prerequisite chains are standing firm.
								</p>
							) : (
								fragileNodes.map((node) => (
									<div key={node.nodeId} className="flex items-center justify-between gap-2 rounded-lg border border-warning/25 bg-warning/5 px-3 py-2">
										<div className="min-w-0">
											<div className="truncate text-xs font-medium">{node.name}</div>
											<div className="text-[10px] text-muted-foreground">
												{node.status} · blast {node.blastRadius.toFixed(1)} · {node.downstreamCount} downstream
											</div>
										</div>
										<button
											type="button"
											onClick={() => void startAdaptivePractice([node.nodeId], `Repair: ${node.name}`)}
											className="shrink-0 rounded-md border border-warning/40 px-2 py-1 text-[11px] text-warning hover:bg-warning/15"
										>
											Repair
										</button>
									</div>
								))
							)}
						</div>
					</section>
				</div>

				{/* Recent Sessions */}
				<section className="rounded-xl border bg-card p-4">
					<div className="mb-3 flex items-center gap-2">
						<BookOpenIcon className="size-4 text-muted-foreground" />
						<h2 className="text-sm font-semibold">Recent Sessions</h2>
					</div>
					{chats.length === 0 ? (
						<p className="text-xs text-muted-foreground">Start a session below to begin learning.</p>
					) : (
						<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
							{chats.slice(0, 6).map((c) => (
								<Link
									key={c.id}
									href={`/chat/${c.id}`}
									className="flex flex-col justify-between gap-1.5 rounded-lg border bg-background/60 p-3 transition-colors hover:border-primary/50 hover:bg-accent/40"
								>
									<div className="line-clamp-2 text-xs font-medium text-foreground">{c.title}</div>
									<div className="flex items-center justify-between text-[10px] text-muted-foreground">
										<span className="rounded bg-muted px-1.5 py-0.5 uppercase">
											{c.kind === "practice" ? "Practice" : c.kind === "teachback" ? "Teach-Back" : "Teach"}
										</span>
										<span>{c.updatedAt.slice(0, 10)}</span>
									</div>
								</Link>
							))}
						</div>
					)}
				</section>
			</div>
		</div>
	);
}
