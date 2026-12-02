import { getEpistemicSnapshot } from "@/src/server";

export async function GET(request?: Request) {
	const raw = request ? new URL(request.url).searchParams.get("folderIds") : null;
	const folderIds = raw
		? raw.split(",").map((s) => s.trim()).filter(Boolean)
		: [];
	const data = getEpistemicSnapshot(Date.now(), folderIds.length > 0 ? { folderIds } : undefined);
	return Response.json(data);
}
