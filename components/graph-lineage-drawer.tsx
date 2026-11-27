"use client";

import { useEffect, useId, useMemo } from "react";
import { ArrowDownIcon, ArrowRightIcon, DumbbellIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import type { GraphNode, GraphSnapshot } from "@/src/core";

const LINEAGE_TEXT =
	"[--font-prose:var(--font-ui)] [--lh-prose-size:var(--text-xs)] [--lh-prose-leading:1.5] " +
	"[&_[data-streamdown=inline-code]]:[font-size:inherit] [&_[data-streamdown=inline-code]]:[color:inherit]";

interface LineageLayers {
	upstream: GraphNode[];
	target: GraphNode;
	downstream: GraphNode[];
}

function computeOrderedLineage(targetId: string, snapshot: GraphSnapshot): LineageLayers | null {
	const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
	const target = byId.get(targetId);
	if (!target) return null;
	const edges = snapshot.logicalEdges ?? snapshot.edges;

	// Upstream BFS (collect depth so foundational axioms sort first)
	const parentsOf = new Map<string, string[]>();
	const childrenOf = new Map<string, string[]>();
	for (const e of edges) {
		const ps = parentsOf.get(e.to) ?? [];
		ps.push(e.from);
		parentsOf.set(e.to, ps);
		const cs = childrenOf.get(e.from) ?? [];
		cs.push(e.to);
		childrenOf.set(e.from, cs);
	}

	const upDepth = new Map<string, number>();
	const upQueue: Array<{ id: string; depth: number }> = [{ id: targetId, depth: 0 }];
	while (upQueue.length > 0) {
		const cur = upQueue.shift()!;
		for (const p of parentsOf.get(cur.id) ?? []) {
			if (p === targetId) continue;
			const nextD = cur.depth + 1;
			if (!upDepth.has(p) || nextD > upDepth.get(p)!) {
				upDepth.set(p, nextD);
				upQueue.push({ id: p, depth: nextD });
			}
		}
	}
	// Deepest foundational prerequisites first → direct premises right above target
	const upstream = [...upDepth.entries()]
		.sort((a, b) => b[1] - a[1])
		.map(([id]) => byId.get(id))
		.filter((n): n is GraphNode => Boolean(n));

	const downDepth = new Map<string, number>();
	const downQueue: Array<{ id: string; depth: number }> = [{ id: targetId, depth: 0 }];
	while (downQueue.length > 0) {
		const cur = downQueue.shift()!;
		for (const c of childrenOf.get(cur.id) ?? []) {
			if (c === targetId || downDepth.has(c)) continue;
			downDepth.set(c, cur.depth + 1);
			downQueue.push({ id: c, depth: cur.depth + 1 });
		}
	}
	const downstream = [...downDepth.entries()]
		.sort((a, b) => a[1] - b[1])
		.map(([id]) => byId.get(id))
		.filter((n): n is GraphNode => Boolean(n));

	return { upstream, target, downstream };
}

/**
 * Quiet Prerequisite Path Drawer ("Trace lineage"):
 * Shows the ordered logical dependency chain: Prerequisites → Target → Consequences.
 */
export function GraphLineageDrawer({
	nodeId,
	snapshot,
	onClose,
	onFocusNode,
	onPracticeChain,
}: {
	nodeId: string | null;
	snapshot: GraphSnapshot | null;
	onClose: () => void;
	onFocusNode: (id: string) => void;
	onPracticeChain: (nodeIds: string[]) => void;
}) {
	const headingId = useId();
	const lineage = useMemo(
		() => (nodeId && snapshot ? computeOrderedLineage(nodeId, snapshot) : null),
		[nodeId, snapshot],
	);

	// Close cleanly if the node vanished from snapshot.
	useEffect(() => {
		if (nodeId && snapshot && !lineage) onClose();
	}, [nodeId, snapshot, lineage, onClose]);

	const open = Boolean(lineage);
	const chainIds = lineage ? [...lineage.upstream.map((n) => n.id), lineage.target.id] : [];

	return (
		<HostDialog
			open={open}
			onClose={() => {
				onClose();
				return "closed";
			}}
			aria-labelledby={headingId}
			backdropProps={{
				"data-testid": "graph-lineage-drawer",
				className: "fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[1px]",
			}}
			frame={
				<div
					className="flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			{lineage && (
				<>
					<div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
						<div>
							<div className="text-[10px] uppercase tracking-widest text-muted-foreground/75">
								Logical lineage
							</div>
							<h2 id={headingId} className="text-sm font-medium text-card-foreground">
								{lineage.target.name}
							</h2>
						</div>
						<button
							type="button"
							onClick={onClose}
							aria-label="Close lineage drawer"
							className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<XIcon className="size-4" />
						</button>
					</div>

					<div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 text-xs">
						{/* Upstream prerequisites */}
						<div>
							<div className="mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-widest text-muted-foreground/75">
								<span>Prerequisites ({lineage.upstream.length})</span>
								{lineage.upstream.length > 0 && <span>Foundations → Direct</span>}
							</div>
							{lineage.upstream.length === 0 ? (
								<div className="rounded-lg border border-dashed border-border/70 px-3 py-2 text-muted-foreground">
									Foundational node — no upstream prerequisites recorded.
								</div>
							) : (
								<div className="flex flex-col gap-1.5">
									{lineage.upstream.map((node, idx) => (
										<button
											key={node.id}
											type="button"
											onClick={() => {
												onClose();
												onFocusNode(node.id);
											}}
											className="flex items-start gap-2 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-left transition-colors hover:border-border hover:bg-accent/60"
										>
											<span className="mt-0.5 shrink-0 font-mono text-[10px] text-muted-foreground">
												{idx + 1}.
											</span>
											<div className="min-w-0 flex-1">
												<div className="font-medium text-foreground">{node.name}</div>
												<div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
													{node.statement}
												</div>
											</div>
											<ArrowRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />
										</button>
									))}
								</div>
							)}
						</div>

						<div className="flex justify-center text-muted-foreground/50" aria-hidden="true">
							<ArrowDownIcon className="size-3.5" />
						</div>

						{/* Target proposition */}
						<div className="rounded-xl border border-primary/50 bg-accent/40 p-3">
							<div className="mb-1 text-[10px] uppercase tracking-widest text-primary">
								Selected proposition
							</div>
							<div className="text-sm font-medium text-foreground">{lineage.target.name}</div>
							<ToolContentResponse mode="static" className={`${LINEAGE_TEXT} mt-1 text-muted-foreground`}>
								{lineage.target.statement}
							</ToolContentResponse>
						</div>

						<div className="flex justify-center text-muted-foreground/50" aria-hidden="true">
							<ArrowDownIcon className="size-3.5" />
						</div>

						{/* Downstream consequences */}
						<div>
							<div className="mb-1.5 text-[10px] uppercase tracking-widest text-muted-foreground/75">
								Leads to ({lineage.downstream.length})
							</div>
							{lineage.downstream.length === 0 ? (
								<div className="rounded-lg border border-dashed border-border/70 px-3 py-2 text-muted-foreground">
									No downstream consequences recorded yet.
								</div>
							) : (
								<div className="flex flex-col gap-1.5">
									{lineage.downstream.map((node) => (
										<button
											key={node.id}
											type="button"
											onClick={() => {
												onClose();
												onFocusNode(node.id);
											}}
											className="flex items-start gap-2 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-left transition-colors hover:border-border hover:bg-accent/60"
										>
											<div className="min-w-0 flex-1">
												<div className="font-medium text-foreground">{node.name}</div>
												<div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
													{node.statement}
												</div>
											</div>
											<ArrowRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />
										</button>
									))}
								</div>
							)}
						</div>
					</div>

					<div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
						<span className="text-[11px] text-muted-foreground">
							{chainIds.length} {chainIds.length === 1 ? "proposition" : "propositions"} in chain
						</span>
						<Button
							type="button"
							size="sm"
							variant="default"
							onClick={() => {
								onClose();
								onPracticeChain(chainIds);
							}}
						>
							<DumbbellIcon className="size-3.5" />
							Practice chain
						</Button>
					</div>
				</>
			)}
		</HostDialog>
	);
}
