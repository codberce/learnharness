"use client";

import { useEffect, useState } from "react";
import { PauseIcon, PlayIcon, TimerIcon, XIcon } from "lucide-react";

const STORAGE_KEY = "lh:focus-timer.v1";

interface FocusTimerState {
	endAt: number | null;
	pausedRemainingMs: number | null;
	doneAt?: number;
}

function playGentleChime(): void {
	try {
		const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtx) return;
		const ctx = new AudioCtx();
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = "sine";
		osc.frequency.setValueAtTime(528, ctx.currentTime);
		osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.35);
		gain.gain.setValueAtTime(0.0001, ctx.currentTime);
		gain.gain.exponentialRampToValueAtTime(0.08, ctx.currentTime + 0.04);
		gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.85);
		osc.connect(gain);
		gain.connect(ctx.destination);
		osc.start();
		osc.stop(ctx.currentTime + 0.9);
	} catch {
		// Audio unavailable — silent fallback.
	}
}

function readTimer(): FocusTimerState | null {
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw) as Partial<FocusTimerState>;
		if (typeof parsed.endAt === "number" || typeof parsed.pausedRemainingMs === "number") {
			return {
				endAt: typeof parsed.endAt === "number" ? parsed.endAt : null,
				pausedRemainingMs: typeof parsed.pausedRemainingMs === "number" ? parsed.pausedRemainingMs : null,
				doneAt: typeof parsed.doneAt === "number" ? parsed.doneAt : undefined,
			};
		}
	} catch {}
	return null;
}

function writeTimer(state: FocusTimerState | null): void {
	try {
		if (!state) window.localStorage.removeItem(STORAGE_KEY);
		else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch {}
}

function formatClock(ms: number): string {
	const totalSec = Math.max(0, Math.ceil(ms / 1000));
	const h = Math.floor(totalSec / 3600);
	const m = Math.floor((totalSec % 3600) / 60);
	const s = totalSec % 60;
	if (h > 0) {
		return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
	}
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Opt-in Focus Study Timer pill: renders NOTHING unless started via Command
 * Palette (⌘P → Start 25m / 45m focus timer). Lives quietly beside Settings
 * in the sidebar footer while active.
 */
export function FocusTimerIndicator() {
	const [timer, setTimer] = useState<FocusTimerState | null>(null);
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		setTimer(readTimer());
		const onStart = (ev: Event) => {
			const minutes = (ev as CustomEvent<{ minutes?: number }>).detail?.minutes ?? 25;
			const next: FocusTimerState = { endAt: Date.now() + minutes * 60_000, pausedRemainingMs: null };
			writeTimer(next);
			setNow(Date.now());
			setTimer(next);
		};
		const onStop = () => {
			writeTimer(null);
			setTimer(null);
		};
		window.addEventListener("lh:focus-timer-start", onStart);
		window.addEventListener("lh:focus-timer-stop", onStop);
		return () => {
			window.removeEventListener("lh:focus-timer-start", onStart);
			window.removeEventListener("lh:focus-timer-stop", onStop);
		};
	}, []);

	useEffect(() => {
		if (!timer || timer.endAt === null) return;
		const id = window.setInterval(() => {
			const current = Date.now();
			setNow(current);
			if (current >= timer.endAt!) {
				playGentleChime();
				const completed: FocusTimerState = { endAt: null, pausedRemainingMs: 0, doneAt: current };
				writeTimer(completed);
				setTimer(completed);
			}
		}, 500);
		return () => window.clearInterval(id);
	}, [timer]);

	if (!timer) return null;

	const remainingMs = timer.endAt !== null ? Math.max(0, timer.endAt - now) : (timer.pausedRemainingMs ?? 0);
	const done = timer.doneAt !== undefined && remainingMs === 0;
	const running = timer.endAt !== null;

	const togglePause = () => {
		if (done) {
			writeTimer(null);
			setTimer(null);
			return;
		}
		if (running) {
			const paused: FocusTimerState = { endAt: null, pausedRemainingMs: remainingMs };
			writeTimer(paused);
			setTimer(paused);
		} else {
			const resumed: FocusTimerState = { endAt: Date.now() + remainingMs, pausedRemainingMs: null };
			writeTimer(resumed);
			setNow(Date.now());
			setTimer(resumed);
		}
	};

	const stop = () => {
		writeTimer(null);
		setTimer(null);
	};

	return (
		<div
			data-testid="focus-timer-pill"
			className="flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-1.5 py-1 text-[11px] text-muted-foreground"
		>
			<TimerIcon className="size-3 shrink-0" aria-hidden />
			<span className="tabular-nums text-foreground">
				{done ? "Done" : formatClock(remainingMs)}
			</span>
			{!done && (
				<button
					type="button"
					onClick={togglePause}
					aria-label={running ? "Pause focus timer" : "Resume focus timer"}
					title={running ? "Pause" : "Resume"}
					className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					{running ? <PauseIcon className="size-2.5" /> : <PlayIcon className="size-2.5" />}
				</button>
			)}
			<button
				type="button"
				onClick={stop}
				aria-label="Stop focus timer"
				title="Dismiss timer"
				className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<XIcon className="size-2.5" />
			</button>
		</div>
	);
}
