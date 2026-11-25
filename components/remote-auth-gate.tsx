"use client";

import { useEffect, useState } from "react";
import { LockIcon, ArrowRightIcon } from "lucide-react";

/** Lightweight full-screen unlock overlay when LH_ACCESS_TOKEN is configured.
 *  - Supports one-tap magic pairing links: https://<host>/#pair=<token>
 *    (exchanges for an HttpOnly cookie via POST /api/auth/session and immediately
 *    strips the token fragment from the browser address bar).
 *  - Zero overhead on localhost when LH_ACCESS_TOKEN is unset. */
export function RemoteAuthGate() {
	const [locked, setLocked] = useState(false);
	const [pairing, setPairing] = useState(false);
	const [token, setToken] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	useEffect(() => {
		let cancelled = false;
		async function check() {
			// 1. Check for #pair=<token> magic link fragment
			const hash = typeof window !== "undefined" ? window.location.hash : "";
			const pairMatch = /^#pair=([^&]+)/.exec(hash);
			if (pairMatch) {
				const rawToken = decodeURIComponent(pairMatch[1]!);
				// Scrub token from address bar immediately before network call
				try {
					window.history.replaceState(null, "", window.location.pathname + window.location.search);
				} catch {}
				if (!cancelled) setPairing(true);
				try {
					const res = await fetch("/api/auth/session", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ token: rawToken }),
					});
					if (res.ok) {
						window.location.reload();
						return;
					}
					if (!cancelled) {
						setPairing(false);
						setLocked(true);
						setError("Pairing link token was invalid or expired. Enter the access token manually.");
					}
					return;
				} catch {
					if (!cancelled) {
						setPairing(false);
						setLocked(true);
						setError("Could not reach server to complete pairing.");
					}
					return;
				}
			}

			// 2. Check session auth status
			try {
				const res = await fetch("/api/auth/session", { cache: "no-store" });
				if (!res.ok) return;
				const data = (await res.json()) as { tokenRequired?: boolean; authenticated?: boolean };
				if (!cancelled && data.tokenRequired && !data.authenticated) {
					setLocked(true);
				}
			} catch {
				// Ignore transient offline errors
			}
		}
		void check();
		return () => { cancelled = true; };
	}, []);

	if (!locked && !pairing) return null;

	const onSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		const trimmed = token.trim();
		if (!trimmed || submitting) return;
		setSubmitting(true);
		setError(null);
		try {
			const res = await fetch("/api/auth/session", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ token: trimmed }),
			});
			if (res.ok) {
				window.location.reload();
				return;
			}
			const body = (await res.json().catch(() => ({}))) as { error?: string };
			setError(body.error || "Invalid access token.");
		} catch {
			setError("Network error while signing in.");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 p-4 backdrop-blur-md">
			<div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-2xl">
				<div className="mb-4 flex items-center gap-2.5">
					<div className="flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-muted/60">
						<LockIcon className="h-4 w-4 text-foreground" />
					</div>
					<div>
						<h1 className="text-sm font-semibold text-foreground">Unlock LearnHarness</h1>
						<p className="text-xs text-muted-foreground">Remote access is protected by an access token</p>
					</div>
				</div>

				{pairing ? (
					<p className="py-4 text-center text-xs text-muted-foreground">Pairing device…</p>
				) : (
					<form onSubmit={onSubmit} className="space-y-3">
						<input
							type="password"
							value={token}
							onChange={(e) => setToken(e.target.value)}
							placeholder="Enter access token"
							autoFocus
							autoComplete="current-password"
							className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
						/>
						{error && <p className="text-xs text-error" role="alert">{error}</p>}
						<button
							type="submit"
							disabled={!token.trim() || submitting}
							className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
						>
							{submitting ? "Unlocking…" : "Unlock session"}
							<ArrowRightIcon className="h-3.5 w-3.5" />
						</button>
					</form>
				)}
			</div>
		</div>
	);
}
