"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
function navigateTo(url: string) {
	if (typeof window !== "undefined") window.location.assign(url);
}
import {
	AlertTriangleIcon,
	CheckIcon,
	CrosshairIcon,
	FileTextIcon,
	GitMergeIcon,
	LayersIcon,
	Loader2Icon,
	PencilIcon,
	SparklesIcon,
	TargetIcon,
	Trash2Icon,
	XIcon,
	ZapIcon,
} from "lucide-react";
import {
	propositionSessionHref,
	type EpistemicSnapshot,
	type NodeEpistemicState,
	type GraphChain,
	type GraphNode,
	type GraphSnapshot,
} from "@/src/core";

export type GraphLens = "session" | "retrievability" | "blast" | "centrality" | "recency";

export const GRAPH_LENSES: ReadonlyArray<{ id: GraphLens; label: string; legend: string }> = [
	{ id: "session", label: "Session", legend: "Clustered by birth session" },
	{ id: "retrievability", label: "Retention", legend: "Green solid · Amber fading · Red fragile · Slate unverified" },
	{ id: "blast", label: "Blast Radius", legend: "Size & heat scale with dependents at risk" },
	{ id: "centrality", label: "Centrality", legend: "Size scales with total premise/conclusion degree" },
	{ id: "recency", label: "Recency", legend: "Brighter teal = more recently learned" },
];

export interface LensNodeVisual {
	color?: string;
	radiusScale?: number;
	ringColor?: string;
}

/** Pure lens mapper: computes per-node color, radius scale, and warning ring. */
export function computeLensNodeStyle(
	lens: GraphLens,
	node: GraphNode,
	epistemic: NodeEpistemicState | undefined,
	bounds: { maxDegree: number; minCreated: number; maxCreated: number },
): LensNodeVisual {
	if (lens === "session") {
		if (epistemic?.sandFoundations.length) {
			return { ringColor: "#f59e0b" };
		}
		return {};
	}
	if (lens === "retrievability") {
		if (!epistemic || epistemic.status === "untested") {
			return { color: "#64748b" };
		}
		if (epistemic.status === "misconceived" || epistemic.status === "fragile") {
			return { color: "#ef4444", radiusScale: 1.2, ringColor: "#fca5a5" };
		}
		if (epistemic.status === "decaying") {
			return { color: "#f59e0b", radiusScale: 1.08, ringColor: epistemic.sandFoundations.length ? "#fbbf24" : undefined };
		}
		if (epistemic.status === "lesson-active" || epistemic.status === "retrievable") {
			return { color: "#38bdf8", ringColor: epistemic.sandFoundations.length ? "#fbbf24" : undefined };
		}
		return { color: "#22c55e", ringColor: epistemic.sandFoundations.length ? "#fbbf24" : undefined };
	}
	if (lens === "blast") {
		const blast = epistemic?.blastRadius ?? 0;
		const atRisk = epistemic?.status === "fragile" || epistemic?.status === "misconceived" || epistemic?.status === "decaying";
		if (blast <= 0.1) {
			return { color: "#64748b", radiusScale: 0.9 };
		}
		const scale = Math.min(2.1, 1 + Math.log2(blast + 1) * 0.35);
		if (atRisk && blast >= 1.5) {
			return { color: "#ef4444", radiusScale: scale, ringColor: "#f59e0b" };
		}
		if (blast >= 3) {
			return { color: "#f97316", radiusScale: scale };
		}
		return { color: "#eab308", radiusScale: scale };
	}
	if (lens === "centrality") {
		const deg = (epistemic?.premiseLoad ?? 0) + (epistemic?.downstreamCount ?? 0);
		const ratio = bounds.maxDegree > 0 ? deg / bounds.maxDegree : 0;
		const scale = 0.85 + ratio * 1.1;
		const color = ratio >= 0.65 ? "#8b5cf6" : ratio >= 0.3 ? "#3b82f6" : "#64748b";
		return { color, radiusScale: scale };
	}
	// recency
	const ts = Date.parse(node.createdAt) || bounds.minCreated;
	const span = Math.max(1, bounds.maxCreated - bounds.minCreated);
	const norm = Math.max(0, Math.min(1, (ts - bounds.minCreated) / span));
	const color = norm >= 0.7 ? "#14b8a6" : norm >= 0.35 ? "#0ea5e9" : "#64748b";
	return { color, radiusScale: 0.9 + norm * 0.35 };
}

