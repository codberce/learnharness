import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/** Browser-only mode: `next dev` / `next start` without the desktop shell's
 * per-launch secret. */
export function browserOnlyMode(env: Record<string, string | undefined> = process.env): boolean {
	return env.LH_DESKTOP_SERVER !== "1" && !env.LH_DESKTOP_API_SECRET;
}

/** Per-launch desktop HTTP capability. This is not an OS-user malware
 * boundary and is not an OAuth credential. Browser-only mode is checked by
 * browserAPIRefusal instead. */
export function desktopAPIAuthorized(
	headers: Headers,
	env: Record<string, string | undefined> = process.env,
): boolean {
	const expected = env.LH_DESKTOP_API_SECRET;
	if (browserOnlyMode(env)) return true;
	if (!expected || expected.length < 64) return false;
	const supplied = headers.get("x-learnharness-desktop");
	if (!supplied) return false;
	const actual = Buffer.from(supplied);
	const wanted = Buffer.from(expected);
	return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/** Same-origin browser controls, not user authentication. Web/dev deliberately
 * retains the existing shared-server/API-key trust model. Never trust forwarded
 * origins or add CORS grants here. A public deployment needs its own access gate. */
export function subscriptionRequestOrigin(request: Request): string | undefined {
	try {
		const url = new URL(request.url);
		const host = request.headers.get("host") ?? url.host;
		const addressed = new URL(`${url.protocol}//${host}`);
		if (!["http:", "https:"].includes(addressed.protocol) || addressed.username || addressed.password || addressed.pathname !== "/" || addressed.search || addressed.hash) return;
		return addressed.origin;
	} catch { return; }
}

/** DNS rebinding needs an attacker-owned DNS name, so localhost names and IP
 * literals are always safe. Any other name must be listed in LH_ALLOWED_HOSTS
 * (comma-separated, case-insensitive, port ignored). */
export function browserHostAllowed(host: string | null, env: Record<string, string | undefined> = process.env): boolean {
	if (!host) return false;
	let hostname: string;
	try {
		hostname = new URL(`http://${host}`).hostname.toLowerCase();
	} catch {
		return false;
	}
	if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
	if (isIP(hostname.replace(/^\[|\]$/g, "")) !== 0) return true;
	const allowed = (env.LH_ALLOWED_HOSTS ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
	return allowed.includes(hostname);
}

/** Shared by Proxy and the streamed document route that deliberately bypasses
 * Proxy's truncated body clone. Check before any route-specific work. */
export function apiRequestRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (browserOnlyMode(env)) return browserAPIRefusal(request, env);
	if (!desktopAPIAuthorized(request.headers, env)) return "Desktop API access requires the trusted LearnHarness window.";
}

/** Cookie name set by POST /api/auth/session when LH_ACCESS_TOKEN is configured. */
export const ACCESS_TOKEN_COOKIE = "lh_access_token";

function constantTimeMatch(actual: string, expected: string): boolean {
	const a = Buffer.from(actual);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

function readCookie(cookieHeader: string | null, name: string): string | undefined {
	if (!cookieHeader) return undefined;
	for (const segment of cookieHeader.split(";")) {
		const idx = segment.indexOf("=");
		if (idx <= 0) continue;
		if (segment.slice(0, idx).trim() === name) {
			try {
				return decodeURIComponent(segment.slice(idx + 1).trim());
			} catch {
				return segment.slice(idx + 1).trim();
			}
		}
	}
	return undefined;
}

/** Optional daemon / remote-access bearer & cookie authentication.
 * When LH_ACCESS_TOKEN is unset, returns true (zero-config localhost mode). */
export function remoteTokenAuthorized(
	headers: Headers,
	env: Record<string, string | undefined> = process.env,
): boolean {
	const expected = env.LH_ACCESS_TOKEN?.trim();
	if (!expected) return true;
	const auth = headers.get("authorization");
	if (auth && auth.toLowerCase().startsWith("bearer ")) {
		const token = auth.slice(7).trim();
		if (token && constantTimeMatch(token, expected)) return true;
	}
	const direct = headers.get("x-learnharness-token")?.trim();
	if (direct && constantTimeMatch(direct, expected)) return true;
	const cookie = readCookie(headers.get("cookie"), ACCESS_TOKEN_COOKIE);
	if (cookie && constantTimeMatch(cookie, expected)) return true;
	return false;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Browser-only API gate: a Host check against DNS rebinding, optional
 * LH_ACCESS_TOKEN auth across all methods when running as a remote daemon,
 * and a cross-site check on writes. Returns the refusal, if any. */
export function browserAPIRefusal(request: Request, env: Record<string, string | undefined> = process.env): string | undefined {
	if (!browserHostAllowed(request.headers.get("host") ?? new URL(request.url).host, env)) {
		return "This host name is not allowed. Use localhost or an IP address, or add the name to LH_ALLOWED_HOSTS.";
	}
	if (env.LH_ACCESS_TOKEN?.trim()) {
		let pathname = "";
		try { pathname = new URL(request.url).pathname; } catch {}
		const method = request.method.toUpperCase();
		const isSessionExchange = pathname === "/api/auth/session" && (method === "GET" || method === "POST" || method === "DELETE");
		if (!isSessionExchange && !remoteTokenAuthorized(request.headers, env)) {
			return "API access token required. Provide Authorization: Bearer <token>, x-learnharness-token, or sign in via /api/auth/session.";
		}
	}
	if (READ_METHODS.has(request.method.toUpperCase())) return;
	const site = request.headers.get("sec-fetch-site");
	const origin = request.headers.get("origin");
	const expectedOrigin = subscriptionRequestOrigin(request);
	const forwardedHttps =
		request.headers.get("x-forwarded-proto")?.toLowerCase() === "https" &&
		Boolean(env.LH_ALLOWED_HOSTS?.trim() || env.LH_ACCESS_TOKEN?.trim());
	const httpsOrigin =
		forwardedHttps && expectedOrigin?.startsWith("http://")
			? `https://${expectedOrigin.slice("http://".length)}`
			: undefined;
	const originMatches = origin === null || origin === expectedOrigin || (httpsOrigin !== undefined && origin === httpsOrigin);
	if ((site !== null && site !== "same-origin") || !originMatches) {
		return "Cross-site requests to the LearnHarness API are not allowed.";
	}
}
