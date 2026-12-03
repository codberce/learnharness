"use client";

import { Fragment, useMemo, useState, type ReactNode } from "react";
import katex from "katex";
import { SvgImage } from "@/components/artifacts/svg-image";
import { InvertDiscIcon } from "@/components/artifacts/invert-disc";
import {
	compileMathExpression,
	parseCompareBlock,
	parsePassageBlock,
	parsePlotBlock,
	parseTimelineBlock,
	segmentAnnotatedPassage,
	validateInlineSvg,
	type CompareSpec,
	type EditorialTone,
	type PassageSpec,
	type PlotSpec,
	type TimelineSpec,
} from "@/src/core";

const TONE_VAR: Record<EditorialTone, string> = {
	indigo: "var(--lh-tone-indigo)",
	emerald: "var(--lh-tone-emerald)",
	sky: "var(--lh-tone-sky)",
	amber: "var(--lh-tone-amber)",
	rose: "var(--lh-tone-rose)",
};

function toneColor(tone: EditorialTone): string {
	return TONE_VAR[tone] ?? TONE_VAR.indigo;
}

/** Lightweight, cycle-free inline formatter for text inside visual cards:
 *  renders inline `$...$` KaTeX math, `**bold**`, `*italic*`, and `` `code` ``. */
export function InlineRichText({ text }: { text: string }) {
	const parts = useMemo(() => {
		const nodes: ReactNode[] = [];
		// Tokenize $math$, **bold**, *italic*, `code` without nested complexity.
		const re = /(\$(?:\\.|[^$\n])+\$|\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g;
		let last = 0;
		let key = 0;
		let match: RegExpExecArray | null;
		while ((match = re.exec(text)) !== null) {
			if (match.index > last) {
				nodes.push(<Fragment key={key++}>{text.slice(last, match.index)}</Fragment>);
			}
			const tok = match[0];
			if (tok.startsWith("$") && tok.endsWith("$")) {
				const tex = tok.slice(1, -1);
				try {
					const html = katex.renderToString(tex, { throwOnError: false, displayMode: false });
					nodes.push(<span key={key++} dangerouslySetInnerHTML={{ __html: html }} />);
				} catch {
					nodes.push(<code key={key++} className="font-mono text-xs">{tex}</code>);
				}
			} else if (tok.startsWith("**") && tok.endsWith("**")) {
				nodes.push(<strong key={key++} className="font-semibold text-foreground">{tok.slice(2, -2)}</strong>);
			} else if (tok.startsWith("*") && tok.endsWith("*")) {
				nodes.push(<em key={key++} className="italic">{tok.slice(1, -1)}</em>);
			} else if (tok.startsWith("`") && tok.endsWith("`")) {
				nodes.push(<code key={key++} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.88em]">{tok.slice(1, -1)}</code>);
			}
			last = match.index + tok.length;
		}
		if (last < text.length) {
			nodes.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
		}
		return nodes;
	}, [text]);
	return <>{parts}</>;
}

function StreamingVisualPlaceholder({ label }: { label: string }) {
	return (
		<div
			data-testid="inline-visual-loading"
			className="my-4 flex items-center gap-2.5 rounded-xl border border-border/60 bg-card/50 px-4 py-3 text-xs text-muted-foreground"
			aria-busy="true"
		>
			<span className="inline-block size-3.5 animate-spin rounded-full border border-current border-b-2" />
			<span>Rendering {label}…</span>
		</div>
	);
}

// ─── 1. Inline Safe SVG ─────────────────────────────────────────────────────

function InlineSvgCard({ svg, copySlot }: { svg: string; copySlot?: ReactNode }) {
	const [invert, setInvert] = useState(false);
	return (
		<div
			data-testid="inline-visual-svg"
			className="group/md relative my-4 overflow-hidden rounded-xl border border-border/70 bg-card/60 p-3"
		>
			<div className="absolute top-2 right-2 z-10 flex items-center gap-1">
				<button
					type="button"
					onClick={() => setInvert((v) => !v)}
					aria-label="Invert diagram colors"
					title="Invert diagram colors"
					className="flex size-6 items-center justify-center rounded-md text-muted-foreground/75 opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/md:opacity-100"
				>
					<InvertDiscIcon className="size-3.5" />
				</button>
				{copySlot}
			</div>
			<div className="flex justify-center overflow-x-auto">
				<SvgImage
					svg={svg}
					className={`max-h-[30rem] max-w-full rounded-lg transition-[filter] ${invert ? "invert hue-rotate-180" : ""}`}
				/>
			</div>
		</div>
	);
}

// ─── 2. Side-by-Side Comparison Card ────────────────────────────────────────

function CompareCard({ spec, copySlot }: { spec: CompareSpec; copySlot?: ReactNode }) {
	const colGrid =
		spec.columns.length === 2
			? "md:grid-cols-2"
			: spec.columns.length === 3
				? "md:grid-cols-3"
				: "md:grid-cols-2 lg:grid-cols-4";

	return (
		<div
			data-testid="inline-visual-compare"
			className="group/md relative my-4 rounded-xl border border-border/70 bg-card/60 p-4"
		>
			{copySlot && <div className="absolute top-2.5 right-2.5 z-10">{copySlot}</div>}
			{(spec.title || spec.subtitle) && (
				<div className="mb-3 pr-8">
					{spec.title && <div className="text-sm font-semibold text-foreground">{spec.title}</div>}
					{spec.subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{spec.subtitle}</div>}
				</div>
			)}

			{spec.rows && spec.rows.length > 0 ? (
				<div className="overflow-x-auto">
					<table className="w-full border-collapse text-left text-sm">
						<thead>
							<tr>
								<th className="border-b border-border/70 px-3 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
									Aspect
								</th>
								{spec.columns.map((col, idx) => {
									const c = toneColor(col.tone);
									return (
										<th
											key={idx}
											className="border-b-2 px-3 py-2 text-sm font-semibold"
											style={{ borderBottomColor: c, color: c }}
										>
											<div>{col.title}</div>
											{col.subtitle && <div className="mt-0.5 text-[11px] font-normal text-muted-foreground">{col.subtitle}</div>}
										</th>
									);
								})}
							</tr>
						</thead>
						<tbody>
							{spec.rows.map((row, rIdx) => (
								<tr key={rIdx} className="border-b border-border/40 last:border-b-0">
									<td className="px-3 py-2.5 align-top font-mono text-xs font-medium text-muted-foreground">
										<InlineRichText text={row.aspect} />
									</td>
									{row.values.map((val, cIdx) => {
										const c = toneColor(spec.columns[cIdx]!.tone);
										return (
											<td
												key={cIdx}
												className="px-3 py-2.5 align-top text-sm leading-relaxed text-foreground"
												style={{ background: `color-mix(in srgb, ${c} 4%, transparent)` }}
											>
												<InlineRichText text={val} />
											</td>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className={`grid gap-3 ${colGrid}`}>
					{spec.columns.map((col, idx) => {
						const c = toneColor(col.tone);
						return (
							<div
								key={idx}
								className="rounded-lg border px-3.5 py-3"
								style={{
									borderColor: `color-mix(in srgb, ${c} 28%, var(--border))`,
									borderTopWidth: "2.5px",
									borderTopColor: c,
									background: `color-mix(in srgb, ${c} 6%, transparent)`,
								}}
							>
								<div className="text-sm font-semibold" style={{ color: c }}>
									{col.title}
								</div>
								{col.subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{col.subtitle}</div>}
								<ul className="mt-2.5 space-y-1.5 text-sm leading-relaxed text-foreground">
									{col.points.map((pt, pIdx) => (
										<li key={pIdx} className="flex items-start gap-2">
											<span
												className="mt-2 size-1.5 shrink-0 rounded-full"
												style={{ backgroundColor: c }}
												aria-hidden
											/>
											<span><InlineRichText text={pt} /></span>
										</li>
									))}
								</ul>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

// ─── 3. Timeline / Stage Flow Card ──────────────────────────────────────────

function TimelineCard({ spec, copySlot }: { spec: TimelineSpec; copySlot?: ReactNode }) {
	return (
		<div
			data-testid="inline-visual-timeline"
			className="group/md relative my-4 rounded-xl border border-border/70 bg-card/60 p-4"
		>
			{copySlot && <div className="absolute top-2.5 right-2.5 z-10">{copySlot}</div>}
			{(spec.title || spec.subtitle) && (
				<div className="mb-3 pr-8">
					{spec.title && <div className="text-sm font-semibold text-foreground">{spec.title}</div>}
					{spec.subtitle && <div className="mt-0.5 text-xs text-muted-foreground">{spec.subtitle}</div>}
				</div>
			)}
			<ol className="relative space-y-3 pl-5 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px before:bg-border/80">
				{spec.items.map((item, idx) => {
					const c = toneColor(item.tone);
					return (
						<li key={idx} className="relative">
							<span
								className="absolute -left-5 top-1.5 flex size-3.5 items-center justify-center rounded-full border-2 bg-background"
								style={{ borderColor: c }}
								aria-hidden
							/>
							<div className="flex flex-wrap items-baseline gap-2">
								<span
									className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide"
									style={{
										color: c,
										background: `color-mix(in srgb, ${c} 12%, transparent)`,
									}}
								>
									{item.label}
								</span>
								<span className="text-sm font-semibold text-foreground">
									<InlineRichText text={item.title} />
								</span>
							</div>
							{item.detail && (
								<div className="mt-1 text-sm leading-relaxed text-muted-foreground">
									<InlineRichText text={item.detail} />
								</div>
							)}
						</li>
					);
				})}
			</ol>
		</div>
	);
}

// ─── 4. Annotated Literary / Source Passage Card ────────────────────────────

function PassageCard({ spec, copySlot }: { spec: PassageSpec; copySlot?: ReactNode }) {
	const [activeIdx, setActiveIdx] = useState<number | null>(null);
	const segments = useMemo(
		() => segmentAnnotatedPassage(spec.text, spec.annotations),
		[spec.text, spec.annotations],
	);

	return (
		<div
			data-testid="inline-visual-passage"
			className="group/md relative my-4 rounded-xl border border-border/70 bg-card/60 p-4"
		>
			{copySlot && <div className="absolute top-2.5 right-2.5 z-10">{copySlot}</div>}
			{(spec.title || spec.source) && (
				<div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 pr-8">
					{spec.title && <div className="text-sm font-semibold text-foreground">{spec.title}</div>}
					{spec.source && <div className="font-mono text-[11px] text-muted-foreground">{spec.source}</div>}
				</div>
			)}

			<div className="rounded-lg border border-border/50 bg-background/60 px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap text-foreground">
				{segments.map((seg, idx) => {
					if (seg.annotationIndex === null) {
						return <Fragment key={idx}>{seg.text}</Fragment>;
					}
					const ann = spec.annotations[seg.annotationIndex]!;
					const c = toneColor(ann.tone);
					const focused = activeIdx === seg.annotationIndex;
					return (
						<button
							key={idx}
							type="button"
							onClick={() => setActiveIdx((cur) => (cur === seg.annotationIndex ? null : seg.annotationIndex))}
							className="inline rounded px-1 py-0.5 text-left transition-colors"
							style={{
								background: `color-mix(in srgb, ${c} ${focused ? "26%" : "14%"}, transparent)`,
								borderBottom: `2px solid ${c}`,
							}}
							title={`${ann.label}: ${ann.note}`}
						>
							<span>{seg.text}</span>
							<sup
								className="ml-0.5 font-mono text-[10px] font-bold"
								style={{ color: c }}
							>
								{seg.annotationIndex + 1}
							</sup>
						</button>
					);
				})}
			</div>

			<div className="mt-3 grid gap-2 sm:grid-cols-2">
				{spec.annotations.map((ann, idx) => {
					const c = toneColor(ann.tone);
					const focused = activeIdx === idx;
					return (
						<button
							key={idx}
							type="button"
							onClick={() => setActiveIdx((cur) => (cur === idx ? null : idx))}
							className="flex items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors"
							style={{
								borderColor: focused ? c : `color-mix(in srgb, ${c} 28%, var(--border))`,
								background: `color-mix(in srgb, ${c} ${focused ? "12%" : "5%"}, transparent)`,
							}}
						>
							<span
								className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold"
								style={{ background: `color-mix(in srgb, ${c} 22%, transparent)`, color: c }}
							>
								{idx + 1}
							</span>
							<div className="min-w-0 flex-1">
								<div className="font-mono text-[11px] font-semibold uppercase tracking-wide" style={{ color: c }}>
									{ann.label}
								</div>
								<div className="mt-0.5 text-xs leading-relaxed text-foreground">
									<InlineRichText text={ann.note} />
								</div>
							</div>
						</button>
					);
				})}
			</div>
		</div>
	);
}

// ─── 5. Safe 2D Function & Bar Plot Card ────────────────────────────────────

function formatTick(v: number): string {
	if (Math.abs(v) < 1e-9) return "0";
	if (Math.abs(v) >= 1000 || Math.abs(v) < 0.01) return v.toExponential(1);
	const rounded = Math.round(v * 100) / 100;
	return String(rounded);
}

function niceTicks(min: number, max: number, count = 5): number[] {
	const span = max - min;
	if (!Number.isFinite(span) || span <= 0) return [min];
	const rawStep = span / count;
	const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
	const norm = rawStep / mag;
	const step = (norm <= 1.5 ? 1 : norm <= 3 ? 2 : norm <= 7 ? 5 : 10) * mag;
	const start = Math.ceil(min / step) * step;
	const ticks: number[] = [];
	for (let x = start; x <= max + step * 0.001; x += step) {
		ticks.push(Math.abs(x) < 1e-9 ? 0 : x);
		if (ticks.length > 20) break;
	}
	return ticks;
}

function PlotCard({ spec, copySlot }: { spec: PlotSpec; copySlot?: ReactNode }) {
	const W = 560;
	const H = 300;
	const pad = { top: 20, right: 24, bottom: 36, left: 48 };
	const innerW = W - pad.left - pad.right;
	const innerH = H - pad.top - pad.bottom;

	// Bar chart mode
	if (spec.bars.length > 0 && spec.functions.length === 0 && spec.points.length === 0) {
		const maxVal = Math.max(0, ...spec.bars.map((b) => b.value));
		const minVal = Math.min(0, ...spec.bars.map((b) => b.value));
		const span = maxVal - minVal || 1;
		const yOf = (v: number) => pad.top + ((maxVal - v) / span) * innerH;
		const zeroY = yOf(0);
		const slotW = innerW / spec.bars.length;
		const barW = Math.min(56, slotW * 0.62);

		return (
			<div data-testid="inline-visual-plot" className="group/md relative my-4 rounded-xl border border-border/70 bg-card/60 p-4">
				{copySlot && <div className="absolute top-2.5 right-2.5 z-10">{copySlot}</div>}
				{spec.title && <div className="mb-2 pr-8 text-sm font-semibold text-foreground">{spec.title}</div>}
				<svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-[36rem]" role="img" aria-label={spec.title ?? "Bar chart"}>
					<line x1={pad.left} y1={zeroY} x2={W - pad.right} y2={zeroY} stroke="var(--border)" strokeWidth={1.2} />
					{spec.bars.map((bar, idx) => {
						const c = toneColor(bar.tone);
						const cx = pad.left + slotW * (idx + 0.5);
						const y = yOf(bar.value);
						const top = Math.min(y, zeroY);
						const height = Math.max(2, Math.abs(zeroY - y));
						return (
							<g key={idx}>
								<rect
									x={cx - barW / 2}
									y={top}
									width={barW}
									height={height}
									rx={4}
									fill={c}
									fillOpacity={0.78}
								/>
								<text x={cx} y={top - 6} textAnchor="middle" fill="var(--foreground)" fontSize={11} fontFamily="var(--font-mono)">
									{formatTick(bar.value)}
								</text>
								<text x={cx} y={H - 12} textAnchor="middle" fill="var(--muted-foreground)" fontSize={11}>
									{bar.label.slice(0, 18)}
								</text>
							</g>
						);
					})}
				</svg>
			</div>
		);
	}

	// Function / coordinate plot mode
	const [xMin, xMax] = spec.xDomain;
	const SAMPLES = 220;
	const compiledFns = useMemo(
		() => spec.functions.map((f) => ({ f, fn: compileMathExpression(f.expr) })),
		[spec.functions],
	);
	const compiledShaded = useMemo(
		() => spec.shaded.map((s) => ({ s, fn: compileMathExpression(s.expr) })),
		[spec.shaded],
	);

	// Auto-compute yDomain if omitted
	const [yMin, yMax] = useMemo<[number, number]>(() => {
		if (spec.yDomain) return spec.yDomain;
		const ys: number[] = [];
		for (const p of spec.points) ys.push(p.y);
		for (const { f, fn } of compiledFns) {
			if (!fn) continue;
			const dMin = Math.max(xMin, f.domain?.[0] ?? xMin);
			const dMax = Math.min(xMax, f.domain?.[1] ?? xMax);
			for (let i = 0; i <= 80; i++) {
				const x = dMin + ((dMax - dMin) * i) / 80;
				const y = fn(x);
				if (Number.isFinite(y) && Math.abs(y) < 1e4) ys.push(y);
			}
		}
		if (ys.length === 0) return [-5, 5];
		ys.sort((a, b) => a - b);
		// Trim extreme 3% tails (e.g. near vertical asymptotes) for clean auto-scaling.
		const lo = ys[Math.floor(ys.length * 0.03)]!;
		const hi = ys[Math.min(ys.length - 1, Math.ceil(ys.length * 0.97))]!;
		const padY = Math.max(0.5, (hi - lo) * 0.14);
		return [lo - padY, hi + padY];
	}, [spec.yDomain, spec.points, compiledFns, xMin, xMax]);

	const xPx = (x: number) => pad.left + ((x - xMin) / (xMax - xMin)) * innerW;
	const yPx = (y: number) => pad.top + ((yMax - y) / (yMax - yMin)) * innerH;
	const ySpan = yMax - yMin;

	const xTicks = niceTicks(xMin, xMax, 6);
	const yTicks = niceTicks(yMin, yMax, 5);

	const curvePaths = useMemo(() => {
		return compiledFns.map(({ f, fn }) => {
			if (!fn) return { f, d: "" };
			const dMin = Math.max(xMin, f.domain?.[0] ?? xMin);
			const dMax = Math.min(xMax, f.domain?.[1] ?? xMax);
			const segs: string[] = [];
			let penDown = false;
			let prevY = 0;
			for (let i = 0; i <= SAMPLES; i++) {
				const x = dMin + ((dMax - dMin) * i) / SAMPLES;
				const y = fn(x);
				const valid = Number.isFinite(y) && y >= yMin - ySpan * 2 && y <= yMax + ySpan * 2;
				// Break across discontinuities / vertical asymptotes
				if (!valid || (penDown && Math.abs(y - prevY) > ySpan * 1.4)) {
					penDown = false;
					continue;
				}
				const cmd = penDown ? "L" : "M";
				segs.push(`${cmd}${xPx(x).toFixed(2)},${yPx(y).toFixed(2)}`);
				penDown = true;
				prevY = y;
			}
			return { f, d: segs.join(" ") };
		});
	}, [compiledFns, xMin, xMax, yMin, yMax, ySpan]);

	const shadedPaths = useMemo(() => {
		const baseY = Math.max(yMin, Math.min(yMax, 0));
		return compiledShaded.map(({ s, fn }) => {
			if (!fn) return { s, d: "" };
			const a = Math.max(xMin, s.from);
			const b = Math.min(xMax, s.to);
			if (a >= b) return { s, d: "" };
			const pts: string[] = [`M${xPx(a).toFixed(2)},${yPx(baseY).toFixed(2)}`];
			for (let i = 0; i <= 80; i++) {
				const x = a + ((b - a) * i) / 80;
				const y = fn(x);
				if (!Number.isFinite(y)) continue;
				const clamped = Math.max(yMin, Math.min(yMax, y));
				pts.push(`L${xPx(x).toFixed(2)},${yPx(clamped).toFixed(2)}`);
			}
			pts.push(`L${xPx(b).toFixed(2)},${yPx(baseY).toFixed(2)} Z`);
			return { s, d: pts.join(" ") };
		});
	}, [compiledShaded, xMin, xMax, yMin, yMax]);

	const hasZeroX = xMin <= 0 && xMax >= 0;
	const hasZeroY = yMin <= 0 && yMax >= 0;
	const clipId = useMemo(() => `lh-plot-${Math.random().toString(36).slice(2, 9)}`, []);

	return (
		<div data-testid="inline-visual-plot" className="group/md relative my-4 rounded-xl border border-border/70 bg-card/60 p-4">
			{copySlot && <div className="absolute top-2.5 right-2.5 z-10">{copySlot}</div>}
			{spec.title && <div className="mb-2 pr-8 text-sm font-semibold text-foreground">{spec.title}</div>}
			<svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full max-w-[36rem]" role="img" aria-label={spec.title ?? "Function plot"}>
				<defs>
					<clipPath id={clipId}>
						<rect x={pad.left} y={pad.top} width={innerW} height={innerH} />
					</clipPath>
				</defs>

				{/* Subtle grid */}
				{xTicks.map((tx, i) => (
					<g key={`xg-${i}`}>
						<line x1={xPx(tx)} y1={pad.top} x2={xPx(tx)} y2={pad.top + innerH} stroke="var(--border)" strokeOpacity={0.35} strokeWidth={1} />
						<text x={xPx(tx)} y={H - 16} textAnchor="middle" fill="var(--muted-foreground)" fontSize={10} fontFamily="var(--font-mono)">
							{formatTick(tx)}
						</text>
					</g>
				))}
				{yTicks.map((ty, i) => (
					<g key={`yg-${i}`}>
						<line x1={pad.left} y1={yPx(ty)} x2={pad.left + innerW} y2={yPx(ty)} stroke="var(--border)" strokeOpacity={0.35} strokeWidth={1} />
						<text x={pad.left - 8} y={yPx(ty) + 3.5} textAnchor="end" fill="var(--muted-foreground)" fontSize={10} fontFamily="var(--font-mono)">
							{formatTick(ty)}
						</text>
					</g>
				))}

				{/* Axes */}
				{hasZeroY && <line x1={pad.left} y1={yPx(0)} x2={pad.left + innerW} y2={yPx(0)} stroke="var(--muted-foreground)" strokeOpacity={0.65} strokeWidth={1.3} />}
				{hasZeroX && <line x1={xPx(0)} y1={pad.top} x2={xPx(0)} y2={pad.top + innerH} stroke="var(--muted-foreground)" strokeOpacity={0.65} strokeWidth={1.3} />}

				<g clipPath={`url(#${clipId})`}>
					{/* Shaded integrals */}
					{shadedPaths.map(({ s, d }, i) =>
						d ? <path key={`sh-${i}`} d={d} fill={toneColor(s.tone)} fillOpacity={0.18} /> : null,
					)}

					{/* Vertical asymptotes */}
					{spec.verticalLines.map((vl, i) => (
						<line
							key={`vl-${i}`}
							x1={xPx(vl.x)}
							y1={pad.top}
							x2={xPx(vl.x)}
							y2={pad.top + innerH}
							stroke={toneColor(vl.tone)}
							strokeDasharray="5 4"
							strokeWidth={1.3}
							strokeOpacity={0.8}
						/>
					))}

					{/* Function curves */}
					{curvePaths.map(({ f, d }, i) =>
						d ? (
							<path
								key={`fn-${i}`}
								d={d}
								fill="none"
								stroke={toneColor(f.tone)}
								strokeWidth={2.2}
								strokeDasharray={f.dashed ? "6 4" : undefined}
								strokeLinecap="round"
							/>
						) : null,
					)}

					{/* Highlighted points */}
					{spec.points.map((pt, i) => {
						const cx = xPx(pt.x);
						const cy = yPx(pt.y);
						const c = toneColor(pt.tone);
						return (
							<g key={`pt-${i}`}>
								<circle cx={cx} cy={cy} r={4.2} fill={c} stroke="var(--background)" strokeWidth={1.5} />
								{pt.label && (
									<text x={cx + 7} y={cy - 7} fill="var(--foreground)" fontSize={11} fontWeight={600}>
										{pt.label}
									</text>
								)}
							</g>
						);
					})}
				</g>

				{/* Frame border & axis labels */}
				<rect x={pad.left} y={pad.top} width={innerW} height={innerH} fill="none" stroke="var(--border)" strokeOpacity={0.6} />
				{spec.xLabel && (
					<text x={pad.left + innerW / 2} y={H - 2} textAnchor="middle" fill="var(--muted-foreground)" fontSize={11}>
						{spec.xLabel}
					</text>
				)}
				{spec.yLabel && (
					<text
						x={12}
						y={pad.top + innerH / 2}
						textAnchor="middle"
						fill="var(--muted-foreground)"
						fontSize={11}
						transform={`rotate(-90 12 ${pad.top + innerH / 2})`}
					>
						{spec.yLabel}
					</text>
				)}
			</svg>

			{/* Legend */}
			{(spec.functions.some((f) => f.label) || spec.shaded.some((s) => s.label) || spec.verticalLines.some((v) => v.label)) && (
				<div className="mt-2.5 flex flex-wrap gap-3 text-xs text-muted-foreground">
					{spec.functions.filter((f) => f.label).map((f, i) => (
						<span key={`lf-${i}`} className="inline-flex items-center gap-1.5">
							<span className="inline-block h-0.5 w-4 rounded" style={{ backgroundColor: toneColor(f.tone) }} />
							<InlineRichText text={f.label!} />
						</span>
					))}
					{spec.shaded.filter((s) => s.label).map((s, i) => (
						<span key={`ls-${i}`} className="inline-flex items-center gap-1.5">
							<span
								className="inline-block size-2.5 rounded-xs"
								style={{ backgroundColor: toneColor(s.tone), opacity: 0.45 }}
							/>
							<InlineRichText text={s.label!} />
						</span>
					))}
					{spec.verticalLines.filter((v) => v.label).map((v, i) => (
						<span key={`lv-${i}`} className="inline-flex items-center gap-1.5">
							<span className="inline-block h-0.5 w-4 border-t border-dashed" style={{ borderColor: toneColor(v.tone) }} />
							<InlineRichText text={v.label!} />
						</span>
					))}
				</div>
			)}
		</div>
	);
}

// ─── Unified Dispatcher ─────────────────────────────────────────────────────

export function InlineVisualBlock({
	language,
	source,
	incomplete,
	copySlot,
	fallback,
}: {
	language: string;
	source: string;
	incomplete: boolean;
	copySlot?: ReactNode;
	fallback: ReactNode;
}) {
	if (incomplete) {
		return <StreamingVisualPlaceholder label={language === "svg" ? "diagram" : language} />;
	}

	if (language === "svg") {
		const res = validateInlineSvg(source);
		return res.ok ? <InlineSvgCard svg={res.svg} copySlot={copySlot} /> : <>{fallback}</>;
	}
	if (language === "compare") {
		const spec = parseCompareBlock(source);
		return spec ? <CompareCard spec={spec} copySlot={copySlot} /> : <>{fallback}</>;
	}
	if (language === "timeline") {
		const spec = parseTimelineBlock(source);
		return spec ? <TimelineCard spec={spec} copySlot={copySlot} /> : <>{fallback}</>;
	}
	if (language === "passage") {
		const spec = parsePassageBlock(source);
		return spec ? <PassageCard spec={spec} copySlot={copySlot} /> : <>{fallback}</>;
	}
	if (language === "plot") {
		const spec = parsePlotBlock(source);
		return spec ? <PlotCard spec={spec} copySlot={copySlot} /> : <>{fallback}</>;
	}
	return <>{fallback}</>;
}