export function GraphCommandToolbar({
	lens,
	onLensChange,
	onFitView,
	onOpenBridges,
	epistemic,
}: {
	lens: GraphLens;
	onLensChange: (lens: GraphLens) => void;
	onFitView: () => void;
	onOpenBridges: () => void;
	epistemic: EpistemicSnapshot | null;
}) {
	const activeMeta = GRAPH_LENSES.find((l) => l.id === lens) ?? GRAPH_LENSES[0]!;
	const fragileCount = (epistemic?.counts?.fragile ?? 0) + (epistemic?.counts?.misconceived ?? 0);
	return (
		<div
			data-testid="graph-command-toolbar"
			className="lh-no-drag absolute top-14 left-2 right-2 sm:left-3 sm:right-auto z-10 flex max-w-[calc(100%-1rem)] sm:max-w-[calc(100%-1.5rem)] flex-col gap-1"
		>
			<div className="flex flex-nowrap items-center gap-1 sm:gap-1.5 overflow-x-auto rounded-xl border bg-card/90 p-1 shadow-lg backdrop-blur [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
				<div className="flex shrink-0 items-center gap-0.5" role="tablist" aria-label="Graph visual lens">
					{GRAPH_LENSES.map((item) => {
						const active = item.id === lens;
						return (
							<button
								key={item.id}
								type="button"
								role="tab"
								aria-selected={active}
								data-testid={`graph-lens-${item.id}`}
								onClick={() => onLensChange(item.id)}
								className={`shrink-0 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
									active
										? "bg-primary text-primary-foreground shadow-xs"
										: "text-muted-foreground hover:bg-accent hover:text-foreground"
								}`}
							>
								{item.label}
							</button>
						);
					})}
				</div>
				<span aria-hidden="true" className="h-4 w-px shrink-0 bg-border/70" />
				<button
					type="button"
					data-testid="graph-fit-view"
					onClick={onFitView}
					title="Fit entire graph in view"
					className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<CrosshairIcon className="size-3.5" />
					<span className="hidden sm:inline">Fit</span>
				</button>
				<button
					type="button"
					data-testid="graph-open-bridges"
					onClick={onOpenBridges}
					title="Discover cross-session logical links"
					className="flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<SparklesIcon className="size-3.5 text-warning" />
					<span className="hidden sm:inline">Bridges</span>
				</button>
			</div>
			<div className="flex flex-wrap items-center gap-2 px-1 text-[10px] text-muted-foreground">
				<span>{activeMeta.legend}</span>
				{fragileCount > 0 && (
					<span className="rounded bg-destructive/15 px-1.5 py-0.5 text-destructive">
						{fragileCount} fragile
					</span>
				)}
				<span className="hidden opacity-75 md:inline">· Shift+drag to lasso</span>
			</div>
		</div>
	);
}

export function LassoSelectionBar({
	selectedIds,
	nodes,
	onClear,
	onMerged,
}: {
	selectedIds: ReadonlySet<string>;
	nodes: GraphNode[];
	onClear: () => void;
	onMerged: () => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (selectedIds.size === 0) return null;
	const ids = [...selectedIds];
	const picked = ids.map((id) => nodes.find((n) => n.id === id)).filter((n): n is GraphNode => Boolean(n));

	const practiceSelected = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "practice",
					title: `Practice: ${picked[0]?.name ?? "Selected"}${picked.length > 1 ? ` +${picked.length - 1}` : ""}`,
					practiceScope: ids,
				}),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Could not start practice session.");
			navigateTo(`/chat/${body.id}`);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const mergeTwo = async () => {
		if (ids.length !== 2) return;
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/graph/nodes/merge", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ keepId: ids[0], mergeId: ids[1] }),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Merge failed.");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision: body.graphRevision } }));
			onClear();
			onMerged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div
			data-testid="graph-lasso-bar"
			className="lh-no-drag absolute bottom-[4.5rem] md:bottom-16 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-full border bg-card/95 px-3 py-1.5 text-xs shadow-xl backdrop-blur"
		>
			<span className="font-medium tabular-nums">{picked.length} selected</span>
			<button
				type="button"
				disabled={busy}
				onClick={practiceSelected}
				className="flex items-center gap-1 rounded-full bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
			>
				<TargetIcon className="size-3" />
				Practice
			</button>
			{ids.length === 2 && (
				<button
					type="button"
					disabled={busy}
					onClick={mergeTwo}
					className="flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] hover:bg-accent disabled:opacity-50"
				>
					<GitMergeIcon className="size-3" />
					Merge 2
				</button>
			)}
			<button
				type="button"
				onClick={onClear}
				className="rounded-full px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
			>
				Clear
			</button>
			{error && <span className="text-[11px] text-destructive">{error}</span>}
		</div>
	);
}

