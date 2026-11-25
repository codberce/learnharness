import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SearchHit, SearchProvider } from "../core/search.ts";

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:47967/v1/search";
const MAX_QUERY_LENGTH = 2000;
const STATUS_TTL_MS = 15_000;

let cachedReachable: { value: boolean; at: number } | null = null;

function bridgeUrl(): string | null {
	const raw = (process.env.LH_GEMINI_SEARCH_URL ?? DEFAULT_BRIDGE_URL).trim();
	if (!raw) return null;
	try {
		const parsed = new URL(raw);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		return parsed.toString();
	} catch {
		return null;
	}
}

function bridgeKey(): string | null {
	if (process.env.LH_GEMINI_SEARCH_KEY !== undefined) {
		const inline = process.env.LH_GEMINI_SEARCH_KEY.trim();
		return inline || null;
	}
	const keyFile = process.env.LH_GEMINI_SEARCH_KEY_FILE !== undefined
		? process.env.LH_GEMINI_SEARCH_KEY_FILE.trim()
		: join(homedir(), ".local/share/google-ai-bridge/key");
	if (!keyFile) return null;
	try {
		const value = readFileSync(keyFile, "utf8").trim();
		return value || null;
	} catch {
		return null;
	}
}

function bridgeConfig(): { url: string; key: string } | null {
	const url = bridgeUrl();
	const key = bridgeKey();
	return url && key ? { url, key } : null;
}

export function resetGeminiSearchState(): void {
	cachedReachable = null;
}

export function geminiSearchAvailable(): boolean {
	if (!bridgeConfig()) return false;
	if (cachedReachable && Date.now() - cachedReachable.at < STATUS_TTL_MS) {
		return cachedReachable.value;
	}
	return true;
}

export async function refreshGeminiSearchStatus(fetchFn: FetchLike = fetch): Promise<boolean> {
	const config = bridgeConfig();
	if (!config) {
		cachedReachable = { value: false, at: Date.now() };
		return false;
	}
	try {
		const response = await fetchFn(config.url, {
			method: "GET",
			redirect: "error",
			headers: { authorization: `Bearer ${config.key}` },
			signal: AbortSignal.timeout(1_500),
		});
		if (!response.ok) {
			cachedReachable = { value: false, at: Date.now() };
			return false;
		}
		const payload = (await response.json()) as { available?: unknown };
		const ok = payload?.available === true;
		cachedReachable = { value: ok, at: Date.now() };
		return ok;
	} catch {
		cachedReachable = { value: false, at: Date.now() };
		return false;
	}
}

export function parseGeminiSearchResults(payload: unknown, count: number): SearchHit[] {
	const limit = Math.max(1, Math.min(10, Math.floor(count)));
	if (!payload || typeof payload !== "object" || !Array.isArray((payload as { results?: unknown }).results)) {
		throw new Error("Gemini web search returned an invalid response.");
	}
	const hits: SearchHit[] = [];
	const seen = new Set<string>();
	for (const row of (payload as { results: unknown[] }).results) {
		if (!row || typeof row !== "object") continue;
		const item = row as { title?: unknown; url?: unknown; snippet?: unknown };
		if (typeof item.url !== "string" || !item.url.trim()) continue;
		let cleanUrl: string;
		try {
			const parsed = new URL(item.url.trim());
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
			cleanUrl = parsed.toString();
		} catch {
			continue;
		}
		if (seen.has(cleanUrl)) continue;
		seen.add(cleanUrl);
		const title = typeof item.title === "string" && item.title.trim()
			? item.title.replace(/\s+/g, " ").trim().slice(0, 300)
			: cleanUrl;
		const snippet = typeof item.snippet === "string"
			? item.snippet.replace(/\s+/g, " ").trim().slice(0, 500)
			: "";
		hits.push({ title, url: cleanUrl, snippet });
		if (hits.length >= limit) break;
	}
	return hits;
}

export function geminiSearchProvider(fetchFn: FetchLike = fetch): SearchProvider {
	return {
		id: "gemini",
		async search(query, count) {
			const trimmed = query.trim();
			if (!trimmed || query.length > MAX_QUERY_LENGTH) {
				throw new Error("Enter a search query of up to 2,000 characters.");
			}
			const config = bridgeConfig();
			if (!config) {
				throw new Error("Gemini subscription search is unavailable.");
			}
			const limit = Math.max(1, Math.min(10, Math.floor(count)));
			const response = await fetchFn(config.url, {
				method: "POST",
				redirect: "error",
				headers: {
					authorization: `Bearer ${config.key}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ query: trimmed, count: limit }),
				signal: AbortSignal.timeout(90_000),
			});
			if (!response.ok) {
				if (response.status === 429) throw new Error("Gemini web search usage limit reached.");
				if (response.status === 401) throw new Error("Gemini web search credentials were rejected.");
				throw new Error(`Gemini web search could not connect (${response.status}).`);
			}
			let payload: unknown;
			try {
				payload = await response.json();
			} catch {
				throw new Error("Gemini web search returned an invalid response.");
			}
			cachedReachable = { value: true, at: Date.now() };
			return parseGeminiSearchResults(payload, limit);
		},
	};
}
