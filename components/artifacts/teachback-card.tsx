"use client";

import { AlertTriangleIcon, CheckCircle2Icon, GraduationCapIcon, SparklesIcon } from "lucide-react";
import type { ArtifactPartProps } from "@/src/core";

interface TeachBackAssessment {
	topic: string;
	clarityScore: number;
	explainedPremises: string[];
	handwavedGaps: string[];
	nextChallenge: string;
}

export function TeachBackAssessCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return null;
	let raw: unknown = part.output;
	if (typeof raw === "string") {
		try { raw = JSON.parse(raw); } catch { raw = undefined; }
	}
	const data = (raw ?? part.input) as TeachBackAssessment | undefined;
	if (!data || typeof data.topic !== "string") return null;
	const score = typeof data.clarityScore === "number" ? Math.round(data.clarityScore) : 0;
	const tone =
		score >= 85
			? "text-success border-success/30 bg-success/10"
			: score >= 60
				? "text-warning border-warning/30 bg-warning/10"
				: "text-error border-error/30 bg-error/10";
	return (
		<div data-testid="teachback-assess-card" className="my-2 rounded-xl border bg-card p-4 text-card-foreground shadow-xs">
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<GraduationCapIcon className="size-4 text-primary" />
					<div>
						<div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
							Feynman Teach-Back Report
						</div>
						<div className="text-sm font-semibold">{data.topic}</div>
					</div>
				</div>
				<span className={`rounded-lg border px-2.5 py-1 text-xs font-semibold tabular-nums ${tone}`}>
					Clarity {score}/100
				</span>
			</div>

			{Array.isArray(data.explainedPremises) && data.explainedPremises.length > 0 && (
				<div className="mt-3">
					<div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-success">
						<CheckCircle2Icon className="size-3.5" /> Explained clearly
					</div>
					<ul className="space-y-1 pl-5 text-xs text-muted-foreground list-disc">
						{data.explainedPremises.map((item, i) => <li key={i}>{item}</li>)}
					</ul>
				</div>
			)}

			{Array.isArray(data.handwavedGaps) && data.handwavedGaps.length > 0 && (
				<div className="mt-3">
					<div className="mb-1 flex items-center gap-1 text-[11px] font-medium text-warning">
						<AlertTriangleIcon className="size-3.5" /> Hand-waved or missing links
					</div>
					<ul className="space-y-1 pl-5 text-xs text-muted-foreground list-disc">
						{data.handwavedGaps.map((item, i) => <li key={i}>{item}</li>)}
					</ul>
				</div>
			)}

			{data.nextChallenge && (
				<div className="mt-3 flex items-start gap-2 rounded-lg border bg-background/60 px-3 py-2 text-xs">
					<SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" />
					<span><strong className="font-medium text-foreground">Next challenge:</strong> {data.nextChallenge}</span>
				</div>
			)}
		</div>
	);
}