interface BridgeCandidate {
	a: { id: string; name: string; birthSession: string };
	b: { id: string; name: string; birthSession: string };
	similarity: number;
}

export function BridgeSynthesizerModal({
	open,
	onClose,
}: {
	open: boolean;
	onClose: () => void;
}) {
	const [loading, setLoading] = useState(false);
	const [running, setRunning] = useState(false);
	const [candidates, setCandidates] = useState<BridgeCandidate[]>([]);
	const [result, setResult] = useState<{
		appended: number;
		skipped: number;
		bridges: Array<{ premises: string[]; conclusion: string; rationale: string }>;
	} | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setError(null);
		setResult(null);
		setLoading(true);
		fetch("/api/graph/synthesize-bridges?limit=12")
			.then((r) => r.json())
			.then((data) => setCandidates(Array.isArray(data.candidates) ? data.candidates : []))
			.catch((e) => setError(e instanceof Error ? e.message : String(e)))
			.finally(() => setLoading(false));
	}, [open]);

	if (!open) return null;

	const runSynthesis = async () => {
		setRunning(true);
		setError(null);
		try {
			const res = await fetch("/api/graph/synthesize-bridges", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ limit: 12 }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error ?? "Synthesis failed.");
			setResult(data);
			if (data.appended > 0) {
				window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision: Date.now() } }));
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setRunning(false);
		}
	};

	return (
		<div
			data-testid="bridge-synthesizer-modal"
			className="lh-no-drag fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-xs"
			onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
		>
			<div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border bg-card p-4 shadow-2xl">
				<div className="flex items-center justify-between gap-2 pb-3">
					<div className="flex items-center gap-2">
						<SparklesIcon className="size-4 text-warning" />
						<h2 className="text-sm font-semibold">Cross-Session Bridge Synthesizer</h2>
					</div>
					<button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-muted-foreground hover:bg-accent">
						<XIcon className="size-4" />
					</button>
				</div>
				<p className="text-xs text-muted-foreground">
					Discovers unlinked logical derivations connecting propositions learned in different sessions.
				</p>
				<div className="mt-3 flex-1 overflow-y-auto">
					{loading ? (
						<div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
							<Loader2Icon className="size-3.5 animate-spin" /> Scanning cross-session candidates…
						</div>
					) : candidates.length === 0 ? (
						<div className="py-6 text-xs text-muted-foreground">
							No unlinked cross-session pairs detected yet. Learn across multiple sessions to build bridges.
						</div>
					) : (
						<div className="flex flex-col gap-1.5">
							<div className="text-[11px] font-medium text-muted-foreground">
								{candidates.length} candidate cross-session pairs found
							</div>
							{candidates.slice(0, 8).map((c) => (
								<div key={`${c.a.id}-${c.b.id}`} className="flex items-center justify-between gap-2 rounded-lg border bg-background/60 px-2.5 py-1.5 text-xs">
									<span className="truncate font-medium">{c.a.name}</span>
									<span className="shrink-0 text-[10px] text-muted-foreground">↔</span>
									<span className="truncate font-medium">{c.b.name}</span>
									<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
										{Math.round(c.similarity * 100)}%
									</span>
								</div>
							))}
						</div>
					)}
					{result && (
						<div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs">
							<div className="font-medium text-emerald-400">
								Added {result.appended} cross-session {result.appended === 1 ? "bridge" : "bridges"}
								{result.skipped > 0 ? ` (${result.skipped} already covered)` : ""}
							</div>
							{result.bridges.map((b, i) => (
								<div key={i} className="mt-1 text-[11px] text-muted-foreground">
									{b.premises.join(" ∧ ")} ⟹ {b.conclusion}: {b.rationale}
								</div>
							))}
						</div>
					)}
					{error && <div className="mt-2 text-xs text-destructive">{error}</div>}
				</div>
				<div className="mt-4 flex items-center justify-end gap-2 border-t pt-3">
					<button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent">
						Close
					</button>
					<button
						type="button"
						disabled={running || candidates.length === 0}
						onClick={runSynthesis}
						className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
					>
						{running ? <Loader2Icon className="size-3.5 animate-spin" /> : <SparklesIcon className="size-3.5" />}
						Synthesize Bridges
					</button>
				</div>
			</div>
		</div>
	);
}

