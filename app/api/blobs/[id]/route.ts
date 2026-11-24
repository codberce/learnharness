import { readBlobBuffer } from "@/src/server";

export async function GET(
	_req: Request,
	ctx: { params: Promise<{ id: string }> },
) {
	const { id } = await ctx.params;
	const found = readBlobBuffer(id);
	if (!found) {
		return Response.json({ error: "Blob not found" }, { status: 404 });
	}
	return new Response(new Uint8Array(found.buffer), {
		status: 200,
		headers: {
			"Content-Type": found.meta.mimeType,
			"Cache-Control": "public, max-age=31536000, immutable",
			"X-Content-Type-Options": "nosniff",
		},
	});
}
