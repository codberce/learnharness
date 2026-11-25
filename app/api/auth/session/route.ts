import { timingSafeEqual } from "node:crypto";
import { ACCESS_TOKEN_COOKIE, remoteTokenAuthorized } from "@/src/server";

export async function GET(request: Request) {
	const tokenRequired = Boolean(process.env.LH_ACCESS_TOKEN?.trim());
	const remoteUrl = process.env.LH_REMOTE_URL?.trim() || null;
	return Response.json({
		tokenRequired,
		authenticated: remoteTokenAuthorized(request.headers),
		...(remoteUrl ? { remoteUrl } : {}),
	});
}

export async function POST(request: Request) {
	const expected = process.env.LH_ACCESS_TOKEN?.trim();
	if (!expected) {
		return Response.json({ ok: true, tokenRequired: false });
	}
	const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
	const supplied = typeof body?.token === "string" ? body.token.trim() : "";
	const actual = Buffer.from(supplied);
	const wanted = Buffer.from(expected);
	if (!supplied || actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
		return Response.json({ error: "Invalid access token" }, { status: 401 });
	}
	const isSecure =
		request.url.startsWith("https://") ||
		request.headers.get("x-forwarded-proto") === "https";
	const cookie = [
		`${ACCESS_TOKEN_COOKIE}=${encodeURIComponent(expected)}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		"Max-Age=2592000",
		...(isSecure ? ["Secure"] : []),
	].join("; ");
	return new Response(JSON.stringify({ ok: true, tokenRequired: true }), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Set-Cookie": cookie,
			"Cache-Control": "no-store",
		},
	});
}

export async function DELETE() {
	return new Response(JSON.stringify({ ok: true }), {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Set-Cookie": `${ACCESS_TOKEN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
			"Cache-Control": "no-store",
		},
	});
}