const STATUS_BADGE: Record<NodeEpistemicState["status"], { label: string; cls: string }> = {
	solid: { label: "Solid", cls: "bg-success/15 text-success border-success/30" },
	retrievable: { label: "Retrievable", cls: "bg-sky-500/15 text-sky-400 border-sky-500/30" },
	"lesson-active": { label: "In Lesson", cls: "bg-blue-500/15 text-blue-400 border-blue-500/30" },
	decaying: { label: "Decaying", cls: "bg-warning/15 text-warning border-warning/30" },
	fragile: { label: "Fragile", cls: "bg-error/15 text-error border-error/30" },
	misconceived: { label: "Misconceived", cls: "bg-error/20 text-error border-error/40" },
	untested: { label: "Untested", cls: "bg-muted text-muted-foreground border-border" },
};

export function NodeActionDrawerContent({
	node,
	sourceIds,
	snapshot,
	epistemic,
	onFocusNode,
	onClose,
	children,
}: {
	node: GraphNode;
	sourceIds: string[];
	snapshot: GraphSnapshot;
	epistemic: NodeEpistemicState | undefined;
	onFocusNode: (nodeId: string) => void;
	onClose: () => void;
	children: React.ReactNode;
}) {
	const [editing, setEditing] = useState(false);
	const [merging, setMerging] = useState(false);
	const [editName, setEditName] = useState(node.name);
	const [editStatement, setEditStatement] = useState(node.statement);
	const [mergeQuery, setMergeQuery] = useState("");
	const [busy, setBusy] = useState(false);
	const [feedback, setFeedback] = useState<string | null>(null);

	useEffect(() => {
		setEditing(false);
		setMerging(false);
		setEditName(node.name);
		setEditStatement(node.statement);
		setMergeQuery("");
		setFeedback(null);
	}, [node.id, node.name, node.statement]);

	const nodeMap = useMemo(() => new Map(snapshot.propositions.map((n) => [n.id, n])), [snapshot.propositions]);
	const incomingChains = useMemo(
		() => snapshot.chains.filter((c) => c.conclusion === node.id),
		[snapshot.chains, node.id],
	);
	const outgoingChains = useMemo(
		() => snapshot.chains.filter((c) => c.premises.includes(node.id)),
		[snapshot.chains, node.id],
	);
	const mergeCandidates = useMemo(() => {
		const q = mergeQuery.trim().toLowerCase();
		return snapshot.propositions
			.filter((n) => n.id !== node.id && (!q || n.name.toLowerCase().includes(q) || n.statement.toLowerCase().includes(q)))
			.slice(0, 6);
	}, [snapshot.propositions, node.id, mergeQuery]);

	const badge = epistemic ? STATUS_BADGE[epistemic.status] : null;

	const saveEdit = async () => {
		setBusy(true);
		setFeedback(null);
		try {
			const res = await fetch(`/api/graph/nodes/${encodeURIComponent(node.id)}`, {
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ name: editName, statement: editStatement }),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Update failed.");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision: body.graphRevision } }));
			setEditing(false);
			setFeedback("Saved (previous wording kept as alias).");
		} catch (e) {
			setFeedback(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const runMerge = async (mergeId: string) => {
		setBusy(true);
		setFeedback(null);
		try {
			const res = await fetch("/api/graph/nodes/merge", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ keepId: node.id, mergeId }),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Merge failed.");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision: body.graphRevision } }));
			setMerging(false);
			setFeedback("Merged duplicate node.");
		} catch (e) {
			setFeedback(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const unlinkChain = async (chain: GraphChain) => {
		setBusy(true);
		setFeedback(null);
		try {
			const res = await fetch(`/api/graph/chains/${encodeURIComponent(chain.id)}`, { method: "DELETE" });
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Could not delete chain.");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision: body.graphRevision } }));
		} catch (e) {
			setFeedback(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const practiceNeighborhood = async () => {
		setBusy(true);
		try {
			const neighborIds = new Set<string>([node.id]);
			for (const c of incomingChains) for (const p of c.premises) neighborIds.add(p);
			for (const c of outgoingChains) neighborIds.add(c.conclusion);
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "practice",
					title: `Practice: ${node.name}`,
					practiceScope: [...neighborIds],
				}),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Failed to create practice session.");
			navigateTo(`/chat/${body.id}`);
		} catch (e) {
			setFeedback(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const mintCue = async () => {
		setBusy(true);
		try {
			const res = await fetch("/api/flashcards/bridge", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "mint-cue",
					propositionId: node.id,
					question: `State and justify: ${node.name}`,
					answer: node.statement,
				}),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Failed to mint cue.");
			setFeedback(body.duplicate ? "Flashcard cue already exists." : "Minted flashcard cue.");
		} catch (e) {
			setFeedback(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const teachFromHere = async () => {
		setBusy(true);
		try {
			const res = await fetch("/api/chats", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					kind: "teaching",
					title: `Expand: ${node.name}`,
				}),
			});
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? "Failed to create teaching session.");
			sessionStorage.setItem(
				`lh:prefill:${body.id}`,
				`Build outward from my proposition "${node.name}": ${node.statement}\nWhat are the key consequences, deeper proofs, or next concepts I should derive from this?`,
			);
			navigateTo(`/chat/${body.id}`);
		} catch (e) {
			setFeedback(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex max-h-[70vh] flex-col overflow-y-auto">
			<div className="mb-2 flex items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1.5">
					{badge && (
						<span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}>
							{badge.label}
						</span>
					)}
					{epistemic?.retrievability != null && (
						<span className="text-[10px] tabular-nums text-muted-foreground">
							R={Math.round(epistemic.retrievability * 100)}%
						</span>
					)}
					{epistemic && epistemic.downstreamCount > 0 && (
						<span className="text-[10px] tabular-nums text-muted-foreground">
							· {epistemic.downstreamCount} {epistemic.downstreamCount === 1 ? "dependent" : "dependents"}
						</span>
					)}
				</div>
				<button type="button" onClick={onClose} aria-label="Close detail" className="rounded p-0.5 text-muted-foreground hover:bg-accent">
					<XIcon className="size-3.5" />
				</button>
			</div>

			{epistemic && epistemic.sandFoundations.length > 0 && (
				<div className="mb-2 flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning/10 px-2 py-1.5 text-[11px] text-warning">
					<AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
					<span>
						Shaky foundation: depends on {epistemic.sandFoundations.map((id) => nodeMap.get(id)?.name ?? id).join(", ")}.
					</span>
				</div>
			)}

			{editing ? (
				<div className="flex flex-col gap-2">
					<input
						value={editName}
						onChange={(e) => setEditName(e.target.value)}
						placeholder="Proposition name"
						className="rounded-md border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
					/>
					<textarea
						value={editStatement}
						onChange={(e) => setEditStatement(e.target.value)}
						rows={3}
						placeholder="Proposition statement"
						className="rounded-md border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
					/>
					<div className="flex justify-end gap-1.5">
						<button type="button" onClick={() => setEditing(false)} className="rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent">
							Cancel
						</button>
						<button
							type="button"
							disabled={busy}
							onClick={saveEdit}
							className="flex items-center gap-1 rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground"
						>
							<CheckIcon className="size-3" /> Save
						</button>
					</div>
				</div>
			) : (
				children
			)}

			{node.aliases.length > 0 && (
				<div className="mt-2 flex flex-wrap gap-1">
					{node.aliases.slice(0, 4).map((alias, i) => (
						<span key={i} className="max-w-full truncate rounded bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground" title={alias}>
							≈ {alias}
						</span>
					))}
				</div>
			)}

			{/* Action bar */}
			<div className="mt-3 flex flex-wrap gap-1 border-t pt-2.5">
				<button
					type="button"
					disabled={busy}
					onClick={practiceNeighborhood}
					data-testid="node-action-practice"
					className="flex items-center gap-1 rounded-md bg-primary/15 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/25"
				>
					<TargetIcon className="size-3" /> Practice
				</button>
				<button
					type="button"
					disabled={busy}
					onClick={mintCue}
					data-testid="node-action-mint"
					className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ZapIcon className="size-3" /> Mint cue
				</button>
				<button
					type="button"
					disabled={busy}
					onClick={teachFromHere}
					data-testid="node-action-expand"
					className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<LayersIcon className="size-3" /> Expand
				</button>
				<button
					type="button"
					disabled={busy}
					onClick={() => { setEditing((v) => !v); setMerging(false); }}
					data-testid="node-action-edit"
					className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<PencilIcon className="size-3" /> Edit
				</button>
				<button
					type="button"
					disabled={busy}
					onClick={() => { setMerging((v) => !v); setEditing(false); }}
					data-testid="node-action-merge"
					className="flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<GitMergeIcon className="size-3" /> Merge
				</button>
			</div>

			{merging && (
				<div className="mt-2 rounded-lg border bg-background/70 p-2">
					<input
						value={mergeQuery}
						onChange={(e) => setMergeQuery(e.target.value)}
						placeholder="Search duplicate node to absorb…"
						className="w-full rounded border bg-background px-2 py-1 text-xs outline-none focus:border-ring"
					/>
					<div className="mt-1.5 flex max-h-28 flex-col gap-1 overflow-y-auto">
						{mergeCandidates.map((cand) => (
							<button
								key={cand.id}
								type="button"
								disabled={busy}
								onClick={() => runMerge(cand.id)}
								className="flex items-center justify-between rounded px-2 py-1 text-left text-[11px] hover:bg-accent"
							>
								<span className="truncate">{cand.name}</span>
								<span className="shrink-0 text-[10px] text-primary">Absorb</span>
							</button>
						))}
					</div>
				</div>
			)}

			{feedback && <div className="mt-2 text-[11px] text-muted-foreground">{feedback}</div>}

			{/* Incoming & Outgoing Chains */}
			{(incomingChains.length > 0 || outgoingChains.length > 0) && (
				<div className="mt-3 flex flex-col gap-1.5 border-t pt-2.5">
					{incomingChains.length > 0 && (
						<div>
							<div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-warning/90">
								Derived from ({incomingChains.length})
							</div>
							{incomingChains.map((c) => (
								<div key={c.id} className="mb-1 flex items-center justify-between gap-1 rounded bg-muted/40 px-2 py-1 text-[11px]">
									<div className="flex flex-wrap items-center gap-1">
										{c.premises.map((pid, idx) => (
											<span key={pid} className="inline-flex items-center gap-1">
												{idx > 0 && <span className="text-muted-foreground">∧</span>}
												<button type="button" onClick={() => onFocusNode(pid)} className="underline decoration-dotted hover:text-primary">
													{nodeMap.get(pid)?.name ?? pid}
												</button>
											</span>
										))}
									</div>
									<button
										type="button"
										disabled={busy}
										onClick={() => unlinkChain(c)}
										title="Unlink this reasoning chain"
										className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
									>
										<Trash2Icon className="size-3" />
									</button>
								</div>
							))}
						</div>
					)}
					{outgoingChains.length > 0 && (
						<div>
							<div className="mb-1 text-[10px] font-medium uppercase tracking-wide text-cyan-400/90">
								Used to prove ({outgoingChains.length})
							</div>
							{outgoingChains.map((c) => (
								<div key={c.id} className="mb-1 flex items-center justify-between gap-1 rounded bg-muted/40 px-2 py-1 text-[11px]">
									<button type="button" onClick={() => onFocusNode(c.conclusion)} className="truncate underline decoration-dotted hover:text-primary">
										⟹ {nodeMap.get(c.conclusion)?.name ?? c.conclusion}
									</button>
									<button
										type="button"
										disabled={busy}
										onClick={() => unlinkChain(c)}
										title="Unlink this reasoning chain"
										className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
									>
										<Trash2Icon className="size-3" />
									</button>
								</div>
							))}
						</div>
					)}
				</div>
			)}

			{/* Provenance Sessions */}
			{sourceIds.length > 0 ? (
				<div className="mt-3 flex flex-col gap-1 border-t pt-2.5">
					<div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Sessions</div>
					{sourceIds.map((sourceId) => {
						if (snapshot.fileSources?.[sourceId] !== undefined) {
							return (
								<div key={sourceId} className="flex items-center gap-1.5">
									<FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
									<span className="min-w-0 flex-1 truncate px-1.5 py-1 text-xs text-muted-foreground">
										{snapshot.fileSources[sourceId]}
									</span>
								</div>
							);
						}
						return (
							<div key={sourceId} className="flex items-center gap-1.5">
								<Link
									href={propositionSessionHref(node, sourceId)}
									scroll={false}
									className="min-w-0 flex-1 truncate rounded-md px-1.5 py-1 text-xs text-foreground transition-colors hover:bg-accent"
								>
									{snapshot.sessions[sourceId] ?? sourceId}
								</Link>
							</div>
						);
					})}
				</div>
			) : (
				<div className="mt-2.5 border-t pt-2 text-xs text-muted-foreground">No sessions recorded.</div>
			)}
		</div>
	);
}
